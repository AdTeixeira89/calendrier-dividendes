import type { Timestamp } from 'firebase/firestore'
import type { BaseEntity, Cents, Scope } from './common'

export type PaymentMethod = 'card' | 'transfer' | 'cash' | 'check' | 'direct_debit' | 'other'
export type ExpenseKind = 'one_off' | 'recurring' | 'exceptional'
/** Frais d'entreprise payés depuis un espace personnel : abonnement professionnel ou autres frais. */
export type BusinessKind = 'subscription' | 'other'

/** households/{householdId}/expenses/{id} */
export interface Expense extends BaseEntity {
  amountCents: Cents
  date: Timestamp
  categoryId: string
  merchant: string | null
  paymentMethod: PaymentMethod
  /** uid du membre concerné, ou null si non attribuée à une personne précise. */
  memberId: string | null
  scope: Scope
  kind: ExpenseKind
  note: string | null
  /** Chemin Storage du ticket/justificatif scanné, ou null si saisie manuelle. */
  receiptPath: string | null
  /** Abonnement / charge fixe qui a généré cette dépense automatiquement. */
  recurrenceId?: string | null
  /** Origine de la saisie quand elle n'est pas manuelle (relevé bancaire importé). */
  source?: 'import'
  /** Frais d'entreprise (espace personnel seulement) : suivi à part, hors des dépenses personnelles. */
  business?: BusinessKind | null
  /** Importée sans catégorie reconnue ni choisie (rangée par défaut) : ne sert pas à apprendre les catégories. */
  categoryPending?: boolean
  /** Fichier de relevé d'où vient l'opération (repère du compte source). */
  account?: string
  /** Reprise automatique d'une dépense récurrente du mois précédent. */
  autoCopy?: boolean
  /** Jour du mois prévu pour une dépense récurrente reprise (évite la dérive 31 → 28 → 28). */
  recurringDay?: number
  /**
   * Renseigné côté appareil seulement (jamais écrit) : dépense privée de l'utilisateur,
   * stockée dans son espace personnel et invisible pour les autres membres.
   */
  private?: boolean
}

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  card: 'Carte',
  transfer: 'Virement',
  cash: 'Espèces',
  check: 'Chèque',
  direct_debit: 'Prélèvement',
  other: 'Autre',
}

export const EXPENSE_KIND_LABELS: Record<ExpenseKind, string> = {
  one_off: 'Ponctuelle',
  recurring: 'Récurrente',
  exceptional: 'Exceptionnelle',
}

export const BUSINESS_LABELS: Record<BusinessKind, string> = { subscription: 'Abonnement pro', other: 'Autres frais pro' }
