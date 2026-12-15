import type { Cents } from '@/types'
import { formatCents } from './money'

/** Une opération lue dans un relevé : montant signé, négatif pour une dépense. */
export interface StatementRow {
  date: Date
  label: string
  amountCents: Cents
  /** Référence bancaire de l'opération quand le relevé en donne une (identifie l'opération sans ambiguïté). */
  reference?: string
  /** Solde après l'opération quand le relevé le donne : sert au contrôle de cohérence, jamais de montant. */
  balanceCents?: Cents
  /**
   * Lectures possibles quand le montant est ambigu (« 12,345 » : 12,35 € ou 12 345 € ?) : l'utilisateur choisit,
   * rien n'est deviné. `amountCents` porte alors la première proposition.
   */
  ambiguous?: Cents[]
}

/** Ce que le relevé dit de lui-même, hors opérations. */
export interface StatementInfo {
  /** Compte lu dans l'en-tête (numéro, IBAN) : fait partie de l'empreinte anti-doublon. */
  accountHint?: string
  openingBalanceCents?: Cents
  closingBalanceCents?: Cents
}

export type ParseResult = { ok: true; rows: StatementRow[]; skipped: number; info: StatementInfo } | { ok: false; error: string }

const MAX_ROWS = 5000

/**
 * Les banques françaises exportent en UTF-8, en Windows-1252 ou en UTF-16 (Excel « Texte Unicode ») :
 * on lit le BOM, puis on reconnaît l'UTF-16 sans BOM à ses octets nuls, sinon UTF-8, sinon Windows-1252.
 */
export function decodeStatement(bytes: ArrayBuffer): string {
  const view = new Uint8Array(bytes)
  let text: string
  if (view[0] === 0xff && view[1] === 0xfe) text = new TextDecoder('utf-16le').decode(view.subarray(2))
  else if (view[0] === 0xfe && view[1] === 0xff) text = new TextDecoder('utf-16be').decode(view.subarray(2))
  else if (looksLikeUtf16(view)) text = new TextDecoder(view[0] === 0 ? 'utf-16be' : 'utf-16le').decode(view)
  else {
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(view)
    } catch {
      text = new TextDecoder('windows-1252').decode(view)
    }
  }
  return text.replace(/^\uFEFF/, '')
}

/** UTF-16 sans BOM : du texte latin y alterne un octet utile et un octet nul. */
function looksLikeUtf16(view: Uint8Array): boolean {
  const n = Math.min(view.length, 400)
  if (n < 8) return false
  let evenNul = 0
  let oddNul = 0
  for (let i = 0; i < n; i++) {
    if (view[i] === 0) {
      if (i % 2 === 0) evenNul++
      else oddNul++
    }
  }
  return Math.max(evenNul, oddNul) / (n / 2) > 0.4 && Math.min(evenNul, oddNul) / (n / 2) < 0.1
}

const strip = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .trim()

function splitLine(line: string, separator: string): string[] {
  const cells: string[] = []
  let current = ''
  let quoted = false
  for (let i = 0; i < line.length; i++) {
    const char = line[i]!
    if (char === '"') {
      if (quoted && line[i + 1] === '"') {
        current += '"'
        i++
      } else quoted = !quoted
    } else if (char === separator && !quoted) {
      cells.push(current.trim())
      current = ''
    } else current += char
  }
  cells.push(current.trim())
  return cells
}

/** Séparateur qui donne le nombre de colonnes le plus régulier (≥ 3) sur l'ensemble du fichier. */
function detectSeparator(lines: string[]): string | null {
  let best: { separator: string; score: number } | null = null
  for (const separator of [';', '\t', ',']) {
    // Seules les lignes de tableau comptent : titres et soldes de la banque n'ont qu'une colonne.
    const counts = new Map<number, number>()
    for (const line of lines.slice(0, 60)) {
      const n = splitLine(line, separator).length
      if (n >= 3) counts.set(n, (counts.get(n) ?? 0) + 1)
    }
    const [, score] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0] ?? [0, 0]
    if (score > (best?.score ?? 0)) best = { separator, score }
  }
  return best?.separator ?? null
}

/** « 24/09/2026 », « 24-09-26 », « 2026-09-24 », avec ou sans heure : date locale à midi, ou null si invalide. */
export function parseStatementDate(raw: string, options: { excelSerials?: boolean } = {}): Date | null {
  const text = raw.trim().replace(/^n:/, '')
  // Excel stocke parfois une date comme un nombre de jours depuis le 30/12/1899 (cellule non formatée en date).
  if (options.excelSerials && /^\d{5}(\.\d+)?$/.test(text)) {
    const serial = Math.floor(Number(text))
    if (serial >= 32874 && serial <= 73050) {
      const d = new Date(Date.UTC(1899, 11, 30 + serial))
      return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 12)
    }
  }
  let day: number, month: number, year: number
  let match = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})(?!\d)/.exec(text)
  if (match) {
    day = Number(match[1])
    month = Number(match[2])
    year = match[3]!.length === 2 ? 2000 + Number(match[3]) : Number(match[3])
  } else if ((match = /^(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})(?!\d)/.exec(text))) {
    year = Number(match[1])
    month = Number(match[2])
    day = Number(match[3])
  } else return null
  const date = new Date(year, month - 1, day, 12)
  const valid = date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
  return valid && year >= 1990 && year <= 2100 ? date : null
}

export interface ParsedAmount {
  cents: Cents
  /** Plusieurs lectures plausibles : à faire choisir à l'utilisateur (la première est proposée par défaut). */
  alternatives?: Cents[]
}

/**
 * Lecture d'un montant, sans rien deviner de ce qui est ambigu. « -1 234,56 », « 1.234,56 », « (12,50) », « 12,50- »,
 * « 12.5 € » sont sûrs ; « 12,345 » ou « 1.234 » (un séparateur suivi de trois chiffres : milliers ou décimales ?)
 * renvoient les deux lectures. Un nombre Excel est lu tel quel (`n:12.345`, voir `cellToText`).
 */
export function parseAmountDetailed(raw: string): ParsedAmount | null {
  if (raw.startsWith('n:')) {
    const n = Number(raw.slice(2))
    if (!Number.isFinite(n)) return null
    const exact = Math.round(n * 100)
    // Plus de deux décimales : jamais un montant bancaire. Arrondi, ou erreur de séparateur de milliers ?
    if (Math.abs(n * 100 - exact) > 1e-6) return { cents: exact, alternatives: [exact, Math.round(n * 1000) * 100] }
    return { cents: exact }
  }
  let text = raw.replace(/[\s\u00a0\u202f]/g, '').replace(/[€$£]|eur(os?)?/gi, '')
  if (!text) return null
  let negative = false
  if (/^\(.*\)$/.test(text)) {
    negative = true
    text = text.slice(1, -1)
  }
  if (text.endsWith('-')) {
    negative = true
    text = text.slice(0, -1)
  }
  if (text.startsWith('-')) {
    negative = !negative
    text = text.slice(1)
  } else if (text.startsWith('+')) text = text.slice(1)
  const sign = (cents: number) => (negative ? -cents : cents)

  const lastComma = text.lastIndexOf(',')
  const lastDot = text.lastIndexOf('.')
  if (lastComma >= 0 && lastDot >= 0) {
    const decimal = lastComma > lastDot ? ',' : '.'
    const thousands = decimal === ',' ? '.' : ','
    text = text.split(thousands).join('').replace(decimal, '.')
  } else if (lastComma >= 0 || lastDot >= 0) {
    const separator = lastComma >= 0 ? ',' : '.'
    const parts = text.split(separator)
    // Un seul séparateur suivi de trois chiffres, précédé d'au plus trois : milliers (1 234) ou décimales (1,234) ?
    if (parts.length === 2 && /^\d{1,3}$/.test(parts[0]!) && /^\d{3}$/.test(parts[1]!)) {
      const asThousands = Number(parts.join('')) * 100
      const asDecimals = Math.round(Number(`${parts[0]}.${parts[1]}`) * 100)
      return { cents: sign(asDecimals), alternatives: [sign(asDecimals), sign(asThousands)] }
    }
    if (parts.length > 2) {
      // Plusieurs séparateurs identiques : forcément des milliers (1.234.567).
      if (!parts.slice(1).every((p) => /^\d{3}$/.test(p)) || !/^\d{1,3}$/.test(parts[0]!)) return null
      text = parts.join('')
    } else text = text.replace(separator, '.')
  }
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return null
  return { cents: sign(Math.round(Number(text) * 100)) }
}

/** Montant en centimes signés, ou null. Un montant ambigu renvoie sa première lecture : voir `parseAmountDetailed`. */
export function parseStatementAmount(raw: string): Cents | null {
  return parseAmountDetailed(raw)?.cents ?? null
}

interface Columns {
  date: number
  label: number
  amount: number | null
  debit: number | null
  credit: number | null
  /** Colonne « Sens » (D/C, Débit/Crédit) : le montant est alors en valeur absolue. */
  sense: number | null
  reference: number | null
  balance: number | null
}

const startsWithAny = (cell: string, words: string[]) => words.some((w) => cell === w || cell.startsWith(`${w} `) || cell.startsWith(`${w}(`))

/** Sens d'une opération d'après une cellule « Sens » : -1 débit, +1 crédit, null si non reconnu. */
export function senseSign(cell: string): -1 | 1 | null {
  const c = strip(cell).replace(/[^a-z+-]/g, '')
  if (['d', 'db', 'debit', 'deb', 'sortie', 'out', '-', 'dr'].includes(c)) return -1
  if (['c', 'cr', 'credit', 'cred', 'entree', 'in', '+'].includes(c)) return 1
  return null
}

function findColumns(header: string[]): Columns | null {
  const cells = header.map(strip)
  const index = (predicate: (cell: string) => boolean) => cells.findIndex(predicate)

  const date =
    index((c) => c.startsWith('date') && c.includes('operation')) >= 0
      ? index((c) => c.startsWith('date') && c.includes('operation'))
      : index((c) => c === 'date' || startsWithAny(c, ['date', 'booking date', 'transaction date', 'completed date', 'started date']))
  const balance = index((c) => /^(solde|balance)/.test(c))
  const reference = index((c) => /^(ref(erence)?\b|n[°o]? ?(d.?)?(operation|transaction)|numero (d.?)?(operation|transaction)|id (de )?(l.?)?(operation|transaction)|transaction id)/.test(c))
  const sense = index((c) => ['sens', 'd/c', 'dc', 'debit/credit', 'cr/db', 'db/cr', 'sens operation', 'sens de l operation'].includes(c))
  const label = index((c, ) => !c.startsWith('date') && !/^(solde|balance|ref)/.test(c) && /libelle|description|intitule|label|detail|motif|operation|merchant|beneficiaire|payee/.test(c) && !/^(n[°o]? ?(d.?)?operation|numero)/.test(c))
  const debit = index((c) => startsWithAny(c, ['debit', 'sortie', 'debit euros', 'debit eur']))
  const credit = index((c) => startsWithAny(c, ['credit', 'entree', 'credit euros', 'credit eur']))
  const amount = index((c) => !c.startsWith('date') && /^(montant|amount|somme|valeur)/.test(c))

  if (date < 0 || label < 0) return null
  if (amount < 0 && debit < 0 && credit < 0) return null
  const opt = (n: number) => (n >= 0 ? n : null)
  return { date, label, amount: opt(amount), debit: opt(debit), credit: opt(credit), sense: opt(sense), reference: opt(reference), balance: opt(balance) }
}

/** Solde courant d'après deux colonnes numériques : `balance[i] = balance[i-1] + amount[i]` (ou l'inverse si le relevé est du plus récent au plus ancien). */
function runningBalanceScore(table: string[][], amountCol: number, balanceCol: number): number {
  const parsed = table.map((r) => ({ a: parseStatementAmount(r[amountCol] ?? ''), b: parseStatementAmount(r[balanceCol] ?? '') })).filter((p) => p.a !== null && p.b !== null) as { a: number; b: number }[]
  if (parsed.length < 3) return 0
  let ascending = 0
  let descending = 0
  for (let i = 1; i < parsed.length; i++) {
    if (parsed[i]!.b - parsed[i - 1]!.b === parsed[i]!.a) ascending++
    if (parsed[i - 1]!.b - parsed[i]!.b === parsed[i - 1]!.a) descending++
  }
  return Math.max(ascending, descending) / (parsed.length - 1)
}

type Guess = { columns: Columns } | { error: string } | null

/**
 * Sans en-tête reconnu : colonne de dates, colonne la plus textuelle, et ses colonnes de montants. Plusieurs colonnes
 * numériques : un solde courant est reconnu à sa cohérence avec le montant et n'est JAMAIS pris pour le montant ;
 * si on ne peut pas trancher, on bloque et on le dit plutôt que de deviner.
 */
function guessColumns(rows: string[][], options: { excelSerials?: boolean } = {}): Guess {
  const width = Math.max(...rows.map((r) => r.length))
  const sample = rows.slice(0, 40)
  const share = (test: (cell: string) => boolean, col: number) => sample.filter((r) => test(r[col] ?? '')).length / sample.length
  const dateCols = Array.from({ length: width }, (_, c) => c).filter((c) => share((v) => parseStatementDate(v, options) !== null, c) > 0.8)
  const numberCols = Array.from({ length: width }, (_, c) => c).filter((c) => !dateCols.includes(c) && share((v) => v === '' || parseStatementAmount(v) !== null, c) > 0.8 && share((v) => v !== '', c) > 0.1)
  if (dateCols.length === 0 || numberCols.length === 0) return null
  const used = new Set([...dateCols, ...numberCols])
  const label = Array.from({ length: width }, (_, c) => c)
    .filter((c) => !used.has(c))
    .sort((a, b) => sample.reduce((s, r) => s + (r[b]?.length ?? 0), 0) - sample.reduce((s, r) => s + (r[a]?.length ?? 0), 0))[0]
  if (label === undefined) return null
  const base = { date: dateCols[0]!, label, sense: null, reference: null }

  if (numberCols.length === 1) return { columns: { ...base, amount: numberCols[0]!, debit: null, credit: null, balance: null } }

  // Débit / crédit : deux colonnes jamais remplies ensemble.
  const [first, second] = numberCols.slice(-2)
  const exclusive = numberCols.length === 2 && sample.every((r) => !((r[first!] ?? '') !== '' && (r[second!] ?? '') !== ''))
  if (exclusive) return { columns: { ...base, amount: null, debit: first!, credit: second!, balance: null } }

  // Montant + solde courant : le solde est la colonne qui « se cumule » avec l'autre.
  for (const amountCol of numberCols) {
    for (const balanceCol of numberCols) {
      if (amountCol !== balanceCol && runningBalanceScore(sample, amountCol, balanceCol) >= 0.8) {
        const others = numberCols.filter((c) => c !== amountCol && c !== balanceCol)
        if (others.length === 0) return { columns: { ...base, amount: amountCol, debit: null, credit: null, balance: balanceCol } }
      }
    }
  }
  return { error: 'Plusieurs colonnes de montants sans titres : impossible de savoir laquelle est le montant et laquelle est le solde, et rien n’est deviné. Réexportez le relevé avec sa ligne de titres (Date, Libellé, Montant, Solde) ou indiquez-les en tête de fichier.' }
}

/** Lit un relevé CSV (séparateur, en-tête et colonnes détectés automatiquement). */
export function parseBankCsv(text: string): ParseResult {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== '')
  if (lines.length < 2) return { ok: false, error: 'Le fichier est vide ou ne contient pas d’opérations.' }
  const separator = detectSeparator(lines)
  if (!separator) return { ok: false, error: 'Format non reconnu : ce fichier ne ressemble pas à un relevé CSV (au moins 3 colonnes attendues).' }
  return parseBankTable(lines.map((l) => splitLine(l, separator)))
}

const OPENING = /(ancien solde|solde (initial|precedent|de depart|d.ouverture|au debut)|opening balance|report)/
const CLOSING = /(nouveau solde|solde (final|de cloture|en fin|fin de periode)|closing balance)/
const ACCOUNT_IBAN = /\b([A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){3,7}(?: ?[A-Z0-9]{1,3})?)\b/
const ACCOUNT_NUMBER = /(?:compte|account)(?:\s+[a-zé]+){0,2}\s*:?\s*(?:n[°o]?\s*)?:?\s*(\d[\d ]{5,30}\d)/i

/** Compte et soldes d'ouverture / de clôture lus dans les lignes qui ne sont pas des opérations (en-tête et pied du relevé). */
function readStatementInfo(lines: string[][]): StatementInfo {
  const info: StatementInfo = {}
  for (const cells of lines) {
    const text = cells.join(' ')
    const iban = ACCOUNT_IBAN.exec(text.toUpperCase().replace(/\s+/g, ' '))
    if (iban && !info.accountHint) info.accountHint = iban[1]!.replace(/\s/g, '')
    const number = ACCOUNT_NUMBER.exec(text)
    if (number && !info.accountHint) info.accountHint = number[1]!.replace(/\s/g, '')
    const folded = strip(text)
    const kind = OPENING.test(folded) ? 'opening' : CLOSING.test(folded) ? 'closing' : null
    if (!kind) continue
    const amount = cells.map((c) => parseStatementAmount(c)).find((v, i) => v !== null && parseStatementDate(cells[i] ?? '') === null)
    if (amount === null || amount === undefined) continue
    if (kind === 'opening') info.openingBalanceCents ??= amount
    else info.closingBalanceCents ??= amount
  }
  return info
}

/**
 * Lit un relevé déjà découpé en lignes et colonnes (CSV ou feuille Excel) : en-tête et colonnes (date, libellé,
 * montant ou débit / crédit, sens, référence, solde) sont détectés automatiquement. Le solde n'est jamais lu comme
 * un montant ; un montant ambigu est signalé (`ambiguous`) au lieu d'être deviné.
 */
export function parseBankTable(rawTable: string[][], options: { excelSerials?: boolean } = {}): ParseResult {
  const table = rawTable.filter((cells) => cells.some((c) => c.trim() !== ''))
  if (table.length < 2) return { ok: false, error: 'Le fichier est vide ou ne contient pas d’opérations.' }

  let headerAt = -1
  let columns: Columns | null = null
  for (let i = 0; i < Math.min(table.length, 25) && !columns; i++) {
    columns = findColumns(table[i]!)
    if (columns) headerAt = i
  }
  if (!columns) {
    const guess = guessColumns(table, options)
    if (guess && 'error' in guess) return { ok: false, error: guess.error }
    columns = guess?.columns ?? null
  }
  if (!columns) {
    return { ok: false, error: 'Colonnes non reconnues : il faut au moins une date, un libellé et un montant (ou débit / crédit).' }
  }

  const body = table.slice(headerAt + 1)
  if (body.length > MAX_ROWS) return { ok: false, error: `Fichier trop volumineux (plus de ${MAX_ROWS} lignes). Importez-le par périodes.` }

  const rows: StatementRow[] = []
  const notOperations: string[][] = table.slice(0, Math.max(0, headerAt))
  let skipped = 0
  for (const cells of body) {
    const plain = (index: number | null) => (index === null ? '' : (cells[index] ?? '').replace(/^n:/, ''))
    const date = parseStatementDate(cells[columns.date] ?? '', options)
    let amount: Cents | null = null
    let ambiguous: Cents[] | undefined
    if (columns.amount !== null) {
      const parsed = parseAmountDetailed(cells[columns.amount] ?? '')
      if (parsed) {
        amount = parsed.cents
        ambiguous = parsed.alternatives
        // Colonne « Sens » : le montant est en valeur absolue, c'est elle qui donne le signe.
        const sense = columns.sense !== null ? senseSign(plain(columns.sense)) : null
        if (sense !== null) {
          amount = sense * Math.abs(amount)
          ambiguous = ambiguous?.map((a) => sense * Math.abs(a))
        }
      }
    } else {
      const debit = parseAmountDetailed(cells[columns.debit ?? -1] ?? '')
      const credit = parseAmountDetailed(cells[columns.credit ?? -1] ?? '')
      if (debit?.cents && credit?.cents) {
        // Débit ET crédit renseignés : on ne choisit pas à la place de l'utilisateur.
        amount = -Math.abs(debit.cents)
        ambiguous = [-Math.abs(debit.cents), Math.abs(credit.cents)]
      } else if (debit?.cents) {
        amount = -Math.abs(debit.cents)
        ambiguous = debit.alternatives?.map((a) => -Math.abs(a))
      } else if (credit?.cents) {
        amount = Math.abs(credit.cents)
        ambiguous = credit.alternatives?.map((a) => Math.abs(a))
      }
    }
    const label = plain(columns.label).replace(/\s+/g, ' ').trim()
    if (!date || !amount || !label) {
      skipped++
      notOperations.push(cells)
      continue
    }
    const row: StatementRow = { date, label, amountCents: amount }
    if (ambiguous && ambiguous.length > 1) row.ambiguous = ambiguous
    const reference = plain(columns.reference).trim()
    if (reference) row.reference = reference.slice(0, 60)
    const balance = columns.balance !== null ? parseStatementAmount(cells[columns.balance] ?? '') : null
    if (balance !== null) row.balanceCents = balance
    rows.push(row)
  }
  if (rows.length === 0) return { ok: false, error: 'Aucune opération exploitable dans ce fichier.' }
  return { ok: true, rows, skipped, info: readStatementInfo(notOperations) }
}

export interface BalanceCheck {
  /** `unknown` : le relevé ne donne aucun solde ; `ok` : tout concorde ; `mismatch` : écart à signaler avant validation. */
  status: 'ok' | 'mismatch' | 'unknown'
  /** Somme des opérations lues − variation des soldes du relevé (0 si ok). */
  gapCents: Cents
  detail: string
}

/**
 * Contrôle de cohérence : la somme des débits et crédits lus est comparée aux soldes du relevé (solde d'ouverture et
 * de clôture, ou solde courant ligne à ligne) quand ils sont présents. Un écart est signalé AVANT l'import.
 */
export function checkStatementBalances(rows: StatementRow[], info: StatementInfo): BalanceCheck {
  const total = rows.reduce((t, r) => t + r.amountCents, 0)
  if (info.openingBalanceCents !== undefined && info.closingBalanceCents !== undefined) {
    const expected = info.closingBalanceCents - info.openingBalanceCents
    const gap = total - expected
    return gap === 0
      ? { status: 'ok', gapCents: 0, detail: 'La somme des opérations correspond à la variation du solde du relevé.' }
      : { status: 'mismatch', gapCents: gap, detail: `Les opérations lues totalisent ${formatCents(total)} mais le solde du relevé a varié de ${formatCents(expected)}.` }
  }
  const withBalance = rows.filter((r) => r.balanceCents !== undefined)
  if (withBalance.length >= 3 && withBalance.length >= rows.length * 0.8) {
    const check = (ordered: StatementRow[]) => {
      let breaks = 0
      let firstGap = 0
      for (let i = 1; i < ordered.length; i++) {
        const gap = ordered[i]!.balanceCents! - ordered[i - 1]!.balanceCents! - ordered[i]!.amountCents
        if (gap !== 0) {
          breaks++
          if (firstGap === 0) firstGap = -gap
        }
      }
      return { breaks, firstGap }
    }
    const asIs = check(withBalance)
    const reversed = check([...withBalance].reverse())
    const best = asIs.breaks <= reversed.breaks ? asIs : reversed
    return best.breaks === 0
      ? { status: 'ok', gapCents: 0, detail: 'Les soldes du relevé se suivent exactement, opération après opération.' }
      : { status: 'mismatch', gapCents: best.firstGap, detail: `${best.breaks} opération${best.breaks > 1 ? 's' : ''} ne ${best.breaks > 1 ? 'suivent' : 'suit'} pas le solde du relevé (opération manquante, en trop ou mal lue).` }
  }
  return { status: 'unknown', gapCents: 0, detail: 'Le relevé ne donne pas de solde : la cohérence ne peut pas être vérifiée.' }
}
