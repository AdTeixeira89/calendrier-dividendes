import { readFileSync } from 'node:fs'
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing'
import {
  Timestamp,
  arrayRemove,
  arrayUnion,
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Firestore,
} from 'firebase/firestore'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

const HID = 'foyer-alice'
let env: RulesTestEnvironment

const db = (uid: string | null) =>
  (uid ? env.authenticatedContext(uid).firestore() : env.unauthenticatedContext().firestore()) as unknown as Firestore

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-finances',
    firestore: { rules: readFileSync('firestore.rules', 'utf8') },
  })
})

afterAll(() => env.cleanup())

/** Alice a créé le foyer ; Victor y est « viewer » ; Béa est membre avec droit d'écriture. */
beforeEach(async () => {
  await env.clearFirestore()
  await env.withSecurityRulesDisabled(async (ctx) => {
    const admin = ctx.firestore() as unknown as Firestore
    const now = Timestamp.now()
    await setDoc(doc(admin, 'users/alice'), { displayName: 'Alice', email: 'a@x.fr', activeHouseholdId: HID, createdAt: now, updatedAt: now })
    await setDoc(doc(admin, `households/${HID}`), {
      name: 'Famille',
      currency: 'EUR',
      ownerId: 'alice',
      memberIds: ['alice', 'victor', 'bea'],
      roles: { alice: 'owner', victor: 'viewer', bea: 'member' },
      createdAt: now,
      createdBy: 'alice',
      updatedAt: now,
      updatedBy: 'alice',
    })
    await setDoc(doc(admin, `households/${HID}/members/alice`), { uid: 'alice', displayName: 'Alice', email: 'a@x.fr', role: 'owner', joinedAt: now })
    await setDoc(doc(admin, `households/${HID}/expenses/e1`), {
      householdId: HID, amountCents: 1000, date: now, categoryId: 'alimentation', merchant: 'Carrefour', paymentMethod: 'card', memberId: null, scope: 'shared', kind: 'one_off', note: null, receiptPath: null,
      createdBy: 'alice', createdAt: now, updatedBy: 'alice', updatedAt: now,
    })
    await setDoc(doc(admin, 'invites/VALIDCODE23'), {
      householdId: HID,
      householdName: 'Famille',
      createdBy: 'alice',
      createdAt: now,
      expiresAt: Timestamp.fromMillis(Date.now() + 86_400_000),
      usedBy: null,
      usedAt: null,
    })
    await setDoc(doc(admin, 'invites/EXPIREDCODE'), {
      householdId: HID,
      householdName: 'Famille',
      createdBy: 'alice',
      createdAt: now,
      expiresAt: Timestamp.fromMillis(Date.now() - 1000),
      usedBy: null,
      usedAt: null,
    })
  })
})

const stamp = (uid: string) => ({ householdId: HID, createdBy: uid, createdAt: serverTimestamp(), updatedBy: uid, updatedAt: serverTimestamp() })

/** Dépense commune valide ; `extra` surcharge ou ajoute des champs. */
const expense = (uid: string, extra: Record<string, unknown> = {}) => ({
  ...stamp(uid),
  amountCents: 8742,
  date: Timestamp.now(),
  categoryId: 'alimentation',
  merchant: 'Carrefour',
  paymentMethod: 'card',
  memberId: null,
  scope: 'shared',
  kind: 'one_off',
  note: null,
  receiptPath: null,
  ...extra,
})

const income = (uid: string, extra: Record<string, unknown> = {}) => ({
  ...stamp(uid), amountCents: 215000, date: Timestamp.now(), type: 'salary', label: 'Salaire', memberId: null, scope: 'shared', frequency: 'monthly', note: null, ...extra,
})

const savingsGoal = (uid: string, extra: Record<string, unknown> = {}) => ({
  ...stamp(uid), name: 'Vacances', icon: 'plane', color: 'saving', targetCents: 300000, currentCents: 50000, targetDate: null, plannedMonthlyCents: 10000, archived: false, scope: 'shared', memberId: null, ...extra,
})

const documentDoc = (uid: string, folder: string, extra: Record<string, unknown> = {}) => ({
  ...stamp(uid), name: 'Contrat', kind: 'contract', storagePath: folder, mimeType: 'application/pdf', sizeBytes: 1234, ...extra,
})

function joinBatch(firestore: Firestore, uid: string, code: string, hid = HID) {
  const batch = writeBatch(firestore)
  batch.set(doc(firestore, `households/${hid}/members/${uid}`), {
    uid,
    displayName: uid,
    email: `${uid}@x.fr`,
    role: 'member',
    joinedAt: serverTimestamp(),
    inviteCode: code,
  })
  batch.update(doc(firestore, `households/${hid}`), {
    memberIds: arrayUnion(uid),
    [`roles.${uid}`]: 'member',
    updatedAt: serverTimestamp(),
    updatedBy: uid,
  })
  batch.update(doc(firestore, `invites/${code}`), { usedBy: uid, usedAt: serverTimestamp() })
  return batch
}

describe('profils utilisateurs', () => {
  it('un visiteur non connecté ne lit rien', async () => {
    await assertFails(getDoc(doc(db(null), 'users/alice')))
    await assertFails(getDoc(doc(db(null), `households/${HID}`)))
  })

  it('chacun lit et crée uniquement son profil', async () => {
    await assertSucceeds(getDoc(doc(db('alice'), 'users/alice')))
    await assertFails(getDoc(doc(db('bob'), 'users/alice')))
    const profile = { displayName: 'Bob', email: 'b@x.fr', activeHouseholdId: null, createdAt: serverTimestamp(), updatedAt: serverTimestamp() }
    await assertSucceeds(setDoc(doc(db('bob'), 'users/bob'), profile))
    await assertFails(setDoc(doc(db('bob'), 'users/mallory'), profile))
  })

  it("on ne peut pas activer un foyer dont on n'est pas membre", async () => {
    await assertSucceeds(
      setDoc(doc(db('bob'), 'users/bob'), { displayName: 'Bob', email: 'b@x.fr', activeHouseholdId: null, createdAt: serverTimestamp(), updatedAt: serverTimestamp() }),
    )
    await assertFails(updateDoc(doc(db('bob'), 'users/bob'), { activeHouseholdId: HID, updatedAt: serverTimestamp() }))
  })
})

describe('création de foyer', () => {
  it('crée foyer + membre propriétaire dans un batch', async () => {
    const f = db('bob')
    const batch = writeBatch(f)
    batch.set(doc(f, 'households/foyer-bob'), {
      name: 'Chez Bob',
      currency: 'EUR',
      ownerId: 'bob',
      memberIds: ['bob'],
      roles: { bob: 'owner' },
      createdAt: serverTimestamp(),
      createdBy: 'bob',
      updatedAt: serverTimestamp(),
      updatedBy: 'bob',
    })
    batch.set(doc(f, 'households/foyer-bob/members/bob'), { uid: 'bob', displayName: 'Bob', email: 'b@x.fr', role: 'owner', joinedAt: serverTimestamp() })
    await assertSucceeds(batch.commit())
  })

  it('refuse un foyer incluant quelqu’un d’autre', async () => {
    await assertFails(
      setDoc(doc(db('bob'), 'households/foyer-bob'), {
        name: 'Chez Bob',
        currency: 'EUR',
        ownerId: 'bob',
        memberIds: ['bob', 'alice'],
        roles: { bob: 'owner', alice: 'member' },
        createdAt: serverTimestamp(),
        createdBy: 'bob',
        updatedAt: serverTimestamp(),
        updatedBy: 'bob',
      }),
    )
  })

  it('refuse de se déclarer propriétaire d’un foyer existant', async () => {
    await assertFails(
      setDoc(doc(db('mallory'), `households/${HID}/members/mallory`), {
        uid: 'mallory',
        displayName: 'M',
        email: 'm@x.fr',
        role: 'owner',
        joinedAt: serverTimestamp(),
      }),
    )
  })
})

describe('isolation entre foyers', () => {
  it("un non-membre ne lit ni le foyer, ni les membres, ni les données", async () => {
    const f = db('mallory')
    await assertFails(getDoc(doc(f, `households/${HID}`)))
    await assertFails(getDocs(collection(f, `households/${HID}/members`)))
    await assertFails(getDoc(doc(f, `households/${HID}/expenses/e1`)))
    await assertFails(getDocs(collection(f, `households/${HID}/expenses`)))
  })

  it("un non-membre n'écrit rien", async () => {
    await assertFails(setDoc(doc(db('mallory'), `households/${HID}/expenses/x`), expense('mallory')))
    await assertFails(updateDoc(doc(db('mallory'), `households/${HID}`), { name: 'Piraté', updatedAt: serverTimestamp(), updatedBy: 'mallory' }))
  })

  it("un non-membre ne peut pas s'ajouter sans invitation", async () => {
    await assertFails(
      updateDoc(doc(db('mallory'), `households/${HID}`), {
        memberIds: arrayUnion('mallory'),
        'roles.mallory': 'member',
        updatedAt: serverTimestamp(),
        updatedBy: 'mallory',
      }),
    )
  })

  it('les sous-collections inconnues sont interdites', async () => {
    await assertFails(setDoc(doc(db('alice'), `households/${HID}/secrets/x`), expense('alice')))
  })
})

describe('données financières', () => {
  it('un membre lit et crée avec les métadonnées correctes', async () => {
    await assertSucceeds(getDocs(collection(db('alice'), `households/${HID}/expenses`)))
    await assertSucceeds(setDoc(doc(db('alice'), `households/${HID}/expenses/e2`), expense('alice')))
  })

  it('refuse des métadonnées falsifiées ou invalides', async () => {
    const f = db('alice')
    await assertFails(setDoc(doc(f, `households/${HID}/expenses/e2`), expense('alice', { createdBy: 'victor' })))
    await assertFails(setDoc(doc(f, `households/${HID}/expenses/e2`), expense('alice', { householdId: 'autre' })))
    await assertFails(setDoc(doc(f, `households/${HID}/expenses/e2`), expense('alice', { amountCents: 87.42 })))
    await assertFails(setDoc(doc(f, `households/${HID}/expenses/e2`), expense('alice', { scope: 'public' })))
    await assertFails(setDoc(doc(f, `households/${HID}/expenses/e2`), expense('alice', { memberId: 'mallory' })))
  })

  it('une mise à jour conserve l’auteur et la date de création', async () => {
    const ref = doc(db('alice'), `households/${HID}/expenses/e1`)
    await assertSucceeds(updateDoc(ref, { amountCents: 1200, updatedBy: 'alice', updatedAt: serverTimestamp() }))
    await assertFails(updateDoc(ref, { createdBy: 'victor', updatedBy: 'alice', updatedAt: serverTimestamp() }))
  })

  it('un membre en lecture seule ne peut pas écrire', async () => {
    await assertSucceeds(getDoc(doc(db('victor'), `households/${HID}/expenses/e1`)))
    await assertFails(setDoc(doc(db('victor'), `households/${HID}/expenses/e3`), expense('victor')))
    await assertFails(deleteDoc(doc(db('victor'), `households/${HID}/expenses/e1`)))
  })

  it('les revenus fixes (fonction retirée) sont refusés', async () => {
    const fixed = { ...stamp('alice'), label: 'Salaire', amountCents: 215000, type: 'salary', memberId: 'alice', scope: 'personal', dayOfMonth: 1, startMonth: '2026-10', archived: false }
    await assertFails(setDoc(doc(db('alice'), `households/${HID}/recurringIncomes/r1`), fixed))
    await assertFails(getDocs(collection(db('alice'), `households/${HID}/recurringIncomes`)))
  })

  it('les dépenses privées ne sont lisibles ni modifiables que par leur propriétaire', async () => {
    const priv = (uid: string, extra: Record<string, unknown> = {}) => expense(uid, { scope: 'personal', memberId: uid, ...extra })
    const path = (owner: string, id: string) => `households/${HID}/members/${owner}/privateExpenses/${id}`

    await assertSucceeds(setDoc(doc(db('alice'), path('alice', 'p1')), priv('alice')))
    await assertSucceeds(getDoc(doc(db('alice'), path('alice', 'p1'))))
    await assertSucceeds(getDocs(collection(db('alice'), `households/${HID}/members/alice/privateExpenses`)))
    await assertSucceeds(updateDoc(doc(db('alice'), path('alice', 'p1')), { amountCents: 500, updatedBy: 'alice', updatedAt: serverTimestamp() }))

    // L'autre membre (écriture) et le lecteur ne voient rien, ne listent rien, n'écrivent rien chez Alice.
    for (const other of ['bea', 'victor']) {
      await assertFails(getDoc(doc(db(other), path('alice', 'p1'))))
      await assertFails(getDocs(collection(db(other), `households/${HID}/members/alice/privateExpenses`)))
      await assertFails(setDoc(doc(db(other), path('alice', 'p2')), priv('alice', { createdBy: other, updatedBy: other })))
      await assertFails(deleteDoc(doc(db(other), path('alice', 'p1'))))
    }
    // Un non-membre non plus.
    await assertFails(getDoc(doc(db('mallory'), path('alice', 'p1'))))

    // Béa écrit dans son propre espace ; un lecteur ne le peut pas ; métadonnées vérifiées.
    await assertSucceeds(setDoc(doc(db('bea'), path('bea', 'p1')), priv('bea')))
    await assertFails(setDoc(doc(db('victor'), path('victor', 'p1')), priv('victor')))
    await assertFails(setDoc(doc(db('alice'), path('alice', 'p3')), priv('alice', { createdBy: 'bea' })))
    await assertFails(setDoc(doc(db('alice'), path('alice', 'p3')), priv('alice', { memberId: 'bea' })))
    await assertFails(setDoc(doc(db('alice'), path('alice', 'p3')), priv('alice', { amountCents: 1.5 })))

    // Elles n'apparaissent pas dans la collection partagée lue par tout le foyer.
    const shared = await assertSucceeds(getDocs(collection(db('bea'), `households/${HID}/expenses`)))
    if (shared.docs.some((d) => d.id === 'p1')) throw new Error('une dépense privée est visible dans la collection partagée')
    await assertSucceeds(deleteDoc(doc(db('alice'), path('alice', 'p1'))))
  })

  it("le journal est lisible par les membres mais aucun client ne l'écrit (ni faux, ni suppression)", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore() as unknown as Firestore, `households/${HID}/auditLog/a0`), { householdId: HID, entityType: 'expenses', entityId: 'e1', action: 'create', before: null, after: null, changedFields: [], by: 'alice', at: Timestamp.now() })
    })
    const entry = { householdId: HID, entityType: 'expenses', entityId: 'e1', action: 'update', before: { amountCents: 1000 }, after: { amountCents: 1200 }, changedFields: ['amountCents'], by: 'alice', at: serverTimestamp() }
    await assertSucceeds(getDoc(doc(db('bea'), `households/${HID}/auditLog/a0`)))
    for (const who of ['alice', 'bea', 'victor']) {
      await assertFails(setDoc(doc(db(who), `households/${HID}/auditLog/a1`), { ...entry, by: who }))
      await assertFails(setDoc(doc(db(who), `households/${HID}/auditLog/a1`), { ...entry, by: 'alice' })) // fausse entrée au nom d'un autre
      await assertFails(updateDoc(doc(db(who), `households/${HID}/auditLog/a0`), { action: 'delete' }))
      await assertFails(deleteDoc(doc(db(who), `households/${HID}/auditLog/a0`)))
    }
    await assertFails(getDoc(doc(db('mallory'), `households/${HID}/auditLog/a0`)))
  })
})

describe('invitations', () => {
  it('un membre crée une invitation ; un non-membre non', async () => {
    const invite = (uid: string) => ({
      householdId: HID,
      householdName: 'Famille',
      createdBy: uid,
      createdAt: serverTimestamp(),
      expiresAt: Timestamp.fromMillis(Date.now() + 3 * 86_400_000),
      usedBy: null,
      usedAt: null,
    })
    await assertSucceeds(setDoc(doc(db('alice'), 'invites/NEWCODE234'), invite('alice')))
    await assertFails(setDoc(doc(db('mallory'), 'invites/EVILCODE23'), invite('mallory')))
    // Validité plafonnée à 7 jours.
    await assertFails(setDoc(doc(db('alice'), 'invites/LONGCODE23'), { ...invite('alice'), expiresAt: Timestamp.fromMillis(Date.now() + 30 * 86_400_000) }))
  })

  it("on lit une invitation par son code mais on ne peut pas les lister", async () => {
    await assertSucceeds(getDoc(doc(db('bob'), 'invites/VALIDCODE23')))
    await assertFails(getDocs(collection(db('bob'), 'invites')))
  })

  it('rejoindre avec une invitation valide, puis accéder aux données', async () => {
    const f = db('bob')
    await assertSucceeds(joinBatch(f, 'bob', 'VALIDCODE23').commit())
    await assertSucceeds(getDoc(doc(f, `households/${HID}`)))
    await assertSucceeds(setDoc(doc(f, `households/${HID}/expenses/e9`), expense('bob')))
  })

  it("une invitation ne sert qu'une fois", async () => {
    await assertSucceeds(joinBatch(db('bob'), 'bob', 'VALIDCODE23').commit())
    await assertFails(joinBatch(db('carol'), 'carol', 'VALIDCODE23').commit())
  })

  it('une invitation expirée est refusée', async () => {
    await assertFails(joinBatch(db('bob'), 'bob', 'EXPIREDCODE').commit())
  })

  it("rejoindre en s'attribuant le rôle propriétaire est refusé", async () => {
    const f = db('bob')
    const batch = joinBatch(f, 'bob', 'VALIDCODE23')
    batch.update(doc(f, `households/${HID}`), { 'roles.bob': 'owner' })
    await assertFails(batch.commit())
  })

  it('un membre peut quitter le foyer', async () => {
    await assertSucceeds(joinBatch(db('bob'), 'bob', 'VALIDCODE23').commit())
    const f = db('bob')
    const batch = writeBatch(f)
    batch.update(doc(f, `households/${HID}`), {
      memberIds: arrayRemove('bob'),
      'roles.bob': deleteField(),
      updatedAt: serverTimestamp(),
      updatedBy: 'bob',
    })
    batch.delete(doc(f, `households/${HID}/members/bob`))
    await assertSucceeds(batch.commit())
    await assertFails(getDoc(doc(f, `households/${HID}/expenses/e1`)))
  })

  it('un membre ne peut pas modifier les rôles', async () => {
    await assertSucceeds(joinBatch(db('bob'), 'bob', 'VALIDCODE23').commit())
    await assertFails(updateDoc(doc(db('bob'), `households/${HID}`), { 'roles.victor': 'member', updatedAt: serverTimestamp(), updatedBy: 'bob' }))
    await assertFails(updateDoc(doc(db('bob'), `households/${HID}`), { ownerId: 'bob', updatedAt: serverTimestamp(), updatedBy: 'bob' }))
  })
})

describe('appareils abonnés aux notifications push', () => {
  const sub = () => ({
    endpoint: 'https://web.push.apple.com/abc123',
    p256dh: 'BKey',
    auth: 'AuthSecret',
    userAgent: 'iPhone',
    createdAt: serverTimestamp(),
  })

  it("chacun enregistre, lit et supprime ses propres appareils", async () => {
    const ref = doc(db('alice'), 'users/alice/pushSubscriptions/device1')
    await assertSucceeds(setDoc(ref, sub()))
    await assertSucceeds(getDoc(ref))
    await assertSucceeds(deleteDoc(ref))
  })

  it("personne ne lit ni n'ajoute d'appareil chez quelqu'un d'autre", async () => {
    await assertSucceeds(setDoc(doc(db('alice'), 'users/alice/pushSubscriptions/device1'), sub()))
    await assertFails(getDoc(doc(db('victor'), 'users/alice/pushSubscriptions/device1')))
    await assertFails(getDocs(collection(db('victor'), 'users/alice/pushSubscriptions')))
    await assertFails(setDoc(doc(db('victor'), 'users/alice/pushSubscriptions/device2'), sub()))
    await assertFails(setDoc(doc(db(null), 'users/alice/pushSubscriptions/device3'), sub()))
  })

  it('refuse un abonnement mal formé', async () => {
    const ref = doc(db('alice'), 'users/alice/pushSubscriptions/bad')
    await assertFails(setDoc(ref, { ...sub(), endpoint: 'http://non-securise.example' }))
    await assertFails(setDoc(ref, { ...sub(), extra: 'champ inconnu' }))
    await assertFails(setDoc(ref, { ...sub(), auth: '' }))
  })
})

describe('retrouver son foyer (profil sans foyer actif)', () => {
  it('un membre peut lister les foyers dont il fait partie', async () => {
    await assertSucceeds(getDocs(query(collection(db('alice'), 'households'), where('memberIds', 'array-contains', 'alice'))))
  })

  it("personne ne peut lister les foyers des autres", async () => {
    await assertFails(getDocs(query(collection(db('bob'), 'households'), where('memberIds', 'array-contains', 'alice'))))
    await assertFails(getDocs(collection(db('bob'), 'households')))
  })
})

describe('confidentialité : le personnel est privé', () => {
  const priv = (owner: string, name: string, id: string) => `households/${HID}/members/${owner}/${name}/${id}`

  it('revenus, épargne et documents personnels : seul le propriétaire lit, écrit et supprime', async () => {
    const cases = [
      { name: 'privateIncomes', good: income('alice', { scope: 'personal', memberId: 'alice' }), edit: { amountCents: 220000 } },
      { name: 'privateSavingsGoals', good: savingsGoal('alice', { scope: 'personal', memberId: 'alice' }), edit: { currentCents: 60000 } },
      {
        name: 'privateDocuments',
        good: documentDoc('alice', `households/${HID}/private/alice/documents/contrat.pdf`),
        edit: { name: 'Contrat 2' },
      },
    ]
    for (const c of cases) {
      const ref = doc(db('alice'), priv('alice', c.name, 'x1'))
      await assertSucceeds(setDoc(ref, c.good))
      await assertSucceeds(getDoc(ref))
      await assertSucceeds(updateDoc(ref, { ...c.edit, updatedBy: 'alice', updatedAt: serverTimestamp() }))
      // Béa (écriture), Victor (lecteur) et un étranger : ni lecture, ni liste, ni écriture, ni suppression.
      for (const other of ['bea', 'victor', 'mallory']) {
        await assertFails(getDoc(doc(db(other), priv('alice', c.name, 'x1'))))
        await assertFails(getDocs(collection(db(other), `households/${HID}/members/alice/${c.name}`)))
        await assertFails(setDoc(doc(db(other), priv('alice', c.name, 'x2')), { ...c.good, createdBy: other, updatedBy: other }))
        await assertFails(updateDoc(doc(db(other), priv('alice', c.name, 'x1')), { ...c.edit, updatedBy: other, updatedAt: serverTimestamp() }))
        await assertFails(deleteDoc(doc(db(other), priv('alice', c.name, 'x1'))))
      }
      await assertSucceeds(deleteDoc(ref))
    }
  })

  it("un lecteur n'écrit pas non plus dans son propre espace privé", async () => {
    await assertFails(setDoc(doc(db('victor'), priv('victor', 'privateIncomes', 'x1')), income('victor', { scope: 'personal', memberId: 'victor' })))
  })

  it('le personnel est refusé dans les collections partagées (revenus, épargne, dépenses)', async () => {
    const f = db('alice')
    await assertFails(setDoc(doc(f, `households/${HID}/incomes/i1`), income('alice', { scope: 'personal', memberId: 'alice' })))
    await assertFails(setDoc(doc(f, `households/${HID}/savingsGoals/g1`), savingsGoal('alice', { scope: 'personal', memberId: 'alice' })))
    await assertFails(setDoc(doc(f, `households/${HID}/expenses/p1`), expense('alice', { scope: 'personal', memberId: 'alice' })))
    // Un frais d'entreprise ne peut pas non plus être partagé.
    await assertFails(setDoc(doc(f, `households/${HID}/expenses/p2`), expense('alice', { business: 'subscription' })))
    // Passer une dépense partagée existante en « personnel » sur place est refusé aussi.
    await assertFails(updateDoc(doc(f, `households/${HID}/expenses/e1`), { scope: 'personal', memberId: 'alice', updatedBy: 'alice', updatedAt: serverTimestamp() }))
  })

  it("un espace privé n'accepte que des données personnelles du propriétaire", async () => {
    const f = db('alice')
    await assertFails(setDoc(doc(f, priv('alice', 'privateIncomes', 'x1')), income('alice', { scope: 'shared' })))
    await assertFails(setDoc(doc(f, priv('alice', 'privateIncomes', 'x2')), income('alice', { scope: 'personal', memberId: 'bea' })))
    await assertFails(setDoc(doc(f, priv('alice', 'privateExpenses', 'x3')), expense('alice', { scope: 'shared' })))
    await assertFails(setDoc(doc(f, priv('alice', 'privateDocuments', 'x4')), documentDoc('alice', `households/${HID}/private/bea/documents/volé.pdf`)))
  })

  it("la mémoire des imports est privée à chaque personne", async () => {
    const memory = (uid: string) => ({ ...stamp(uid), rules: { CARREFOUR: 'alimentation' }, exact: { 'CARTE GARAGE MARTIN': 'impots' }, business: {}, contributions: {} })
    await assertSucceeds(setDoc(doc(db('alice'), priv('alice', 'privateSettings', 'categoryRules')), memory('alice')))
    await assertFails(getDoc(doc(db('bea'), priv('alice', 'privateSettings', 'categoryRules'))))
    await assertFails(setDoc(doc(db('alice'), priv('alice', 'privateSettings', 'autre')), memory('alice')))
    // Thème synchronisé : privé à son propriétaire, valeurs contrôlées.
    await assertSucceeds(setDoc(doc(db('alice'), priv('alice', 'privateSettings', 'theme')), { ...stamp('alice'), palette: 'maison', mode: 'system' }))
    await assertFails(setDoc(doc(db('alice'), priv('alice', 'privateSettings', 'theme')), { ...stamp('alice'), palette: 'rose', mode: 'dark' }))
    await assertFails(setDoc(doc(db('alice'), priv('alice', 'privateSettings', 'theme')), { ...stamp('alice'), palette: 'clarte', mode: 'sombre' }))
    await assertFails(getDoc(doc(db('bea'), priv('alice', 'privateSettings', 'theme'))))
    await assertFails(setDoc(doc(db('bea'), priv('alice', 'privateSettings', 'theme')), { ...stamp('bea'), palette: 'clarte', mode: 'light' }))
    // L'ancien emplacement partagé n'existe plus.
    await assertFails(setDoc(doc(db('alice'), `households/${HID}/settings/categoryRules`), memory('alice')))
  })

  it('rapports de migration : lus par leur propriétaire, écrits par personne', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore() as unknown as Firestore, priv('alice', 'privacyReports', 'r1')), { counts: { expenses: 3 } })
    })
    await assertSucceeds(getDoc(doc(db('alice'), priv('alice', 'privacyReports', 'r1'))))
    await assertFails(getDoc(doc(db('bea'), priv('alice', 'privacyReports', 'r1'))))
    await assertFails(setDoc(doc(db('alice'), priv('alice', 'privacyReports', 'r2')), { counts: {} }))
    await assertFails(deleteDoc(doc(db('alice'), priv('alice', 'privacyReports', 'r1'))))
  })

  it("les préférences d'affichage d'une personne ne sont lisibles ni modifiables par une autre", async () => {
    const prefs = (uid: string) => ({ ...stamp(uid), expenses: 'personal', savings: 'common' })
    await assertSucceeds(setDoc(doc(db('alice'), `households/${HID}/settings/prefs-alice`), prefs('alice')))
    await assertSucceeds(getDoc(doc(db('alice'), `households/${HID}/settings/prefs-alice`)))
    await assertFails(getDoc(doc(db('bea'), `households/${HID}/settings/prefs-alice`)))
    await assertFails(setDoc(doc(db('bea'), `households/${HID}/settings/prefs-alice`), prefs('bea')))
  })
})

describe('usage commun inchangé', () => {
  it('chaque membre écrivain lit et gère les données communes ; le lecteur lit seulement', async () => {
    await assertSucceeds(setDoc(doc(db('alice'), `households/${HID}/expenses/c1`), expense('alice')))
    await assertSucceeds(updateDoc(doc(db('bea'), `households/${HID}/expenses/c1`), { amountCents: 9000, updatedBy: 'bea', updatedAt: serverTimestamp() }))
    await assertSucceeds(getDoc(doc(db('victor'), `households/${HID}/expenses/c1`)))
    await assertFails(updateDoc(doc(db('victor'), `households/${HID}/expenses/c1`), { amountCents: 1, updatedBy: 'victor', updatedAt: serverTimestamp() }))
    await assertSucceeds(deleteDoc(doc(db('bea'), `households/${HID}/expenses/c1`)))
  })

  it('revenus, épargne et documents partagés restent accessibles à tous les membres', async () => {
    const f = db('alice')
    await assertSucceeds(setDoc(doc(f, `households/${HID}/incomes/i1`), income('alice', { type: 'contribution', memberId: 'bea' })))
    await assertSucceeds(setDoc(doc(f, `households/${HID}/savingsGoals/g1`), savingsGoal('alice')))
    await assertSucceeds(setDoc(doc(f, `households/${HID}/documents/d1`), documentDoc('alice', `households/${HID}/documents/assurance.pdf`)))
    for (const who of ['bea', 'victor']) {
      await assertSucceeds(getDoc(doc(db(who), `households/${HID}/incomes/i1`)))
      await assertSucceeds(getDoc(doc(db(who), `households/${HID}/savingsGoals/g1`)))
      await assertSucceeds(getDoc(doc(db(who), `households/${HID}/documents/d1`)))
    }
    await assertSucceeds(updateDoc(doc(db('bea'), `households/${HID}/savingsGoals/g1`), { currentCents: 70000, updatedBy: 'bea', updatedAt: serverTimestamp() }))
    await assertFails(getDoc(doc(db('mallory'), `households/${HID}/incomes/i1`)))
  })

  it('catégories, dettes, patrimoine et réglages du foyer fonctionnent', async () => {
    const f = db('alice')
    await assertSucceeds(setDoc(doc(f, `households/${HID}/categories/c1`), { ...stamp('alice'), name: 'Courses', kind: 'expense', parentId: null, icon: 'shopping-cart', color: 'coral', order: 1, archived: false }))
    await assertSucceeds(
      setDoc(doc(f, `households/${HID}/debts/d1`), {
        ...stamp('alice'), type: 'mortgage', name: 'Maison', lender: null, contractNumber: null, principalCents: 20000000, outstandingCents: 18000000, annualRate: 3.2, startDate: Timestamp.now(), termMonths: 240, monthlyPaymentCents: 90000, insuranceCents: 2000, feesCents: 0, archived: false,
      }),
    )
    await assertSucceeds(setDoc(doc(f, `households/${HID}/assets/a1`), { ...stamp('alice'), name: 'Livret', type: 'savings', valueCents: 500000, valuedAt: Timestamp.now(), history: [], archived: false }))
    await assertSucceeds(setDoc(doc(f, `households/${HID}/settings/budgetSplit`), { ...stamp('alice'), plans: { alice: { commonCents: 150000, savingsCents: 0, investCents: 0 } }, history: { '0000-00': { alice: { commonCents: 100000 } }, '2026-12': { alice: { commonCents: 150000 } } } }))
    await assertFails(setDoc(doc(f, `households/${HID}/settings/budgetSplit`), { ...stamp('alice'), plans: {}, history: 'x' }))
    await assertSucceeds(setDoc(doc(db('bea'), `households/${HID}/settings/budgetGlobal`), { ...stamp('bea'), totalCents: 300000 }))
    // Jour de début de mois (1 à 28), consentement IA, catégorie de remboursement, historique d'un capital restant dû.
    await assertSucceeds(setDoc(doc(f, `households/${HID}/settings/monthStart`), { ...stamp('alice'), day: 1 }))
    await assertFails(setDoc(doc(f, `households/${HID}/settings/monthStart`), { ...stamp('alice'), day: 31 }))
    await assertFails(setDoc(doc(f, `households/${HID}/settings/monthStart`), { ...stamp('alice'), day: 'six' }))
    await assertSucceeds(setDoc(doc(f, `households/${HID}/settings/ai`), { ...stamp('alice'), shareNames: true }))
    await assertFails(setDoc(doc(f, `households/${HID}/settings/ai`), { ...stamp('alice'), shareNames: 'oui' }))
    await assertSucceeds(setDoc(doc(f, `households/${HID}/incomes/refund1`), income('alice', { type: 'reimbursement', refundCategoryId: 'courses' })))
    await assertFails(setDoc(doc(f, `households/${HID}/incomes/refund2`), income('alice', { type: 'reimbursement', refundCategoryId: 42 })))
    await assertSucceeds(
      setDoc(doc(f, `households/${HID}/debts/d2`), {
        ...stamp('alice'), type: 'mortgage', name: 'Maison', lender: null, contractNumber: null, principalCents: 20000000, outstandingCents: 18000000, annualRate: 3.2, startDate: Timestamp.now(), termMonths: 240, monthlyPaymentCents: 90000, insuranceCents: 2000, feesCents: 0, archived: false,
        outstandingHistory: [{ valueCents: 18000000, date: Timestamp.now() }],
      }),
    )
    await assertFails(setDoc(doc(f, `households/${HID}/settings/inconnu`), { ...stamp('alice'), x: 1 }))
  })
})

describe('schéma strict', () => {
  const f = () => db('alice')
  const e = (id: string) => doc(f(), `households/${HID}/expenses/${id}`)

  it('refuse champs inconnus, types faux et bornes dépassées', async () => {
    await assertSucceeds(setDoc(e('ok'), expense('alice')))
    await assertFails(setDoc(e('s1'), expense('alice', { champInconnu: 'x' })))
    await assertFails(setDoc(e('s2'), expense('alice', { amountCents: '8742' })))
    await assertFails(setDoc(e('s3'), expense('alice', { amountCents: 0 })))
    await assertFails(setDoc(e('s4'), expense('alice', { amountCents: -5 })))
    await assertFails(setDoc(e('s5'), expense('alice', { amountCents: 100000000001 })))
    await assertFails(setDoc(e('s6'), expense('alice', { paymentMethod: 'bitcoin' })))
    await assertFails(setDoc(e('s7'), expense('alice', { kind: 'autre' })))
    await assertFails(setDoc(e('s8'), expense('alice', { date: '2026-10-01' })))
    await assertFails(setDoc(e('s9'), expense('alice', { note: 'x'.repeat(281) })))
    await assertFails(setDoc(e('s10'), expense('alice', { merchant: 'x'.repeat(121) })))
    await assertFails(setDoc(e('s11'), expense('alice', { categoryId: '' })))
    await assertFails(setDoc(e('s12'), expense('alice', { recurringDay: 40 })))
    await assertFails(setDoc(e('s13'), expense('alice', { receiptPath: `households/autre-foyer/receipts/t.png` })))
    await assertSucceeds(setDoc(e('s14'), expense('alice', { receiptPath: `households/${HID}/receipts/t.png`, source: 'import', categoryPending: true })))
  })

  it("un champ obligatoire ne peut pas disparaître lors d'une mise à jour", async () => {
    await assertFails(updateDoc(doc(f(), `households/${HID}/expenses/e1`), { date: deleteField(), updatedBy: 'alice', updatedAt: serverTimestamp() }))
    await assertFails(updateDoc(doc(f(), `households/${HID}/expenses/e1`), { surprise: 1, updatedBy: 'alice', updatedAt: serverTimestamp() }))
  })

  it('revenus : type, fréquence et montant contrôlés', async () => {
    const i = (id: string) => doc(f(), `households/${HID}/incomes/${id}`)
    await assertSucceeds(setDoc(i('i1'), income('alice')))
    await assertFails(setDoc(i('i2'), income('alice', { type: 'loterie' })))
    await assertFails(setDoc(i('i3'), income('alice', { frequency: 'hebdo' })))
    await assertFails(setDoc(i('i4'), income('alice', { amountCents: 21.5 })))
    await assertFails(setDoc(i('i5'), income('alice', { memberId: 'mallory' })))
  })

  it('documents : seulement un fichier du bon dossier du bon foyer', async () => {
    const d = (id: string) => doc(f(), `households/${HID}/documents/${id}`)
    await assertFails(setDoc(d('d1'), documentDoc('alice', `households/${HID}/receipts/x.pdf`)))
    await assertFails(setDoc(d('d2'), documentDoc('alice', `households/autre/documents/x.pdf`)))
    await assertFails(setDoc(d('d3'), documentDoc('alice', `households/${HID}/documents/x.pdf`, { sizeBytes: 16 * 1024 * 1024 })))
    await assertSucceeds(setDoc(d('d4'), documentDoc('alice', `households/${HID}/documents/x.pdf`)))
  })
})

describe('tickets : espace privé ou partagé', () => {
  const e = (id: string) => doc(db('alice'), `households/${HID}/expenses/${id}`)

  it("une dépense partagée peut citer le ticket privé de son auteur (le serveur le déplace), pas celui d'un autre", async () => {
    await assertSucceeds(setDoc(e('t1'), expense('alice', { receiptPath: `households/${HID}/private/alice/receipts/t.png` })))
    await assertFails(setDoc(e('t2'), expense('alice', { receiptPath: `households/${HID}/private/bea/receipts/t.png` })))
  })

  it('une dépense privée cite un ticket de son dossier privé, ou (juste après privatisation) du dossier partagé', async () => {
    const p = (id: string) => doc(db('alice'), `households/${HID}/members/alice/privateExpenses/${id}`)
    const priv = (extra: Record<string, unknown>) => expense('alice', { scope: 'personal', memberId: 'alice', ...extra })
    await assertSucceeds(setDoc(p('t1'), priv({ receiptPath: `households/${HID}/private/alice/receipts/t.png` })))
    await assertSucceeds(setDoc(p('t2'), priv({ receiptPath: `households/${HID}/receipts/t.png` })))
    await assertFails(setDoc(p('t3'), priv({ receiptPath: `households/${HID}/private/bea/receipts/t.png` })))
  })
})

describe('anciennes données conservées', () => {
  it("les abonnements (fonction retirée) : plus de création ; seuls les mois ignorés se mettent à jour", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore() as unknown as Firestore, `households/${HID}/subscriptions/s1`), { ...stamp('alice'), name: 'Netflix', amountCents: 1500, archived: false, skippedMonths: [] })
    })
    const ref = doc(db('bea'), `households/${HID}/subscriptions/s1`)
    await assertSucceeds(getDoc(ref))
    await assertSucceeds(updateDoc(ref, { skippedMonths: ['2026-10'], updatedBy: 'bea', updatedAt: serverTimestamp() }))
    await assertFails(updateDoc(ref, { amountCents: 1, updatedBy: 'bea', updatedAt: serverTimestamp() }))
    await assertFails(setDoc(doc(db('alice'), `households/${HID}/subscriptions/s2`), { ...stamp('alice'), name: 'Autre', amountCents: 1, archived: false }))
  })
})

describe('mémoire des suppressions d’import', () => {
  it('partagée pour le commun, privée pour l’espace personnel ; schéma strict', async () => {
    const ids = (uid: string, extra: Record<string, unknown> = {}) => ({ ...stamp(uid), ids: ['imp_abc'], ...extra })
    await assertSucceeds(setDoc(doc(db('alice'), `households/${HID}/settings/importTombstones`), ids('alice')))
    await assertSucceeds(getDoc(doc(db('bea'), `households/${HID}/settings/importTombstones`)))
    await assertFails(setDoc(doc(db('alice'), `households/${HID}/settings/importTombstones2`), ids('alice')))
    await assertFails(setDoc(doc(db('bea'), `households/${HID}/settings/importTombstones`), ids('bea', { ids: 'pas une liste' })))
    await assertSucceeds(setDoc(doc(db('alice'), `households/${HID}/members/alice/privateSettings/importTombstones`), ids('alice')))
    await assertFails(getDoc(doc(db('bea'), `households/${HID}/members/alice/privateSettings/importTombstones`)))
  })
})
