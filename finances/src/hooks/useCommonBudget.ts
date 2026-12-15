import { useMemo } from 'react'
import { householdSplit, type BudgetSplitSettings, type HouseholdSplit } from '@/utils/budgetSplit'
import type { MonthKey } from '@/utils/month'
import { useEnvelope } from './useEnvelope'
import { useHousehold } from './useHousehold'
import { useMonthlyIncomes } from './useMonthlyIncomes'

/**
 * Suivi du budget des dépenses communes pour un mois : ce que chacun a RÉELLEMENT versé, le budget (global inscrit,
 * sinon disponible = report + versé réel), dépensé et reste (foyer et par personne). undefined pendant le chargement.
 */
export function useCommonBudget(month: MonthKey): { settings: BudgetSplitSettings; split: HouseholdSplit; overrideCents: number | null } | undefined {
  const { household, members } = useHousehold()
  const envelope = useEnvelope(month)
  const incomes = useMonthlyIncomes(household.id, month)

  return useMemo(() => {
    if (!envelope || !incomes) return undefined
    return {
      settings: envelope.settings,
      overrideCents: envelope.overrideCents,
      split: householdSplit(members.map((m) => m.uid), envelope.settings, month, incomes, envelope.thisMonth, envelope.overrideCents),
    }
  }, [envelope, incomes, members, month])
}
