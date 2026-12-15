import { onSnapshot } from 'firebase/firestore'
import { withPlanFrom } from '@shared/envelope'
import { householdItemDoc } from '@/firebase/paths'
import type { BudgetSplitSettings, MemberPlan } from '@/utils/budgetSplit'
import { upsertItem } from './repository'

interface Actor {
  uid: string
}

/** Répartition des revenus du foyer, dans `settings/budgetSplit` : plan courant et historique par mois (aucun plan si absent). */
export function watchBudgetSplit(householdId: string, onChange: (settings: BudgetSplitSettings) => void, onError: (error: Error) => void): () => void {
  return onSnapshot(
    householdItemDoc(householdId, 'settings', 'budgetSplit'),
    (snap) => {
      const data = snap.exists() ? snap.data() : {}
      onChange({ plans: (data.plans as BudgetSplitSettings['plans'] | undefined) ?? {}, ...(data.history ? { history: data.history as BudgetSplitSettings['history'] } : {}) })
    },
    onError,
  )
}

/**
 * Enregistre un nouveau plan À PARTIR d'un mois (le mois en cours ou un mois futur) : les mois antérieurs gardent
 * le plan qui était en vigueur — un mois clos n'est jamais réécrit.
 */
export function saveBudgetSplit(householdId: string, settings: BudgetSplitSettings, plans: Record<string, MemberPlan>, effectiveMonth: string, currentMonth: string, actor: Actor): Promise<void> {
  const next = withPlanFrom(settings, effectiveMonth, plans, currentMonth)
  return upsertItem(householdId, 'settings', 'budgetSplit', { plans: next.plans, history: next.history }, actor)
}
