import { onSnapshot, query, type QueryConstraint } from 'firebase/firestore'
import { auth } from '@/firebase/client'
import { householdCol, privateCol, type HouseholdCollection, type PrivateCollection } from '@/firebase/paths'

interface WatchOptions<T> {
  householdId: string
  shared: HouseholdCollection
  private: PrivateCollection
  sharedConstraints: QueryConstraint[]
  /** Contraintes sur l'espace privé (par défaut les mêmes) ; sans index composite, filtrer plutôt côté appareil avec `select`. */
  privateConstraints?: QueryConstraint[]
  /** Filtre appliqué aux données privées (ex. épargne non archivée). */
  select?: (item: T) => boolean
  compare: (a: T, b: T) => number
  onChange: (items: T[]) => void
  onError: (error: Error) => void
}

/**
 * Ce que l'utilisateur a le droit de voir : les données partagées du foyer et SES données privées, marquées
 * `private: true` (indicateur d'appareil, jamais écrit). Celles des autres membres ne sont jamais lues.
 */
export function watchSharedAndPrivate<T extends { id: string }>(options: WatchOptions<T>): () => void {
  const { householdId, onChange, onError, compare } = options
  let shared: T[] | null = null
  let mine: T[] | null = null
  const emit = () => {
    if (shared === null || mine === null) return
    onChange([...shared, ...mine].sort(compare))
  }

  const stopShared = onSnapshot(
    query(householdCol(householdId, options.shared), ...options.sharedConstraints),
    (snap) => {
      shared = snap.docs.map((d) => ({ id: d.id, ...d.data() }) as unknown as T)
      emit()
    },
    onError,
  )

  const uid = auth.currentUser?.uid
  if (!uid) {
    mine = []
    emit()
    return stopShared
  }
  const stopPrivate = onSnapshot(
    query(privateCol(householdId, uid, options.private), ...(options.privateConstraints ?? options.sharedConstraints)),
    (snap) => {
      const items = snap.docs.map((d) => ({ id: d.id, ...d.data(), private: true }) as unknown as T)
      mine = options.select ? items.filter(options.select) : items
      emit()
    },
    // L'espace privé est un plus : s'il est momentanément illisible, le reste de l'app continue.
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
