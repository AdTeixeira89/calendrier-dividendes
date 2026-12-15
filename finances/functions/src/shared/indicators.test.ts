import { describe, expect, it } from 'vitest'
import { isRevenue, netExpenseCents, netSpendByCategory, reimbursementCents, revenueCents, savingsRate } from './indicators.js'

const inc = (type: string, amountCents: number, refundCategoryId?: string) => ({ type, amountCents, refundCategoryId })

describe('revenus : une seule définition', () => {
  it('ni versement au budget commun, ni remboursement', () => {
    expect(isRevenue({ type: 'salary' })).toBe(true)
    expect(isRevenue({ type: 'contribution' })).toBe(false)
    expect(isRevenue({ type: 'reimbursement' })).toBe(false)
    expect(revenueCents([inc('salary', 300000), inc('contribution', 150000), inc('reimbursement', 4000), inc('bonus', 20000)])).toBe(320000)
  })
})

describe('un remboursement annule la dépense d’origine, il n’est jamais un revenu', () => {
  it('dépenses nettes = dépenses − remboursements, jamais négatives', () => {
    const expenses = [{ amountCents: 10000 }, { amountCents: 5000 }]
    expect(netExpenseCents(expenses, [inc('salary', 200000), inc('reimbursement', 4000)])).toBe(11000)
    expect(netExpenseCents(expenses, [inc('reimbursement', 999999)])).toBe(0)
    expect(reimbursementCents([inc('reimbursement', 4000), inc('reimbursement', 1000)])).toBe(5000)
  })

  it('par catégorie : le remboursement retire son montant de SA catégorie, pas des autres', () => {
    const { byCategory, unallocatedCents } = netSpendByCategory(
      [{ categoryId: 'sante', amountCents: 6000 }, { categoryId: 'courses', amountCents: 9000 }],
      [inc('reimbursement', 4500, 'sante')],
    )
    expect(byCategory.get('sante')).toBe(1500)
    expect(byCategory.get('courses')).toBe(9000)
    expect(unallocatedCents).toBe(0)
  })

  it('remboursement sans catégorie connue, ou supérieur à la dépense : montant rendu à part, jamais réparti au hasard', () => {
    const r = netSpendByCategory([{ categoryId: 'sante', amountCents: 1000 }], [inc('reimbursement', 4000, 'sante'), inc('reimbursement', 500), inc('salary', 99999999, 'sante')])
    expect(r.byCategory.get('sante')).toBe(0)
    expect(r.unallocatedCents).toBe(3000 + 500)
  })
})

describe('taux d’épargne : même formule partout', () => {
  it('(revenus − dépenses nettes) / revenus, arrondi à 0,1 %', () => {
    expect(savingsRate(300000, 255000)).toBe(15)
    expect(savingsRate(300000, 300000)).toBe(0)
    expect(savingsRate(300000, 330000)).toBe(-10)
    expect(savingsRate(300000, 100000)).toBe(66.7)
    expect(savingsRate(0, 5000)).toBeNull()
  })

  it('un remboursement et un versement ne le gonflent pas', () => {
    const incomes = [inc('salary', 300000), inc('contribution', 150000), inc('reimbursement', 6000)]
    const expenses = [{ amountCents: 200000 }]
    expect(savingsRate(revenueCents(incomes), netExpenseCents(expenses, incomes))).toBe(Math.round(((300000 - 194000) / 300000) * 1000) / 10)
  })
})
