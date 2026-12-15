import type { BusinessKind, Category, Expense, IncomeType } from '@/types'

/** Majuscules sans accents, pour comparer des libellés bancaires. */
export function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toUpperCase()
}

const NOISE = new Set(['CARTE', 'CB', 'PAIEMENT', 'ACHAT', 'PRLV', 'PRELEVEMENT', 'SEPA', 'VIR', 'VIREMENT', 'INST', 'RETRAIT', 'DAB', 'FACTURE', 'FACT', 'REF', 'ECH', 'ECHEANCE'])

/** Mots utiles d'un libellé : « CARTE X1234 03/10 CARREFOUR MARKET » → « CARREFOUR MARKET ». */
export function merchantKey(label: string): string {
  const tokens = fold(label)
    .replace(/[^A-Z0-9 ]+/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 1 && !NOISE.has(t) && !/\d/.test(t))
  return tokens.join(' ') || fold(label).replace(/[^A-Z0-9]+/g, ' ').trim()
}

/** Nom lisible à enregistrer : « CARREFOUR MARKET » → « Carrefour Market ». */
export function cleanMerchant(label: string): string {
  const key = merchantKey(label)
  const text = key || label.trim()
  return text
    .toLowerCase()
    .replace(/(^|\s)\S/g, (c) => c.toUpperCase())
    .slice(0, 60)
}

/** `memory` : catégorie choisie lors d'un import précédent ; `history` : dépenses déjà rangées ; `rule` : commerçants courants. */
export type Suggestion = 'memory' | 'history' | 'rule' | 'none'

/** Mémoire des catégories choisies à l'import : commerçant (`merchantKey`) → catégorie. */
export type CategoryRules = Record<string, string>

/** Mémoire des frais d'entreprise : commerçant (`merchantKey`) → type. Un commerçant coché une fois l'est d'office ensuite. */
export type BusinessRules = Record<string, BusinessKind>

const MAX_RULES = 2000

/** Retient les lignes cochées « frais d'entreprise » et oublie celles qu'on décoche (le dernier choix compte). */
export function rememberBusiness(rows: { label: string; business: BusinessKind | null }[], existing: BusinessRules = {}): BusinessRules {
  const rules: BusinessRules = { ...existing }
  for (const { label, business } of rows) {
    const key = merchantKey(label)
    if (!key) continue
    delete rules[key]
    if (business) rules[key] = business
  }
  const keys = Object.keys(rules)
  for (const old of keys.slice(0, Math.max(0, keys.length - MAX_RULES))) delete rules[old]
  return rules
}

/** Ajoute à la mémoire les catégories choisies (la dernière choix remplace le précédent) ; borne la taille en oubliant les plus anciennes. */
export function rememberCategories(rows: { label: string; categoryId: string | null }[], existing: CategoryRules = {}): CategoryRules {
  const rules: CategoryRules = { ...existing }
  for (const { label, categoryId } of rows) {
    const key = merchantKey(label)
    if (!categoryId || !key) continue
    delete rules[key] // réinsérée en dernier : les plus anciennes partent en premier
    rules[key] = categoryId
  }
  const keys = Object.keys(rules)
  for (const old of keys.slice(0, Math.max(0, keys.length - MAX_RULES))) delete rules[old]
  return rules
}

/** Règles de commerçants courants, par nom de catégorie par défaut. Un mot par entrée, ou une expression. */
const RULES: Record<string, string[]> = {
  Alimentation: ['CARREFOUR', 'LECLERC', 'AUCHAN', 'LIDL', 'ALDI', 'INTERMARCHE', 'MONOPRIX', 'CASINO', 'FRANPRIX', 'PICARD', 'BOULANGERIE', 'BOUCHERIE', 'SUPER U', 'U EXPRESS', 'GRAND FRAIS', 'BIOCOOP', 'NATURALIA', 'DELIVEROO', 'UBER EATS', 'RESTAURANT', 'BRASSERIE', 'CAFE', 'PIZZA', 'PIZZERIA', 'SUSHI', 'PATISSERIE', 'TRAITEUR', 'MCDONALD', 'MCDO', 'BURGER KING', 'KFC', 'SUBWAY'],
  Transport: ['SNCF', 'OUIGO', 'RATP', 'NAVIGO', 'BLABLACAR', 'UBER', 'BOLT', 'PEAGE', 'VINCI AUTOROUTES', 'APRR', 'SANEF', 'ASF', 'PARKING', 'PAYBYPHONE', 'ESSO', 'SHELL', 'AVIA', 'TOTAL ACCESS', 'BP', 'CARBURANT', 'AIR FRANCE', 'RYANAIR', 'EASYJET'],
  Énergie: ['EDF', 'ENGIE', 'TOTALENERGIES', 'ENI', 'VEOLIA', 'SUEZ', 'EAU', 'GAZ', 'ELECTRICITE', 'ENERCOOP'],
  Communication: ['ORANGE', 'SFR', 'BOUYGUES', 'FREE MOBILE', 'FREE', 'SOSH', 'RED BY SFR', 'B AND YOU', 'LA POSTE MOBILE', 'LEBARA', 'INTERNET'],
  Logement: ['LOYER', 'FONCIA', 'NEXITY', 'LEROY MERLIN', 'CASTORAMA', 'IKEA', 'BRICO', 'SYNDIC', 'ASSURANCE HABITATION', 'MRH'],
  Loisirs: ['NETFLIX', 'SPOTIFY', 'DISNEY', 'CANAL', 'AMAZON PRIME', 'DEEZER', 'STEAM', 'CINEMA', 'UGC', 'PATHE', 'GAUMONT', 'FNAC', 'DECATHLON', 'APPLE COM BILL', 'GOOGLE PLAY', 'YOUTUBE', 'DISNEYLAND', 'ZOO', 'MUSEE'],
  Enfants: ['CRECHE', 'ECOLE', 'CANTINE', 'PERISCOLAIRE', 'GARDERIE', 'NOUNOU', 'JOUET', 'KING JOUET', 'ORCHESTRA', 'OBAIBI'],
  Impôts: ['DGFIP', 'IMPOT', 'IMPOTS', 'TRESOR PUBLIC', 'TAXE', 'AMENDE', 'ANTAI'],
  Finances: ['ASSURANCE', 'AXA', 'MAIF', 'MACIF', 'MATMUT', 'ALLIANZ', 'GROUPAMA', 'GMF', 'MUTUELLE', 'FRAIS BANCAIRE', 'COTISATION CARTE', 'AGIOS', 'COMMISSION'],
}

const INTERNAL_TRANSFER = /\bVIR(EMENT)?\b.*\b(LIVRET|LDDS|LEP|PEL|EPARGNE|COMPTE (JOINT|COURANT|EPARGNE))\b|\bVIREMENT (INTERNE|ENTRE (MES )?COMPTES)\b|\bVERS (LIVRET|LDDS|PEL|EPARGNE)\b/

/** Virement entre ses propres comptes : ni une dépense ni un revenu. */
export function isInternalTransfer(label: string): boolean {
  return INTERNAL_TRANSFER.test(fold(label))
}

export function guessIncomeType(label: string): { type: IncomeType; monthly: boolean } {
  const text = fold(label)
  if (/SALAIRE|\bPAIE\b|REMUNERATION/.test(text)) return { type: 'salary', monthly: true }
  if (/\bCAF\b|ALLOCATION|FRANCE TRAVAIL|POLE EMPLOI|CPAM|RETRAITE|PRIME ACTIVITE/.test(text)) return { type: 'benefits', monthly: false }
  if (/LOYER|LOCATAIRE/.test(text)) return { type: 'rental', monthly: false }
  if (/REMBOURSEMENT|\bREMB\b/.test(text)) return { type: 'reimbursement', monthly: false }
  return { type: 'other', monthly: false }
}

export type PaymentGuess = 'card' | 'transfer' | 'cash' | 'check' | 'direct_debit' | 'other'

export function guessPaymentMethod(label: string): PaymentGuess {
  const text = fold(label)
  if (/^(CARTE|PAIEMENT CB|PAIEMENT PAR CARTE|CB)\b/.test(text)) return 'card'
  if (/\bPRLV\b|PRELEVEMENT/.test(text)) return 'direct_debit'
  if (/\bVIR\b|VIREMENT/.test(text)) return 'transfer'
  if (/CHEQUE|\bCHQ\b/.test(text)) return 'check'
  if (/RETRAIT|\bDAB\b/.test(text)) return 'cash'
  return 'other'
}

/** Ce que le foyer a déjà rangé : commerçant → catégorie la plus fréquente. */
export interface HistoryIndex {
  byKey: Map<string, Map<string, number>>
  byFirstWord: Map<string, Map<string, number>>
}

function firstWord(key: string): string | null {
  const word = key.split(' ')[0] ?? ''
  return word.length >= 4 ? word : null
}

function bump(map: Map<string, Map<string, number>>, key: string, categoryId: string) {
  const counts = map.get(key) ?? new Map<string, number>()
  counts.set(categoryId, (counts.get(categoryId) ?? 0) + 1)
  map.set(key, counts)
}

export function buildHistoryIndex(expenses: Pick<Expense, 'merchant' | 'categoryId' | 'categoryPending'>[]): HistoryIndex {
  const index: HistoryIndex = { byKey: new Map(), byFirstWord: new Map() }
  for (const e of expenses) {
    // Une catégorie posée par défaut à l'import n'apprend rien (sinon « Autres » finirait par s'imposer).
    if (!e.merchant || e.categoryPending) continue
    const key = merchantKey(e.merchant)
    if (!key) continue
    bump(index.byKey, key, e.categoryId)
    const word = firstWord(key)
    if (word) bump(index.byFirstWord, word, e.categoryId)
  }
  return index
}

const mostFrequent = (counts: Map<string, number> | undefined) => (counts ? [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] : undefined)

function categoryIdByName(name: string, categories: Category[]): string | null {
  const wanted = fold(name)
  return categories.find((c) => c.kind === 'expense' && !c.archived && fold(c.name) === wanted)?.id ?? null
}

/**
 * Catégorie probable d'une dépense : d'abord la catégorie déjà choisie à l'import pour ce
 * commerçant, puis ce que le foyer a déjà fait, puis les règles de commerçants courants. `none` = à choisir.
 */
export function suggestCategory(label: string, history: HistoryIndex, categories: Category[], rules: CategoryRules = {}): { categoryId: string | null; source: Suggestion } {
  const key = merchantKey(label)
  const usable = (id: string | undefined) => (id && categories.some((c) => c.id === id && !c.archived) ? id : null)

  // Ce que le foyer a déjà choisi pour ce commerçant à l'import passe avant tout le reste.
  const remembered = usable(rules[key])
  if (remembered) return { categoryId: remembered, source: 'memory' }
  const word = firstWord(key)
  if (word) {
    const candidates = new Set(Object.entries(rules).filter(([k]) => firstWord(k) === word).map(([, id]) => id))
    const similarMemory = candidates.size === 1 ? usable([...candidates][0]) : null
    if (similarMemory) return { categoryId: similarMemory, source: 'memory' }
  }

  const exact = usable(mostFrequent(history.byKey.get(key)))
  if (exact) return { categoryId: exact, source: 'history' }
  const similar = word ? usable(mostFrequent(history.byFirstWord.get(word))) : null
  if (similar) return { categoryId: similar, source: 'history' }

  const padded = ` ${key} `
  for (const [name, keywords] of Object.entries(RULES)) {
    if (keywords.some((k) => padded.includes(` ${k} `))) {
      const id = categoryIdByName(name, categories)
      if (id) return { categoryId: id, source: 'rule' }
    }
  }
  return { categoryId: null, source: 'none' }
}

/** Mémoire des versements au budget commun : expéditeur du virement (`merchantKey`) → membre du foyer. */
export type ContributionRules = Record<string, string>

export function rememberContributions(rows: { label: string; memberId: string | null }[], existing: ContributionRules = {}): ContributionRules {
  const rules: ContributionRules = { ...existing }
  for (const { label, memberId } of rows) {
    const key = merchantKey(label)
    if (!key) continue
    delete rules[key]
    if (memberId) rules[key] = memberId
  }
  const keys = Object.keys(rules)
  for (const old of keys.slice(0, Math.max(0, keys.length - MAX_RULES))) delete rules[old]
  return rules
}

export interface ContributionClass {
  /** Personne CONFIRMÉE : règle retenue après un choix de l'utilisateur, sans conflit avec le libellé. */
  confirmed: string | null
  /** Personnes possibles (prénom lu dans le libellé, montant égal au versement prévu, règle en conflit) : à confirmer, jamais attribuées seules. */
  suggested: string[]
}

/**
 * Qui a fait ce virement reçu ? Une attribution n'est AUTOMATIQUE que si l'utilisateur l'a déjà confirmée pour cet
 * expéditeur (mémoire) et que le libellé ne dit pas autre chose. Un prénom dans le libellé ou un montant égal au
 * versement prévu ne font que SUGGÉRER : l'opération attend alors une confirmation, jamais d'attribution silencieuse.
 */
export function classifyContribution(
  label: string,
  amountCents: number,
  members: { uid: string; displayName: string }[],
  plannedCommon: Record<string, number>,
  memory: ContributionRules = {},
): ContributionClass {
  const words = new Set(fold(label).replace(/[^A-Z0-9 ]+/g, ' ').split(/\s+/))
  const byName = members.filter((m) => {
    const first = fold(m.displayName).replace(/[^A-Z0-9 ]+/g, ' ').trim().split(/\s+/)[0]
    return first && first.length >= 3 && words.has(first)
  })
  const remembered = memory[merchantKey(label)]
  if (remembered && members.some((m) => m.uid === remembered)) {
    // La règle retenue passe, sauf si le libellé cite une autre personne : mauvaise attribution à éviter.
    if (byName.length === 0 || byName.some((m) => m.uid === remembered)) return { confirmed: remembered, suggested: [] }
    return { confirmed: null, suggested: [remembered, ...byName.map((m) => m.uid)] }
  }
  const byAmount = amountCents > 0 ? members.filter((m) => plannedCommon[m.uid] === amountCents) : []
  const suggested = [...new Set([...byName.map((m) => m.uid), ...(byName.length === 0 ? byAmount.map((m) => m.uid) : [])])]
  return { confirmed: null, suggested }
}
