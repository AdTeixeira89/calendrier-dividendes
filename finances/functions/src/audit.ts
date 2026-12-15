import type { Firestore } from 'firebase-admin/firestore'
import { FieldValue } from 'firebase-admin/firestore'
import { changedFields, pick } from './shared/diff.js'

/**
 * Journal d'audit du foyer, écrit par le SERVEUR seulement (les règles Firestore interdisent toute
 * écriture client dans `auditLog`). Un déclencheur observe les collections partagées du foyer ; le
 * personnel vit dans l'espace privé du membre, hors de portée du journal.
 */

/** Collections partagées journalisées. */
export const AUDITED_COLLECTIONS = new Set(['expenses', 'incomes', 'savingsGoals', 'documents', 'categories', 'debts', 'assets', 'subscriptions', 'settings'])

/** Collection partagée → collection privée qui reçoit la donnée quand on la « privatise ». */
export const PRIVATE_TWIN: Record<string, string> = {
  expenses: 'privateExpenses',
  incomes: 'privateIncomes',
  savingsGoals: 'privateSavingsGoals',
  documents: 'privateDocuments',
}

/** Champ qui référence un fichier Storage, par collection. */
export const FILE_FIELD: Record<string, { field: string; folder: 'receipts' | 'documents' }> = {
  expenses: { field: 'receiptPath', folder: 'receipts' },
  documents: { field: 'storagePath', folder: 'documents' },
}

export type AuditAction = 'create' | 'update' | 'delete' | 'privatize'

export interface AuditEntryData {
  householdId: string
  entityType: string
  entityId: string
  action: AuditAction
  before: Record<string, unknown> | null
  after: Record<string, unknown> | null
  changedFields: string[]
  by: string
}

type Data = Record<string, unknown>

/** Écriture faite par le serveur lui-même (migration, déplacement de fichier…) : pas une action d'utilisateur. */
export function isSystemActor(authType: string | undefined, authId: string | undefined): boolean {
  if (authType === 'system' || authType === 'service_account' || authType === 'api_key') return true
  return Boolean(authId && authId.includes('@'))
}

/** Doit-on journaliser ce document ? (Les préférences d'affichage de chacun n'y figurent pas.) */
export function isAudited(collection: string, docId: string): boolean {
  if (!AUDITED_COLLECTIONS.has(collection)) return false
  return !(collection === 'settings' && docId.startsWith('prefs-'))
}

/**
 * Entrée de journal pour un changement de document partagé, ou null s'il n'y a rien à signaler.
 * `privatized` : la donnée a quitté l'espace partagé pour l'espace privé de son auteur — l'entrée
 * dit seulement « privatisée » : aucun montant, libellé, note ni ticket n'est recopié.
 */
export function buildAuditEntry(input: { householdId: string; collection: string; docId: string; before: Data | null; after: Data | null; actorId: string | null; privatized: boolean }): AuditEntryData | null {
  const { householdId, collection, docId, before, after, actorId, privatized } = input
  const by = actorId ?? (after?.updatedBy as string | undefined) ?? (before?.updatedBy as string | undefined) ?? 'inconnu'
  if (privatized && before && !after) {
    return { householdId, entityType: collection, entityId: docId, action: 'privatize', before: null, after: null, changedFields: [], by }
  }
  const fields = changedFields(before, after)
  const action: AuditAction = !before ? 'create' : !after ? 'delete' : 'update'
  if (action === 'update' && fields.length === 0) return null
  return { householdId, entityType: collection, entityId: docId, action, before: pick(before, fields), after: pick(after, fields), changedFields: fields, by }
}

/** Fichier Storage minimal utilisé pour déplacer un ticket ou un document. */
export interface FileBucket {
  file(path: string): { move(destination: string): Promise<unknown> }
}

export interface AuditEvent {
  id: string
  householdId: string
  collection: string
  docId: string
  before: Data | null
  after: Data | null
  authType?: string
  authId?: string
}

/** Chemin privé d'un fichier : households/{hid}/private/{uid}/{dossier}/{nom}. */
export function privateFilePath(householdId: string, uid: string, folder: string, fileName: string): string {
  return `households/${householdId}/private/${uid}/${folder}/${fileName}`
}

export function sharedFilePath(householdId: string, folder: string, fileName: string): string {
  return `households/${householdId}/${folder}/${fileName}`
}

const baseName = (path: string) => path.split('/').pop() ?? path

/**
 * Traite un changement d'un document partagé :
 *  - privatisation (supprimé du partagé, présent dans l'espace privé d'un membre) : une entrée « privatisée » sans détail,
 *    et le fichier (ticket, document) suit la donnée dans l'espace privé ;
 *  - partage (créé avec un fichier encore dans un espace privé) : le fichier est rendu au foyer ;
 *  - sinon : entrée normale. Les écritures du serveur ne sont pas journalisées.
 */
export async function handleAuditEvent(db: Firestore, bucket: FileBucket, event: AuditEvent): Promise<AuditEntryData | null> {
  if (!isAudited(event.collection, event.docId)) return null
  if (isSystemActor(event.authType, event.authId)) return null

  const household = db.collection('households').doc(event.householdId)
  let privatized = false
  let owner: string | null = null

  const twin = PRIVATE_TWIN[event.collection]
  if (twin && event.before && !event.after) {
    // Indépendant de l'identité de l'auteur : on regarde si la donnée vient d'apparaître dans l'espace privé d'un membre.
    const memberIds = (((await household.get()).data()?.memberIds as string[] | undefined) ?? []).filter(Boolean)
    for (const memberId of memberIds) {
      if ((await household.collection('members').doc(memberId).collection(twin).doc(event.docId).get()).exists) {
        privatized = true
        owner = memberId
        break
      }
    }
  }

  if (privatized && owner) {
    await moveFileToPrivate(household, bucket, event, owner, twin!)
  } else if (event.after && !event.before) {
    await moveFileToShared(household, bucket, event)
  }

  const entry = buildAuditEntry({ householdId: event.householdId, collection: event.collection, docId: event.docId, before: event.before, after: event.after, actorId: event.authId ?? null, privatized })
  if (!entry) return null
  // Identifiant dérivé de l'événement : une livraison répétée n'écrit qu'une entrée.
  await household.collection('auditLog').doc(event.id.replace(/[^A-Za-z0-9_-]/g, '_')).set({ ...entry, at: FieldValue.serverTimestamp() })
  return entry
}

async function moveFileToPrivate(household: FirebaseFirestore.DocumentReference, bucket: FileBucket, event: AuditEvent, owner: string, twin: string): Promise<void> {
  const spec = FILE_FIELD[event.collection]
  const path = spec && (event.before?.[spec.field] as string | null | undefined)
  if (!spec || !path || !path.startsWith(sharedFilePath(event.householdId, spec.folder, ''))) return
  const target = privateFilePath(event.householdId, owner, spec.folder, baseName(path))
  await bucket.file(path).move(target)
  await household.collection('members').doc(owner).collection(twin).doc(event.docId).update({ [spec.field]: target })
}

async function moveFileToShared(household: FirebaseFirestore.DocumentReference, bucket: FileBucket, event: AuditEvent): Promise<void> {
  const spec = FILE_FIELD[event.collection]
  const path = spec && (event.after?.[spec.field] as string | null | undefined)
  if (!spec || !path || !path.startsWith(`households/${event.householdId}/private/`)) return
  const target = sharedFilePath(event.householdId, spec.folder, baseName(path))
  await bucket.file(path).move(target)
  await household.collection(event.collection).doc(event.docId).update({ [spec.field]: target })
}
