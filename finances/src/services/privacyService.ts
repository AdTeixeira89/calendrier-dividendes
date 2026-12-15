import { httpsCallable } from 'firebase/functions'
import { onSnapshot } from 'firebase/firestore'
import { functions } from '@/firebase/client'
import { householdItemDoc, privateItemDoc } from '@/firebase/paths'

/** Rapport de migration de ce membre : ce qui est devenu privé, ce qui reste partagé (écrit par le serveur). */
export interface PrivacyReport {
  at: string
  lines: string[]
  moved: Record<string, number>
}

const migrateCallable = httpsCallable<{ householdId: string }, { status: 'done' | 'busy' | 'migrated'; report: PrivacyReport | null }>(functions, 'migratePrivacy')

/** Demande au serveur de rendre privé ce qui était personnel dans le foyer (idempotent : ne refait rien si c'est déjà fait). */
export async function runPrivacyMigration(householdId: string) {
  const { data } = await migrateCallable({ householdId })
  return data
}

/** `true` quand la migration est terminée, `false` sinon (document absent ou en cours). */
export function watchPrivacyMigrationDone(householdId: string, onChange: (done: boolean) => void, onError: (error: Error) => void): () => void {
  return onSnapshot(householdItemDoc(householdId, 'settings', 'privacyMigration'), (snap) => onChange(snap.exists() && snap.data().status === 'done'), onError)
}

export function watchPrivacyReport(householdId: string, uid: string, onChange: (report: PrivacyReport | null) => void, onError: (error: Error) => void): () => void {
  return onSnapshot(privateItemDoc(householdId, uid, 'privacyReports', 'latest'), (snap) => onChange(snap.exists() ? (snap.data() as PrivacyReport) : null), onError)
}
