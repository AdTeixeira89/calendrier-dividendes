import type { DocumentData, Firestore } from 'firebase-admin/firestore'
import { FieldValue } from 'firebase-admin/firestore'
import { cleanBankLabel } from './shared/cleanLabel.js'
import { FILE_FIELD, privateFilePath, sharedFilePath, type FileBucket } from './audit.js'

/**
 * Migration « confidentialité » : le personnel quitte les collections partagées du foyer pour l'espace privé
 * de son propriétaire. Idempotente (relançable sans risque), sans perte : chaque donnée déplacée garde son
 * identifiant et ses champs. Un rapport lisible est écrit pour chaque membre, sur ce qui le concerne.
 */

type Data = DocumentData
type Kind = 'expenses' | 'incomes' | 'savingsGoals' | 'documents'

export const MIGRATION_VERSION = 1

const PRIVATE_NAME: Record<Kind, string> = {
  expenses: 'privateExpenses',
  incomes: 'privateIncomes',
  savingsGoals: 'privateSavingsGoals',
  documents: 'privateDocuments',
}

export interface MemberReport {
  version: number
  at: string
  /** Ce qui est devenu privé, par type. */
  moved: Record<Kind | 'subscriptions' | 'recurringIncomes', number>
  /** Fichiers (tickets, documents) déplacés dans son espace privé. */
  files: number
  /** Libellés bancaires nettoyés (numéros de carte, références…). */
  cleanedLabels: number
  /** Ce qui reste partagé avec le foyer, par type. */
  stayedShared: Record<Kind, number>
  /** Mémoire de classement des imports reprise dans son espace privé. */
  importMemory: boolean
  lines: string[]
}

export interface MigrationReport {
  version: number
  at: string
  members: Record<string, MemberReport>
  /** Entrées du journal du foyer dont le détail a été effacé (donnée devenue privée ou libellé brut). */
  auditRedacted: number
  /** Données déplacées mais dont certains champs ne respectent pas le schéma strict (à revoir à la prochaine modification). */
  needsReview: number
}

const emptyMoved = (): MemberReport['moved'] => ({ expenses: 0, incomes: 0, savingsGoals: 0, documents: 0, subscriptions: 0, recurringIncomes: 0 })
const emptyShared = (): MemberReport['stayedShared'] => ({ expenses: 0, incomes: 0, savingsGoals: 0, documents: 0 })

const EXPENSE_KEYS = ['householdId', 'createdBy', 'createdAt', 'updatedBy', 'updatedAt', 'amountCents', 'date', 'categoryId', 'merchant', 'paymentMethod', 'memberId', 'scope', 'kind', 'note', 'receiptPath', 'recurrenceId', 'source', 'business', 'categoryPending', 'autoCopy', 'recurringDay', 'account']
const INCOME_KEYS = ['householdId', 'createdBy', 'createdAt', 'updatedBy', 'updatedAt', 'amountCents', 'date', 'type', 'label', 'memberId', 'scope', 'frequency', 'note', 'recurrenceId', 'refundCategoryId']
const GOAL_KEYS = ['householdId', 'createdBy', 'createdAt', 'updatedBy', 'updatedAt', 'name', 'icon', 'color', 'targetCents', 'currentCents', 'targetDate', 'plannedMonthlyCents', 'archived', 'scope', 'memberId']
const DOC_KEYS = ['householdId', 'createdBy', 'createdAt', 'updatedBy', 'updatedAt', 'name', 'kind', 'storagePath', 'mimeType', 'sizeBytes']
const ALLOWED: Record<Kind, string[]> = { expenses: EXPENSE_KEYS, incomes: INCOME_KEYS, savingsGoals: GOAL_KEYS, documents: DOC_KEYS }

const PAYMENT = ['card', 'transfer', 'cash', 'check', 'direct_debit', 'other']
const EXPENSE_KINDS = ['one_off', 'recurring', 'exceptional']
const INCOME_TYPES = ['salary', 'bonus', 'overtime', 'benefits', 'rental', 'secondary', 'reimbursement', 'contribution', 'other']
const FREQUENCIES = ['monthly', 'yearly', 'one_off']
const DOC_KINDS = ['receipt', 'invoice', 'statement', 'contract', 'other']

const text = (value: unknown, max: number): string | null => (typeof value === 'string' && value.length > 0 ? value.slice(0, max) : null)
const cents = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : null)

/** Ramène un document ancien au schéma strict (champs inconnus retirés, types corrigés) sans toucher aux montants valides. */
export function normalizeDoc(kind: Kind, data: Data, owner: string | null, shared: boolean): { data: Data; cleanedLabel: boolean; valid: boolean } {
  const out: Data = {}
  for (const key of ALLOWED[kind]) if (data[key] !== undefined) out[key] = data[key]
  let cleanedLabel = false
  let valid = true

  if (kind === 'expenses') {
    out.amountCents = cents(out.amountCents) ?? 0
    if (!(out.amountCents > 0)) valid = false
    if (!PAYMENT.includes(out.paymentMethod)) out.paymentMethod = 'other'
    if (!EXPENSE_KINDS.includes(out.kind)) out.kind = 'one_off'
    out.merchant = text(out.merchant, 120)
    out.note = text(out.note, 280)
    // Un libellé bancaire importé est nettoyé avant d'être conservé : plus de numéro de carte ni de référence.
    if (out.source === 'import' && out.note) {
      const cleaned = cleanBankLabel(out.note as string)
      if (cleaned !== out.note) cleanedLabel = true
      out.note = cleaned
    }
    if (!text(out.categoryId, 128)) valid = false
    if (!out.date) valid = false
    if (shared) delete out.business
  } else if (kind === 'incomes') {
    out.amountCents = cents(out.amountCents) ?? 0
    if (!(out.amountCents > 0)) valid = false
    if (!INCOME_TYPES.includes(out.type)) out.type = 'other'
    if (!FREQUENCIES.includes(out.frequency)) out.frequency = 'one_off'
    out.label = text(out.label, 120)
    out.note = text(out.note, 280)
    if (typeof data.id === 'string' && data.id.startsWith('imp_') && out.note) out.note = cleanBankLabel(out.note as string)
    if (!out.date) valid = false
  } else if (kind === 'savingsGoals') {
    out.name = text(out.name, 80) ?? 'Épargne'
    out.icon = text(out.icon, 40) ?? 'piggy-bank'
    out.color = text(out.color, 40) ?? 'saving'
    for (const k of ['targetCents', 'currentCents', 'plannedMonthlyCents']) out[k] = Math.max(0, cents(out[k]) ?? 0)
    out.archived = Boolean(out.archived)
    if (out.targetDate === undefined) out.targetDate = null
  } else {
    out.name = text(out.name, 120) ?? 'Document'
    if (!DOC_KINDS.includes(out.kind)) out.kind = 'other'
    out.mimeType = text(out.mimeType, 100) ?? 'application/octet-stream'
    out.sizeBytes = Math.max(0, cents(out.sizeBytes) ?? 0)
    if (!text(out.storagePath, 300)) valid = false
  }

  if (owner) {
    // Espace privé : donnée personnelle de son propriétaire.
    if (kind !== 'documents') out.scope = 'personal'
    if (kind !== 'documents') out.memberId = owner
  } else if (kind === 'expenses' || kind === 'incomes') {
    out.scope = 'shared'
  }
  return { data: out, cleanedLabel, valid }
}

/** Propriétaire d'une donnée personnelle : la personne désignée, à défaut celle qui l'a saisie. */
export const ownerOf = (data: Data): string | null => (typeof data.memberId === 'string' && data.memberId ? data.memberId : typeof data.createdBy === 'string' ? data.createdBy : null)

/** Le document normalisé diffère-t-il de l'original ? (champ absent ≡ null ; `id` n'est pas un champ.) */
function differs(raw: Data, next: Data): boolean {
  for (const key of new Set([...Object.keys(raw), ...Object.keys(next)])) {
    if (key === 'id') continue
    const a = raw[key] ?? null
    const b = next[key] ?? null
    if (JSON.stringify(a) !== JSON.stringify(b)) return true
  }
  return false
}

const baseName = (path: string) => path.split('/').pop() ?? path

/** Déplace le fichier d'une donnée dans l'espace privé de son propriétaire ; false si rien à déplacer ou si le fichier est introuvable. */
async function moveFile(bucket: FileBucket, householdId: string, kind: Kind, data: Data, owner: string): Promise<boolean> {
  const spec = FILE_FIELD[kind]
  const path = spec && (data[spec.field] as string | null | undefined)
  if (!spec || !path || !path.startsWith(sharedFilePath(householdId, spec.folder, ''))) return false
  const target = privateFilePath(householdId, owner, spec.folder, baseName(path))
  try {
    await bucket.file(path).move(target)
    data[spec.field] = target
    return true
  } catch {
    // Fichier déjà déplacé (relance) ou absent : la donnée est tout de même rendue privée.
    data[spec.field] = target
    return false
  }
}

async function chunked(db: Firestore, ops: ((batch: FirebaseFirestore.WriteBatch) => void)[]): Promise<void> {
  for (let i = 0; i < ops.length; i += 400) {
    const batch = db.batch()
    for (const op of ops.slice(i, i + 400)) op(batch)
    await batch.commit()
  }
}

const frenchLines = (r: MemberReport): string[] => {
  const lines: string[] = []
  const m = r.moved
  const label: Record<keyof MemberReport['moved'], string> = { expenses: 'dépense(s)', incomes: 'revenu(s)', savingsGoals: 'objectif(s) d’épargne', documents: 'document(s)', subscriptions: 'ancien(s) abonnement(s)', recurringIncomes: 'ancien(s) revenu(s) fixe(s)' }
  const moved = (Object.keys(m) as (keyof typeof m)[]).filter((k) => m[k] > 0).map((k) => `${m[k]} ${label[k]}`)
  lines.push(moved.length > 0 ? `Devenu privé, visible par vous seul : ${moved.join(', ')}.` : 'Rien de vos données n’a eu besoin d’être rendu privé.')
  if (r.files > 0) lines.push(`${r.files} fichier(s) (tickets, documents) déplacé(s) dans votre espace privé.`)
  if (r.cleanedLabels > 0) lines.push(`${r.cleanedLabels} libellé(s) bancaire(s) nettoyé(s) : numéros de carte et références retirés.`)
  if (r.importMemory) lines.push('Votre mémoire de classement des relevés est désormais privée.')
  const s = r.stayedShared
  const stayed = (Object.keys(s) as (keyof typeof s)[]).filter((k) => s[k] > 0).map((k) => `${s[k]} ${label[k]}`)
  if (stayed.length > 0) lines.push(`Reste partagé avec le foyer : ${stayed.join(', ')}.`)
  return lines
}

/** Verrou : une seule migration à la fois par foyer ; « terminée » = rien à refaire. */
async function acquire(db: Firestore, householdId: string, now: Date): Promise<'go' | 'done' | 'busy'> {
  const ref = db.collection('households').doc(householdId).collection('settings').doc('privacyMigration')
  const snap = await ref.get()
  const data = snap.data()
  if (snap.exists && data?.status === 'done' && data?.version >= MIGRATION_VERSION) return 'done'
  if (snap.exists && data?.status === 'running' && now.getTime() - (data.startedAt?.toMillis?.() ?? 0) < 10 * 60_000) return 'busy'
  await ref.set({ status: 'running', version: MIGRATION_VERSION, startedAt: new Date(now) })
  return 'go'
}

export type MigrationOutcome = { status: 'done' | 'busy' | 'migrated'; report?: MigrationReport }

export async function migrateHousehold(db: Firestore, bucket: FileBucket, householdId: string, now: Date = new Date()): Promise<MigrationOutcome> {
  const gate = await acquire(db, householdId, now)
  if (gate !== 'go') return { status: gate }
  try {
    return await runMigration(db, bucket, householdId, now)
  } catch (error) {
    // On libère le verrou : une nouvelle tentative reprend (la migration est idempotente).
    await db.collection('households').doc(householdId).collection('settings').doc('privacyMigration').set({ status: 'failed', version: MIGRATION_VERSION, failedAt: new Date(now) })
    throw error
  }
}

async function runMigration(db: Firestore, bucket: FileBucket, householdId: string, now: Date): Promise<MigrationOutcome> {

  const household = db.collection('households').doc(householdId)
  const memberIds = (((await household.get()).data()?.memberIds as string[] | undefined) ?? []).filter(Boolean)
  const reports: Record<string, MemberReport> = {}
  const reportOf = (uid: string): MemberReport => (reports[uid] ??= { version: MIGRATION_VERSION, at: now.toISOString(), moved: emptyMoved(), files: 0, cleanedLabels: 0, stayedShared: emptyShared(), importMemory: false, lines: [] })
  for (const uid of memberIds) reportOf(uid)
  const migratedIds = new Set<string>()
  let needsReview = 0
  const ops: ((batch: FirebaseFirestore.WriteBatch) => void)[] = []

  // ---- 1. Données personnelles → espace privé du propriétaire ; le reste du partagé est remis au schéma.
  for (const kind of Object.keys(PRIVATE_NAME) as Kind[]) {
    const snap = await household.collection(kind).get()
    for (const doc of snap.docs) {
      const raw = { id: doc.id, ...doc.data() } as Data
      const owner = ownerOf(raw)
      const importedIncome = kind === 'incomes' && doc.id.startsWith('imp_') && raw.type !== 'contribution' && raw.scope !== 'personal'
      // Documents : privés par défaut (aucune notion de « personnel » avant) ; épargne, revenus, dépenses : selon leur portée.
      const toPrivate = owner !== null && (kind === 'documents' || raw.scope === 'personal' || importedIncome)
      if (toPrivate && owner) {
        const { data, cleanedLabel, valid } = normalizeDoc(kind, raw, kind === 'documents' ? null : owner, false)
        const r = reportOf(owner)
        if (await moveFile(bucket, householdId, kind, data, owner)) r.files++
        if (cleanedLabel) r.cleanedLabels++
        if (!valid) needsReview++
        r.moved[kind]++
        migratedIds.add(doc.id)
        ops.push((b) => {
          b.set(household.collection('members').doc(owner).collection(PRIVATE_NAME[kind]).doc(doc.id), data)
          b.delete(doc.ref)
        })
      } else {
        const { data, cleanedLabel, valid } = normalizeDoc(kind, raw, null, true)
        if (!valid) needsReview++
        const createdBy = typeof raw.createdBy === 'string' ? raw.createdBy : null
        if (createdBy) {
          reportOf(createdBy).stayedShared[kind]++
          if (cleanedLabel) reportOf(createdBy).cleanedLabels++
        }
        // Mise au schéma sur place seulement si quelque chose change réellement.
        if (differs(raw, data)) ops.push((b) => b.set(doc.ref, data))
      }
    }
  }

  // ---- 2. Épargne personnelle (portée « personal ») : même chemin que ci-dessus (scope personal) ; reliquats : abonnements et revenus fixes.
  for (const legacy of ['subscriptions', 'recurringIncomes'] as const) {
    const snap = await household.collection(legacy).get()
    for (const doc of snap.docs) {
      const data = doc.data()
      const owner = ownerOf(data)
      if (data.scope !== 'personal' || !owner) continue
      reportOf(owner).moved[legacy]++
      migratedIds.add(doc.id)
      ops.push((b) => {
        b.set(household.collection('members').doc(owner).collection('privateArchive').doc(`${legacy}_${doc.id}`), { from: legacy, id: doc.id, data })
        b.delete(doc.ref)
      })
    }
  }

  // ---- 3. Mémoire de classement des imports : reprise dans l'espace privé de chaque membre, puis retrait de l'ancien emplacement partagé.
  const memoryRef = household.collection('settings').doc('categoryRules')
  const memory = await memoryRef.get()
  if (memory.exists) {
    const { rules = {}, business = {}, contributions = {} } = memory.data() as Data
    for (const uid of memberIds) {
      const target = household.collection('members').doc(uid).collection('privateSettings').doc('categoryRules')
      if ((await target.get()).exists) continue
      reportOf(uid).importMemory = true
      ops.push((b) => b.set(target, { householdId, createdBy: uid, createdAt: FieldValue.serverTimestamp(), updatedBy: uid, updatedAt: FieldValue.serverTimestamp(), rules, business, contributions }))
    }
    ops.push((b) => b.delete(memoryRef))
  }

  await chunked(db, ops)

  // ---- 4. Journal : plus aucun détail d'une donnée devenue (ou ayant été) privée, ni libellé bancaire brut.
  const privateIds = new Set(migratedIds)
  for (const uid of memberIds) {
    for (const name of Object.values(PRIVATE_NAME)) for (const d of (await household.collection('members').doc(uid).collection(name).get()).docs) privateIds.add(d.id)
  }
  let auditRedacted = 0
  const auditOps: ((batch: FirebaseFirestore.WriteBatch) => void)[] = []
  for (const entry of (await household.collection('auditLog').get()).docs) {
    const e = entry.data()
    const personal = e.before?.scope === 'personal' || e.after?.scope === 'personal'
    if (privateIds.has(e.entityId) || personal) {
      if (e.before === null && e.after === null && (e.changedFields ?? []).length === 0) continue
      auditRedacted++
      auditOps.push((b) => b.update(entry.ref, { action: privateIds.has(e.entityId) && e.action === 'delete' ? 'privatize' : e.action, before: null, after: null, changedFields: [] }))
    } else if (typeof e.entityId === 'string' && e.entityId.startsWith('imp_') && (typeof e.before?.note === 'string' || typeof e.after?.note === 'string')) {
      const clean = (v: Data | null) => (v && typeof v.note === 'string' ? { ...v, note: cleanBankLabel(v.note) } : v)
      auditRedacted++
      auditOps.push((b) => b.update(entry.ref, { before: clean(e.before), after: clean(e.after) }))
    }
  }
  await chunked(db, auditOps)

  // ---- 5. Rapports : un par membre, sur ce qui le concerne ; marqueur « terminé ».
  const report: MigrationReport = { version: MIGRATION_VERSION, at: now.toISOString(), members: reports, auditRedacted, needsReview }
  for (const [uid, r] of Object.entries(reports)) {
    r.lines = frenchLines(r)
    await household.collection('members').doc(uid).collection('privacyReports').doc('latest').set({ ...r, auditRedacted })
  }
  await household.collection('settings').doc('privacyMigration').set({ status: 'done', version: MIGRATION_VERSION, finishedAt: new Date(now), auditRedacted, needsReview })
  return { status: 'migrated', report }
}
