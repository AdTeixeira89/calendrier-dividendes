import type { Firestore } from 'firebase-admin/firestore'
import { describe, expect, it } from 'vitest'
import { migrateHousehold, normalizeDoc, ownerOf } from './privacyMigration.js'

type Data = Record<string, unknown>

/** Firestore en mémoire : collections, documents, lots d'écritures — de quoi exécuter la migration. */
function fakeDb(initial: Record<string, Data>) {
  const store = new Map<string, Data>(Object.entries(initial))
  const children = (path: string) => [...store.keys()].filter((k) => k.startsWith(path + '/') && !k.slice(path.length + 1).includes('/'))
  const docRef = (path: string): Record<string, unknown> => ({
    path,
    id: path.split('/').pop(),
    get: async () => ({ exists: store.has(path), data: () => store.get(path) }),
    set: async (v: Data) => void store.set(path, v),
    update: async (v: Data) => void store.set(path, { ...(store.get(path) ?? {}), ...v }),
    collection: (name: string) => colRef(`${path}/${name}`),
  })
  const colRef = (path: string): Record<string, unknown> => ({
    doc: (id: string) => docRef(`${path}/${id}`),
    get: async () => ({ docs: children(path).map((k) => ({ id: k.split('/').pop(), ref: docRef(k), data: () => store.get(k) })) }),
  })
  const db = {
    collection: (name: string) => colRef(name),
    batch: () => {
      const ops: (() => void)[] = []
      return {
        set: (ref: { path: string }, v: Data) => ops.push(() => void store.set(ref.path, v)),
        update: (ref: { path: string }, v: Data) => ops.push(() => void store.set(ref.path, { ...(store.get(ref.path) ?? {}), ...v })),
        delete: (ref: { path: string }) => ops.push(() => void store.delete(ref.path)),
        commit: async () => ops.forEach((op) => op()),
      }
    },
  } as unknown as Firestore
  return { db, store }
}

const HID = 'foyer'
const H = `households/${HID}`
const now = { toMillis: () => 1 }
const stamp = (uid: string) => ({ householdId: HID, createdBy: uid, createdAt: now, updatedBy: uid, updatedAt: now })
const expense = (uid: string, extra: Data = {}) => ({ ...stamp(uid), amountCents: 4200, date: now, categoryId: 'sante', merchant: 'Pharmacie', paymentMethod: 'card', memberId: uid, scope: 'personal', kind: 'one_off', note: null, receiptPath: null, ...extra })

function scenario() {
  return fakeDb({
    [H]: { memberIds: ['alice', 'bea'], ownerId: 'alice' },
    // dépenses
    [`${H}/expenses/e-commune`]: expense('alice', { scope: 'shared', memberId: 'alice', merchant: 'Carrefour' }),
    [`${H}/expenses/e-alice`]: expense('alice', { receiptPath: `households/${HID}/receipts/t1.png`, source: 'import', note: 'CARTE X1234 03/10 PHARMACIE DU PORT REF 8842105', champInconnu: 'x' }),
    [`${H}/expenses/e-bea`]: expense('bea', { merchant: 'Coiffeur' }),
    // revenus
    [`${H}/incomes/i-salaire-alice`]: { ...stamp('alice'), amountCents: 200000, date: now, type: 'salary', label: 'Salaire', memberId: 'alice', scope: 'personal', frequency: 'monthly', note: null },
    [`${H}/incomes/i-prime`]: { ...stamp('alice'), amountCents: 30000, date: now, type: 'bonus', label: 'Prime', memberId: null, scope: 'shared', frequency: 'one_off', note: null },
    [`${H}/incomes/imp_salaire-bea`]: { ...stamp('bea'), amountCents: 210000, date: now, type: 'salary', label: 'Salaire Entreprise', memberId: 'bea', scope: 'shared', frequency: 'monthly', note: 'VIR SALAIRE ENTREPRISE REF 99887766' },
    [`${H}/incomes/imp_versement`]: { ...stamp('alice'), amountCents: 150000, date: now, type: 'contribution', label: 'Versement de Alice', memberId: 'alice', scope: 'shared', frequency: 'one_off', note: 'VIR M ALICE' },
    // épargne
    [`${H}/savingsGoals/g-bea`]: { ...stamp('bea'), name: 'Bourse', icon: 'x', color: 'saving', targetCents: 0, currentCents: 90000, targetDate: null, plannedMonthlyCents: 0, archived: false, scope: 'personal', memberId: 'bea' },
    [`${H}/savingsGoals/g-commune`]: { ...stamp('alice'), name: 'Vacances', icon: 'x', color: 'saving', targetCents: 300000, currentCents: 50000, targetDate: null, plannedMonthlyCents: 0, archived: false },
    // documents (aucune notion de portée avant)
    [`${H}/documents/d1`]: { ...stamp('alice'), name: 'Contrat', kind: 'contract', storagePath: `households/${HID}/documents/c.pdf`, mimeType: 'application/pdf', sizeBytes: 10 },
    // reliquats de fonctions retirées
    [`${H}/subscriptions/s1`]: { ...stamp('alice'), name: 'Netflix perso', amountCents: 1500, scope: 'personal', memberId: 'alice', archived: false },
    [`${H}/recurringIncomes/r1`]: { ...stamp('bea'), label: 'Salaire', amountCents: 210000, scope: 'personal', memberId: 'bea' },
    // mémoire des imports (partagée jusqu'ici)
    [`${H}/settings/categoryRules`]: { rules: { PHARMACIE: 'sante' }, business: {}, contributions: {} },
    // journal
    [`${H}/auditLog/a1`]: { entityType: 'expenses', entityId: 'e-alice', action: 'create', before: null, after: { amountCents: 4200, merchant: 'Pharmacie', note: 'CARTE X1234 03/10 PHARMACIE DU PORT', scope: 'personal' }, changedFields: ['amountCents'], by: 'alice' },
    [`${H}/auditLog/a2`]: { entityType: 'expenses', entityId: 'e-commune', action: 'update', before: { amountCents: 1 }, after: { amountCents: 2 }, changedFields: ['amountCents'], by: 'bea' },
    [`${H}/auditLog/a3`]: { entityType: 'expenses', entityId: 'e-ancienne-privatisee', action: 'delete', before: { amountCents: 9999, merchant: 'Secret' }, after: null, changedFields: ['amountCents', 'merchant'], by: 'alice' },
    [`${H}/members/alice/privateExpenses/e-ancienne-privatisee`]: expense('alice', { amountCents: 9999 }),
    [`${H}/auditLog/a4`]: { entityType: 'incomes', entityId: 'imp_versement', action: 'create', before: null, after: { amountCents: 150000, note: 'VIR M ALICE REF 123456' }, changedFields: ['amountCents', 'note'], by: 'alice' },
  })
}

function fakeBucket() {
  const moves: [string, string][] = []
  return { bucket: { file: (from: string) => ({ move: async (to: string) => void moves.push([from, to]) }) }, moves }
}

const ids = (store: Map<string, Data>, path: string) => [...store.keys()].filter((k) => k.startsWith(path + '/') && !k.slice(path.length + 1).includes('/')).map((k) => k.split('/').pop())

describe('migration de confidentialité', () => {
  it('déplace le personnel dans l’espace privé de son propriétaire, sans rien perdre', async () => {
    const { db, store } = scenario()
    const { bucket, moves } = fakeBucket()
    const out = await migrateHousehold(db, bucket, HID, new Date('2026-12-15T10:00:00Z'))
    expect(out.status).toBe('migrated')

    // Le partagé ne contient plus que ce qui est explicitement partagé.
    expect(ids(store, `${H}/expenses`).sort()).toEqual(['e-commune'])
    expect(ids(store, `${H}/incomes`).sort()).toEqual(['i-prime', 'imp_versement'])
    expect(ids(store, `${H}/savingsGoals`).sort()).toEqual(['g-commune'])
    expect(ids(store, `${H}/documents`)).toEqual([])
    expect(ids(store, `${H}/subscriptions`)).toEqual([])
    expect(ids(store, `${H}/recurringIncomes`)).toEqual([])

    // Chaque donnée est chez son propriétaire, avec son identifiant, ses montants et son propriétaire.
    const priv = (uid: string, name: string, id: string) => store.get(`${H}/members/${uid}/${name}/${id}`)
    expect(priv('alice', 'privateExpenses', 'e-alice')).toMatchObject({ amountCents: 4200, scope: 'personal', memberId: 'alice', createdBy: 'alice' })
    expect(priv('bea', 'privateExpenses', 'e-bea')).toMatchObject({ amountCents: 4200, merchant: 'Coiffeur', memberId: 'bea' })
    expect(priv('alice', 'privateIncomes', 'i-salaire-alice')).toMatchObject({ amountCents: 200000, scope: 'personal', memberId: 'alice' })
    expect(priv('bea', 'privateIncomes', 'imp_salaire-bea')).toMatchObject({ amountCents: 210000, scope: 'personal', memberId: 'bea' })
    expect(priv('bea', 'privateSavingsGoals', 'g-bea')).toMatchObject({ currentCents: 90000, scope: 'personal', memberId: 'bea' })
    expect(priv('alice', 'privateDocuments', 'd1')).toMatchObject({ name: 'Contrat', storagePath: `households/${HID}/private/alice/documents/c.pdf` })
    expect(store.get(`${H}/members/alice/privateArchive/subscriptions_s1`)).toMatchObject({ from: 'subscriptions' })
    expect(store.get(`${H}/members/bea/privateArchive/recurringIncomes_r1`)).toMatchObject({ from: 'recurringIncomes' })

    // Le versement au budget commun et le reste du commun n'ont pas bougé.
    expect(store.get(`${H}/incomes/imp_versement`)).toMatchObject({ type: 'contribution', amountCents: 150000, scope: 'shared' })
    expect(store.get(`${H}/expenses/e-commune`)).toMatchObject({ merchant: 'Carrefour', scope: 'shared' })

    // Tickets et documents suivent leur donnée.
    expect(moves).toContainEqual([`households/${HID}/receipts/t1.png`, `households/${HID}/private/alice/receipts/t1.png`])
    expect(moves).toContainEqual([`households/${HID}/documents/c.pdf`, `households/${HID}/private/alice/documents/c.pdf`])
    expect(priv('alice', 'privateExpenses', 'e-alice')?.receiptPath).toBe(`households/${HID}/private/alice/receipts/t1.png`)
  })

  it('nettoie les libellés bancaires et remet les documents au schéma strict', async () => {
    const { db, store } = scenario()
    await migrateHousehold(db, fakeBucket().bucket, HID)
    const note = store.get(`${H}/members/alice/privateExpenses/e-alice`)?.note as string
    expect(note).toBe('Carte Pharmacie Du Port')
    expect(note).not.toMatch(/\d/)
    expect(store.get(`${H}/members/alice/privateExpenses/e-alice`)).not.toHaveProperty('champInconnu')
    expect(store.get(`${H}/members/bea/privateIncomes/imp_salaire-bea`)?.note).toBe('Vir Salaire Entreprise')
  })

  it('efface du journal le détail de ce qui est devenu privé, sans effacer les entrées du commun', async () => {
    const { db, store } = scenario()
    const out = await migrateHousehold(db, fakeBucket().bucket, HID)
    // Donnée devenue privée : plus aucun montant ni libellé.
    expect(store.get(`${H}/auditLog/a1`)).toMatchObject({ before: null, after: null, changedFields: [] })
    // Ancienne privatisation : le journal ne dit plus que « privatisée ».
    expect(store.get(`${H}/auditLog/a3`)).toMatchObject({ action: 'privatize', before: null, after: null, changedFields: [] })
    expect(JSON.stringify([...store.entries()].filter(([k]) => k.includes('auditLog')))).not.toMatch(/9999|Secret|PHARMACIE DU PORT|8842105/)
    // Le commun garde son historique ; une note bancaire brute est nettoyée.
    expect(store.get(`${H}/auditLog/a2`)).toMatchObject({ before: { amountCents: 1 }, after: { amountCents: 2 } })
    expect((store.get(`${H}/auditLog/a4`)?.after as Data).note).toBe('Vir M Alice')
    expect(out.report?.auditRedacted).toBeGreaterThanOrEqual(3)
  })

  it('reprend la mémoire de classement dans l’espace privé de chaque membre', async () => {
    const { db, store } = scenario()
    await migrateHousehold(db, fakeBucket().bucket, HID)
    expect(store.has(`${H}/settings/categoryRules`)).toBe(false)
    for (const uid of ['alice', 'bea']) expect(store.get(`${H}/members/${uid}/privateSettings/categoryRules`)).toMatchObject({ rules: { PHARMACIE: 'sante' } })
  })

  it('écrit pour chaque membre un rapport en français, sur ce qui le concerne seulement', async () => {
    const { db, store } = scenario()
    const out = await migrateHousehold(db, fakeBucket().bucket, HID)
    const alice = store.get(`${H}/members/alice/privacyReports/latest`) as { moved: Record<string, number>; lines: string[] }
    const bea = store.get(`${H}/members/bea/privacyReports/latest`) as { moved: Record<string, number>; lines: string[] }
    expect(alice.moved).toMatchObject({ expenses: 1, incomes: 1, documents: 1, subscriptions: 1, savingsGoals: 0 })
    expect(bea.moved).toMatchObject({ expenses: 1, incomes: 1, savingsGoals: 1, recurringIncomes: 1, documents: 0 })
    expect(alice.lines.join(' ')).toMatch(/Devenu privé, visible par vous seul/)
    expect(alice.lines.join(' ')).toMatch(/Reste partagé avec le foyer/)
    expect(alice.lines.join(' ')).not.toMatch(/Coiffeur|Bourse/)
    expect(out.report?.members.alice?.moved.expenses).toBe(1)
    expect(store.get(`${H}/settings/privacyMigration`)).toMatchObject({ status: 'done' })
  })

  it('est idempotente : une seconde exécution ne change rien', async () => {
    const { db, store } = scenario()
    await migrateHousehold(db, fakeBucket().bucket, HID)
    const snapshot = JSON.stringify([...store.entries()].filter(([k]) => !k.includes('settings/privacyMigration')))
    const again = await migrateHousehold(db, fakeBucket().bucket, HID)
    expect(again.status).toBe('done')
    expect(JSON.stringify([...store.entries()].filter(([k]) => !k.includes('settings/privacyMigration')))).toBe(snapshot)
  })

  it('un verrou récent empêche deux migrations simultanées ; un échec libère le verrou', async () => {
    const { db, store } = scenario()
    store.set(`${H}/settings/privacyMigration`, { status: 'running', startedAt: { toMillis: () => Date.now() } })
    expect((await migrateHousehold(db, fakeBucket().bucket, HID)).status).toBe('busy')
    expect(ids(store, `${H}/expenses`)).toContain('e-alice')

    const failing = scenario()
    const brokenBucket = { file: () => ({ move: async () => { throw new Error('stockage indisponible') } }) }
    // Un fichier introuvable ne bloque pas la migration : la donnée est tout de même rendue privée.
    expect((await migrateHousehold(failing.db, brokenBucket, HID)).status).toBe('migrated')
    expect(ids(failing.store, `${H}/expenses`)).toEqual(['e-commune'])
  })
})

describe('normalizeDoc', () => {
  it('retire les champs inconnus, corrige les types et signale les données inexploitables', () => {
    const ok = normalizeDoc('expenses', { amountCents: 12.4, date: now, categoryId: 'a', paymentMethod: 'bitcoin', foo: 1 }, 'alice', false)
    expect(ok.data).toMatchObject({ amountCents: 12, paymentMethod: 'other', kind: 'one_off', scope: 'personal', memberId: 'alice' })
    expect(ok.data).not.toHaveProperty('foo')
    expect(normalizeDoc('expenses', { amountCents: 0 }, 'alice', false).valid).toBe(false)
  })

  it('propriétaire : la personne désignée, à défaut l’auteur', () => {
    expect(ownerOf({ memberId: 'bea', createdBy: 'alice' })).toBe('bea')
    expect(ownerOf({ memberId: null, createdBy: 'alice' })).toBe('alice')
  })
})
