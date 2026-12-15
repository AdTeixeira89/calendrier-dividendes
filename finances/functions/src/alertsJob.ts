import { FieldValue, type Firestore, type QueryDocumentSnapshot } from 'firebase-admin/firestore'
import { evaluateAlerts, withDefaultSettings, type AlertInput, type AlertSettings, type FinancialAlert } from './shared/alerts.js'
import { computeEnvelope, isTransferType, shiftMonthKey, type PlanHistory } from './shared/envelope.js'
import { isReimbursement, isRevenue, netExpenseLines } from './shared/indicators.js'
import { readStartDay } from './period.js'
import { budgetMonthKey, expenseFetchBounds, expenseMonthKey } from './shared/budgetMonth.js'
import type { PushPayload } from './shared/push.js'

export interface StoredPushSubscription {
  endpoint: string
  p256dh: string
  auth: string
}

/** Envoie une notification ; rejette avec `statusCode` 404/410 si l'abonnement n'existe plus. */
export type PushSender = (subscription: StoredPushSubscription, payload: PushPayload) => Promise<void>

/** Date calendaire à Paris, quel que soit le fuseau du serveur (UTC sur Cloud Functions). */
export function parisCalendar(now: Date): { today: Date; month: string; previousMonth: string } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now).map((p) => [p.type, p.value]),
  )
  const year = Number(parts.year)
  const month = Number(parts.month)
  const today = new Date(year, month - 1, Number(parts.day))
  const prev = new Date(year, month - 2, 1)
  const key = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
  return { today, month: key(today), previousMonth: key(prev) }
}

/** Dépenses communes seulement : les dépenses personnelles ne se mélangent pas aux suivis du foyer. */
const commonOnly = (docs: QueryDocumentSnapshot[]) => docs.filter((d) => d.data().scope !== 'personal')

/** Dépenses du mois comptable (jour de début choisi par le foyer, même règle pour toutes les opérations). */
const inMonth = (docs: QueryDocumentSnapshot[], month: string, startDay: number) => docs.filter((d) => expenseMonthKey(d.data().date.toDate(), d.data(), startDay) === month)

const cents = (docs: QueryDocumentSnapshot[]) => docs.reduce((sum, d) => sum + (d.data().amountCents as number), 0)

/** Revenus au sens propre : ni versement au budget commun (transfert), ni remboursement (il annule une dépense). */
const revenueCents = (docs: QueryDocumentSnapshot[]) => cents(docs.filter((d) => isRevenue({ type: d.data().type as string | undefined })))

/** Dépenses du mois nettes des remboursements (définition partagée avec l'application). */
function netLines(expenses: QueryDocumentSnapshot[], incomes: QueryDocumentSnapshot[]) {
  return netExpenseLines(
    expenses.map((d) => ({ categoryId: d.data().categoryId as string, amountCents: d.data().amountCents as number })),
    incomes.map((d) => ({ type: d.data().type as string | undefined, amountCents: d.data().amountCents as number, refundCategoryId: (d.data().refundCategoryId as string | undefined) ?? null })),
  )
}

/** Budget des dépenses communes du mois : le budget global inscrit, sinon l'enveloppe RÉELLE (versé + report) — jamais le plan. */
async function envelopeBudgetCents(db: Firestore, householdId: string, month: string, startDay: number, override: number | null | undefined, plan: PlanHistory | undefined): Promise<number> {
  if (override && override > 0) return override
  const ref = db.collection('households').doc(householdId)
  const first = shiftMonthKey(month, -11)
  const window = expenseFetchBounds(first, month, startDay)
  const [household, expenses, incomes] = await Promise.all([
    ref.get(),
    ref.collection('expenses').where('date', '>=', window.start).where('date', '<', window.end).get(),
    ref.collection('incomes').where('date', '>=', window.start).where('date', '<', window.end).get(),
  ])
  const memberIds = (household.data()?.memberIds as string[] | undefined) ?? []
  const envelope = computeEnvelope({
    month,
    memberIds,
    settings: plan,
    contributions: incomes.docs
      .filter((d) => isTransferType(d.data().type as string | undefined))
      .map((d) => ({ memberId: (d.data().memberId as string | null) ?? null, amountCents: d.data().amountCents as number, month: budgetMonthKey(d.data().date.toDate(), startDay) })),
    expenses: [
      ...commonOnly(expenses.docs).map((d) => ({ memberId: (d.data().memberId as string | null) ?? null, amountCents: d.data().amountCents as number, month: expenseMonthKey(d.data().date.toDate(), d.data(), startDay) })),
      // Un remboursement annule une dépense commune : il réduit ce qui est dépensé de l'enveloppe.
      ...incomes.docs.filter((d) => isReimbursement({ type: d.data().type as string | undefined })).map((d) => ({ memberId: (d.data().memberId as string | null) ?? null, amountCents: -(d.data().amountCents as number), month: budgetMonthKey(d.data().date.toDate(), startDay) })),
    ],
  })
  return envelope.current.availableCents
}

/** Rassemble, pour un foyer, exactement les données que la carte « Alertes » de l'app utilise. */
export async function loadAlertInput(db: Firestore, householdId: string, now: Date): Promise<AlertInput> {
  const paris = parisCalendar(now)
  const { today } = paris
  const ref = db.collection('households').doc(householdId)
  const startDay = await readStartDay(db, householdId)
  // Mois comptable (jour de début choisi, 6 par défaut) : dépenses, revenus et versements suivent la même règle.
  const month = budgetMonthKey(today, startDay)
  const previousMonth = shiftMonthKey(month, -1)
  const curWindow = expenseFetchBounds(month, month, startDay)
  const prevWindow = expenseFetchBounds(previousMonth, previousMonth, startDay)

  const [expenses, incomes, prevExpenses, prevIncomes, budgetGlobal, budgetSplit, categories, subscriptions, settings] = await Promise.all([
    ref.collection('expenses').where('date', '>=', curWindow.start).where('date', '<', curWindow.end).get(),
    ref.collection('incomes').where('date', '>=', curWindow.start).where('date', '<', curWindow.end).get(),
    ref.collection('expenses').where('date', '>=', prevWindow.start).where('date', '<', prevWindow.end).get(),
    ref.collection('incomes').where('date', '>=', prevWindow.start).where('date', '<', prevWindow.end).get(),
    ref.collection('settings').doc('budgetGlobal').get(),
    ref.collection('settings').doc('budgetSplit').get(),
    ref.collection('categories').get(),
    ref.collection('subscriptions').get(),
    ref.collection('settings').doc('alerts').get(),
  ])
  const monthExpenses = commonOnly(inMonth(expenses.docs, month, startDay))
  const prevMonthExpenses = commonOnly(inMonth(prevExpenses.docs, previousMonth, startDay))

  return {
    today,
    month,
    expenses: netLines(monthExpenses, incomes.docs),
    incomeCents: revenueCents(incomes.docs),
    budgetCents: await envelopeBudgetCents(db, householdId, month, startDay, budgetGlobal.data()?.totalCents as number | null | undefined, budgetSplit.exists ? ({ plans: budgetSplit.data()?.plans ?? {}, history: budgetSplit.data()?.history } as PlanHistory) : undefined),
    categoryNames: Object.fromEntries(categories.docs.map((d) => [d.id, d.data().name as string])),
    subscriptions: subscriptions.docs.map((d) => {
      const data = d.data()
      return { id: d.id, name: data.name as string, amountCents: data.amountCents as number, period: data.period === 'yearly' ? ('yearly' as const) : ('monthly' as const), nextDate: data.nextDate?.toDate() ?? null, archived: Boolean(data.archived) }
    }),
    previousMonth: { month: previousMonth, incomeCents: revenueCents(prevIncomes.docs), expenseCents: Math.max(0, netLines(prevMonthExpenses, prevIncomes.docs).reduce((t, l) => t + l.amountCents, 0)) },
    settings: withDefaultSettings(settings.data() as Partial<AlertSettings> | undefined),
  }
}

/** Regroupe les nouvelles alertes en une seule notification (une par alerte serait envahissant). */
export function buildPayload(alerts: FinancialAlert[]): PushPayload {
  if (alerts.length === 1) {
    const [a] = alerts
    return { title: a!.title, body: a!.message, url: a!.link, tag: a!.key }
  }
  return {
    title: `${alerts.length} nouvelles alertes`,
    body: alerts.map((a) => `• ${a.title}`).join('\n'),
    url: '/',
    tag: 'alerts-summary',
  }
}

/** Abonnements push de tous les membres du foyer. */
async function householdSubscriptions(db: Firestore, householdId: string) {
  const household = await db.collection('households').doc(householdId).get()
  const memberIds = (household.data()?.memberIds as string[] | undefined) ?? []
  const snaps = await Promise.all(memberIds.map((uid) => db.collection('users').doc(uid).collection('pushSubscriptions').get()))
  return snaps.flatMap((s) => s.docs)
}

/** Envoie à chaque appareil ; supprime les abonnements expirés (appareil réinitialisé, notifications retirées…). */
export async function sendToSubscriptions(docs: QueryDocumentSnapshot[], payload: PushPayload, send: PushSender): Promise<number> {
  let delivered = 0
  await Promise.all(
    docs.map(async (doc) => {
      try {
        await send(doc.data() as StoredPushSubscription, payload)
        delivered++
      } catch (err) {
        const status = (err as { statusCode?: number }).statusCode
        if (status === 404 || status === 410) await doc.ref.delete()
        else throw err
      }
    }),
  )
  return delivered
}

/**
 * Évalue les alertes d'un foyer et notifie uniquement celles qui ne l'ont pas
 * encore été (mémorisées dans `alerts/notified`). Retourne les alertes envoyées.
 */
export async function notifyNewAlerts(db: Firestore, householdId: string, now: Date, send: PushSender): Promise<FinancialAlert[]> {
  const subscriptions = await householdSubscriptions(db, householdId)
  if (subscriptions.length === 0) return []

  const alerts = evaluateAlerts(await loadAlertInput(db, householdId, now))
  const stateRef = db.collection('households').doc(householdId).collection('alerts').doc('notified')
  const alreadySent = new Set(((await stateRef.get()).data()?.keys as string[] | undefined) ?? [])
  const fresh = alerts.filter((a) => !alreadySent.has(a.key))
  if (fresh.length === 0) return []

  await sendToSubscriptions(subscriptions, buildPayload(fresh), send)
  // On ne garde que les 200 dernières clés : les anciennes portent sur des mois révolus.
  const keys = [...alreadySent, ...fresh.map((a) => a.key)].slice(-200)
  await stateRef.set({ householdId, keys, updatedAt: FieldValue.serverTimestamp() })
  return fresh
}
