/**
 * Mois comptable : il commence au « jour de début » choisi par le foyer (6 par défaut) et se termine la veille du
 * même jour le mois suivant. Avec 6 : une date du 1er au 5 compte pour le mois précédent (le 5 octobre → septembre).
 * Avec 1 : mois civil. UNE seule définition, pour les dépenses, les revenus et les versements, dans l'application
 * comme dans les Cloud Functions. Les fonctions serveur passent le jour explicitement (`startDay`) ; l'application
 * le règle une fois (`setBudgetMonthStartDay`) à partir des réglages du foyer.
 */
export const DEFAULT_BUDGET_MONTH_START_DAY = 6

let currentStartDay = DEFAULT_BUDGET_MONTH_START_DAY

/** Jour de début valide : entier de 1 à 28 (évite les mois courts), sinon le défaut. */
export function normalizeStartDay(day: unknown): number {
  const n = typeof day === 'number' ? Math.trunc(day) : Number.NaN
  return Number.isFinite(n) && n >= 1 && n <= 28 ? n : DEFAULT_BUDGET_MONTH_START_DAY
}

export function setBudgetMonthStartDay(day: unknown): void {
  currentStartDay = normalizeStartDay(day)
}

export function getBudgetMonthStartDay(): number {
  return currentStartDay
}

function key(year: number, monthIndex: number): string {
  const d = new Date(year, monthIndex, 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

/** Mois comptable (« AAAA-MM ») d'une date. */
export function budgetMonthKey(date: Date, startDay: number = currentStartDay): string {
  return key(date.getFullYear(), date.getMonth() - (date.getDate() < startDay ? 1 : 0))
}

/** Bornes [début, fin) d'un mois comptable : du jour de début inclus au même jour du mois suivant exclu, à minuit. */
export function budgetMonthBounds(month: string, startDay: number = currentStartDay): { start: Date; end: Date } {
  const [year, m] = month.split('-').map(Number) as [number, number]
  return { start: new Date(year, m - 1, startDay), end: new Date(year, m, startDay) }
}

/** Une dépense « récurrente » (ancienne règle automatique) : information seulement, elle suit la même règle de mois que les autres. */
export function isRecurringExpense(expense: { kind?: string | null; recurrenceId?: string | null }): boolean {
  return expense.kind === 'recurring' || Boolean(expense.recurrenceId)
}

/** Mois comptable d'une dépense : le même que celui de n'importe quelle opération (une seule règle). */
export function expenseMonthKey(date: Date, _expense?: unknown, startDay: number = currentStartDay): string {
  return budgetMonthKey(date, startDay)
}

/**
 * Mois comptable qui vient de SE TERMINER, le jour où un nouveau commence (le jour de début) : c'est celui que le bilan
 * mensuel doit décrire. Ce jour-là le mois en cours est déjà le nouveau ; le bilan porte sur le précédent.
 */
export function closedBudgetMonth(today: Date, startDay: number = currentStartDay): string {
  const [y, m] = budgetMonthKey(today, startDay).split('-').map(Number) as [number, number]
  return key(y, m - 2)
}

/** Plage à lire pour couvrir les mois comptables [from, to] inclus. */
export function expenseFetchBounds(from: string, to: string, startDay: number = currentStartDay): { start: Date; end: Date } {
  return { start: budgetMonthBounds(from, startDay).start, end: budgetMonthBounds(to, startDay).end }
}
