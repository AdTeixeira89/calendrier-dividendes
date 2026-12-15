import type { Category, Cents, Expense } from '@/types'
import { cleanBankLabel } from '@shared/cleanLabel'
import { fold, merchantKey, type CategoryRules } from './categorize'

/**
 * Identifiant RÉSERVÉ des opérations importées dont personne n'a encore choisi la catégorie : « À classer ».
 * Ce n'est pas une catégorie du foyer : renommer, archiver ou supprimer « Autres » n'y change rien, et un
 * inconnu ne part jamais dans une vraie catégorie sans confirmation.
 */
export const UNCLASSIFIED_ID = 'a-classer'
export const UNCLASSIFIED_LABEL = 'À classer'

/** Une dépense en attente de classement (import sans catégorie reconnue ni choisie, y compris les anciens imports rangés en « Autres »). */
export const isUnclassified = (expense: Pick<Expense, 'categoryId' | 'categoryPending'>): boolean => expense.categoryPending === true || expense.categoryId === UNCLASSIFIED_ID

/** Portée d'une règle : ce libellé exact, ou ce commerçant (mots utiles du libellé). */
export type RuleScope = 'exact' | 'merchant'

/** Clé « libellé exact » : libellé nettoyé (sans numéros ni références), sans accents ni ponctuation. */
export function exactKey(label: string): string {
  return fold(cleanBankLabel(label)).replace(/[^A-Z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim()
}

/** Mémoire de classement : confirmée par l'utilisateur seulement. `exact` passe avant `rules` (commerçant). */
export interface ClassificationMemory {
  rules: CategoryRules
  exact: CategoryRules
}

const MAX_RULES = 2000

/** Retient UNE règle confirmée par l'utilisateur, avec sa portée ; le dernier choix remplace le précédent. */
export function rememberRule(memory: ClassificationMemory, label: string, categoryId: string, scope: RuleScope): ClassificationMemory {
  const key = scope === 'exact' ? exactKey(label) : merchantKey(label)
  if (!key || !categoryId || categoryId === UNCLASSIFIED_ID) return memory
  const target = { ...(scope === 'exact' ? memory.exact : memory.rules) }
  delete target[key]
  target[key] = categoryId
  const keys = Object.keys(target)
  for (const old of keys.slice(0, Math.max(0, keys.length - MAX_RULES))) delete target[old]
  return scope === 'exact' ? { rules: memory.rules, exact: target } : { rules: target, exact: memory.exact }
}

/** Retire les règles dont la catégorie n'existe plus ou est archivée (elles ne serviraient plus à rien). */
export function pruneDeadRules(rules: CategoryRules, categories: Category[]): CategoryRules {
  const alive = new Set(categories.filter((c) => !c.archived).map((c) => c.id))
  return Object.fromEntries(Object.entries(rules).filter(([, categoryId]) => alive.has(categoryId)))
}

type Pending = Pick<Expense, 'id' | 'merchant' | 'note' | 'amountCents' | 'date' | 'categoryId' | 'categoryPending'>
const labelOf = (e: Pick<Expense, 'merchant' | 'note'>) => e.note || e.merchant || ''

/**
 * Autres opérations en attente que la règle qu'on vient de confirmer concernerait : même libellé exact, ou même
 * commerçant. Sert à PROPOSER la rétroactivité (aperçu avant confirmation) : rien n'est appliqué sans accord.
 */
export function pendingMatches<T extends Pending>(pending: T[], label: string, scope: RuleScope, exceptId?: string): T[] {
  const wanted = scope === 'exact' ? exactKey(label) : merchantKey(label)
  if (!wanted) return []
  return pending.filter((e) => e.id !== exceptId && isUnclassified(e) && (scope === 'exact' ? exactKey(labelOf(e)) : merchantKey(labelOf(e))) === wanted)
}

export interface UnclassifiedShare {
  count: number
  cents: Cents
  /** Part du total des dépenses, en % (arrondie à 0,1), null si aucune dépense. */
  percent: number | null
}

/** Combien reste à classer, sur ces dépenses : à afficher près de chaque total tant que la file n'est pas vide. */
export function unclassifiedShare(expenses: Pick<Expense, 'categoryId' | 'categoryPending' | 'amountCents'>[]): UnclassifiedShare {
  const pending = expenses.filter(isUnclassified)
  const cents = pending.reduce((t, e) => t + e.amountCents, 0)
  const total = expenses.reduce((t, e) => t + e.amountCents, 0)
  return { count: pending.length, cents, percent: total > 0 ? Math.round((cents / total) * 1000) / 10 : null }
}

/** Catégories rapides de la file « À classer » : un toucher. Existantes retrouvées par nom, sinon créées avec un identifiant fixe. */
export interface QuickCategory {
  key: string
  label: string
  /** Noms de catégories existantes reconnus comme équivalents (comparés sans accents ni casse). */
  names: string[]
  icon: string
  color: string
}

export const QUICK_CATEGORIES: QuickCategory[] = [
  { key: 'impots', label: 'Impôts', names: ['Impôts', 'Impots'], icon: 'landmark', color: 'danger' },
  { key: 'foncier', label: 'Foncier', names: ['Foncier', 'Taxe foncière'], icon: 'home', color: 'saving' },
  { key: 'pret', label: 'Prêt immobilier', names: ['Prêt immobilier', 'Prêts immobiliers'], icon: 'landmark', color: 'debt' },
  { key: 'assurance', label: 'Assurance', names: ['Assurance', 'Assurances'], icon: 'heart', color: 'accent' },
  { key: 'voiture', label: 'Voiture', names: ['Voiture', 'Automobile'], icon: 'car', color: 'debt' },
  { key: 'courses', label: 'Courses', names: ['Courses'], icon: 'shopping-cart', color: 'expense' },
  { key: 'ecole', label: 'École', names: ['École', 'Ecole'], icon: 'graduation-cap', color: 'income' },
  { key: 'habits', label: 'Habits enfants', names: ['Habits enfants', 'Habits des enfants'], icon: 'shirt', color: 'income' },
]

export const quickCategoryId = (key: string) => `qc-${key}`

/** Catégorie existante qui correspond à un raccourci, sinon null. */
export function findQuickCategory(quick: QuickCategory, categories: Category[]): Category | null {
  const wanted = quick.names.map(fold)
  return categories.find((c) => c.kind === 'expense' && !c.archived && (c.id === quickCategoryId(quick.key) || wanted.includes(fold(c.name)))) ?? null
}

/** Identifiant à utiliser pour un raccourci : la catégorie existante, sinon l'identifiant fixe qu'on créera. */
export function quickTargetId(quick: QuickCategory, categories: Category[]): string {
  return findQuickCategory(quick, categories)?.id ?? quickCategoryId(quick.key)
}
