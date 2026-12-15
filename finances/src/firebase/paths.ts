import { collection, doc } from 'firebase/firestore'
import { db } from './client'

/** Sous-collections d'un foyer (doit rester aligné avec firestore.rules). */
export type HouseholdCollection =
  | 'members'
  | 'auditLog'
  | 'incomes'
  | 'recurringIncomes'
  | 'expenses'
  | 'categories'
  | 'budgets'
  | 'debts'
  | 'savingsGoals'
  | 'goals'
  | 'assets'
  | 'subscriptions'
  | 'documents'
  | 'receipts'
  | 'alerts'
  | 'reports'
  | 'settings'

export const userDoc = (uid: string) => doc(db, 'users', uid)
export const householdsCol = () => collection(db, 'households')
export const householdDoc = (householdId: string) => doc(db, 'households', householdId)
export const inviteDoc = (code: string) => doc(db, 'invites', code)

export const householdCol = (householdId: string, name: HouseholdCollection) =>
  collection(db, 'households', householdId, name)

/**
 * Espace privé d'un membre : tout ce qui est personnel (dépenses, revenus, épargne, documents, mémoire des imports)
 * est stocké sous son profil de foyer et n'est lisible que par lui (voir firestore.rules).
 */
export type PrivateCollection = 'privateExpenses' | 'privateIncomes' | 'privateSavingsGoals' | 'privateDocuments' | 'privateSettings' | 'privacyReports'

/** Collection partagée → sa collection privée jumelle (une donnée « privatisée » passe de l'une à l'autre, même identifiant). */
export const PRIVATE_TWIN = {
  expenses: 'privateExpenses',
  incomes: 'privateIncomes',
  savingsGoals: 'privateSavingsGoals',
  documents: 'privateDocuments',
} as const satisfies Partial<Record<HouseholdCollection, PrivateCollection>>
export type MovableCollection = keyof typeof PRIVATE_TWIN

export const privateCol = (householdId: string, uid: string, name: PrivateCollection) => collection(db, 'households', householdId, 'members', uid, name)
export const privateItemDoc = (householdId: string, uid: string, name: PrivateCollection, id: string) => doc(db, 'households', householdId, 'members', uid, name, id)
export const privateExpensesCol = (householdId: string, uid: string) => privateCol(householdId, uid, 'privateExpenses')
export const privateExpenseDoc = (householdId: string, uid: string, id: string) => privateItemDoc(householdId, uid, 'privateExpenses', id)

export const householdItemDoc = (householdId: string, name: HouseholdCollection, id: string) =>
  doc(db, 'households', householdId, name, id)
