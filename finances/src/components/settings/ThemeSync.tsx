import { useEffect } from 'react'
import { useCurrentUser } from '@/hooks/useAuth'
import { useHousehold } from '@/hooks/useHousehold'
import { useTheme } from '@/hooks/useTheme'
import { reportSyncError } from '@/services/repository'
import { watchThemePrefs } from '@/services/themeService'

/**
 * Si l'utilisateur a choisi de retrouver son thème sur tous ses appareils, applique celui qui est enregistré
 * (jamais l'inverse : l'écriture se fait quand on choisit un thème, dans les Paramètres). À monter une fois dans la coque.
 */
export function ThemeSync(): null {
  const user = useCurrentUser()
  const { household } = useHousehold()
  const { sync, applyRemote } = useTheme()

  useEffect(() => {
    if (!sync) return
    return watchThemePrefs(household.id, user.uid, (prefs) => prefs && applyRemote(prefs.palette, prefs.mode), reportSyncError)
  }, [sync, household.id, user.uid, applyRemote])

  return null
}
