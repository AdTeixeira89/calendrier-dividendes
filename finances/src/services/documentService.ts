import { orderBy } from 'firebase/firestore'
import type { AppDocument, EntityInput } from '@/types'
import { createItem, createPrivateItem, deleteItem, deletePrivateItem, moveItem } from './repository'
import { watchSharedAndPrivate } from './privateSpace'
import { deleteHouseholdFile } from './storageService'

interface Actor {
  uid: string
}

export type DocumentInput = EntityInput<AppDocument>

/** Document privé (par défaut) : dans l'espace de son propriétaire, fichier compris. `isPrivate = false` : partagé avec le foyer. */
export function createDocument(householdId: string, data: DocumentInput, actor: Actor, isPrivate = true): Promise<string> {
  return isPrivate ? createPrivateItem(householdId, 'privateDocuments', data, actor) : createItem(householdId, 'documents', data, actor)
}

/** Partage un document privé avec le foyer, ou le rend privé ; le serveur déplace le fichier avec lui. */
export function moveDocument(householdId: string, doc: AppDocument, toPrivate: boolean, actor: Actor): Promise<void> {
  const { id, private: _p, householdId: _h, createdBy: _c, createdAt: _ca, updatedBy: _u, updatedAt: _ua, ...current } = doc
  void [_p, _h, _c, _ca, _u, _ua]
  return moveItem(householdId, 'documents', id, current, toPrivate, actor)
}

export async function deleteDocument(householdId: string, doc: AppDocument, actor: Actor): Promise<void> {
  await deleteHouseholdFile(doc.storagePath).catch(() => undefined)
  if (doc.private) await deletePrivateItem(householdId, 'privateDocuments', doc.id, actor)
  else await deleteItem(householdId, 'documents', doc.id, actor)
}

/** Documents visibles : ceux du foyer et les siens (privés) ; jamais ceux des autres membres. */
export function watchDocuments(householdId: string, onChange: (documents: AppDocument[]) => void, onError: (error: Error) => void): () => void {
  return watchSharedAndPrivate<AppDocument>({
    householdId,
    shared: 'documents',
    private: 'privateDocuments',
    sharedConstraints: [orderBy('createdAt', 'desc')],
    // `createdAt` est vide tant que le serveur n'a pas confirmé l'écriture : le document tout juste ajouté passe en premier.
    compare: (a, b) => (b.createdAt?.toMillis() ?? Infinity) - (a.createdAt?.toMillis() ?? Infinity),
    onChange,
    onError,
  })
}
