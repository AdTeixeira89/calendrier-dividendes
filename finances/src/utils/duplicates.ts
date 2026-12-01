import type { Expense } from '@/types'
import { merchantKey } from './categorize'

/** Jour calendaire local (AAAA-MM-JJ) d'une dépense. */
function dayOf(expense: Pick<Expense, 'date'>): string {
  const d = expense.date.toDate()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/**
 * Doublons probables : même jour, même montant et même commerçant (comparé sans accents, majuscules ni numéros
 * de carte). Chaque groupe est trié : la dépense saisie en premier d'abord (à garder), les suivantes sont les doublons.
 */
export function findDuplicateGroups<T extends Pick<Expense, 'date' | 'amountCents' | 'merchant' | 'createdAt' | 'id'>>(expenses: T[]): T[][] {
  const groups = new Map<string, T[]>()
  for (const e of expenses) {
    const key = `${dayOf(e)}|${e.amountCents}|${merchantKey(e.merchant ?? '')}`
    groups.set(key, [...(groups.get(key) ?? []), e])
  }
  const createdAt = (e: T) => e.createdAt?.toMillis?.() ?? Number.MAX_SAFE_INTEGER // saisie pas encore enregistrée : la plus récente
  return [...groups.values()]
    .filter((group) => group.length > 1)
    .map((group) => [...group].sort((a, b) => createdAt(a) - createdAt(b) || a.id.localeCompare(b.id)))
    .sort((a, b) => b[0]!.date.toMillis() - a[0]!.date.toMillis())
}

/** Les dépenses à supprimer pour ne garder qu'une seule de chaque groupe. */
export function extraDuplicates<T extends Pick<Expense, 'date' | 'amountCents' | 'merchant' | 'createdAt' | 'id'>>(groups: T[][]): T[] {
  return groups.flatMap((group) => group.slice(1))
}
