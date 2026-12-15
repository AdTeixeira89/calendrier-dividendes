import { netSpendByCategory } from '@shared/indicators'
import { shiftMonthKey } from '@shared/envelope'
import type { Category } from '@/types'
import { fold } from './categorize'
import { UNCLASSIFIED_ID, QUICK_CATEGORIES, findQuickCategory, type QuickCategory } from './unclassified'

/**
 * Calculs des graphiques de suivi. Tout est déterministe et en centimes entiers : aucune valeur estimée.
 * Les dépenses sont toujours NETTES des remboursements (un remboursement annule la dépense d'origine, dans sa catégorie).
 */

export type MonthKey = string

export interface SpendRow {
  month: MonthKey
  categoryId: string
  amountCents: number
  /** Dépense récurrente (mensualité, abonnement…) : toujours une charge fixe. */
  recurring?: boolean
}

export interface RefundRow {
  month: MonthKey
  amountCents: number
  /** Catégorie de la dépense remboursée ; absente = non imputable à une catégorie. */
  categoryId?: string | null
}

// ---------------------------------------------------------------------------
// 1. Dépenses mois par mois contre la ligne du budget commun
// ---------------------------------------------------------------------------

export interface MonthTotal {
  month: MonthKey
  spentCents: number
  /** Ligne de référence du mois (budget commun : global inscrit, sinon somme des versements prévus). null = pas de budget. */
  budgetCents: number | null
  /** Dépassement en centimes (0 si sous la ligne ou sans budget). */
  overCents: number
}

export function lastMonthKeys(end: MonthKey, count: number): MonthKey[] {
  return Array.from({ length: count }, (_, i) => shiftMonthKey(end, -(count - 1 - i)))
}

/** Dépenses nettes par mois (jamais négatives) pour les mois demandés, avec la ligne de budget de chaque mois. */
export function monthlyTotals(months: MonthKey[], spend: SpendRow[], refunds: RefundRow[], budgetFor: (month: MonthKey) => number | null): MonthTotal[] {
  return months.map((month) => {
    const spent = spend.filter((s) => s.month === month).reduce((t, s) => t + s.amountCents, 0)
    const refunded = refunds.filter((r) => r.month === month).reduce((t, r) => t + r.amountCents, 0)
    const spentCents = Math.max(0, spent - refunded)
    const budgetCents = budgetFor(month)
    return { month, spentCents, budgetCents, overCents: budgetCents !== null && budgetCents > 0 ? Math.max(0, spentCents - budgetCents) : 0 }
  })
}

// ---------------------------------------------------------------------------
// 2. Catégories : barres et variation sur 3 mois
// ---------------------------------------------------------------------------

export interface CategoryVariation {
  categoryId: string
  /** Dépense nette du mois affiché. */
  currentCents: number
  /** Moyenne mensuelle des mois précédents comparés (jusqu'à 3). null si aucun mois antérieur n'a de données. */
  averageBeforeCents: number | null
  /** Nombre de mois précédents réellement comparés (0 à 3). */
  monthsCompared: number
  /** Écart en centimes à cette moyenne (positif = hausse) ; null si pas de comparaison possible. */
  deltaCents: number | null
  /** Écart en % de la moyenne (0,1 près) ; null si la moyenne est nulle ou absente. */
  deltaPercent: number | null
}

/** Dépenses nettes par catégorie racine pour un mois. `rootOf` rattache une sous-catégorie à son parent. */
export function netByCategory(month: MonthKey, spend: SpendRow[], refunds: RefundRow[], rootOf: (id: string) => string = (id) => id): Map<string, number> {
  const { byCategory } = netSpendByCategory(
    spend.filter((s) => s.month === month).map((s) => ({ categoryId: rootOf(s.categoryId), amountCents: s.amountCents })),
    refunds.filter((r) => r.month === month).map((r) => ({ type: 'reimbursement', amountCents: r.amountCents, refundCategoryId: r.categoryId ? rootOf(r.categoryId) : null })),
  )
  return byCategory
}

/**
 * Variation de chaque catégorie du mois contre la moyenne des (jusqu'à) 3 mois précédents. Les mois d'avant le premier
 * mois qui contient la moindre dépense ne comptent pas (l'app n'existait pas encore : pas de faux « baisse »).
 */
export function categoryVariations(month: MonthKey, spend: SpendRow[], refunds: RefundRow[], rootOf: (id: string) => string = (id) => id, lookback = 3): CategoryVariation[] {
  const firstMonth = spend.map((s) => s.month).sort()[0]
  const before = Array.from({ length: lookback }, (_, i) => shiftMonthKey(month, -(i + 1))).filter((m) => firstMonth !== undefined && m >= firstMonth)
  const current = netByCategory(month, spend, refunds, rootOf)
  const previous = before.map((m) => netByCategory(m, spend, refunds, rootOf))
  const ids = new Set<string>([...current.keys(), ...previous.flatMap((p) => [...p.keys()])])
  return [...ids]
    .map((categoryId) => {
      const currentCents = current.get(categoryId) ?? 0
      if (before.length === 0) return { categoryId, currentCents, averageBeforeCents: null, monthsCompared: 0, deltaCents: null, deltaPercent: null }
      const total = previous.reduce((t, p) => t + (p.get(categoryId) ?? 0), 0)
      const averageBeforeCents = Math.round(total / before.length)
      const deltaCents = currentCents - averageBeforeCents
      return { categoryId, currentCents, averageBeforeCents, monthsCompared: before.length, deltaCents, deltaPercent: averageBeforeCents > 0 ? Math.round((deltaCents / averageBeforeCents) * 1000) / 10 : null }
    })
    .filter((v) => v.currentCents > 0 || (v.averageBeforeCents ?? 0) > 0)
    .sort((a, b) => b.currentCents - a.currentCents)
}

/** Postes en hausse, classés par augmentation en euros (jamais en %, qui exagère les petits postes). */
export function risingItems(variations: CategoryVariation[], limit = 5): CategoryVariation[] {
  return variations
    .filter((v) => v.categoryId !== UNCLASSIFIED_ID && v.deltaCents !== null && v.deltaCents > 0)
    .sort((a, b) => (b.deltaCents ?? 0) - (a.deltaCents ?? 0))
    .slice(0, limit)
}

// ---------------------------------------------------------------------------
// 3. Charges fixes et variables
// ---------------------------------------------------------------------------

/**
 * Règle (affichée telle quelle à l'utilisateur) : une dépense est FIXE si elle est marquée récurrente, ou si sa catégorie
 * est une charge qui revient d'un mois sur l'autre (logement, foncier, prêts, assurances, impôts, énergie, communication,
 * abonnements, école). Tout le reste est VARIABLE. Les opérations « à classer » ne sont ni l'un ni l'autre.
 */
export const FIXED_CATEGORY_NAMES = ['Logement', 'Foncier', 'Taxe foncière', 'Prêt immobilier', 'Prêts immobiliers', 'Prêts', 'Assurance', 'Assurances', 'Impôts', 'Énergie', 'Communication', 'Abonnements', 'Abonnements pro', 'École']
const FIXED_FOLDED = new Set(FIXED_CATEGORY_NAMES.map(fold))

export interface FixedVariable {
  fixedCents: number
  variableCents: number
  unclassifiedCents: number
}

export function splitFixedVariable(month: MonthKey, spend: SpendRow[], refunds: RefundRow[], categories: Category[]): FixedVariable {
  const byId = new Map(categories.map((c) => [c.id, c]))
  const isFixedCategory = (id: string): boolean => {
    const c = byId.get(id)
    if (!c) return false
    const parent = c.parentId ? byId.get(c.parentId) : undefined
    return FIXED_FOLDED.has(fold(c.name)) || (parent !== undefined && FIXED_FOLDED.has(fold(parent.name)))
  }
  let fixedCents = 0
  let variableCents = 0
  let unclassifiedCents = 0
  for (const s of spend.filter((r) => r.month === month)) {
    if (s.categoryId === UNCLASSIFIED_ID) unclassifiedCents += s.amountCents
    else if (s.recurring || isFixedCategory(s.categoryId)) fixedCents += s.amountCents
    else variableCents += s.amountCents
  }
  // Un remboursement vient en déduction de la catégorie de la dépense remboursée, sinon du variable (jamais du fixe).
  for (const r of refunds.filter((x) => x.month === month)) {
    const fixedTarget = r.categoryId ? isFixedCategory(r.categoryId) : false
    const unclassifiedTarget = r.categoryId === UNCLASSIFIED_ID
    if (fixedTarget) fixedCents = Math.max(0, fixedCents - r.amountCents)
    else if (unclassifiedTarget) unclassifiedCents = Math.max(0, unclassifiedCents - r.amountCents)
    else variableCents = Math.max(0, variableCents - r.amountCents)
  }
  return { fixedCents, variableCents, unclassifiedCents }
}

// ---------------------------------------------------------------------------
// 4. Postes suivis séparément
// ---------------------------------------------------------------------------

/** Postes que l'utilisateur veut voir séparés, jamais fondus dans « Logement » ou « Transport ». */
export const TRACKED_KEYS = ['foncier', 'pret', 'assurance', 'voiture', 'courses', 'ecole'] as const

export interface TrackedPost {
  key: string
  label: string
  /** Catégorie du foyer qui correspond ; null si le foyer n'en a pas encore. */
  categoryId: string | null
  currentCents: number
  averageBeforeCents: number | null
  deltaCents: number | null
  deltaPercent: number | null
}

/** Chaque poste suivi avec son montant du mois ; une sous-catégorie compte pour le poste dont elle dépend. */
export function trackedPosts(month: MonthKey, spend: SpendRow[], refunds: RefundRow[], categories: Category[]): TrackedPost[] {
  const quicks: QuickCategory[] = TRACKED_KEYS.map((k) => QUICK_CATEGORIES.find((q) => q.key === k)!)
  const byId = new Map(categories.map((c) => [c.id, c]))
  const found = quicks.map((q) => ({ q, category: findQuickCategory(q, categories) }))
  const trackedIds = new Set(found.flatMap((f) => (f.category ? [f.category.id] : [])))
  // On rattache à un poste suivi (même sous-catégorie) ; sinon la catégorie reste elle-même.
  const rootOf = (id: string): string => {
    if (trackedIds.has(id)) return id
    const parent = byId.get(id)?.parentId
    return parent && trackedIds.has(parent) ? parent : id
  }
  const variations = new Map(categoryVariations(month, spend, refunds, rootOf).map((v) => [v.categoryId, v]))
  return found.map(({ q, category }) => {
    const v = category ? variations.get(category.id) : undefined
    return { key: q.key, label: q.label, categoryId: category?.id ?? null, currentCents: v?.currentCents ?? 0, averageBeforeCents: v?.averageBeforeCents ?? null, deltaCents: v?.deltaCents ?? null, deltaPercent: v?.deltaPercent ?? null }
  })
}
