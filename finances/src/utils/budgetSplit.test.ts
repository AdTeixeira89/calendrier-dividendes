import { computeEnvelope } from '@shared/envelope'
import { describe, expect, it } from 'vitest'
import type { Income } from '@/types/income'
import { householdSplit, planIsEmpty, type BudgetSplitSettings } from './budgetSplit'

const income = (memberId: string, amountCents: number, type = 'salary') => ({ memberId, amountCents, type }) as Income
const plans = {
  a: { commonCents: 150_000, savingsCents: 80_000, investCents: 50_000 },
  b: { commonCents: 130_000, savingsCents: 50_000, investCents: 30_000 },
}
const settings: BudgetSplitSettings = { plans }
const MONTH = '2026-11'
const pay = (memberId: string, amountCents: number) => ({ memberId, amountCents, month: MONTH })
const spend = (amountCents: number, memberId = 'a') => ({ memberId, amountCents, month: MONTH })

function split(contributions: ReturnType<typeof pay>[], expenses: ReturnType<typeof spend>[], incomes: Income[] = [], override: number | null = null) {
  const envelope = computeEnvelope({ month: MONTH, memberIds: ['a', 'b'], settings, contributions, expenses }).current
  return householdSplit(['a', 'b'], settings, MONTH, incomes, envelope, override)
}

describe('budget commun : le réel, pas le plan', () => {
  it('reproduit l’exemple du foyer quand les deux versements ont bien eu lieu (2 800 € versés, 2 300 € dépensés, 500 € restants)', () => {
    const result = split([pay('a', 150_000), pay('b', 130_000)], [spend(180_000), spend(50_000)], [income('a', 350_000), income('b', 250_000)])
    expect(result.incomeCents).toBe(600_000)
    expect(result.commonCents).toBe(280_000)
    expect(result.plannedCommonCents).toBe(280_000)
    expect(result.budgetCents).toBe(280_000)
    expect(result.savingsCents).toBe(130_000)
    expect(result.investCents).toBe(80_000)
    expect(result.commonSpentCents).toBe(230_000)
    expect(result.commonRemainingCents).toBe(50_000)
  })

  it('versement manquant : le budget ne vaut que ce qui a été versé', () => {
    const result = split([pay('a', 150_000)], [spend(100_000)])
    expect(result.plannedCommonCents).toBe(280_000)
    expect(result.commonCents).toBe(150_000)
    expect(result.budgetCents).toBe(150_000)
    expect(result.remainingToPayCents).toBe(130_000)
    expect(result.commonRemainingCents).toBe(50_000)
  })

  it('un versement n’est jamais un revenu, et le salaire ne sert pas au suivi du budget commun', () => {
    const result = split([pay('a', 150_000), pay('b', 130_000)], [], [income('a', 350_000), income('a', 150_000, 'contribution'), income('b', 130_000, 'contribution')])
    expect(result.incomeCents).toBe(350_000)
    expect(result.members[0]!.salaryCents).toBe(350_000)
  })

  it('suit le reste de chaque personne à partir de ce qu’elle a versé, jamais de son salaire', () => {
    const result = split([pay('a', 150_000), pay('b', 130_000)], [spend(230_000)], [income('a', 999_999), income('b', 1)])
    const [a, b] = result.members
    expect(a!.spentShareCents).toBe(123_214)
    expect(a!.leftCents).toBe(26_786)
    expect(b!.spentShareCents).toBe(106_786)
    expect(b!.leftCents).toBe(23_214)
    expect(a!.leftCents + b!.leftCents).toBe(result.commonRemainingCents)
  })

  it('un budget global inscrit remplace le disponible', () => {
    const result = split([pay('a', 150_000), pay('b', 130_000)], [spend(100_000)], [], 270_000)
    expect(result.budgetCents).toBe(270_000)
    expect(result.commonRemainingCents).toBe(170_000)
  })

  it('signale un dépassement par un reste négatif', () => {
    const result = split([pay('a', 100_000)], [spend(120_000)])
    expect(result.commonRemainingCents).toBe(-20_000)
  })

  it('reconnaît un plan vide', () => {
    expect(planIsEmpty(undefined)).toBe(true)
    expect(planIsEmpty({ commonCents: 0, savingsCents: 0, investCents: 0 })).toBe(true)
    expect(planIsEmpty({ commonCents: 1, savingsCents: 0, investCents: 0 })).toBe(false)
  })
})
