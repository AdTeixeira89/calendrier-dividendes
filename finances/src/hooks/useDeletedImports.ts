import { watchDeletedImports } from '@/services/importTombstoneService'
import { reportSyncError } from '@/services/repository'
import { useCurrentUser } from './useAuth'
import { useKeyedSnapshot } from './useKeyedSnapshot'

/** Opérations importées puis supprimées (ne ressuscitent pas au réimport). undefined pendant le chargement. */
export function useDeletedImports(householdId: string): Set<string> | undefined {
  const user = useCurrentUser()
  return useKeyedSnapshot<Set<string>>(`${householdId}:${user.uid}`, (onChange) =>
    watchDeletedImports(householdId, user.uid, onChange, (error) => {
      reportSyncError(error)
      onChange(new Set())
    }),
  )
}
