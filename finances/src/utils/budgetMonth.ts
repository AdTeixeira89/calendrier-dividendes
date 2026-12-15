import { Timestamp } from 'firebase/firestore'
import { budgetMonthBounds, budgetMonthKey, expenseFetchBounds, expenseMonthKey, getBudgetMonthStartDay, isRecurringExpense, setBudgetMonthStartDay } from '@shared/budgetMonth'
import type { Expense } from '@/types'
import type { MonthKey } from './month'

export { budgetMonthBounds, budgetMonthKey, getBudgetMonthStartDay, isRecurringExpense, setBudgetMonthStartDay }

/** Mois comptable d'une dépense : la même règle pour toutes (jour de début réglable). */
export function expenseBudgetMonth(expense: Pick<Expense, 'date' | 'kind' | 'recurrenceId'>): MonthKey {
  return expenseMonthKey(expense.date.toDate(), expense)
}

/** Plage Firestore à lire pour les dépenses de [from, to] ; à filtrer ensuite avec `expenseBudgetMonth`. */
export function expenseFetchTimestampRange(from: MonthKey, to: MonthKey = from): { start: Timestamp; end: Timestamp } {
  const { start, end } = expenseFetchBounds(from, to)
  return { start: Timestamp.fromDate(start), end: Timestamp.fromDate(end) }
}

/** Mois budgétaire d'aujourd'hui (du 1er au 5, c'est encore le mois précédent). */
export function currentBudgetMonthKey(today: Date = new Date()): MonthKey {
  return budgetMonthKey(today)
}

export function isCurrentBudgetMonth(key: MonthKey): boolean {
  return key === currentBudgetMonthKey()
}

export function budgetMonthTimestampRange(key: MonthKey): { start: Timestamp; end: Timestamp } {
  const { start, end } = budgetMonthBounds(key)
  return { start: Timestamp.fromDate(start), end: Timestamp.fromDate(end) }
}

/** « du 6 septembre au 5 octobre » */
export function formatBudgetPeriod(key: MonthKey): string {
  const { start, end } = budgetMonthBounds(key)
  const last = new Date(end.getFullYear(), end.getMonth(), end.getDate() - 1)
  const day = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long' })
  return `du ${day.format(start)} au ${day.format(last)}`
}

/** Phrase affichée sur chaque écran mensuel : quelle période compte, et pourquoi. */
export function budgetPeriodCaption(key: MonthKey): string {
  const day = getBudgetMonthStartDay()
  return day === 1 ? `Mois civil (${formatBudgetPeriod(key)})` : `Mois comptable ${formatBudgetPeriod(key)} · les opérations du 1er au ${day - 1} comptent pour le mois précédent`
}

/** Date locale AAAA-MM-JJ proposée pour une saisie dans ce mois comptable : aujourd'hui si c'est le mois en cours, sinon son premier jour. */
export function defaultDateForMonth(month: MonthKey, today: Date = new Date()): string {
  const local = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  return month === currentBudgetMonthKey(today) ? local(today) : local(budgetMonthBounds(month).start)
}
