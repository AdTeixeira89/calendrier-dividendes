import { watchPendingExpenses } from '@/services/expenseService'
import { reportSyncError } from '@/services/repository'
import type { Expense } from '@/types'
import { useKeyedSnapshot } from './useKeyedSnapshot'

/** Opérations importées dont la catégorie reste à choisir (file « À classer »). undefined pendant le chargement. */
export function usePendingExpenses(householdId: string): Expense[] | undefined {
  return useKeyedSnapshot<Expense[]>(householdId, (onChange) =>
    watchPendingExpenses(householdId, onChange, (error) => {
      reportSyncError(error)
      onChange([])
    }),
  )
}
