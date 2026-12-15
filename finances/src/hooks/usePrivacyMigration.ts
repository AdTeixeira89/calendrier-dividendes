import { useEffect, useRef } from 'react'
import { useHousehold } from '@/hooks/useHousehold'
import { useOnlineStatus } from '@/hooks/useOnlineStatus'
import { reportSyncError } from '@/services/repository'
import { runPrivacyMigration, watchPrivacyMigrationDone } from '@/services/privacyService'

/**
 * À l'ouverture de l'app, si la mise à niveau « confidentialité » n'a pas encore été faite pour ce foyer, la demande
 * au serveur : le personnel (dépenses, revenus, épargne, documents) passe dans l'espace privé de son propriétaire.
 * Idempotent : n'importe quel membre peut la déclencher, une seule fois suffit. À monter une fois, dans la coque.
 */
export function usePrivacyMigration(): void {
  const { household } = useHousehold()
  const online = useOnlineStatus()
  const asked = useRef<string | null>(null)

  useEffect(() => {
    if (!online) return
    return watchPrivacyMigrationDone(
      household.id,
      (done) => {
        if (done || asked.current === household.id) return
        asked.current = household.id
        runPrivacyMigration(household.id).catch((error) => {
          // Retentée à la prochaine ouverture ; rien n'est perdu en attendant.
          asked.current = null
          console.error(error)
        })
      },
      reportSyncError,
    )
  }, [household.id, online])
}
