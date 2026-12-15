import { onSnapshot } from 'firebase/firestore'
import { householdItemDoc, privateItemDoc } from '@/firebase/paths'
import { readBefore, upsertItem, upsertPrivateItem } from './repository'

interface Actor {
  uid: string
}

const MAX_IDS = 5000

/**
 * Mémoire des opérations importées puis SUPPRIMÉES : leurs identifiants (empreinte du relevé) sont gardés pour que le
 * même relevé, réimporté, ne les ressuscite pas. Partagée (`settings/importTombstones`) pour les opérations communes,
 * privée (`privateSettings/importTombstones`) pour celles de l'espace personnel.
 */
export async function rememberDeletedImport(householdId: string, id: string, isPrivate: boolean, actor: Actor): Promise<void> {
  const ref = isPrivate ? privateItemDoc(householdId, actor.uid, 'privateSettings', 'importTombstones') : householdItemDoc(householdId, 'settings', 'importTombstones')
  const existing = ((await readBefore(ref))?.ids as string[] | undefined) ?? []
  if (existing.includes(id)) return
  const ids = [...existing, id].slice(-MAX_IDS)
  if (isPrivate) await upsertPrivateItem(householdId, 'privateSettings', 'importTombstones', { ids }, actor)
  else await upsertItem(householdId, 'settings', 'importTombstones', { ids }, actor)
}

/** Identifiants supprimés : ceux du foyer et les siens (privés). */
export function watchDeletedImports(householdId: string, uid: string, onChange: (ids: Set<string>) => void, onError: (error: Error) => void): () => void {
  let shared: string[] | null = null
  let mine: string[] | null = null
  const emit = () => {
    if (shared !== null && mine !== null) onChange(new Set([...shared, ...mine]))
  }
  const stopShared = onSnapshot(
    householdItemDoc(householdId, 'settings', 'importTombstones'),
    (snap) => {
      shared = snap.exists() ? ((snap.data().ids as string[] | undefined) ?? []) : []
      emit()
    },
    onError,
  )
  const stopPrivate = onSnapshot(
    privateItemDoc(householdId, uid, 'privateSettings', 'importTombstones'),
    (snap) => {
      mine = snap.exists() ? ((snap.data().ids as string[] | undefined) ?? []) : []
      emit()
    },
    (error) => {
      console.error(error)
      mine = []
      emit()
    },
  )
  return () => {
    stopShared()
    stopPrivate()
  }
}

/** Une opération venue d'un relevé : son identifiant est son empreinte (`imp_…`). */
export const isImportedId = (id: string, source?: string) => source === 'import' || id.startsWith('imp_')
