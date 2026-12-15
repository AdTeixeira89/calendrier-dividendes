import { useMemo } from 'react'
import { planAt, shiftMonthKey } from '@shared/envelope'
import { budgetMonthKey, expenseBudgetMonth } from '@/utils/budgetMonth'
import { categoryVariations, monthlyTotals, risingItems, splitFixedVariable, trackedPosts, lastMonthKeys, type RefundRow, type SpendRow } from '@/utils/analytics'
import type { MonthKey } from '@/utils/month'
import { reimbursementsOfSpace } from '@/utils/revenue'
import { commonExpenses } from '@/utils/spaces'
import { useBudgetSplit } from './useBudgetSplit'
import { useCategories } from './useCategories'
import { useExpensesRange } from './useExpensesRange'
import { useGlobalBudget } from './useGlobalBudget'
import { useHousehold } from './useHousehold'
import { useIncomesRange } from './useIncomesRange'

/** Mois affichés par le graphique des dépenses (le mois choisi et les 11 précédents). */
export const ANALYTICS_MONTHS = 12

/**
 * Données des graphiques de suivi du foyer : dépenses COMMUNES nettes des remboursements communs, sur 12 mois comptables.
 * undefined pendant le chargement.
 */
export function useAnalytics(month: MonthKey) {
  const { household, members } = useHousehold()
  const first = shiftMonthKey(month, -(ANALYTICS_MONTHS - 1))
  const expenses = useExpensesRange(household.id, first, month, 'budget')
  const incomes = useIncomesRange(household.id, first, month)
  const settings = useBudgetSplit(household.id)
  const override = useGlobalBudget(household.id)
  const categories = useCategories(household.id, 'expense')

  return useMemo(() => {
    if (!expenses || !incomes || !settings || override === undefined || !categories) return undefined
    const spend: SpendRow[] = commonExpenses(expenses).map((e) => ({ month: expenseBudgetMonth(e), categoryId: e.categoryId, amountCents: e.amountCents, recurring: e.kind === 'recurring' }))
    const refunds: RefundRow[] = reimbursementsOfSpace(incomes, 'shared').map((i) => ({ month: budgetMonthKey(i.date.toDate()), amountCents: i.amountCents, categoryId: i.refundCategoryId ?? null }))
    const memberIds = members.map((m) => m.uid)
    // Ligne de référence : le budget global inscrit, sinon la somme des versements PRÉVUS ce mois-là (plan historisé). Jamais inventée.
    const budgetFor = (m: MonthKey): number | null => {
      if (override && override > 0) return override
      const plan = planAt(settings, m)
      const planned = memberIds.reduce((t, id) => t + Math.max(0, plan[id]?.commonCents ?? 0), 0)
      return planned > 0 ? planned : null
    }
    const byId = new Map(categories.map((c) => [c.id, c]))
    const rootOf = (id: string) => byId.get(id)?.parentId ?? id
    const variations = categoryVariations(month, spend, refunds, rootOf)
    return {
      months: monthlyTotals(lastMonthKeys(month, ANALYTICS_MONTHS), spend, refunds, budgetFor),
      variations,
      rising: risingItems(variations),
      fixedVariable: splitFixedVariable(month, spend, refunds, categories),
      tracked: trackedPosts(month, spend, refunds, categories),
      categories,
    }
  }, [expenses, incomes, settings, override, categories, members, month])
}
