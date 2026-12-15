import type { BusinessKind, Category, Expense, Income, IncomeType } from '@/types'
import type { StatementRow } from './bankStatement'
import { buildHistoryIndex, cleanMerchant, fold, classifyContribution, type BusinessRules, type CategoryRules, type ContributionRules, guessIncomeType, isInternalTransfer, merchantKey, suggestCategory, type Suggestion } from './categorize'

/** `toConfirm` : versement possible, à confirmer ; `pairedTransfer` : autre côté d'un versement déjà compté (une seule fois). */
export type PreviewFlag = 'imported' | 'duplicate' | 'transfer' | 'toConfirm' | 'pairedTransfer' | null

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

/** Associe chaque opération à au plus une saisie existante de même montant, à ±1 jour. */
function matcher(existing: { amountCents: number; date: Date }[]) {
  const used = new Set<number>()
  return (row: { amountCents: number; date: Date }): boolean => {
    const target = dayNumber(row.date)
    const at = existing.findIndex((e, i) => !used.has(i) && e.amountCents === row.amountCents && Math.abs(dayNumber(e.date) - target) <= 1)
    if (at < 0) return false
    used.add(at)
    return true
  }
}

export function buildImportPreview(
  rows: StatementRow[],
  context: { categories: Category[]; expenses: Pick<Expense, 'id' | 'amountCents' | 'date' | 'merchant' | 'categoryId' | 'categoryPending'>[]; incomes: Pick<Income, 'id' | 'amountCents' | 'date'>[] & Partial<Pick<Income, 'type'>>[]; rules?: CategoryRules; exact?: CategoryRules; business?: BusinessRules; contributions?: ContributionRules; members?: { uid: string; displayName: string }[]; plannedCommon?: Record<string, number> },
): PreviewRow[] {
  const history = buildHistoryIndex(context.expenses)
  const knownIds = new Set([...context.expenses.map((e) => e.id), ...context.incomes.map((i) => i.id)])
  const sameExpense = matcher(context.expenses.map((e) => ({ amountCents: e.amountCents, date: e.date.toDate() })))
  const sameIncome = matcher(context.incomes.map((i) => ({ amountCents: i.amountCents, date: i.date.toDate() })))
  const occurrences = new Map<string, number>()

  const members = context.members ?? []
  const preview = rows.map((row): PreviewRow => {
    const kind = row.amountCents < 0 ? 'expense' : 'income'
    const amountCents = Math.abs(row.amountCents)
    const base = `${isoDay(row.date)}|${row.amountCents}|${merchantKey(row.label)}`
    const n = occurrences.get(base) ?? 0
    occurrences.set(base, n + 1)
    const id = `imp_${hashText(`${base}|${n}`)}`

    const suggestion = kind === 'expense' ? suggestCategory(row.label, history, context.categories, context.rules, context.exact) : { categoryId: null, source: 'none' as const }
    const income = guessIncomeType(row.label)
    const contribution = kind === 'income' ? classifyContribution(row.label, amountCents, members, context.plannedCommon ?? {}, context.contributions) : { confirmed: null, suggested: [] }
    let flag: PreviewFlag = null
    if (knownIds.has(id)) flag = 'imported'
    else if (isInternalTransfer(row.label)) flag = 'transfer'
    else if ((kind === 'expense' ? sameExpense : sameIncome)({ amountCents, date: row.date })) flag = 'duplicate'
    // Versement possible mais non confirmé : jamais importé ni attribué tant que l'utilisateur n'a pas choisi la personne.
    else if (contribution.confirmed === null && contribution.suggested.length > 0) flag = 'toConfirm'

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
