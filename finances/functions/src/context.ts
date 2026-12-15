import type { Firestore } from 'firebase-admin/firestore'
import { sumCents, type Cents } from './money.js'
import { readStartDay } from './period.js'
import { budgetMonthBounds, expenseMonthKey } from './shared/budgetMonth.js'
import { isReimbursement, isRevenue, netSpendByCategory, savingsRate } from './shared/indicators.js'

export interface FactItem {
  /** Identifiant stable référencé par l'IA dans ses réponses (`source`). */
  key: string
  label: string
  value: string
}

export interface HouseholdFacts {
  month: string
  items: FactItem[]
}

export function formatCents(cents: Cents): string {
  return `${(cents / 100).toFixed(2)} €`
}

/**
 * Calcule les faits financiers d'un foyer pour un MOIS COMPTABLE (jour de début choisi par le foyer, 6 par défaut),
 * à partir des données PARTAGÉES du foyer (jamais l'espace privé d'un membre). Chaque fait porte une `key` stable :
 * l'IA ne peut citer comme source que des clés présentes ici, jamais inventer un chiffre.
 *
 * Données minimales : des agrégats seulement. Le nom d'une dette ou d'un objectif d'épargne n'est transmis que si le
 * foyer l'a autorisé (`settings/ai.shareNames`, désactivé par défaut).
 */
export async function computeHouseholdFacts(db: Firestore, householdId: string, monthKey: string): Promise<HouseholdFacts> {
  const householdRef = db.collection('households').doc(householdId)
  const startDay = await readStartDay(db, householdId)
  // Dépenses, revenus et versements : le même mois comptable.
  const { start, end } = budgetMonthBounds(monthKey, startDay)

  const [expensesSnap, incomesSnap, debtsSnap, goalsSnap, subscriptionsSnap, categoriesSnap, aiSettings] = await Promise.all([
    householdRef.collection('expenses').where('date', '>=', start).where('date', '<', end).get(),
    householdRef.collection('incomes').where('date', '>=', start).where('date', '<', end).get(),
    householdRef.collection('debts').where('archived', '==', false).get(),
    householdRef.collection('savingsGoals').where('archived', '==', false).get(),
    householdRef.collection('subscriptions').where('archived', '==', false).get(),
    householdRef.collection('categories').get(),
    householdRef.collection('settings').doc('ai').get(),
  ])
  const shareNames = aiSettings.data()?.shareNames === true

  // Dépenses communes seulement : les dépenses personnelles ne se mélangent pas aux suivis du foyer.
  const expenseDocs = expensesSnap.docs.filter((d) => d.data().scope !== 'personal' && expenseMonthKey(d.data().date.toDate(), d.data(), startDay) === monthKey)
  const categoryNames = new Map(categoriesSnap.docs.map((d) => [d.id, (d.data().name as string) ?? d.id]))

  const incomes = incomesSnap.docs.map((d) => ({ type: d.data().type as string | undefined, amountCents: d.data().amountCents as Cents, refundCategoryId: (d.data().refundCategoryId as string | undefined) ?? null }))
  // Revenus au sens propre (ni versements, ni remboursements) ; les remboursements annulent des dépenses.
  const totalIncomeCents = sumCents(incomes.filter(isRevenue).map((i) => i.amountCents))
  const { byCategory, unallocatedCents } = netSpendByCategory(
    expenseDocs.map((d) => ({ categoryId: d.data().categoryId as string, amountCents: d.data().amountCents as Cents })),
    incomes.filter(isReimbursement),
  )
  const totalExpensesCents = Math.max(0, sumCents([...byCategory.values()]) - unallocatedCents)
  const rate = savingsRate(totalIncomeCents, totalExpensesCents)

  const items: FactItem[] = [
    { key: 'total_income', label: 'Revenus du mois (hors versements au budget commun et remboursements)', value: formatCents(totalIncomeCents) },
    { key: 'total_expenses', label: 'Dépenses communes du mois, nettes des remboursements', value: formatCents(totalExpensesCents) },
    { key: 'savings_rate', label: "Taux d'épargne du mois", value: rate === null ? 'non calculable (aucun revenu)' : `${rate} %` },
  ]

  const pending = expenseDocs.filter((d) => d.data().categoryPending === true || d.data().categoryId === 'a-classer')
  if (pending.length > 0) {
    items.push({ key: 'unclassified', label: 'Dépenses encore à classer (catégorie inconnue)', value: `${formatCents(sumCents(pending.map((d) => d.data().amountCents as Cents)))} (${pending.length} opération${pending.length > 1 ? 's' : ''})` })
  }

  for (const [categoryId, cents] of byCategory) {
    if (cents <= 0) continue
    items.push({
      key: `expense_category_${categoryId}`,
      label: `Dépenses — ${categoryId === 'a-classer' ? 'à classer' : (categoryNames.get(categoryId) ?? categoryId)}`,
      value: formatCents(cents),
    })
  }

  const totalDebtOutstandingCents = sumCents(debtsSnap.docs.map((d) => d.data().outstandingCents as Cents))
  const totalMonthlyDebtPaymentsCents = sumCents(debtsSnap.docs.map((d) => d.data().monthlyPaymentCents as Cents))
  items.push(
    { key: 'debt_outstanding_total', label: 'Capital restant dû (toutes dettes)', value: formatCents(totalDebtOutstandingCents) },
    { key: 'debt_monthly_total', label: 'Mensualités totales', value: formatCents(totalMonthlyDebtPaymentsCents) },
  )

  const goalTargets = sumCents(goalsSnap.docs.map((d) => d.data().targetCents as Cents))
  const goalSaved = sumCents(goalsSnap.docs.map((d) => d.data().currentCents as Cents))
  if (goalsSnap.size > 0) {
    items.push({ key: 'savings_goals_total', label: `Épargne partagée (${goalsSnap.size} objectif${goalsSnap.size > 1 ? 's' : ''})`, value: `${formatCents(goalSaved)}${goalTargets > 0 ? ` sur ${formatCents(goalTargets)} visés` : ''}` })
  }

  // Détail nominatif : seulement avec l'accord du foyer.
  if (shareNames) {
    for (const doc of debtsSnap.docs) {
      const data = doc.data()
      items.push({ key: `debt_${doc.id}`, label: `Dette — ${data.name as string}`, value: `${formatCents(data.outstandingCents as Cents)} restant, mensualité ${formatCents(data.monthlyPaymentCents as Cents)}` })
    }
    for (const doc of goalsSnap.docs) {
      const data = doc.data()
      const target = data.targetCents as Cents
      const current = data.currentCents as Cents
      const progress = target > 0 ? Math.round((current / target) * 1000) / 10 : null
      items.push({ key: `savings_goal_${doc.id}`, label: `Objectif d'épargne — ${data.name as string}`, value: `${formatCents(current)} sur ${formatCents(target)}${progress !== null ? ` (${progress} %)` : ''}` })
    }
  }

  const totalSubscriptionsMonthlyCents = sumCents(
    subscriptionsSnap.docs.map((d) => {
      const data = d.data()
      const amount = data.amountCents as Cents
      return data.period === 'yearly' ? Math.round(amount / 12) : amount
    }),
  )
  items.push({ key: 'subscriptions_monthly_total', label: 'Coût mensuel total des abonnements', value: formatCents(totalSubscriptionsMonthlyCents) })

  return { month: monthKey, items }
}
