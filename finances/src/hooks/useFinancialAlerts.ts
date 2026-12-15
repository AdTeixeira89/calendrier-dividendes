import { evaluateAlerts, type FinancialAlert } from '@shared/alerts'
import { currentBudgetMonthKey } from '@/utils/budgetMonth'
import { previousMonthKey } from '@/utils/month'
import { useAlertSettings } from './useAlertSettings'
import { revenueOnly } from '@/utils/revenue'
import { useCommonBudget } from './useCommonBudget'
import { useCategories } from './useCategories'
import { useCommonMonthlyExpenses } from './useMonthlyExpenses'
import { useMonthlyIncomes } from './useMonthlyIncomes'
import { useSubscriptions } from './useSubscriptions'

const sum = (items: { amountCents: number }[]) => items.reduce((total, i) => total + i.amountCents, 0)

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
    expenses: expenses.map((e) => ({ amountCents: e.amountCents, categoryId: e.categoryId })),
    incomeCents: sum(revenueOnly(incomes)),
    budgetCents: commonBudget.split.budgetCents,
    categoryNames: Object.fromEntries(categories.map((c) => [c.id, c.name])),
    subscriptions: subscriptions.map((s) => ({ id: s.id, name: s.name, amountCents: s.amountCents, period: s.period, nextDate: s.nextDate?.toDate() ?? null, archived: s.archived })),
    previousMonth: { month: prevMonth, incomeCents: sum(revenueOnly(prevIncomes)), expenseCents: sum(prevExpenses) },
    settings,
  })
}
