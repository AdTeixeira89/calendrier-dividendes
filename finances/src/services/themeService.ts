import { onSnapshot } from 'firebase/firestore'
import { privateItemDoc } from '@/firebase/paths'
import { parseMode, parsePalette, type ThemeMode, type ThemePalette } from '@/utils/themes'
import { upsertPrivateItem } from './repository'

interface Actor {
  uid: string
}

export interface ThemePrefs {
  palette: ThemePalette
  mode: ThemeMode
}

/** Thème synchronisé du membre : dans son espace privé (`members/{uid}/privateSettings/theme`), lisible par lui seul. */
export function watchThemePrefs(householdId: string, uid: string, onChange: (prefs: ThemePrefs | null) => void, onError: (error: Error) => void): () => void {
  return onSnapshot(
    privateItemDoc(householdId, uid, 'privateSettings', 'theme'),
    (snap) => {
      // Un changement local en attente d'envoi ne doit pas écraser ce qu'on vient de choisir.
      if (snap.metadata.hasPendingWrites) return
      onChange(snap.exists() ? { palette: parsePalette(snap.data().palette), mode: parseMode(snap.data().mode) } : null)
    },
    onError,
  )
}

export function saveThemePrefs(householdId: string, prefs: ThemePrefs, actor: Actor): Promise<void> {
  return upsertPrivateItem(householdId, 'privateSettings', 'theme', { palette: prefs.palette, mode: prefs.mode }, actor)
}
