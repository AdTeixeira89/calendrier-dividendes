/**
 * Définitions UNIQUES des indicateurs, partagées par tous les écrans de l'application et par les Cloud Functions :
 *  - revenu = revenu au sens propre : ni versement au budget commun (transfert), ni remboursement ;
 *  - un remboursement ANNULE la dépense d'origine (dans sa catégorie quand on la connaît), jamais un revenu ;
 *  - dépenses nettes = dépenses − remboursements ;
 *  - taux d'épargne = (revenus − dépenses nettes) / revenus, arrondi à 0,1 %.
 */

export const TRANSFER_TYPE = 'contribution'
export const REIMBURSEMENT_TYPE = 'reimbursement'

type Typed = { type?: string | null }
type Amount = { amountCents: number }

export const isTransfer = (income: Typed): boolean => income.type === TRANSFER_TYPE
export const isReimbursement = (income: Typed): boolean => income.type === REIMBURSEMENT_TYPE
/** Revenu au sens propre. */
export const isRevenue = (income: Typed): boolean => !isTransfer(income) && !isReimbursement(income)

const sum = (items: Amount[]) => items.reduce((t, i) => t + i.amountCents, 0)

export function revenueCents(incomes: (Typed & Amount)[]): number {
  return sum(incomes.filter(isRevenue))
}

export function reimbursementCents(incomes: (Typed & Amount)[]): number {
  return sum(incomes.filter(isReimbursement))
}

/** Dépenses nettes : les remboursements annulent des dépenses ; jamais négatives. */
export function netExpenseCents(expenses: Amount[], incomes: (Typed & Amount)[]): number {
  return Math.max(0, sum(expenses) - reimbursementCents(incomes))
}

/** Taux d'épargne en % (0,1 près), null si aucun revenu. Définition unique pour tous les écrans et alertes. */
export function savingsRate(revenue: number, netExpenses: number): number | null {
  if (revenue <= 0) return null
  return Math.round(((revenue - netExpenses) / revenue) * 1000) / 10
}

export interface CategorySpend {
  categoryId: string
  amountCents: number
}

export interface RefundInput extends Amount, Typed {
  /** Catégorie de la dépense remboursée, quand elle est connue. */
  refundCategoryId?: string | null
}

/**
 * Dépenses par catégorie, nettes des remboursements : un remboursement retire son montant de sa catégorie (sans la
 * rendre négative). Un remboursement sans catégorie connue ne peut pas être imputé : son montant est rendu à part
 * (`unallocatedCents`), jamais réparti au hasard.
 */
export function netSpendByCategory(expenses: CategorySpend[], refunds: RefundInput[]): { byCategory: Map<string, number>; unallocatedCents: number } {
  const byCategory = new Map<string, number>()
  for (const e of expenses) byCategory.set(e.categoryId, (byCategory.get(e.categoryId) ?? 0) + e.amountCents)
  let unallocatedCents = 0
  for (const r of refunds.filter(isReimbursement)) {
    const id = r.refundCategoryId
    if (id && byCategory.has(id)) {
      const reduced = Math.max(0, (byCategory.get(id) ?? 0) - r.amountCents)
      unallocatedCents += Math.max(0, r.amountCents - (byCategory.get(id) ?? 0))
      byCategory.set(id, reduced)
    } else unallocatedCents += r.amountCents
  }
  return { byCategory, unallocatedCents }
}

/**
 * Lignes de dépenses du mois nettes des remboursements, par catégorie, prêtes pour les alertes et le contexte IA.
 * Un remboursement sans catégorie connue est rendu en ligne négative « remboursements » (jamais réparti au hasard).
 */
export function netExpenseLines(expenses: CategorySpend[], incomes: RefundInput[]): CategorySpend[] {
  const { byCategory, unallocatedCents } = netSpendByCategory(expenses, incomes)
  const lines = [...byCategory.entries()].map(([categoryId, amountCents]) => ({ categoryId, amountCents }))
  if (unallocatedCents > 0) lines.push({ categoryId: 'remboursements', amountCents: -unallocatedCents })
  return lines
}
