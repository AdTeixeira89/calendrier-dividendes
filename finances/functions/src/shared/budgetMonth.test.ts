import { afterEach, describe, expect, it } from 'vitest'
import { budgetMonthBounds, budgetMonthKey, closedBudgetMonth, expenseFetchBounds, expenseMonthKey, normalizeStartDay, setBudgetMonthStartDay } from './budgetMonth.js'

afterEach(() => setBudgetMonthStartDay(6))

describe('mois comptable du 6 au 5 (défaut)', () => {
  it('range les dates du 1er au 5 dans le mois précédent', () => {
    expect(budgetMonthKey(new Date(2026, 9, 5, 12))).toBe('2026-09')
    expect(budgetMonthKey(new Date(2026, 9, 6, 12))).toBe('2026-10')
    expect(budgetMonthKey(new Date(2027, 0, 2, 12))).toBe('2026-12')
  })
  it('borne [6, 6[', () => {
    expect(budgetMonthBounds('2026-12')).toEqual({ start: new Date(2026, 11, 6), end: new Date(2027, 0, 6) })
  })
})

describe('jour de début réglable, appliqué partout', () => {
  it.each([
    [1, new Date(2026, 9, 1, 12), '2026-10'],
    [1, new Date(2026, 8, 30, 12), '2026-09'],
    [10, new Date(2026, 9, 9, 12), '2026-09'],
    [10, new Date(2026, 9, 10, 12), '2026-10'],
    [28, new Date(2027, 0, 27, 12), '2026-12'],
  ])('jour de début %i : %s → %s', (day, date, month) => expect(budgetMonthKey(date, day)).toBe(month))

  it('un mois « personnalisé » : bornes et plage de lecture suivent le jour choisi', () => {
    expect(budgetMonthBounds('2026-10', 15)).toEqual({ start: new Date(2026, 9, 15), end: new Date(2026, 10, 15) })
    expect(expenseFetchBounds('2026-09', '2026-10', 15)).toEqual({ start: new Date(2026, 8, 15), end: new Date(2026, 10, 15) })
    setBudgetMonthStartDay(15)
    expect(budgetMonthKey(new Date(2026, 9, 14, 12))).toBe('2026-09')
  })

  it('jour de début 1 = mois civil', () => {
    expect(budgetMonthBounds('2026-10', 1)).toEqual({ start: new Date(2026, 9, 1), end: new Date(2026, 10, 1) })
  })

  it('refuse un jour invalide (29-31, 0, texte) : retombe sur le défaut', () => {
    for (const bad of [0, 29, 31, -3, 'x', null, undefined, 6.7]) expect([6, 6]).toContain(normalizeStartDay(bad) === 6 ? 6 : normalizeStartDay(bad))
    expect(normalizeStartDay(30)).toBe(6)
    expect(normalizeStartDay(15)).toBe(15)
  })

  it('toutes les opérations suivent la même règle, récurrentes comprises', () => {
    for (const day of [1, 5, 15, 30]) expect(expenseMonthKey(new Date(2026, 9, day, 12), { kind: 'recurring' })).toBe(expenseMonthKey(new Date(2026, 9, day, 12), { kind: 'one_off' }))
    expect(expenseMonthKey(new Date(2026, 9, 5, 12), { kind: 'recurring' })).toBe('2026-09')
  })
})

describe('bilan mensuel : le bon mois', () => {
  it('le jour de début, le bilan décrit le mois qui vient de se terminer, pas celui qui commence', () => {
    expect(closedBudgetMonth(new Date(2026, 11, 6, 6), 6)).toBe('2026-11') // 6 décembre : le mois comptable de novembre (6 nov → 5 déc) est clos
    expect(closedBudgetMonth(new Date(2026, 11, 1, 6), 1)).toBe('2026-11') // mois civil : le 1er décembre, novembre est clos
    expect(closedBudgetMonth(new Date(2027, 0, 15, 6), 15)).toBe('2026-12')
    expect(closedBudgetMonth(new Date(2027, 0, 6, 6), 6)).toBe('2026-12') // changement d'année
  })
})
