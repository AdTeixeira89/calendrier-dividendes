import { reportSyncError } from '@/services/repository'
import { watchAiSettings, watchMonthStart } from '@/services/monthStartService'
import { DEFAULT_BUDGET_MONTH_START_DAY } from '@shared/budgetMonth'
import { setBudgetMonthStartDay } from '@/utils/budgetMonth'
import { useKeyedSnapshot } from './useKeyedSnapshot'

/** Jour de début du mois comptable du foyer ; undefined tant qu'il n'est pas lu (on n'affiche aucun mois avant). */
export function useMonthStart(householdId: string): number | undefined {
  return useKeyedSnapshot<number>(householdId, (onChange) =>
    watchMonthStart(householdId, onChange, (error) => {
      reportSyncError(error)
      setBudgetMonthStartDay(DEFAULT_BUDGET_MONTH_START_DAY)
      onChange(DEFAULT_BUDGET_MONTH_START_DAY)
    }),
  )
}

export function useAiSettings(householdId: string): { shareNames: boolean } | undefined {
  return useKeyedSnapshot<{ shareNames: boolean }>(householdId, (onChange) =>
    watchAiSettings(householdId, onChange, (error) => {
      reportSyncError(error)
      onChange({ shareNames: false })
    }),
  )
}
