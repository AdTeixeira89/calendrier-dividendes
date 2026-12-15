import { Timestamp } from 'firebase/firestore'
import { describe, expect, it } from 'vitest'
import type { Category, Expense } from '@/types'
import type { StatementRow } from './bankStatement'
import { buildHistoryIndex, suggestCategory } from './categorize'
import { categoryBreakdown } from './categoryBreakdown'
import { buildImportPreview } from './statementImport'
import { QUICK_CATEGORIES, UNCLASSIFIED_ID, exactKey, findQuickCategory, isUnclassified, pendingMatches, pruneDeadRules, quickTargetId, rememberRule, unclassifiedShare } from './unclassified'

const stamp = Timestamp.now()
const cat = (id: string, name: string, archived = false): Category => ({ id, name, kind: 'expense', parentId: null, icon: 'x', color: 'coral', order: 0, archived, householdId: 'h', createdBy: 'u', createdAt: stamp, updatedBy: 'u', updatedAt: stamp })
const categories = [cat('autres', 'Autres'), cat('impots', 'Impôts'), cat('courses', 'Courses'), cat('assurance', 'Assurances')]
const row = (day: number, label: string, amountCents: number): StatementRow => ({ date: new Date(2026, 9, day, 12), label, amountCents })
const empty = { categories, expenses: [], incomes: [] }
const pendingExpense = (id: string, note: string, amountCents = 1000): Pick<Expense, 'id' | 'merchant' | 'note' | 'amountCents' | 'date' | 'categoryId' | 'categoryPending'> => ({
  id, merchant: note, note, amountCents, date: Timestamp.fromDate(new Date(2026, 9, 5, 12)), categoryId: UNCLASSIFIED_ID, categoryPending: true,
})

describe('file « À classer »', () => {
  it('un inconnu n’est rangé dans aucune vraie catégorie : il reste « à classer »', () => {
    const [unknown] = buildImportPreview([row(3, 'CARTE X1 GARAGE MARTIN', -8000)], empty)
    expect(unknown).toMatchObject({ categoryId: null, suggestion: 'none', categoryConfirmed: false })
    expect(isUnclassified({ categoryId: UNCLASSIFIED_ID, categoryPending: undefined })).toBe(true)
    // anciens imports rangés en « Autres » avec le marqueur : eux aussi sont à classer
    expect(isUnclassified({ categoryId: 'autres', categoryPending: true })).toBe(true)
    expect(isUnclassified({ categoryId: 'autres', categoryPending: false })).toBe(false)
  })

  it('« Autres » renommée ne change rien : l’identifiant réservé ne dépend d’aucune catégorie du foyer', () => {
    const renamed = categories.map((c) => (c.id === 'autres' ? { ...c, name: 'Logement' } : c))
    const [unknown] = buildImportPreview([row(3, 'CARTE X1 GARAGE MARTIN', -8000)], { ...empty, categories: renamed })
    expect(unknown!.categoryId).toBeNull() // l'import le range sous UNCLASSIFIED_ID, jamais sous la première catégorie
    expect(UNCLASSIFIED_ID).toBe('a-classer')
    expect(renamed.some((c) => c.id === UNCLASSIFIED_ID)).toBe(false)
  })

  it('inconnu classé par l’utilisateur, puis reconnu au relevé suivant', () => {
    const label = 'CARTE X1 03/10 GARAGE MARTIN REF 88421'
    expect(buildImportPreview([row(3, label, -8000)], empty)[0]!.categoryId).toBeNull()
    const memory = rememberRule({ rules: {}, exact: {} }, label, 'impots', 'merchant')
    const next = buildImportPreview([row(7, 'PAIEMENT CB GARAGE MARTIN 12/11', -9500)], { ...empty, rules: memory.rules, exact: memory.exact })[0]!
    expect(next).toMatchObject({ categoryId: 'impots', suggestion: 'memory' })
  })

  it('une suggestion non confirmée n’est jamais apprise', () => {
    // « Carrefour » est suggéré par une règle de commerçant courant : sans confirmation, rien n'entre en mémoire.
    const preview = buildImportPreview([row(3, 'CARTE X1 CARREFOUR MARKET', -4200)], { ...empty, categories: [...categories, cat('alimentation', 'Alimentation')] })[0]!
    expect(preview.suggestion).toBe('rule')
    expect(preview.categoryConfirmed).toBe(false) // seul un choix explicite le passe à true (aperçu ou file)
    expect(rememberRule({ rules: {}, exact: {} }, 'x', UNCLASSIFIED_ID, 'merchant')).toEqual({ rules: {}, exact: {} }) // « à classer » n'apprend rien
  })

  it('portée claire : le libellé exact passe avant le commerçant, sans généraliser', () => {
    let memory = rememberRule({ rules: {}, exact: {} }, 'PRLV SEPA AXA FRANCE IARD REF 998877', 'assurance', 'exact')
    memory = rememberRule(memory, 'PRLV SEPA AXA FRANCE IARD', 'courses', 'merchant')
    const none = buildHistoryIndex([])
    expect(suggestCategory('PRLV SEPA AXA FRANCE IARD REF 123456', none, categories, memory.rules, memory.exact).categoryId).toBe('assurance') // même libellé exact, référence ignorée
    expect(suggestCategory('PRLV SEPA AXA FRANCE IARD AUTO', none, categories, memory.rules, memory.exact).categoryId).toBeNull() // autre libellé : rien de deviné
    expect(exactKey('CARTE X1234 03/10 GARAGE MARTIN REF 88421')).toBe('CARTE GARAGE MARTIN')
  })

  it('règles mortes retirées : catégorie supprimée ou archivée', () => {
    const rules = { 'GARAGE MARTIN': 'impots', 'ANCIEN COMMERCE': 'supprimee', 'VIEUX': 'archivee' }
    const cats = [...categories, cat('archivee', 'Vieille', true)]
    expect(pruneDeadRules(rules, cats)).toEqual({ 'GARAGE MARTIN': 'impots' })
  })
})

describe('rétroactivité : aperçu avant d’appliquer', () => {
  const pending = [
    pendingExpense('a', 'GARAGE MARTIN'),
    pendingExpense('b', 'GARAGE MARTIN', 2000),
    pendingExpense('c', 'GARAGE MARTIN LYON'),
    pendingExpense('d', 'BOULANGERIE DUPONT'),
    { ...pendingExpense('e', 'GARAGE MARTIN'), categoryId: 'impots', categoryPending: false },
  ]

  it('même libellé exact : seules les opérations identiques en attente, hors celle qu’on classe et hors déjà classées', () => {
    expect(pendingMatches(pending, 'GARAGE MARTIN', 'exact', 'a').map((e) => e.id)).toEqual(['b'])
  })

  it('même commerçant : élargit aux libellés du même commerçant, jamais à un autre', () => {
    expect(pendingMatches(pending, 'GARAGE MARTIN', 'merchant', 'a').map((e) => e.id)).toEqual(['b'])
    expect(pendingMatches(pending, 'GARAGE MARTIN LYON', 'merchant').map((e) => e.id)).toEqual(['c'])
  })

  it('rien à proposer quand aucune autre opération n’attend', () => {
    expect(pendingMatches(pending, 'BOULANGERIE DUPONT', 'exact', 'd')).toEqual([])
  })
})

describe('la part non classée est signalée', () => {
  const expenses = [
    { categoryId: 'courses', categoryPending: false, amountCents: 6000 },
    { categoryId: UNCLASSIFIED_ID, categoryPending: true, amountCents: 3000 },
    { categoryId: 'autres', categoryPending: true, amountCents: 1000 },
  ]

  it('compte et part des opérations à classer', () => {
    expect(unclassifiedShare(expenses)).toEqual({ count: 2, cents: 4000, percent: 40 })
    expect(unclassifiedShare([])).toEqual({ count: 0, cents: 0, percent: null })
  })

  it('le diagramme par catégorie isole « À classer » au lieu de le mélanger à « Autres »', () => {
    const { slices } = categoryBreakdown(expenses, categories)
    expect(slices.map((s) => s.name)).toContain('À classer')
    expect(slices.find((s) => s.name === 'À classer')!.amountCents).toBe(4000)
    expect(slices.find((s) => s.name === 'Courses')!.amountCents).toBe(6000)
    expect(slices.some((s) => s.name === 'Autres')).toBe(false)
  })
})

describe('classement en un toucher', () => {
  it('chaque raccourci retrouve la catégorie existante par son nom, sinon utilise un identifiant fixe à créer', () => {
    const impots = QUICK_CATEGORIES.find((q) => q.key === 'impots')!
    const foncier = QUICK_CATEGORIES.find((q) => q.key === 'foncier')!
    expect(findQuickCategory(impots, categories)?.id).toBe('impots')
    expect(quickTargetId(impots, categories)).toBe('impots')
    expect(findQuickCategory(foncier, categories)).toBeNull()
    expect(quickTargetId(foncier, categories)).toBe('qc-foncier')
    expect(QUICK_CATEGORIES.map((q) => q.label)).toEqual(['Impôts', 'Foncier', 'Prêt immobilier', 'Assurance', 'Voiture', 'Courses', 'École', 'Habits enfants'])
  })
})
