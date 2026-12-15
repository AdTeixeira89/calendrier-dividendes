import { describe, expect, it } from 'vitest'
import type { Category } from '@/types'
import { categoryVariations, lastMonthKeys, monthlyTotals, risingItems, splitFixedVariable, trackedPosts, type RefundRow, type SpendRow } from './analytics'

const cat = (id: string, name: string, parentId: string | null = null) => ({ id, name, kind: 'expense', parentId, icon: 'x', color: 'accent', order: 0, archived: false }) as Category
const spend = (month: string, categoryId: string, amountCents: number, recurring = false): SpendRow => ({ month, categoryId, amountCents, recurring })

describe('12 mois de dépenses contre la ligne du budget', () => {
  it('donne 12 mois, dépenses nettes des remboursements, avec dépassement', () => {
    const months = lastMonthKeys('2026-11', 12)
    expect(months).toHaveLength(12)
    expect(months[0]).toBe('2025-12')
    const rows = monthlyTotals(months, [spend('2026-11', 'a', 320000), spend('2026-10', 'a', 280000)], [{ month: '2026-11', amountCents: 30000 }], () => 300000)
    expect(rows[11]).toMatchObject({ month: '2026-11', spentCents: 290000, budgetCents: 300000, overCents: 0 })
    expect(rows[10]).toMatchObject({ spentCents: 280000, overCents: 0 })
    const over = monthlyTotals(['2026-11'], [spend('2026-11', 'a', 350000)], [], () => 300000)
    expect(over[0]!.overCents).toBe(50000)
  })
  it('sans budget, aucune ligne et aucun dépassement inventé', () => {
    const [row] = monthlyTotals(['2026-11'], [spend('2026-11', 'a', 350000)], [], () => null)
    expect(row).toMatchObject({ budgetCents: null, overCents: 0 })
  })
  it('un remboursement ne rend jamais un mois négatif', () => {
    const [row] = monthlyTotals(['2026-11'], [spend('2026-11', 'a', 1000)], [{ month: '2026-11', amountCents: 5000 }], () => null)
    expect(row!.spentCents).toBe(0)
  })
})

describe('variation par catégorie sur 3 mois', () => {
  const rows = [spend('2026-08', 'courses', 40000), spend('2026-09', 'courses', 50000), spend('2026-10', 'courses', 60000), spend('2026-11', 'courses', 75000), spend('2026-11', 'loisirs', 10000)]
  it('compare le mois à la moyenne des 3 précédents, en € et en %', () => {
    const v = categoryVariations('2026-11', rows, [])
    const courses = v.find((x) => x.categoryId === 'courses')!
    expect(courses).toMatchObject({ currentCents: 75000, averageBeforeCents: 50000, monthsCompared: 3, deltaCents: 25000, deltaPercent: 50 })
  })
  it('une catégorie nouvelle n’a pas de pourcentage (moyenne nulle) mais bien un écart en euros', () => {
    const loisirs = categoryVariations('2026-11', rows, []).find((x) => x.categoryId === 'loisirs')!
    expect(loisirs).toMatchObject({ deltaCents: 10000, deltaPercent: null })
  })
  it('les mois avant la première dépense ne comptent pas (pas de fausse baisse)', () => {
    const v = categoryVariations('2026-11', [spend('2026-10', 'a', 20000), spend('2026-11', 'a', 30000)], []).find((x) => x.categoryId === 'a')!
    expect(v.monthsCompared).toBe(1)
    expect(v.deltaCents).toBe(10000)
  })
  it('sans aucun mois antérieur : pas de comparaison', () => {
    const v = categoryVariations('2026-11', [spend('2026-11', 'a', 30000)], [])[0]!
    expect(v).toMatchObject({ monthsCompared: 0, deltaCents: null, deltaPercent: null })
  })
  it('un remboursement annule la dépense dans SA catégorie', () => {
    const refunds: RefundRow[] = [{ month: '2026-11', amountCents: 15000, categoryId: 'courses' }]
    const v = categoryVariations('2026-11', rows, refunds).find((x) => x.categoryId === 'courses')!
    expect(v.currentCents).toBe(60000)
  })
  it('classe les postes en hausse par euros, jamais par %', () => {
    const data = [spend('2026-10', 'petit', 1000), spend('2026-11', 'petit', 3000), spend('2026-10', 'gros', 100000), spend('2026-11', 'gros', 110000), spend('2026-10', 'baisse', 5000), spend('2026-11', 'baisse', 1000)]
    const rising = risingItems(categoryVariations('2026-11', data, []))
    expect(rising.map((r) => r.categoryId)).toEqual(['gros', 'petit'])
  })
})

describe('charges fixes et variables', () => {
  const categories = [cat('assur', 'Assurances'), cat('courses', 'Courses'), cat('loisirs', 'Loisirs'), cat('auto-assur', 'Assurance auto', 'assur')]
  it('récurrent ou catégorie de charge = fixe ; le reste = variable ; « à classer » à part', () => {
    const r = splitFixedVariable('2026-11', [spend('2026-11', 'assur', 10000), spend('2026-11', 'auto-assur', 5000), spend('2026-11', 'courses', 40000), spend('2026-11', 'loisirs', 8000, true), spend('2026-11', 'a-classer', 3000)], [], categories)
    expect(r).toEqual({ fixedCents: 23000, variableCents: 40000, unclassifiedCents: 3000 })
  })
  it('un remboursement de catégorie fixe vient du fixe, sinon du variable', () => {
    const r = splitFixedVariable('2026-11', [spend('2026-11', 'assur', 10000), spend('2026-11', 'courses', 40000)], [{ month: '2026-11', amountCents: 4000, categoryId: 'assur' }, { month: '2026-11', amountCents: 1000, categoryId: null }], categories)
    expect(r).toMatchObject({ fixedCents: 6000, variableCents: 39000 })
  })
})

describe('postes suivis séparément', () => {
  it('Foncier, Prêts immobiliers, Assurances, Voiture, Courses, École restent séparés, même sous « Logement »', () => {
    const categories = [cat('log', 'Logement'), cat('fon', 'Foncier', 'log'), cat('pret', 'Prêts immobiliers', 'log'), cat('ass', 'Assurances'), cat('v', 'Voiture'), cat('c', 'Courses')]
    const posts = trackedPosts('2026-11', [spend('2026-11', 'fon', 90000), spend('2026-11', 'pret', 120000), spend('2026-11', 'log', 50000), spend('2026-11', 'c', 40000)], [], categories)
    expect(posts.map((p) => p.key)).toEqual(['foncier', 'pret', 'assurance', 'voiture', 'courses', 'ecole'])
    expect(posts.find((p) => p.key === 'foncier')!.currentCents).toBe(90000)
    expect(posts.find((p) => p.key === 'pret')!.currentCents).toBe(120000)
    expect(posts.find((p) => p.key === 'ecole')!.categoryId).toBeNull()
  })
})
