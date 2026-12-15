import { orderBy, where } from 'firebase/firestore'
import type { EntityInput, SavingsGoal } from '@/types'
import { createItem, createPrivateItem, deleteItem, deletePrivateItem, moveItem, updateItem, updatePrivateItem } from './repository'
import { watchSharedAndPrivate } from './privateSpace'

interface Actor {
  uid: string
}

export type SavingsGoalInput = EntityInput<SavingsGoal>

function stored<T extends { private?: boolean }>(data: T): Omit<T, 'private'> {
  const { private: _private, ...rest } = data
  void _private
  return rest
}

/** Épargne personnelle (`isPrivate`) : dans l'espace privé de son propriétaire ; sinon commune au foyer. */
export function createSavingsGoal(householdId: string, data: SavingsGoalInput, actor: Actor, isPrivate = false): Promise<string> {
  return isPrivate ? createPrivateItem(householdId, 'privateSavingsGoals', stored(data), actor) : createItem(householdId, 'savingsGoals', stored(data), actor)
}

export async function updateSavingsGoal(householdId: string, goal: SavingsGoal, changes: Partial<SavingsGoalInput>, actor: Actor, nextPrivate = Boolean(goal.private)): Promise<void> {
  const wasPrivate = Boolean(goal.private)
  if (wasPrivate === nextPrivate) {
    return wasPrivate ? updatePrivateItem(householdId, 'privateSavingsGoals', goal.id, stored(changes), actor) : updateItem(householdId, 'savingsGoals', goal.id, stored(changes), actor)
  }
  const { id: _id, private: _p, householdId: _h, createdBy: _c, createdAt: _ca, updatedBy: _u, updatedAt: _ua, ...current } = goal
  void [_id, _p, _h, _c, _ca, _u, _ua]
  return moveItem(householdId, 'savingsGoals', goal.id, { ...current, ...stored(changes) }, nextPrivate, actor)
}

export function deleteSavingsGoal(householdId: string, goal: SavingsGoal, actor: Actor): Promise<void> {
  return goal.private ? deletePrivateItem(householdId, 'privateSavingsGoals', goal.id, actor) : deleteItem(householdId, 'savingsGoals', goal.id, actor)
}

/** Objectifs d'épargne visibles : ceux du foyer et les siens (privés) ; jamais ceux des autres membres. */
export function watchSavingsGoals(householdId: string, onChange: (goals: SavingsGoal[]) => void, onError: (error: Error) => void): () => void {
  return watchSharedAndPrivate<SavingsGoal>({
    householdId,
    shared: 'savingsGoals',
    private: 'privateSavingsGoals',
    sharedConstraints: [where('archived', '==', false), orderBy('createdAt', 'asc')],
    // Pas d'index composite sur l'espace privé : on filtre et on trie sur l'appareil.
    privateConstraints: [],
    select: (g) => !g.archived,
    // `createdAt` est vide tant que le serveur n'a pas confirmé l'écriture : l'objectif tout juste créé passe en dernier.
    compare: (a, b) => (a.createdAt?.toMillis() ?? Infinity) - (b.createdAt?.toMillis() ?? Infinity),
    onChange,
    onError,
  })
}
