import { watchCategoryRules, type StatementMemory } from '@/services/categoryRulesService'
import { reportSyncError } from '@/services/repository'
import { useCurrentUser } from './useAuth'
import { useKeyedSnapshot } from './useKeyedSnapshot'

/** Catégories et frais d'entreprise mémorisés par les imports précédents (undefined pendant le chargement). */
export function useCategoryRules(householdId: string): StatementMemory | undefined {
  const user = useCurrentUser()
  return useKeyedSnapshot<StatementMemory>(`${householdId}:${user.uid}`, (onChange) =>
    watchCategoryRules(householdId, user.uid, onChange, (error) => {
      reportSyncError(error)
      onChange({ rules: {}, exact: {}, business: {}, contributions: {} })
    }),
  )
}
