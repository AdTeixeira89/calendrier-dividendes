import { onSnapshot } from 'firebase/firestore'
import { householdItemDoc } from '@/firebase/paths'
import type { BusinessKind } from '@/types'
import { rememberBusiness, rememberCategories, rememberContributions, type BusinessRules, type CategoryRules, type ContributionRules } from '@/utils/categorize'
import { readBefore, upsertItem } from './repository'

interface Actor {
  uid: string
}

export interface StatementMemory {
  rules: CategoryRules
  business: BusinessRules
  /** Expéditeur d'un virement reçu → membre du foyer dont c'est le versement au budget commun. */
  contributions: ContributionRules
}

/** Ce que le foyer a retenu des imports de relevé (`settings/categoryRules`) : catégories par commerçant et frais d'entreprise. */
export function watchCategoryRules(householdId: string, onChange: (memory: StatementMemory) => void, onError: (error: Error) => void): () => void {
  return onSnapshot(
    householdItemDoc(householdId, 'settings', 'categoryRules'),
    (snap) => {
      const data = snap.exists() ? snap.data() : {}
      onChange({ rules: (data.rules as CategoryRules | undefined) ?? {}, business: (data.business as BusinessRules | undefined) ?? {}, contributions: (data.contributions as ContributionRules | undefined) ?? {} })
    },
    onError,
  )
}

/**
 * Mémorise les catégories choisies (et, pour un import dans un espace personnel, les frais d'entreprise
 * cochés ou décochés) pour que les prochains relevés les proposent d'office.
 */
export async function saveCategoryRules(
  householdId: string,
  rows: { label: string; categoryId: string | null; business?: BusinessKind | null }[],
  actor: Actor,
  options: { business?: boolean; contributions?: { label: string; memberId: string | null }[] } = {},
): Promise<number> {
  const learned = rows.filter((r) => r.categoryId)
  const contributions = options.contributions ?? []
  if (learned.length === 0 && !options.business && contributions.length === 0) return 0
  const existing = await readBefore(householdItemDoc(householdId, 'settings', 'categoryRules'))
  const data: Record<string, unknown> = { rules: rememberCategories(learned, (existing?.rules as CategoryRules | undefined) ?? {}) }
  if (contributions.length > 0) data.contributions = rememberContributions(contributions, (existing?.contributions as ContributionRules | undefined) ?? {})
  if (options.business) data.business = rememberBusiness(rows.map((r) => ({ label: r.label, business: r.business ?? null })), (existing?.business as BusinessRules | undefined) ?? {})
  await upsertItem(householdId, 'settings', 'categoryRules', data, actor, { audit: false })
  return learned.length
}
