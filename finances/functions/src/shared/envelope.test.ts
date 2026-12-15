import { describe, expect, it } from 'vitest'
import { computeEnvelope, expectedFixedCharges, forecastRemainingCents, isTransferType, planAt, withPlanFrom, type PlanHistory } from './envelope.js'

const A = 'adao'
const B = 'angelique'
const plan1500: PlanHistory = { plans: { [A]: { commonCents: 150000 }, [B]: { commonCents: 150000 } } }
const pay = (memberId: string | null, month: string, amountCents = 150000) => ({ memberId, month, amountCents })
const spend = (month: string, amountCents: number, memberId: string | null = A) => ({ memberId, month, amountCents })

describe('enveloppe : réel contre plan', () => {
  it('deux versements complets : 3 000 € versés, rien à verser', () => {
    const { current } = computeEnvelope({ month: '2026-11', memberIds: [A, B], settings: plan1500, contributions: [pay(A, '2026-11'), pay(B, '2026-11')], expenses: [spend('2026-11', 120000)] })
    expect(current.paidCents).toBe(300000)
    expect(current.remainingToPayCents).toBe(0)
    expect(current.balanceCents).toBe(180000)
  })

  it('versement manquant : l’app n’affiche plus 3 000 €, elle montre 1 500 € versés et 1 500 € à verser', () => {
    const { current } = computeEnvelope({ month: '2026-11', memberIds: [A, B], settings: plan1500, contributions: [pay(A, '2026-11')], expenses: [] })
    expect(current.plannedCents).toBe(300000)
    expect(current.paidCents).toBe(150000)
    expect(current.availableCents).toBe(150000)
    expect(current.remainingToPayByMember).toEqual({ [A]: 0, [B]: 150000 })
  })

  it('versement partiel : le reste à verser de la personne est la différence', () => {
    const { current } = computeEnvelope({ month: '2026-11', memberIds: [A, B], settings: plan1500, contributions: [pay(A, '2026-11'), pay(B, '2026-11', 90000)], expenses: [] })
    expect(current.remainingToPayByMember[B]).toBe(60000)
    expect(current.paidByMember[B]).toBe(90000)
    expect(current.remainingToPayCents).toBe(60000)
  })

  it('versement en trop : signalé comme surplus, jamais comme reste à verser négatif', () => {
    const { current } = computeEnvelope({ month: '2026-11', memberIds: [A, B], settings: plan1500, contributions: [pay(A, '2026-11', 170000), pay(B, '2026-11')], expenses: [] })
    expect(current.surplusByMember[A]).toBe(20000)
    expect(current.remainingToPayByMember[A]).toBe(0)
  })

  it('le surplus ou le déficit d’un mois est reporté au suivant, à partir du premier versement', () => {
    const base = { memberIds: [A, B], settings: plan1500 }
    const contributions = [pay(A, '2026-09'), pay(B, '2026-09'), pay(A, '2026-10'), pay(B, '2026-10'), pay(A, '2026-11'), pay(B, '2026-11')]
    const expenses = [spend('2026-09', 250000), spend('2026-10', 340000), spend('2026-11', 100000)]
    const { months, current } = computeEnvelope({ ...base, month: '2026-11', contributions, expenses })
    expect(months.map((m) => m.balanceCents)).toEqual([50000, 10000, 210000]) // 3000-2500 ; +3000-3400 = 100 ; +3000-1000
    expect(months[1]!.carryInCents).toBe(50000)
    expect(current.carryInCents).toBe(10000)
    expect(current.availableCents).toBe(310000)
  })

  it('aucun faux déficit avant le premier versement enregistré', () => {
    const { months } = computeEnvelope({ month: '2026-11', memberIds: [A, B], settings: plan1500, contributions: [pay(A, '2026-11'), pay(B, '2026-11')], expenses: [spend('2026-08', 400000), spend('2026-11', 100000)] })
    expect(months).toHaveLength(1)
    expect(months[0]!.carryInCents).toBe(0)
  })

  it('dépassement : montre qui a avancé, selon ce que chacun a enregistré', () => {
    const { current } = computeEnvelope({
      month: '2026-11',
      memberIds: [A, B],
      settings: plan1500,
      contributions: [pay(A, '2026-11'), pay(B, '2026-11')],
      expenses: [spend('2026-11', 280000, A), spend('2026-11', 120000, B)],
    })
    expect(current.overrunCents).toBe(100000)
    expect(current.advancedByMember).toEqual({ [A]: 70000, [B]: 30000 })
  })

  it('un versement sans personne connue est compté à part, jamais attribué au hasard', () => {
    const { current } = computeEnvelope({ month: '2026-11', memberIds: [A, B], settings: plan1500, contributions: [pay(null, '2026-11'), pay('inconnu', '2026-11', 1000)], expenses: [] })
    expect(current.unattributedPaidCents).toBe(151000)
    expect(current.paidByMember).toEqual({ [A]: 0, [B]: 0 })
  })
})

describe('cohérence des chiffres de l’enveloppe', () => {
  it('un ancien membre (encore dans le plan) ne gonfle ni le plan ni le reste à verser', () => {
    const settings: PlanHistory = { plans: { [A]: { commonCents: 150000 }, [B]: { commonCents: 150000 }, parti: { commonCents: 150000 } } }
    const { current } = computeEnvelope({ month: '2026-11', memberIds: [A, B], settings, contributions: [pay(A, '2026-11'), pay(B, '2026-11')], expenses: [] })
    expect(current.plannedCents).toBe(300000)
    expect(current.remainingToPayCents).toBe(0)
    expect(Object.keys(current.plannedByMember)).toEqual([A, B])
  })

  it('un remboursement (dépense négative) réduit ce qui est dépensé, sans jamais passer sous zéro', () => {
    const { current } = computeEnvelope({ month: '2026-11', memberIds: [A, B], settings: plan1500, contributions: [pay(A, '2026-11'), pay(B, '2026-11')], expenses: [spend('2026-11', 50000), spend('2026-11', -20000, null)] })
    expect(current.spentCents).toBe(30000)
    const over = computeEnvelope({ month: '2026-11', memberIds: [A, B], settings: plan1500, contributions: [pay(A, '2026-11')], expenses: [spend('2026-11', -9000, null)] })
    expect(over.current.spentCents).toBe(0)
  })

  it('refuse un plan négatif ou fractionnaire', () => {
    expect(() => withPlanFrom(plan1500, '2026-12', { [A]: { commonCents: -100 } }, '2026-12')).toThrow(/invalide/)
    expect(() => withPlanFrom(plan1500, '2026-12', { [A]: { savingsCents: 10.5 } }, '2026-12')).toThrow(/invalide/)
    expect(() => withPlanFrom(plan1500, '2026-12', { [A]: { commonCents: 0, investCents: 5000 } }, '2026-12')).not.toThrow()
  })
})

describe('plan historisé par mois', () => {
  const closedHistory: PlanHistory = { plans: plan1500.plans }

  it('changer le plan futur ne réécrit jamais un mois clos', () => {
    const next = withPlanFrom(closedHistory, '2027-01', { [A]: { commonCents: 180000 }, [B]: { commonCents: 180000 } }, '2026-12')
    expect(planAt(next, '2026-11')[A]?.commonCents).toBe(150000)
    expect(planAt(next, '2026-12')[A]?.commonCents).toBe(150000)
    expect(planAt(next, '2027-01')[A]?.commonCents).toBe(180000)
    expect(planAt(next, '2027-05')[A]?.commonCents).toBe(180000)
    expect(next.plans[A]?.commonCents).toBe(180000)
  })

  it('refuse de modifier un mois clos', () => {
    expect(() => withPlanFrom(closedHistory, '2026-10', {}, '2026-12')).toThrow(/clos/)
  })

  it('le reste à verser d’un mois passé suit le plan de ce mois-là', () => {
    const settings = withPlanFrom(closedHistory, '2027-01', { [A]: { commonCents: 200000 }, [B]: { commonCents: 100000 } }, '2026-12')
    const nov = computeEnvelope({ month: '2026-11', memberIds: [A, B], settings, contributions: [pay(A, '2026-11'), pay(B, '2026-11')], expenses: [] }).current
    expect(nov.plannedByMember).toEqual({ [A]: 150000, [B]: 150000 })
    expect(nov.remainingToPayCents).toBe(0)
    const jan = computeEnvelope({ month: '2027-01', memberIds: [A, B], settings, contributions: [pay(A, '2027-01', 200000)], expenses: [] }).current
    expect(jan.remainingToPayByMember).toEqual({ [A]: 0, [B]: 100000 })
  })

  it('un plan sans historique s’applique à tous les mois (anciens foyers)', () => {
    expect(planAt(plan1500, '2020-01')[A]?.commonCents).toBe(150000)
  })
})

describe('versement = transfert, jamais un revenu', () => {
  it('reconnaît le type de revenu « versement au budget commun »', () => {
    expect(isTransferType('contribution')).toBe(true)
    expect(isTransferType('salary')).toBe(false)
    expect(isTransferType(null)).toBe(false)
  })
})

describe('charges fixes attendues et reste prévisionnel', () => {
  const loans = [
    { id: 'maison', name: 'Prêt maison', lender: 'Crédit Agricole', expectedCents: 92000, paymentCents: 90000 },
    { id: 'travaux', name: 'Prêt travaux', lender: null, expectedCents: 31000, paymentCents: 31000 },
  ]

  it('une mensualité déjà prélevée (même montant, ou organisme cité) n’est plus attendue', () => {
    const { charges, remainingCents } = expectedFixedCharges(loans, [{ amountCents: 92000, label: 'Prlv Sepa Crédit Agricole' }])
    expect(charges.find((c) => c.id === 'maison')?.paid).toBe(true)
    expect(charges.find((c) => c.id === 'travaux')?.paid).toBe(false)
    expect(remainingCents).toBe(31000)
  })

  it('une dépense ne solde qu’une seule charge, et rien n’est deviné', () => {
    const same = [
      { id: 'a', name: 'Prêt A', expectedCents: 50000, paymentCents: 50000 },
      { id: 'b', name: 'Prêt B', expectedCents: 50000, paymentCents: 50000 },
    ]
    expect(expectedFixedCharges(same, [{ amountCents: 50000 }]).remainingCents).toBe(50000)
    expect(expectedFixedCharges(loans, [{ amountCents: 4200, label: 'Courses' }]).remainingCents).toBe(123000)
  })

  it('reste prévisionnel = enveloppe − déjà dépensé − charges fixes encore attendues', () => {
    const { current } = computeEnvelope({ month: '2026-11', memberIds: [A, B], settings: plan1500, contributions: [pay(A, '2026-11'), pay(B, '2026-11')], expenses: [spend('2026-11', 100000)] })
    expect(forecastRemainingCents(current, 123000)).toBe(300000 - 100000 - 123000)
  })
})
