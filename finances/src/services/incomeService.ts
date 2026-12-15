import { Timestamp, orderBy, where } from 'firebase/firestore'
import type { EntityInput, Income } from '@/types'
import type { MonthKey } from '@/utils/month'
import { budgetMonthTimestampRange } from '@/utils/budgetMonth'
import { createItem, createPrivateItem, deleteItem, deletePrivateItem, moveItem, updateItem, updatePrivateItem } from './repository'
import { watchSharedAndPrivate } from './privateSpace'
import { isImportedId, rememberDeletedImport } from './importTombstoneService'

interface Actor {
  uid: string
}

export type IncomeInput = EntityInput<Income>

/** Données d'un revenu telles qu'enregistrées : jamais l'indicateur `private`, qui n'existe que côté appareil. */
function stored<T extends { private?: boolean }>(data: T): Omit<T, 'private'> {
  const { private: _private, ...rest } = data
  void _private
  return rest
}

/** Revenu personnel (`isPrivate`) : dans l'espace privé de son auteur, invisible des autres membres. Sinon, partagé avec le foyer. */
export function createIncome(householdId: string, data: IncomeInput, actor: Actor, isPrivate = false): Promise<string> {
  return isPrivate ? createPrivateItem(householdId, 'privateIncomes', stored(data), actor) : createItem(householdId, 'incomes', stored(data), actor)
}

/** Modifie un revenu ; si sa confidentialité change (partagé ⇄ privé), il est déplacé avec son identifiant. */
export async function updateIncome(householdId: string, income: Income, changes: Partial<IncomeInput>, actor: Actor, nextPrivate = Boolean(income.private)): Promise<void> {
  const wasPrivate = Boolean(income.private)
  if (wasPrivate === nextPrivate) {
    return wasPrivate ? updatePrivateItem(householdId, 'privateIncomes', income.id, stored(changes), actor) : updateItem(householdId, 'incomes', income.id, stored(changes), actor)
  }
  const { id: _id, private: _p, householdId: _h, createdBy: _c, createdAt: _ca, updatedBy: _u, updatedAt: _ua, ...current } = income
  void [_id, _p, _h, _c, _ca, _u, _ua]
  return moveItem(householdId, 'incomes', income.id, { ...current, ...stored(changes) }, nextPrivate, actor)
}

export async function deleteIncome(householdId: string, income: Income, actor: Actor): Promise<void> {
  // Un revenu importé qu'on supprime ne doit pas ressusciter au réimport du même relevé.
  if (isImportedId(income.id)) await rememberDeletedImport(householdId, income.id, Boolean(income.private), actor)
  return income.private ? deletePrivateItem(householdId, 'privateIncomes', income.id, actor) : deleteItem(householdId, 'incomes', income.id, actor)
}

/** Revenus que l'utilisateur peut voir : ceux du foyer et les siens (privés) ; jamais ceux des autres membres. */
export function watchIncomesRange(
  householdId: string,
  start: Timestamp,
  end: Timestamp,
  onChange: (incomes: Income[]) => void,
  onError: (error: Error) => void,
): () => void {
  return watchSharedAndPrivate<Income>({
    householdId,
    shared: 'incomes',
    private: 'privateIncomes',
    sharedConstraints: [where('date', '>=', start), where('date', '<', end), orderBy('date', 'desc')],
    compare: (a, b) => b.date.toMillis() - a.date.toMillis(),
    onChange,
    onError,
  })
}

export function watchMonthlyIncomes(
  householdId: string,
  month: MonthKey,
  onChange: (incomes: Income[]) => void,
  onError: (error: Error) => void,
): () => void {
  // Revenus et versements suivent le même mois comptable que les dépenses.
  const { start, end } = budgetMonthTimestampRange(month)
  return watchIncomesRange(householdId, start, end, onChange, onError)
}
