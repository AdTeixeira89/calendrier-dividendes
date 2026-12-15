import type { Firestore } from 'firebase-admin/firestore'
import { describe, expect, it } from 'vitest'
import { buildAuditEntry, handleAuditEvent, isAudited, isSystemActor, type AuditEvent } from './audit.js'

type Data = Record<string, unknown>

/** Mini Firestore en mémoire : juste ce que `handleAuditEvent` utilise. */
function fakeDb(initial: Record<string, Data>) {
  const store = new Map<string, Data>(Object.entries(initial))
  const ref = (path: string): unknown => ({
    path,
    get: async () => ({ exists: store.has(path), data: () => store.get(path) }),
    set: async (value: Data) => void store.set(path, value),
    update: async (value: Data) => void store.set(path, { ...(store.get(path) ?? {}), ...value }),
    collection: (name: string) => collection(`${path}/${name}`),
  })
  const collection = (path: string): unknown => ({ doc: (id: string) => ref(`${path}/${id}`) })
  return { db: { collection: (name: string) => collection(name) } as unknown as Firestore, store }
}

function fakeBucket() {
  const moves: [string, string][] = []
  return { bucket: { file: (from: string) => ({ move: async (to: string) => void moves.push([from, to]) }) }, moves }
}

const HID = 'foyer'
const household = { [`households/${HID}`]: { memberIds: ['alice', 'bea'] } }
const secret = { amountCents: 8742, merchant: 'Pharmacie du Port', note: 'Ordonnance Dr Martin', receiptPath: `households/${HID}/receipts/ticket.png`, categoryId: 'sante' }

const event = (extra: Partial<AuditEvent>): AuditEvent => ({ id: 'evt-1', householdId: HID, collection: 'expenses', docId: 'e1', before: null, after: null, authType: 'unknown', authId: 'alice', ...extra })

describe('buildAuditEntry', () => {
  it('décrit création, modification et suppression avec les seuls champs modifiés', () => {
    expect(buildAuditEntry({ householdId: HID, collection: 'expenses', docId: 'e1', before: null, after: { amountCents: 100 }, actorId: 'alice', privatized: false })).toMatchObject({ action: 'create', changedFields: ['amountCents'], by: 'alice' })
    expect(buildAuditEntry({ householdId: HID, collection: 'expenses', docId: 'e1', before: { amountCents: 100, note: 'a' }, after: { amountCents: 200, note: 'a' }, actorId: 'bea', privatized: false })).toMatchObject({
      action: 'update',
      before: { amountCents: 100 },
      after: { amountCents: 200 },
      by: 'bea',
    })
    expect(buildAuditEntry({ householdId: HID, collection: 'expenses', docId: 'e1', before: { amountCents: 100 }, after: null, actorId: 'alice', privatized: false })).toMatchObject({ action: 'delete', before: { amountCents: 100 } })
  })

  it("ignore une mise à jour qui ne change que les champs techniques", () => {
    expect(buildAuditEntry({ householdId: HID, collection: 'expenses', docId: 'e1', before: { amountCents: 1, updatedAt: 1 }, after: { amountCents: 1, updatedAt: 2 }, actorId: 'alice', privatized: false })).toBeNull()
  })

  it('une privatisation ne recopie aucun détail : ni montant, ni libellé, ni note, ni ticket', () => {
    const entry = buildAuditEntry({ householdId: HID, collection: 'expenses', docId: 'e1', before: secret, after: null, actorId: 'alice', privatized: true })!
    expect(entry).toEqual({ householdId: HID, entityType: 'expenses', entityId: 'e1', action: 'privatize', before: null, after: null, changedFields: [], by: 'alice' })
    expect(JSON.stringify(entry)).not.toMatch(/8742|Pharmacie|Ordonnance|ticket\.png/)
  })
})

describe('acteurs et collections journalisées', () => {
  it("les écritures du serveur (migration, déplacement de fichier) ne sont pas des actions d'utilisateur", () => {
    expect(isSystemActor('service_account', 'functions@projet.iam.gserviceaccount.com')).toBe(true)
    expect(isSystemActor('system', undefined)).toBe(true)
    expect(isSystemActor('unknown', 'abc123UID')).toBe(false)
  })

  it('journalise le partagé, ignore le journal lui-même et les préférences de chacun', () => {
    expect(isAudited('expenses', 'e1')).toBe(true)
    expect(isAudited('settings', 'budgetSplit')).toBe(true)
    expect(isAudited('settings', 'prefs-alice')).toBe(false)
    expect(isAudited('auditLog', 'x')).toBe(false)
    expect(isAudited('members', 'alice')).toBe(false)
    expect(isAudited('reports', '2026-10')).toBe(false)
  })
})

describe('handleAuditEvent', () => {
  it('enregistre une modification normale côté serveur, au nom de son auteur', async () => {
    const { db, store } = fakeDb(household)
    const { bucket } = fakeBucket()
    await handleAuditEvent(db, bucket, event({ before: { amountCents: 1, merchant: 'A' }, after: { amountCents: 2, merchant: 'A' } }))
    expect(store.get(`households/${HID}/auditLog/evt-1`)).toMatchObject({ action: 'update', by: 'alice', changedFields: ['amountCents'] })
  })

  it('privatisation : une mention « privatisée » sans détail, et le ticket suit la dépense dans l’espace privé', async () => {
    const { db, store } = fakeDb({ ...household, [`households/${HID}/members/alice/privateExpenses/e1`]: { ...secret } })
    const { bucket, moves } = fakeBucket()
    await handleAuditEvent(db, bucket, event({ before: secret, after: null }))
    const logged = store.get(`households/${HID}/auditLog/evt-1`)!
    expect(logged).toMatchObject({ action: 'privatize', before: null, after: null, changedFields: [] })
    expect(JSON.stringify(logged)).not.toMatch(/8742|Pharmacie|Ordonnance|ticket\.png/)
    expect(moves).toEqual([[`households/${HID}/receipts/ticket.png`, `households/${HID}/private/alice/receipts/ticket.png`]])
    expect(store.get(`households/${HID}/members/alice/privateExpenses/e1`)?.receiptPath).toBe(`households/${HID}/private/alice/receipts/ticket.png`)
  })

  it("détecte la privatisation même si l'identité de l'auteur n'est pas fournie", async () => {
    const { db, store } = fakeDb({ ...household, [`households/${HID}/members/bea/privateExpenses/e1`]: { ...secret, receiptPath: null } })
    await handleAuditEvent(db, fakeBucket().bucket, event({ authId: undefined, before: { ...secret, receiptPath: null }, after: null }))
    expect(store.get(`households/${HID}/auditLog/evt-1`)).toMatchObject({ action: 'privatize', before: null, after: null })
  })

  it("une vraie suppression (aucune copie privée) garde son détail dans le journal du foyer", async () => {
    const { db, store } = fakeDb(household)
    await handleAuditEvent(db, fakeBucket().bucket, event({ before: secret, after: null }))
    expect(store.get(`households/${HID}/auditLog/evt-1`)).toMatchObject({ action: 'delete', before: { amountCents: 8742 } })
  })

  it('partage : le ticket qui était privé est rendu au foyer', async () => {
    const privateTicket = `households/${HID}/private/alice/receipts/ticket.png`
    const { db, store } = fakeDb({ ...household, [`households/${HID}/expenses/e1`]: { ...secret, receiptPath: privateTicket } })
    const { bucket, moves } = fakeBucket()
    await handleAuditEvent(db, bucket, event({ before: null, after: { ...secret, receiptPath: privateTicket } }))
    expect(moves).toEqual([[privateTicket, `households/${HID}/receipts/ticket.png`]])
    expect(store.get(`households/${HID}/expenses/e1`)?.receiptPath).toBe(`households/${HID}/receipts/ticket.png`)
  })

  it('ne journalise ni les écritures du serveur, ni les collections hors journal', async () => {
    const { db, store } = fakeDb(household)
    const { bucket } = fakeBucket()
    await handleAuditEvent(db, bucket, event({ authType: 'service_account', authId: 'x@y.iam.gserviceaccount.com', after: { amountCents: 1 } }))
    await handleAuditEvent(db, bucket, event({ collection: 'auditLog', after: { x: 1 } }))
    await handleAuditEvent(db, bucket, event({ collection: 'settings', docId: 'prefs-alice', after: { expenses: 'personal' } }))
    expect([...store.keys()].filter((k) => k.includes('auditLog'))).toEqual([])
  })

  it("une livraison répétée du même événement n'écrit qu'une entrée", async () => {
    const { db, store } = fakeDb(household)
    const e = event({ before: null, after: { amountCents: 5 } })
    await handleAuditEvent(db, fakeBucket().bucket, e)
    await handleAuditEvent(db, fakeBucket().bucket, e)
    expect([...store.keys()].filter((k) => k.includes('auditLog'))).toHaveLength(1)
  })
})
