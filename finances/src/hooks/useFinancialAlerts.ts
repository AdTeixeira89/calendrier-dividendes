import { evaluateAlerts, type FinancialAlert } from '@shared/alerts'
import { netExpenseLines } from '@shared/indicators'
import { currentBudgetMonthKey } from '@/utils/budgetMonth'
import { previousMonthKey } from '@/utils/month'
import type { Expense, Income } from '@/types'
import { useAlertSettings } from './useAlertSettings'
import { revenueOnly } from '@/utils/revenue'
import { useCommonBudget } from './useCommonBudget'
import { useCategories } from './useCategories'
import { useCommonMonthlyExpenses } from './useMonthlyExpenses'
import { useMonthlyIncomes } from './useMonthlyIncomes'
import { useSubscriptions } from './useSubscriptions'

const sum = (items: { amountCents: number }[]) => items.reduce((total, i) => total + i.amountCents, 0)

/** Dépenses communes nettes des remboursements communs (même définition que la notification serveur). */
const netLines = (expenses: Expense[], incomes: Income[]) =>
  netExpenseLines(
    expenses.map((e) => ({ amountCents: e.amountCents, categoryId: e.categoryId })),
    incomes.filter((i) => i.scope === 'shared').map((i) => ({ type: i.type, amountCents: i.amountCents, refundCategoryId: i.refundCategoryId ?? null })),
  )

/**
 * Alertes du mois en cours, recalculées en direct à chaque saisie. Mêmes
 * règles que les notifications push envoyées par la Cloud Function.
 */
export function useFinancialAlerts(householdId: string): FinancialAlert[] | undefined {
  // Mois budgétaire (du 6 au 5), comme dans la notification quotidienne.
  const month = currentBudgetMonthKey()
  const prevMonth = previousMonthKey(month)
  const settings = useAlertSettings(householdId)
  const expenses = useCommonMonthlyExpenses(householdId, month)
  const incomes = useMonthlyIncomes(householdId, month)
  const prevExpenses = useCommonMonthlyExpenses(householdId, prevMonth)
  const prevIncomes = useMonthlyIncomes(householdId, prevMonth)
  // Budget = ce qui a RÉELLEMENT été versé (report compris), ou le budget global inscrit : jamais le plan.
  const commonBudget = useCommonBudget(month)
  const categories = useCategories(householdId)
  const subscriptions = useSubscriptions(householdId)

  if (!settings || !expenses || !incomes || !prevExpenses || !prevIncomes || !commonBudget || !categories || !subscriptions) {
    return undefined
  }

  return evaluateAlerts({
    today: new Date(),
    month,
    expenses: netLines(expenses, incomes),
    incomeCents: sum(revenueOnly(incomes)),
    budgetCents: commonBudget.split.budgetCents,
    categoryNames: Object.fromEntries(categories.map((c) => [c.id, c.name])),
    subscriptions: subscriptions.map((s) => ({ id: s.id, name: s.name, amountCents: s.amountCents, period: s.period, nextDate: s.nextDate?.toDate() ?? null, archived: s.archived })),
    previousMonth: { month: prevMonth, incomeCents: sum(revenueOnly(prevIncomes)), expenseCents: Math.max(0, sum(netLines(prevExpenses, prevIncomes))) },
    settings,
  })
}
