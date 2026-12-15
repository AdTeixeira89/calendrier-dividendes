import type { Firestore } from 'firebase-admin/firestore'
import { DEFAULT_BUDGET_MONTH_START_DAY, normalizeStartDay } from './shared/budgetMonth.js'

/** Jour de début de mois choisi par le foyer (`settings/monthStart`), 6 par défaut. */
export async function readStartDay(db: Firestore, householdId: string): Promise<number> {
  const snap = await db.collection('households').doc(householdId).collection('settings').doc('monthStart').get()
  return snap.exists ? normalizeStartDay(snap.data()?.day) : DEFAULT_BUDGET_MONTH_START_DAY
}
