import { isTransferType } from '@shared/envelope'

/**
 * Un versement au budget commun est un TRANSFERT vers l'enveloppe, jamais un revenu : on l'exclut des revenus,
 * du taux d'épargne, des tendances et du contexte IA. Une seule définition, partagée avec les Cloud Functions.
 */
export const isTransferIncome = (income: { type: string }): boolean => isTransferType(income.type)

/** Revenus au sens propre : hors versements au budget commun. */
export function revenueOnly<T extends { type: string }>(incomes: T[]): T[] {
  return incomes.filter((i) => !isTransferIncome(i))
}

/** Les versements au budget commun seuls. */
export function contributionsOnly<T extends { type: string }>(incomes: T[]): T[] {
  return incomes.filter(isTransferIncome)
}
