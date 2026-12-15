import type { BusinessKind, Category, Expense, Income, IncomeType } from '@/types'
import type { StatementRow } from './bankStatement'
import { exactKey } from './unclassified'
import { buildHistoryIndex, cleanMerchant, fold, classifyContribution, type BusinessRules, type CategoryRules, type ContributionRules, guessIncomeType, isInternalTransfer, merchantKey, suggestCategory, type Suggestion } from './categorize'

/** `toConfirm` : versement possible, à confirmer ; `pairedTransfer` : autre côté d'un versement déjà compté (une seule fois). */
/**
 * `imported` : déjà importée (certain) ; `deleted` : supprimée auparavant, ne ressuscite pas (certain) ; `duplicate` : doublon probable,
 * comparé libellé à libellé ; `ambiguous` : montant à choisir ; `transfer` : virement entre ses comptes ; `toConfirm` : versement
 * possible ; `pairedTransfer` : autre côté d'un versement déjà compté.
 */
export type PreviewFlag = 'imported' | 'deleted' | 'duplicate' | 'ambiguous' | 'transfer' | 'toConfirm' | 'pairedTransfer' | null

/** Une opération du relevé, prête à être relue puis importée. */
export interface PreviewRow {
  /** Identifiant stable : réimporter le même relevé ne crée jamais de doublon. */
  id: string
  date: Date
  label: string
  merchant: string
  /** Toujours positif ; le sens est dans `kind`. */
  amountCents: number
  kind: 'expense' | 'income'
  categoryId: string | null
  suggestion: Suggestion
  /** La catégorie a été choisie par l'utilisateur dans l'aperçu : seule une catégorie confirmée est retenue pour les relevés suivants. */
  categoryConfirmed: boolean
  incomeType: IncomeType
  incomeMonthly: boolean
  /** Frais d'entreprise (mémorisé pour ce commerçant, ou coché à la main) ; ne s'applique qu'à un espace personnel. */
  business: BusinessKind | null
  /** Revenu reçu = versement de cette personne au budget commun (membre du foyer), sinon null. */
  contributorId: string | null
  /** Personnes possibles pour un versement non confirmé (prénom lu, montant prévu) : l'utilisateur tranche. */
  contributorSuggestions: string[]
  /** Une dépense déjà enregistrée a le même montant à quelques jours : l'autre côté de ce versement (à supprimer pour ne pas le compter deux fois). */
  pairedExpenseId?: string
  /** Opération déjà enregistrée qui ressemble à celle-ci (même montant, jour proche, libellé proche) : comparaison côte à côte. */
  duplicateOf?: { label: string; date: Date; amountCents: number }
  /** Même montant et même période, mais un autre libellé : signalé, jamais décoché. */
  lookalike?: { label: string; date: Date }
  /** Lectures possibles d'un montant ambigu (signées) : l'utilisateur choisit. */
  ambiguousOptions?: number[]
  /** Ancienne dépense AUTOMATIQUE (créée sans opération bancaire) qui couvre peut-être cette opération : remplacée si `replaceAuto`. */
  autoTwin?: { id: string; private: boolean; date: Date; label: string }
  replaceAuto: boolean
  /** Empreinte de l'opération telle que lue dans le relevé (compte, jour, montant, libellé nettoyé, référence). */
  fingerprint: string
  flag: PreviewFlag
  /** Coché par défaut, sauf déjà importée, doublon probable ou virement entre ses comptes. */
  include: boolean
}

/** Empreinte 53 bits (cyrb53) : suffit pour des identifiants de relevés personnels. */
export function hashText(text: string): string {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ code, 2654435761)
    h2 = Math.imul(h2 ^ code, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)
}

const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const DAY_MS = 86_400_000
const dayNumber = (d: Date) => Math.round(new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() / DAY_MS)

const NOISE_TOKENS = new Set(['CARTE', 'CB', 'PAIEMENT', 'ACHAT', 'PRLV', 'PRELEVEMENT', 'SEPA', 'VIR', 'VIREMENT', 'INST', 'RETRAIT', 'DAB', 'FACTURE', 'FACT', 'REF', 'DE', 'DU', 'DES', 'LA', 'LE', 'LES'])
const tokensOf = (text: string) => new Set(fold(text).replace(/[^A-Z0-9 ]+/g, ' ').split(/\s+/).filter((t) => t.length >= 3 && !NOISE_TOKENS.has(t) && !/\d/.test(t)))

/** Proximité de deux libellés (0 à 1) : mots utiles communs sur le plus petit des deux. */
export function labelSimilarity(a: string, b: string): number {
  const ta = tokensOf(a)
  const tb = tokensOf(b)
  if (ta.size === 0 || tb.size === 0) return 0
  let common = 0
  for (const t of ta) if (tb.has(t)) common++
  return common / Math.min(ta.size, tb.size)
}

const SIMILAR = 0.5

interface Existing {
  amountCents: number
  date: Date
  label: string
  /** Aucun libellé saisi : on ne peut pas comparer, le montant et le jour font foi. */
  blank: boolean
}

/**
 * Associe chaque opération à au plus une saisie existante de même montant, à ±1 jour, DONT LE LIBELLÉ RESSEMBLE :
 * montant et date seuls ne suffisent pas à dire « doublon ». Le même montant au même jour avec un autre libellé
 * est signalé (`lookalike`) sans jamais décocher l'opération.
 */
function matcher(existing: Existing[]) {
  const used = new Set<number>()
  return (row: { amountCents: number; date: Date; label: string }): { duplicate?: Existing; lookalike?: Existing } => {
    const target = dayNumber(row.date)
    let lookalike: Existing | undefined
    for (let i = 0; i < existing.length; i++) {
      const e = existing[i]!
      if (used.has(i) || e.amountCents !== row.amountCents || Math.abs(dayNumber(e.date) - target) > 1) continue
      if (e.blank || labelSimilarity(row.label, e.label) >= SIMILAR) {
        used.add(i)
        return { duplicate: e }
      }
      lookalike ??= e
    }
    return { lookalike }
  }
}

export interface PreviewContext {
  categories: Category[]
  expenses: (Pick<Expense, 'id' | 'amountCents' | 'date' | 'merchant' | 'categoryId' | 'categoryPending'> & Partial<Pick<Expense, 'note' | 'recurrenceId' | 'autoCopy' | 'private'>>)[]
  incomes: (Pick<Income, 'id' | 'amountCents' | 'date'> & Partial<Pick<Income, 'type' | 'label' | 'note'>>)[]
  rules?: CategoryRules
  exact?: CategoryRules
  business?: BusinessRules
  contributions?: ContributionRules
  members?: { uid: string; displayName: string }[]
  plannedCommon?: Record<string, number>
  /** Compte lu dans l'en-tête du relevé : fait partie de l'empreinte (deux comptes, deux historiques). */
  account?: string
  /** Identifiants d'opérations importées puis SUPPRIMÉES : elles ne ressuscitent pas au réimport. */
  deleted?: Iterable<string>
}

/** Ancienne dépense créée automatiquement (abonnement, reprise, prêt) : aucune opération bancaire derrière. */
const isAutoExpense = (e: { recurrenceId?: string | null; autoCopy?: boolean }) => Boolean(e.recurrenceId) || e.autoCopy === true
const AUTO_WINDOW_DAYS = 40

/**
 * Empreinte d'une opération lue dans le relevé : compte, jour, montant en centimes, libellé nettoyé (sans numéros
 * ni références) et référence bancaire si le relevé en donne une. Elle ne dépend NI du rang dans le fichier NI de
 * ce que l'utilisateur modifie ensuite dans l'aperçu : deux relevés qui se chevauchent donnent les mêmes empreintes.
 */
export function fingerprintOf(row: StatementRow, account = ''): string {
  return [account, isoDay(row.date), row.amountCents, exactKey(row.label), row.reference ?? ''].join('|')
}

export function buildImportPreview(rows: StatementRow[], context: PreviewContext): PreviewRow[] {
  const history = buildHistoryIndex(context.expenses)
  const knownIds = new Set([...context.expenses.map((e) => e.id), ...context.incomes.map((i) => i.id)])
  const deleted = new Set(context.deleted ?? [])
  // Les anciennes dépenses automatiques ne sont pas des doublons : elles n'ont pas d'opération bancaire, on les remplace (voir `autoTwin`).
  const existingExpenses: Existing[] = context.expenses.filter((e) => !isAutoExpense(e)).map((e) => ({ amountCents: e.amountCents, date: e.date.toDate(), label: `${e.merchant ?? ''} ${e.note ?? ''}`.trim(), blank: !e.merchant && !e.note }))
  const existingIncomes: Existing[] = context.incomes.map((i) => ({ amountCents: i.amountCents, date: i.date.toDate(), label: `${i.label ?? ''} ${i.note ?? ''}`.trim(), blank: !i.label && !i.note }))
  const sameExpense = matcher(existingExpenses)
  const sameIncome = matcher(existingIncomes)
  const occurrences = new Map<string, number>()
  const legacyOccurrences = new Map<string, number>()
  const autos = context.expenses.filter(isAutoExpense)
  const usedAutos = new Set<string>()

  const members = context.members ?? []
  const preview = rows.map((row): PreviewRow => {
    const kind = row.amountCents < 0 ? 'expense' : 'income'
    const amountCents = Math.abs(row.amountCents)
    // Identifiant : empreinte + rang parmi les opérations strictement identiques du fichier (sans référence bancaire).
    const fingerprint = fingerprintOf(row, context.account)
    const n = occurrences.get(fingerprint) ?? 0
    occurrences.set(fingerprint, n + 1)
    const id = `imp_${hashText(`${fingerprint}|${n}`)}`
    // Ancienne formule d'identifiant (jour, montant, commerçant, rang) : les imports déjà en base restent reconnus.
    const legacyBase = `${isoDay(row.date)}|${row.amountCents}|${merchantKey(row.label)}`
    const ln = legacyOccurrences.get(legacyBase) ?? 0
    legacyOccurrences.set(legacyBase, ln + 1)
    const legacyId = `imp_${hashText(`${legacyBase}|${ln}`)}`

    const suggestion = kind === 'expense' ? suggestCategory(row.label, history, context.categories, context.rules, context.exact) : { categoryId: null, source: 'none' as const }
    const income = guessIncomeType(row.label)
    const contribution = kind === 'income' ? classifyContribution(row.label, amountCents, members, context.plannedCommon ?? {}, context.contributions) : { confirmed: null, suggested: [] }
    const pool = kind === 'expense' ? sameExpense : sameIncome
    const match = pool({ amountCents, date: row.date, label: row.label })

    let flag: PreviewFlag = null
    if (knownIds.has(id) || knownIds.has(legacyId)) flag = 'imported'
    else if (deleted.has(id) || deleted.has(legacyId)) flag = 'deleted'
    else if (row.ambiguous && row.ambiguous.length > 1) flag = 'ambiguous'
    else if (isInternalTransfer(row.label)) flag = 'transfer'
    else if (match.duplicate) flag = 'duplicate'
    // Versement possible mais non confirmé : jamais importé ni attribué tant que l'utilisateur n'a pas choisi la personne.
    else if (contribution.confirmed === null && contribution.suggested.length > 0) flag = 'toConfirm'

    // Ancienne dépense automatique de même montant : l'opération bancaire la remplace (jamais les deux).
    let autoTwin: PreviewRow['autoTwin']
    if (kind === 'expense' && flag === null) {
      const twin = autos.find((e) => {
        if (usedAutos.has(e.id) || Math.abs(e.amountCents - amountCents) > Math.max(100, Math.round(amountCents * 0.01))) return false
        const days = Math.abs(dayNumber(e.date.toDate()) - dayNumber(row.date))
        const similar = labelSimilarity(row.label, `${e.merchant ?? ''} ${e.note ?? ''}`) >= SIMILAR
        return days <= AUTO_WINDOW_DAYS && (similar || (e.amountCents === amountCents && days <= 5))
      })
      if (twin) {
        usedAutos.add(twin.id)
        autoTwin = { id: twin.id, private: Boolean(twin.private), date: twin.date.toDate(), label: `${twin.merchant ?? ''}`.trim() || 'Dépense automatique' }
      }
    }

    return {
      id,
      date: row.date,
      label: row.label,
      merchant: cleanMerchant(row.label),
      amountCents,
      kind,
      categoryId: suggestion.categoryId,
      suggestion: suggestion.source,
      categoryConfirmed: false,
      incomeType: income.type,
      incomeMonthly: income.monthly,
      contributorId: contribution.confirmed,
      contributorSuggestions: contribution.suggested,
      business: kind === 'expense' ? (context.business?.[merchantKey(row.label)] ?? null) : null,
      ...(match.duplicate ? { duplicateOf: { label: match.duplicate.label || 'Saisie sans libellé', date: match.duplicate.date, amountCents: match.duplicate.amountCents } } : {}),
      ...(match.lookalike && !match.duplicate ? { lookalike: { label: match.lookalike.label, date: match.lookalike.date } } : {}),
      ...(row.ambiguous && row.ambiguous.length > 1 ? { ambiguousOptions: row.ambiguous } : {}),
      ...(autoTwin ? { autoTwin } : {}),
      replaceAuto: Boolean(autoTwin),
      fingerprint,
      flag,
      include: flag === null,
    }
  })
  return pairTransferSides(preview, context)
}

const PAIR_WINDOW_DAYS = 4
const isTransferLabel = (label: string) => /\bVIR(EMENT)?\b/.test(fold(label)) && !/SALAIRE|PAIE\b/.test(fold(label))

/**
 * Les deux côtés d'un même versement ne comptent qu'une fois : le virement sortant du compte personnel (dépense) et
 * le crédit sur le compte commun (versement) ont le même montant à quelques jours. Le côté sortant, ou un côté
 * sortant déjà importé, n'est jamais ajouté aux dépenses ; un côté entrant déjà enregistré en dépense est signalé.
 */
function pairTransferSides(rows: PreviewRow[], context: { expenses: { id: string; amountCents: number; date: { toDate(): Date }; merchant?: string | null }[]; incomes: { amountCents: number; date: { toDate(): Date }; type?: string }[] }): PreviewRow[] {
  const near = (a: Date, b: Date) => Math.abs(dayNumber(a) - dayNumber(b)) <= PAIR_WINDOW_DAYS
  const claimed = new Set<string>()
  const credits = rows.filter((r) => r.kind === 'income' && (r.contributorId !== null || r.contributorSuggestions.length > 0) && r.flag !== 'imported')
  const existingContributions = context.incomes.filter((i) => i.type === 'contribution')
  const usedExisting = new Set<number>()

  for (const row of rows) {
    if (row.kind !== 'expense' || row.flag !== null || !isTransferLabel(row.label)) continue
    const sameRow = credits.find((c) => !claimed.has(c.id) && c.amountCents === row.amountCents && near(c.date, row.date))
    if (sameRow) {
      claimed.add(sameRow.id)
      row.flag = 'pairedTransfer'
      row.include = false
      continue
    }
    const at = existingContributions.findIndex((c, i) => !usedExisting.has(i) && c.amountCents === row.amountCents && near(c.date.toDate(), row.date))
    if (at >= 0) {
      usedExisting.add(at)
      row.flag = 'pairedTransfer'
      row.include = false
    }
  }

  for (const credit of credits) {
    const side = context.expenses.find((e) => e.amountCents === credit.amountCents && near(e.date.toDate(), credit.date) && isTransferLabel(e.merchant ?? ''))
    if (side) credit.pairedExpenseId = side.id
  }
  return rows
}
