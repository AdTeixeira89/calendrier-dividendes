import { watchExpensesRange } from '@/services/expenseService'
import { watchIncomesRange } from '@/services/incomeService'
import type { Expense, Income } from '@/types'
import { budgetMonthKey, budgetMonthTimestampRange, expenseBudgetMonth, expenseFetchTimestampRange } from '@/utils/budgetMonth'
import { lastMonths, type MonthKey as MonthKeyType } from '@/utils/month'
import { commonExpenses } from '@/utils/spaces'
import { reimbursementsOfSpace, revenueOnly } from '@/utils/revenue'
import { useKeyedSnapshot } from './useKeyedSnapshot'

export interface TrendPoint {
  month: MonthKeyType
  incomeCents: number
  expenseCents: number
}

/** Totaux revenus/dépenses des `count` derniers mois, `month` inclus. */
export function useTrend(householdId: string, month: MonthKeyType, count = 6): TrendPoint[] | undefined {
  const months = lastMonths(month, count)
  // Dépenses et revenus : le même mois comptable.
  const expenseStart = expenseFetchTimestampRange(months[0]!).start
  const incomeStart = budgetMonthTimestampRange(months[0]!).start
  const end = expenseFetchTimestampRange(months[months.length - 1]!).end
  const key = `${householdId}:${months[0]}:${months[months.length - 1]}`

  const expenses = useKeyedSnapshot<Expense[]>(key, (onChange) => watchExpensesRange(householdId, expenseStart, end, (list) => onChange(commonExpenses(list)), () => onChange([])))
  const incomes = useKeyedSnapshot<Income[]>(key, (onChange) => watchIncomesRange(householdId, incomeStart, end, onChange, () => onChange([])))

  if (expenses === undefined || incomes === undefined) return undefined

  const revenues = revenueOnly(incomes)
  const refunds = reimbursementsOfSpace(incomes, 'shared')
  return months.map((m) => ({
    month: m,
    incomeCents: revenues.filter((i) => budgetMonthKey(i.date.toDate()) === m).reduce((sum, i) => sum + i.amountCents, 0),
    // Un remboursement annule une dépense du même mois : jamais un revenu.
    expenseCents: Math.max(0, expenses.filter((e) => expenseBudgetMonth(e) === m).reduce((sum, e) => sum + e.amountCents, 0) - refunds.filter((r) => budgetMonthKey(r.date.toDate()) === m).reduce((sum, r) => sum + r.amountCents, 0)),
  }))
}
