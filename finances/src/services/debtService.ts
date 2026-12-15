import { onSnapshot, orderBy, query, where } from 'firebase/firestore'
import { householdCol } from '@/firebase/paths'
import { Timestamp } from 'firebase/firestore'
import type { Debt, EntityInput } from '@/types'
import { createItem, deleteItem, updateItem } from './repository'

interface Actor {
  uid: string
}

export type DebtInput = EntityInput<Debt>

export function createDebt(householdId: string, data: DebtInput, actor: Actor): Promise<string> {
  return createItem(householdId, 'debts', { ...data, outstandingHistory: [{ valueCents: data.outstandingCents, date: Timestamp.now() }] }, actor)
}

/** Met à jour une dette ; chaque changement du capital restant dû est daté dans l'historique (le passé du patrimoine n'est jamais réécrit). */
export function updateDebt(householdId: string, debt: Debt, changes: Partial<DebtInput>, actor: Actor): Promise<void> {
  if (changes.outstandingCents === undefined || changes.outstandingCents === debt.outstandingCents) return updateItem(householdId, 'debts', debt.id, changes, actor)
  const known = debt.outstandingHistory?.length ? debt.outstandingHistory : [{ valueCents: debt.outstandingCents, date: debt.updatedAt ?? debt.createdAt }]
  const outstandingHistory = [...known, { valueCents: changes.outstandingCents, date: Timestamp.now() }].slice(-1000)
  return updateItem(householdId, 'debts', debt.id, { ...changes, outstandingHistory }, actor)
}

export function deleteDebt(householdId: string, id: string, actor: Actor): Promise<void> {
  return deleteItem(householdId, 'debts', id, actor)
}

export function watchDebts(householdId: string, onChange: (debts: Debt[]) => void, onError: (error: Error) => void): () => void {
  return onSnapshot(
    query(householdCol(householdId, 'debts'), where('archived', '==', false), orderBy('createdAt', 'asc')),
    (snap) => onChange(snap.docs.map((d) => ({ id: d.id, ...d.data() }) as Debt)),
    onError,
  )
}
