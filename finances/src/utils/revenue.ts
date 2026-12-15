import { isTransferType } from '@shared/envelope'
import { isReimbursement, isRevenue } from '@shared/indicators'

/**
 * Un versement au budget commun est un TRANSFERT vers l'enveloppe, jamais un revenu : on l'exclut des revenus,
 * du taux d'épargne, des tendances et du contexte IA. Une seule définition, partagée avec les Cloud Functions.
 */
export const isTransferIncome = (income: { type: string }): boolean => isTransferType(income.type)

/** Revenus au sens propre : ni versements au budget commun (transferts), ni remboursements (ils annulent une dépense). */
export function revenueOnly<T extends { type: string }>(incomes: T[]): T[] {
  return incomes.filter(isRevenue)
}

/** Remboursements d'un espace : ils annulent des dépenses du MÊME espace (commun ou personnel), jamais d'un autre. */
export function reimbursementsOfSpace<T extends { type: string; scope: string }>(incomes: T[], space: 'shared' | 'personal'): T[] {
  return incomes.filter((i) => isReimbursement(i) && (space === 'shared' ? i.scope === 'shared' : i.scope !== 'shared'))
}

/** Les remboursements seuls. */
export function reimbursementsOnly<T extends { type: string }>(incomes: T[]): T[] {
  return incomes.filter(isReimbursement)
}

/** Les versements au budget commun seuls. */
export function contributionsOnly<T extends { type: string }>(incomes: T[]): T[] {
  return incomes.filter(isTransferIncome)
}
