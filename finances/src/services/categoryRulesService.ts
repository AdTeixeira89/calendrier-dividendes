import { onSnapshot } from 'firebase/firestore'
import { privateItemDoc } from '@/firebase/paths'
import type { BusinessKind } from '@/types'
import { rememberBusiness, rememberCategories, rememberContributions, type BusinessRules, type CategoryRules, type ContributionRules } from '@/utils/categorize'
import { readBefore, upsertPrivateItem } from './repository'

interface Actor {
  uid: string
}

export interface StatementMemory {
  rules: CategoryRules
  business: BusinessRules
  /** Expéditeur d'un virement reçu → membre du foyer dont c'est le versement au budget commun. */
  contributions: ContributionRules
}

/**
 * Ce que CETTE personne a retenu de ses imports de relevé : catégories par commerçant, frais d'entreprise, versements.
 * Stocké dans son espace privé (`members/{uid}/privateSettings/categoryRules`) : les commerçants d'un relevé personnel
 * ne doivent pas être lisibles par les autres membres.
 */
export function watchCategoryRules(householdId: string, uid: string, onChange: (memory: StatementMemory) => void, onError: (error: Error) => void): () => void {
  return onSnapshot(
    privateItemDoc(householdId, uid, 'privateSettings', 'categoryRules'),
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
  const existing = await readBefore(privateItemDoc(householdId, actor.uid, 'privateSettings', 'categoryRules'))
  const data: Record<string, unknown> = { rules: rememberCategories(learned, (existing?.rules as CategoryRules | undefined) ?? {}) }
  if (contributions.length > 0) data.contributions = rememberContributions(contributions, (existing?.contributions as ContributionRules | undefined) ?? {})
  if (options.business) data.business = rememberBusiness(rows.map((r) => ({ label: r.label, business: r.business ?? null })), (existing?.business as BusinessRules | undefined) ?? {})
  await upsertPrivateItem(householdId, 'privateSettings', 'categoryRules', data, actor)
  return learned.length
}
