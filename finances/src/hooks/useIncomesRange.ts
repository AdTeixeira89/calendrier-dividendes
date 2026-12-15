import { watchIncomesRange } from '@/services/incomeService'
import { reportSyncError } from '@/services/repository'
import type { Income } from '@/types'
import { budgetMonthTimestampRange } from '@/utils/budgetMonth'
import type { MonthKey } from '@/utils/month'
import { useKeyedSnapshot } from './useKeyedSnapshot'

/** Revenus sur une plage de mois comptables [from, to] (bornes incluses), ex. pour un export. */
export function useIncomesRange(householdId: string, from: MonthKey, to: MonthKey): Income[] | undefined {
  return useKeyedSnapshot<Income[]>(`${householdId}:${from}:${to}`, (onChange) => {
    // Mois comptables (jour de début réglable), comme les dépenses.
    const { start } = budgetMonthTimestampRange(from)
    const { end } = budgetMonthTimestampRange(to)
    return watchIncomesRange(householdId, start, end, onChange, (error) => {
      reportSyncError(error)
      onChange([])
    })
  })
}
