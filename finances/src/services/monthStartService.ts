import { onSnapshot } from 'firebase/firestore'
import { DEFAULT_BUDGET_MONTH_START_DAY, normalizeStartDay } from '@shared/budgetMonth'
import { householdItemDoc } from '@/firebase/paths'
import { setBudgetMonthStartDay } from '@/utils/budgetMonth'
import { upsertItem } from './repository'

interface Actor {
  uid: string
}

/**
 * Jour de début du mois comptable du foyer (`settings/monthStart`, 1 à 28 ; 6 par défaut). La valeur est appliquée
 * AVANT de prévenir l'écran : tous les calculs de mois (dépenses, revenus, enveloppe, graphiques) la partagent.
 */
export function watchMonthStart(householdId: string, onChange: (day: number) => void, onError: (error: Error) => void): () => void {
  return onSnapshot(
    householdItemDoc(householdId, 'settings', 'monthStart'),
    (snap) => {
      const day = normalizeStartDay(snap.exists() ? (snap.data().day as number | undefined) : DEFAULT_BUDGET_MONTH_START_DAY)
      setBudgetMonthStartDay(day)
      onChange(day)
    },
    onError,
  )
}

export function saveMonthStart(householdId: string, day: number, actor: Actor): Promise<void> {
  return upsertItem(householdId, 'settings', 'monthStart', { day: normalizeStartDay(day) }, actor)
}

/** Réglage de l'assistant IA (`settings/ai`) : `shareNames` autorise l'envoi du nom des crédits et objectifs (désactivé par défaut). */
export function watchAiSettings(householdId: string, onChange: (settings: { shareNames: boolean }) => void, onError: (error: Error) => void): () => void {
  return onSnapshot(householdItemDoc(householdId, 'settings', 'ai'), (snap) => onChange({ shareNames: snap.exists() && snap.data().shareNames === true }), onError)
}

export function saveAiSettings(householdId: string, shareNames: boolean, actor: Actor): Promise<void> {
  return upsertItem(householdId, 'settings', 'ai', { shareNames }, actor)
}
