/**
 * Enveloppe commune : ce que chacun a RÉELLEMENT versé contre ce qui était prévu, ce qui est dépensé, le solde
 * avec report d'un mois sur l'autre, et le reste prévisionnel. Pur (centimes entiers, clés « AAAA-MM »), partagé
 * entre l'application et les Cloud Functions pour que les deux comptent pareil.
 *
 * Un versement est un TRANSFERT vers l'enveloppe, jamais un revenu : `isTransferType` sert à l'exclure des revenus,
 * du taux d'épargne, des tendances et du contexte IA.
 */

export type MonthKey = string

/** Type de revenu qui représente un versement au budget commun (un transfert, pas un revenu). */
export const TRANSFER_INCOME_TYPE = 'contribution'
export const isTransferType = (type: string | null | undefined): boolean => type === TRANSFER_INCOME_TYPE

export type PlansByMember = Record<string, { commonCents?: number; savingsCents?: number; investCents?: number }>

/** `plans` : plan courant. `history` : plan en vigueur À PARTIR de chaque mois (« 0000-00 » = plan d'avant l'historique). */
export interface PlanHistory {
  plans: PlansByMember
  history?: Record<MonthKey, PlansByMember>
}

const LEGACY_KEY = '0000-00'

/** Plan en vigueur pour un mois : le dernier de l'historique dont le mois de départ est ≤ au mois demandé. */
export function planAt(settings: PlanHistory | undefined, month: MonthKey): PlansByMember {
  if (!settings) return {}
  const keys = Object.keys(settings.history ?? {}).sort()
  if (keys.length === 0) return settings.plans ?? {}
  const applicable = keys.filter((k) => k <= month)
  const key = applicable.length > 0 ? applicable[applicable.length - 1]! : keys[0]!
  return settings.history![key] ?? {}
}

/**
 * Nouveau plan à partir d'un mois : les mois antérieurs gardent leur plan (jamais réécrits). Refuse un mois clos.
 * `currentMonth` : mois budgétaire en cours.
 */
export function withPlanFrom(settings: PlanHistory, effectiveMonth: MonthKey, plans: PlansByMember, currentMonth: MonthKey): Required<PlanHistory> {
  if (effectiveMonth < currentMonth) throw new Error('Un mois clos ne peut pas être modifié : le plan ne change que pour le mois en cours et les suivants.')
  // Un plan négatif ou fractionnaire n'a pas de sens (et fausserait le reste à verser) : refusé à l'écriture.
  for (const [uid, plan] of Object.entries(plans)) {
    for (const value of [plan.commonCents, plan.savingsCents, plan.investCents]) {
      if (value !== undefined && (!Number.isInteger(value) || value < 0)) throw new Error(`Montant de plan invalide pour ${uid} : un plan est un nombre entier de centimes, jamais négatif.`)
    }
  }
  const history = { ...(settings.history && Object.keys(settings.history).length > 0 ? settings.history : { [LEGACY_KEY]: settings.plans }) }
  history[effectiveMonth] = plans
  // Un plan saisi pour un mois déjà programmé le remplace ; les mois programmés plus tard sont conservés.
  return { plans, history }
}

export interface EnvelopeContribution {
  memberId: string | null
  amountCents: number
  /** Mois budgétaire (du 6 au 5) de la date du versement. */
  month: MonthKey
}

export interface EnvelopeExpense {
  /** Personne qui a enregistré (payé) la dépense ; null si non attribuée. */
  memberId: string | null
  amountCents: number
  month: MonthKey
}

export interface EnvelopeMonth {
  month: MonthKey
  plannedByMember: Record<string, number>
  paidByMember: Record<string, number>
  /** Plan − versé, jamais négatif : ce qu'il reste à verser. */
  remainingToPayByMember: Record<string, number>
  /** Versé en plus du plan (information). */
  surplusByMember: Record<string, number>
  plannedCents: number
  /** Total réellement versé par les membres du foyer. */
  paidCents: number
  /** Versements dont la personne n'est pas un membre connu (à rattacher). */
  unattributedPaidCents: number
  remainingToPayCents: number
  spentCents: number
  /** Solde reporté du mois précédent (surplus positif, déficit négatif). */
  carryInCents: number
  /** Disponible = report + versé réel. */
  availableCents: number
  /** Solde de fin de mois = disponible − dépensé ; reporté au mois suivant. */
  balanceCents: number
  /** Dépassement : dépensé au-delà du disponible (0 si aucun). */
  overrunCents: number
  /** Qui a avancé le dépassement : réparti selon ce que chacun a enregistré en dépenses communes. */
  advancedByMember: Record<string, number>
}

export function monthsBetween(from: MonthKey, to: MonthKey): MonthKey[] {
  const out: MonthKey[] = []
  let [y, m] = from.split('-').map(Number) as [number, number]
  const [ty, tm] = to.split('-').map(Number) as [number, number]
  while (y < ty || (y === ty && m <= tm)) {
    out.push(`${y}-${String(m).padStart(2, '0')}`)
    m++
    if (m > 12) {
      m = 1
      y++
    }
  }
  return out
}

export function shiftMonthKey(month: MonthKey, delta: number): MonthKey {
  const [y, m] = month.split('-').map(Number) as [number, number]
  const d = new Date(y, m - 1 + delta, 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

const sum = (values: number[]) => values.reduce((t, v) => t + v, 0)

export interface EnvelopeInput {
  month: MonthKey
  memberIds: string[]
  settings: PlanHistory | undefined
  contributions: EnvelopeContribution[]
  expenses: EnvelopeExpense[]
  /** Combien de mois remonter au plus pour le report (défaut 12). */
  maxMonthsBack?: number
}

/**
 * Calcule l'enveloppe du mois demandé. Le report démarre au PREMIER versement enregistré (avant, l'enveloppe
 * n'existait pas : on ne reporte pas de faux déficit), sur 12 mois au plus.
 */
export function computeEnvelope(input: EnvelopeInput): { current: EnvelopeMonth; months: EnvelopeMonth[] } {
  const { month, memberIds, settings } = input
  const back = input.maxMonthsBack ?? 12
  const earliestWindow = shiftMonthKey(month, -(back - 1))
  const firstPaid = input.contributions.map((c) => c.month).filter((m) => m <= month).sort()[0]
  const start = firstPaid && firstPaid > earliestWindow ? firstPaid : firstPaid ? earliestWindow : month
  const months: EnvelopeMonth[] = []
  let carry = 0

  for (const m of monthsBetween(start, month)) {
    const plan = planAt(settings, m)
    const plannedByMember: Record<string, number> = {}
    const paidByMember: Record<string, number> = {}
    const remainingToPayByMember: Record<string, number> = {}
    const surplusByMember: Record<string, number> = {}
    for (const id of memberIds) {
      plannedByMember[id] = Math.max(0, plan[id]?.commonCents ?? 0)
      paidByMember[id] = sum(input.contributions.filter((c) => c.month === m && c.memberId === id).map((c) => c.amountCents))
      remainingToPayByMember[id] = Math.max(0, plannedByMember[id]! - paidByMember[id]!)
      surplusByMember[id] = Math.max(0, paidByMember[id]! - plannedByMember[id]!)
    }
    const unattributedPaidCents = sum(input.contributions.filter((c) => c.month === m && (c.memberId === null || !memberIds.includes(c.memberId))).map((c) => c.amountCents))
    const paidCents = sum(Object.values(paidByMember)) + unattributedPaidCents
    const monthExpenses = input.expenses.filter((e) => e.month === m)
    // Les dépenses nettes des remboursements (montants négatifs) ; jamais en dessous de zéro.
    const spentCents = Math.max(0, sum(monthExpenses.map((e) => e.amountCents)))
    const availableCents = carry + paidCents
    const balanceCents = availableCents - spentCents
    const overrunCents = Math.max(0, spentCents - availableCents)
    const advancedByMember: Record<string, number> = {}
    if (overrunCents > 0 && spentCents > 0) {
      for (const id of memberIds) {
        const spentBy = sum(monthExpenses.filter((e) => e.memberId === id).map((e) => e.amountCents))
        advancedByMember[id] = Math.round((overrunCents * spentBy) / spentCents)
      }
    }
    months.push({
      month: m,
      plannedByMember,
      paidByMember,
      remainingToPayByMember,
      surplusByMember,
      plannedCents: sum(Object.values(plannedByMember)),
      paidCents,
      unattributedPaidCents,
      remainingToPayCents: sum(Object.values(remainingToPayByMember)),
      spentCents,
      carryInCents: carry,
      availableCents,
      balanceCents,
      overrunCents,
      advancedByMember,
    })
    carry = balanceCents
  }
  return { current: months[months.length - 1]!, months }
}

// ---------------------------------------------------------------------------
// Charges fixes encore attendues
// ---------------------------------------------------------------------------

export interface FixedChargeSource {
  id: string
  name: string
  lender?: string | null
  /** Mensualité attendue, assurance comprise. */
  expectedCents: number
  /** Mensualité sans assurance (reconnaissance du prélèvement). */
  paymentCents: number
}

export interface ExpectedCharge {
  id: string
  name: string
  expectedCents: number
  /** Un prélèvement de ce montant (ou citant l'organisme) a déjà été enregistré ce mois-ci. */
  paid: boolean
}

const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim()
const close = (a: number, b: number) => b > 0 && Math.abs(a - b) <= Math.max(100, Math.round(b * 0.01))

/**
 * Charges fixes connues (mensualités de prêts) encore attendues ce mois-ci : une charge est « déjà payée » si une
 * dépense du mois a son montant (avec ou sans assurance, à 1 % près) ou cite son organisme. Une dépense ne solde
 * qu'une charge. Ne devine rien : une charge non reconnue reste attendue.
 */
export function expectedFixedCharges(sources: FixedChargeSource[], monthExpenses: { amountCents: number; label?: string | null }[]): { charges: ExpectedCharge[]; remainingCents: number } {
  const used = new Set<number>()
  const charges = sources.map((source): ExpectedCharge => {
    const lender = source.lender ? fold(source.lender) : ''
    const name = fold(source.name)
    const index = monthExpenses.findIndex((e, i) => {
      if (used.has(i)) return false
      const text = fold(e.label ?? '')
      const byAmount = close(e.amountCents, source.expectedCents) || close(e.amountCents, source.paymentCents)
      const byName = (lender.length >= 4 && text.includes(lender)) || (name.length >= 4 && text.includes(name))
      return byAmount || (byName && e.amountCents > 0)
    })
    if (index >= 0) used.add(index)
    return { id: source.id, name: source.name, expectedCents: source.expectedCents, paid: index >= 0 }
  })
  return { charges, remainingCents: sum(charges.filter((c) => !c.paid).map((c) => c.expectedCents)) }
}

/** Reste prévisionnel = disponible − déjà dépensé − charges fixes encore attendues. */
export function forecastRemainingCents(month: EnvelopeMonth, fixedRemainingCents: number): number {
  return month.availableCents - month.spentCents - fixedRemainingCents
}
