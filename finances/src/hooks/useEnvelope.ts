import { useMemo } from 'react'
import { computeEnvelope, expectedFixedCharges, forecastRemainingCents, shiftMonthKey, type EnvelopeMonth, type ExpectedCharge } from '@shared/envelope'
import { budgetMonthKey, expenseBudgetMonth } from '@/utils/budgetMonth'
import { contributionsOnly, reimbursementsOfSpace } from '@/utils/revenue'
import { commonExpenses } from '@/utils/spaces'
import type { BudgetSplitSettings } from '@/utils/budgetSplit'
import type { MonthKey } from '@/utils/month'
import { useBudgetSplit } from './useBudgetSplit'
import { useDebts } from './useDebts'
import { useExpensesRange } from './useExpensesRange'
import { useGlobalBudget } from './useGlobalBudget'
import { useHousehold } from './useHousehold'
import { useIncomesRange } from './useIncomesRange'
import { useSubscriptions } from './useSubscriptions'

/** Mois remontés pour le report de l'enveloppe. */
export const ENVELOPE_MONTHS_BACK = 12

export interface EnvelopeView {
  settings: BudgetSplitSettings
  overrideCents: number | null
  /** Mois affiché + les précédents (report). */
  months: EnvelopeMonth[]
  thisMonth: EnvelopeMonth
  /** Mensualités de prêts attendues ce mois-ci, payées ou non. */
  fixedCharges: ExpectedCharge[]
  fixedRemainingCents: number
  /** Reste prévisionnel = enveloppe disponible − déjà dépensé − charges fixes encore attendues. */
  forecastCents: number
}

/**
 * Enveloppe commune du mois budgétaire `month` : versé RÉEL de chacun contre le plan du mois, report, dépassement,
 * charges fixes attendues. undefined pendant le chargement.
 */
export function useEnvelope(month: MonthKey): EnvelopeView | undefined {
  const { household, members } = useHousehold()
  const settings = useBudgetSplit(household.id)
  const override = useGlobalBudget(household.id)
  const debts = useDebts(household.id)
  const subscriptions = useSubscriptions(household.id)
  const first = shiftMonthKey(month, -(ENVELOPE_MONTHS_BACK - 1))
  const expenses = useExpensesRange(household.id, first, month, 'budget')
  // Versements et dépenses : le même mois comptable.
  const incomes = useIncomesRange(household.id, first, month)

  return useMemo(() => {
    if (!settings || override === undefined || !debts || !subscriptions || !expenses || !incomes) return undefined
    const shared = commonExpenses(expenses)
    const contributions = contributionsOnly(incomes).map((i) => ({ memberId: i.memberId, amountCents: i.amountCents, month: budgetMonthKey(i.date.toDate()) }))
    const envelope = computeEnvelope({
      month,
      memberIds: members.map((m) => m.uid),
      settings,
      contributions,
      expenses: [
        ...shared.map((e) => ({ memberId: e.memberId, amountCents: e.amountCents, month: expenseBudgetMonth(e) })),
        // Un remboursement commun annule une dépense commune : il réduit ce qui est dépensé dans l'enveloppe.
        ...reimbursementsOfSpace(incomes, 'shared').map((i) => ({ memberId: i.memberId, amountCents: -i.amountCents, month: budgetMonthKey(i.date.toDate()) })),
      ],
      maxMonthsBack: ENVELOPE_MONTHS_BACK,
    })
    const monthExpenses = shared.filter((e) => expenseBudgetMonth(e) === month)
    // Charges fixes ATTENDUES (jamais créées d'avance) : mensualités de prêts et anciens abonnements mensuels, rapprochés des dépenses importées.
    const fixed = expectedFixedCharges(
      [
        ...debts.filter((d) => !d.archived).map((d) => ({ id: d.id, name: d.name, lender: d.lender, expectedCents: d.monthlyPaymentCents + d.insuranceCents, paymentCents: d.monthlyPaymentCents })),
        ...subscriptions.filter((s) => !s.archived && s.period === 'monthly').map((s) => ({ id: `abo-${s.id}`, name: s.name, lender: null, expectedCents: s.amountCents, paymentCents: s.amountCents })),
      ],
      monthExpenses.map((e) => ({ amountCents: e.amountCents, label: `${e.merchant ?? ''} ${e.note ?? ''}` })),
    )
    return {
      settings,
      overrideCents: override,
      months: envelope.months,
      thisMonth: envelope.current,
      fixedCharges: fixed.charges,
      fixedRemainingCents: fixed.remainingCents,
      forecastCents: forecastRemainingCents(envelope.current, fixed.remainingCents),
    }
  }, [settings, override, debts, subscriptions, expenses, incomes, members, month])
}
