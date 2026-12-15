import type { Timestamp } from 'firebase/firestore'
import type { BaseEntity, Cents, Scope } from './common'

export type IncomeType = 'salary' | 'bonus' | 'overtime' | 'benefits' | 'rental' | 'secondary' | 'reimbursement' | 'contribution' | 'other'
export type IncomeFrequency = 'monthly' | 'yearly' | 'one_off'

/** households/{householdId}/incomes/{id} */
export interface Income extends BaseEntity {
  amountCents: Cents
  date: Timestamp
  type: IncomeType
  label: string | null
  memberId: string | null
  scope: Scope
  frequency: IncomeFrequency
  note: string | null
  /** Revenu fixe qui a généré cette ligne automatiquement. */
  recurrenceId?: string | null
  /** Remboursement : catégorie de la dépense qu'il annule (il réduit les dépenses de cette catégorie, il n'est jamais un revenu). */
  refundCategoryId?: string | null
  /** Renseigné côté appareil seulement (jamais écrit) : revenu personnel, stocké dans l'espace privé de son propriétaire. */
  private?: boolean
}

export const INCOME_TYPE_LABELS: Record<IncomeType, string> = {
  salary: 'Salaire',
  bonus: 'Prime',
  overtime: 'Heures supplémentaires',
  benefits: 'Allocations',
  rental: 'Revenus locatifs',
  secondary: 'Revenu secondaire',
  reimbursement: 'Remboursement',
  contribution: 'Versement au budget commun',
  other: 'Autre',
}

export const INCOME_FREQUENCY_LABELS: Record<IncomeFrequency, string> = {
  monthly: 'Mensuel',
  yearly: 'Annuel',
  one_off: 'Ponctuel',
}
