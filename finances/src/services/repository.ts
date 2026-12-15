import { FirebaseError } from 'firebase/app'
import { doc, getDoc, getDocFromCache, serverTimestamp, writeBatch, type DocumentData, type DocumentReference, type WriteBatch } from 'firebase/firestore'
import { db } from '@/firebase/client'
import { PRIVATE_TWIN, householdCol, householdItemDoc, privateCol, privateItemDoc, type HouseholdCollection, type MovableCollection, type PrivateCollection } from '@/firebase/paths'

/**
 * Dépôt générique des données d'un foyer.
 *
 * Deux espaces :
 *  - le partagé (`households/{hid}/{collection}`) : ce que le foyer a explicitement mis en commun ;
 *  - le privé (`households/{hid}/members/{uid}/private…`) : tout ce qui est personnel, lisible par son
 *    propriétaire seul (règles Firestore).
 *
 * Le journal d'audit n'est PAS écrit ici : il l'est par le serveur (Cloud Function), à partir des
 * changements des collections partagées. Aucun client ne peut y écrire (règles Firestore) — ni fausse
 * entrée, ni effacement — et une donnée privée n'y laisse aucune trace.
 */
type SharedCollection = Exclude<HouseholdCollection, 'members' | 'auditLog'>

interface Actor {
  uid: string
}

const READ_TIMEOUT_MS = 4000

/**
 * Lecture « avant modification » qui ne doit jamais bloquer l'interface : le
 * cache local d'abord (les listes affichées y sont déjà), sinon le serveur,
 * mais au plus quelques secondes (réseau mobile instable).
 */
export async function readBefore(ref: DocumentReference): Promise<DocumentData | null> {
  try {
    const cached = await getDocFromCache(ref)
    if (cached.exists()) return cached.data()
  } catch {
    // Pas dans le cache : on tente le serveur.
  }
  const server = getDoc(ref).then((snap) => snap.data() ?? null)
  const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), READ_TIMEOUT_MS))
  return Promise.race([server, timeout]).catch(() => null)
}

export const SYNC_ERROR_EVENT = 'app:sync-error'

/**
 * Hors-ligne, commit() ne se résout qu'à la synchronisation : on n'attend pas
 * pour garder l'interface réactive (l'écriture est déjà dans le cache local).
 * Un refus serveur est signalé à l'interface via un événement global.
 */
function commitInBackground(batch: WriteBatch): void {
  batch.commit().catch(reportSyncError)
}

/**
 * Signale une erreur de lecture ou d'écriture Firestore à l'interface (bandeau
 * global) : un `onSnapshot` en échec (ex. index manquant, droits refusés) ne
 * doit jamais se traduire par une liste vide affichée en silence.
 */
export function reportSyncError(error: unknown): void {
  console.error(error)
  window.dispatchEvent(new CustomEvent(SYNC_ERROR_EVENT, { detail: error }))
}

function stamp(householdId: string, data: DocumentData, actor: Actor): DocumentData {
  return { ...data, householdId, createdBy: actor.uid, createdAt: serverTimestamp(), updatedBy: actor.uid, updatedAt: serverTimestamp() }
}

/** Refus des règles = le document vient d'être créé par un autre appareil. */
const isDenied = (error: unknown) => error instanceof FirebaseError && error.code === 'permission-denied'

// ---------------------------------------------------------------------------
// Espace partagé
// ---------------------------------------------------------------------------

export async function createItem(householdId: string, collectionName: SharedCollection, data: DocumentData, actor: Actor): Promise<string> {
  const ref = doc(householdCol(householdId, collectionName))
  const batch = writeBatch(db)
  batch.set(ref, stamp(householdId, data, actor))
  commitInBackground(batch)
  return ref.id
}

/**
 * Crée un document à identifiant imposé, une seule fois : ne fait rien (et
 * retourne false) s'il existe déjà. Sert aux créations que plusieurs appareils
 * peuvent tenter en même temps.
 */
export async function createItemOnce(householdId: string, collectionName: SharedCollection, id: string, data: DocumentData, actor: Actor): Promise<boolean> {
  const ref = householdItemDoc(householdId, collectionName, id)
  if ((await getDoc(ref)).exists()) return false
  const batch = writeBatch(db)
  batch.set(ref, stamp(householdId, data, actor))
  try {
    await batch.commit()
    return true
  } catch (error) {
    if (isDenied(error)) return false
    throw error
  }
}

/** Écritures par lot : une par document, sous la limite de 500 d'un batch Firestore. */
const CHUNK = 400

type Existing = (id: string) => DocumentReference

/**
 * Crée plusieurs documents à identifiant imposé, ignorant ceux qui existent
 * déjà (réimport d'un même relevé). Retourne le nombre de documents réellement créés.
 */
async function createManyOnce(
  refOf: Existing,
  items: { id: string; data: DocumentData }[],
  householdId: string,
  actor: Actor,
  createOne: (id: string, data: DocumentData) => Promise<boolean>,
): Promise<number> {
  let created = 0
  for (let start = 0; start < items.length; start += CHUNK) {
    const chunk = items.slice(start, start + CHUNK)
    const existing = await Promise.all(chunk.map((item) => getDoc(refOf(item.id))))
    const fresh = chunk.filter((_, i) => !existing[i]!.exists())
    if (fresh.length === 0) continue
    const batch = writeBatch(db)
    for (const item of fresh) batch.set(refOf(item.id), stamp(householdId, item.data, actor))
    try {
      await batch.commit()
      created += fresh.length
    } catch (error) {
      if (!isDenied(error)) throw error
      // Un autre appareil a créé l'un d'eux entre-temps : on reprend un par un.
      for (const item of fresh) if (await createOne(item.id, item.data)) created++
    }
  }
  return created
}

export function createItemsOnce(householdId: string, collectionName: SharedCollection, items: { id: string; data: DocumentData }[], actor: Actor): Promise<number> {
  return createManyOnce((id) => householdItemDoc(householdId, collectionName, id), items, householdId, actor, (id, data) => createItemOnce(householdId, collectionName, id, data, actor))
}

/**
 * Crée ou remplace les champs d'un document à identifiant imposé (réglages) :
 * création complète s'il n'existe pas, sinon mise à jour.
 */
export async function upsertItem(householdId: string, collectionName: SharedCollection, id: string, data: DocumentData, actor: Actor): Promise<void> {
  const ref = householdItemDoc(householdId, collectionName, id)
  const before = await readBefore(ref)
  const batch = writeBatch(db)
  if (before) batch.update(ref, { ...data, updatedBy: actor.uid, updatedAt: serverTimestamp() })
  else batch.set(ref, stamp(householdId, data, actor))
  commitInBackground(batch)
}

export async function updateItem(householdId: string, collectionName: SharedCollection, id: string, changes: DocumentData, actor: Actor): Promise<void> {
  const batch = writeBatch(db)
  batch.update(householdItemDoc(householdId, collectionName, id), { ...changes, updatedBy: actor.uid, updatedAt: serverTimestamp() })
  commitInBackground(batch)
}

export async function deleteItem(householdId: string, collectionName: SharedCollection, id: string, _actor?: Actor): Promise<void> {
  void _actor
  const batch = writeBatch(db)
  batch.delete(householdItemDoc(householdId, collectionName, id))
  commitInBackground(batch)
}

// ---------------------------------------------------------------------------
// Espace privé du membre connecté (`actor`) : jamais celui d'un autre
// ---------------------------------------------------------------------------

export async function createPrivateItem(householdId: string, name: PrivateCollection, data: DocumentData, actor: Actor): Promise<string> {
  const ref = doc(privateCol(householdId, actor.uid, name))
  const batch = writeBatch(db)
  batch.set(ref, stamp(householdId, data, actor))
  commitInBackground(batch)
  return ref.id
}

/** Création idempotente (identifiant imposé) : false si le document existe déjà. */
export async function createPrivateItemOnce(householdId: string, name: PrivateCollection, id: string, data: DocumentData, actor: Actor): Promise<boolean> {
  const ref = privateItemDoc(householdId, actor.uid, name, id)
  if ((await getDoc(ref)).exists()) return false
  const batch = writeBatch(db)
  batch.set(ref, stamp(householdId, data, actor))
  try {
    await batch.commit()
    return true
  } catch (error) {
    if (isDenied(error)) return false
    throw error
  }
}

export function createPrivateItemsOnce(householdId: string, name: PrivateCollection, items: { id: string; data: DocumentData }[], actor: Actor): Promise<number> {
  return createManyOnce((id) => privateItemDoc(householdId, actor.uid, name, id), items, householdId, actor, (id, data) => createPrivateItemOnce(householdId, name, id, data, actor))
}

export async function updatePrivateItem(householdId: string, name: PrivateCollection, id: string, changes: DocumentData, actor: Actor): Promise<void> {
  const batch = writeBatch(db)
  batch.update(privateItemDoc(householdId, actor.uid, name, id), { ...changes, updatedBy: actor.uid, updatedAt: serverTimestamp() })
  commitInBackground(batch)
}

export async function deletePrivateItem(householdId: string, name: PrivateCollection, id: string, actor: Actor): Promise<void> {
  const batch = writeBatch(db)
  batch.delete(privateItemDoc(householdId, actor.uid, name, id))
  commitInBackground(batch)
}

/** Réglage privé à identifiant imposé : création complète ou mise à jour. */
export async function upsertPrivateItem(householdId: string, name: PrivateCollection, id: string, data: DocumentData, actor: Actor): Promise<void> {
  const ref = privateItemDoc(householdId, actor.uid, name, id)
  const before = await readBefore(ref)
  const batch = writeBatch(db)
  if (before) batch.update(ref, { ...data, updatedBy: actor.uid, updatedAt: serverTimestamp() })
  else batch.set(ref, stamp(householdId, data, actor))
  commitInBackground(batch)
}

/**
 * Passe une donnée du partagé au privé (ou l'inverse) en conservant son identifiant, dans un même batch :
 * jamais visible aux deux endroits, jamais perdue. Le journal du foyer (écrit par le serveur) ne garde,
 * pour une donnée privatisée, que la mention « privatisée » — sans montant, libellé, note ni ticket.
 */
export async function moveItem(householdId: string, name: MovableCollection, id: string, data: DocumentData, toPrivate: boolean, actor: Actor): Promise<void> {
  const sharedRef = householdItemDoc(householdId, name, id)
  const privateRef = privateItemDoc(householdId, actor.uid, PRIVATE_TWIN[name], id)
  const batch = writeBatch(db)
  if (toPrivate) {
    batch.delete(sharedRef)
    batch.set(privateRef, stamp(householdId, data, actor))
  } else {
    batch.delete(privateRef)
    batch.set(sharedRef, stamp(householdId, data, actor))
  }
  commitInBackground(batch)
}

// ---------------------------------------------------------------------------
// Dépenses privées : raccourcis historiques
// ---------------------------------------------------------------------------

export const createPrivateExpense = (householdId: string, data: DocumentData, actor: Actor) => createPrivateItem(householdId, 'privateExpenses', data, actor)
export const createPrivateExpenseOnce = (householdId: string, id: string, data: DocumentData, actor: Actor) => createPrivateItemOnce(householdId, 'privateExpenses', id, data, actor)
export const updatePrivateExpense = (householdId: string, id: string, changes: DocumentData, actor: Actor) => updatePrivateItem(householdId, 'privateExpenses', id, changes, actor)
export const deletePrivateExpense = (householdId: string, id: string, actor: Actor) => deletePrivateItem(householdId, 'privateExpenses', id, actor)
export const moveExpense = (householdId: string, id: string, data: DocumentData, toPrivate: boolean, actor: Actor) => moveItem(householdId, 'expenses', id, data, toPrivate, actor)
