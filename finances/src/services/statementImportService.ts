import { COMMON_SPACE, spaceFields, type Space } from '@/utils/spaces'
import { Timestamp } from 'firebase/firestore'
import { cleanBankLabel } from '@shared/cleanLabel'
import { guessPaymentMethod } from '@/utils/categorize'
import type { PreviewRow } from '@/utils/statementImport'
import type { Category } from '@/types'
import { UNCLASSIFIED_ID } from '@/utils/unclassified'
import { saveCategoryRules } from './categoryRulesService'
import { ensureProCategories } from './categoryService'
import { createItemsOnce, createPrivateItemsOnce, deleteItem, deletePrivateItem } from './repository'

interface Actor {
  uid: string
}

export interface ImportResult {
  created: number
  /** Opérations déjà en base (même relevé importé plusieurs fois). */
  alreadyThere: number
  /** Catégories mémorisées pour les prochains relevés. */
  remembered: number
}

/**
 * Enregistre les opérations validées par l'utilisateur. L'identifiant de
 * chaque opération est déduit de son contenu : réimporter un relevé, ou un
 * relevé qui en chevauche un autre, ne crée jamais de doublon.
 */
/**
 * `space` : où ranger les dépenses importées — communes (partagées) par défaut, ou son propre espace personnel,
 * PRIVÉ : importées comme des saisies manuelles, elles ne sont lisibles que par leur propriétaire. Un revenu
 * personnel (salaire…) est privé lui aussi ; seul un versement d'un membre au budget commun est partagé.
 */
export async function importStatement(householdId: string, rows: PreviewRow[], fallbackCategoryId: string = UNCLASSIFIED_ID, actor: Actor, space: Space = COMMON_SPACE, categories: Category[] = [], members: { uid: string; displayName: string }[] = [], sourceName?: string): Promise<ImportResult> {
  if (space !== COMMON_SPACE && space !== actor.uid) throw new Error("On ne peut importer que dans les dépenses communes ou dans son propre espace.")
  const target = spaceFields(space, actor.uid)
  // Frais d'entreprise : uniquement dans un espace personnel ; leurs catégories « pro » sont créées au besoin.
  const personal = target.scope === 'personal'
  if (personal && rows.some((r) => r.kind === 'expense' && r.business)) await ensureProCategories(householdId, categories, actor)
  const expenses = rows
    .filter((r) => r.kind === 'expense')
    .map((r) => ({
      id: r.id,
      data: {
        amountCents: r.amountCents,
        date: Timestamp.fromDate(r.date),
        // Catégorie inconnue : « À classer » (identifiant réservé), jamais une vraie catégorie sans confirmation.
        categoryId: r.categoryId ?? fallbackCategoryId,
        merchant: r.merchant,
        paymentMethod: guessPaymentMethod(r.label),
        memberId: target.memberId,
        scope: target.scope,
        kind: 'one_off',
        note: cleanBankLabel(r.label),
        receiptPath: null,
        source: 'import',
        // Rangée par défaut (aucune catégorie reconnue ni choisie) : elle n'apprendra rien aux prochains relevés.
        ...(r.categoryId === null ? { categoryPending: true } : {}),
        // Fichier d'origine : repère du compte source dans la file « À classer ».
        ...(sourceName ? { account: sourceName.slice(0, 60) } : {}),
        ...(personal && r.business ? { business: r.business } : {}),
      },
    }))
  const incomeRows = rows
    .filter((r) => r.kind === 'income')
    .map((r) => {
      // Virement d'un membre vers le compte commun : revenu de cette personne, partagé, daté du relevé (pas un revenu récurrent).
      const contributor = members.find((m) => m.uid === r.contributorId)
      return {
        shared: Boolean(contributor),
        item: {
          id: r.id,
          data: {
            amountCents: r.amountCents,
            date: Timestamp.fromDate(r.date),
            type: contributor ? 'contribution' : r.incomeType,
            label: contributor ? `Versement de ${contributor.displayName}` : r.merchant,
            memberId: contributor ? contributor.uid : actor.uid,
            scope: contributor ? 'shared' : 'personal',
            frequency: !contributor && r.incomeMonthly ? 'monthly' : 'one_off',
            note: cleanBankLabel(r.label),
          },
        },
      }
    })
  const sharedIncomes = incomeRows.filter((r) => r.shared).map((r) => r.item)
  const privateIncomes = incomeRows.filter((r) => !r.shared).map((r) => r.item)
  // Une opération bancaire remplace l'ancienne dépense AUTOMATIQUE qui la doublait (créée sans opération derrière).
  for (const r of rows) {
    if (!r.autoTwin || !r.replaceAuto || r.kind !== 'expense') continue
    if (r.autoTwin.private) await deletePrivateItem(householdId, 'privateExpenses', r.autoTwin.id, actor)
    else await deleteItem(householdId, 'expenses', r.autoTwin.id, actor)
  }
  const created =
    (personal ? await createPrivateItemsOnce(householdId, 'privateExpenses', expenses, actor) : await createItemsOnce(householdId, 'expenses', expenses, actor)) +
    (await createItemsOnce(householdId, 'incomes', sharedIncomes, actor)) +
    (await createPrivateItemsOnce(householdId, 'privateIncomes', privateIncomes, actor))
  // Chaque catégorie choisie ou confirmée est retenue pour les relevés suivants (la dernière choix remplace la précédente).
  const remembered = await saveCategoryRules(
    householdId,
    rows.filter((r) => r.kind === 'expense').map((r) => ({ label: r.label, categoryId: r.categoryId, confirmed: r.categoryConfirmed, scope: 'merchant' as const, business: r.business })),
    actor,
    {
      business: personal,
      categories,
      contributions: rows.filter((r) => r.kind === 'income').map((r) => ({ label: r.label, memberId: members.some((m) => m.uid === r.contributorId) ? r.contributorId : null })),
    },
  ).catch(() => 0)
  return { created, alreadyThere: rows.length - created, remembered }
}
