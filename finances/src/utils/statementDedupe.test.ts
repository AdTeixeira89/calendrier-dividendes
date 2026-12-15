import { Timestamp } from 'firebase/firestore'
import { describe, expect, it } from 'vitest'
import type { Category } from '@/types'
import type { StatementRow } from './bankStatement'
import { buildImportPreview, fingerprintOf, labelSimilarity, type PreviewContext } from './statementImport'

const stamp = Timestamp.now()
const cat = (id: string, name: string): Category => ({ id, name, kind: 'expense', parentId: null, icon: 'x', color: 'coral', order: 0, archived: false, householdId: 'h', createdBy: 'u', createdAt: stamp, updatedBy: 'u', updatedAt: stamp })
const categories = [cat('alimentation', 'Alimentation'), cat('autres', 'Autres')]
const day = (d: number, m = 9) => new Date(2026, m, d, 12)
const op = (d: number, label: string, amountCents: number, extra: Partial<StatementRow> = {}): StatementRow => ({ date: day(d), label, amountCents, ...extra })
const ctx = (extra: Partial<PreviewContext> = {}): PreviewContext => ({ categories, expenses: [], incomes: [], ...extra })
/** Ce qu'une dépense importée laisse en base : même identifiant que dans l'aperçu. */
const stored = (id: string, amountCents: number, date: Date, merchant = 'Boulangerie') => ({ id, amountCents, date: Timestamp.fromDate(date), merchant, categoryId: 'alimentation', categoryPending: false })

describe('empreinte anti-doublon', () => {
  it('relevés qui se chevauchent : les opérations communes sont « déjà importées », les nouvelles restent, rien n’est oublié', () => {
    const first = [op(1, 'CARTE X1234 BOULANGERIE PAUL', -250), op(5, 'PRLV SEPA EDF REF 8842', -8210), op(10, 'CARTE X1234 CARREFOUR', -4560)]
    const imported = buildImportPreview(first, ctx()).map((p) => stored(p.id, p.amountCents, p.date))
    const overlapping = [op(5, 'PRLV SEPA EDF REF 8842', -8210), op(10, 'CARTE X1234 CARREFOUR', -4560), op(12, 'CARTE X1234 LIDL', -3000), op(15, 'CARTE X1234 PHARMACIE', -1200)]
    const preview = buildImportPreview(overlapping, ctx({ expenses: imported }))
    expect(preview.map((p) => p.flag)).toEqual(['imported', 'imported', null, null])
    expect(preview.filter((p) => p.include).map((p) => p.merchant)).toEqual(['Lidl', 'Pharmacie'])
  })

  it('deux opérations identiques légitimes le même jour : deux identifiants, aucune n’est décochée', () => {
    const rows = [op(3, 'CARTE X1234 BOULANGERIE PAUL', -250), op(3, 'CARTE X1234 BOULANGERIE PAUL', -250)]
    const preview = buildImportPreview(rows, ctx())
    expect(preview[0]!.id).not.toBe(preview[1]!.id)
    expect(preview.map((p) => [p.flag, p.include])).toEqual([[null, true], [null, true]])
  })

  it('un relevé partiel n’empêche pas d’importer la vraie dépense identique qui suit', () => {
    const partial = buildImportPreview([op(3, 'CARTE X1234 CAFE', -250)], ctx())
    const imported = [stored(partial[0]!.id, 250, day(3), 'Cafe')]
    const full = buildImportPreview([op(3, 'CARTE X1234 CAFE', -250), op(3, 'CARTE X1234 CAFE', -250)], ctx({ expenses: imported }))
    expect(full.map((p) => p.flag)).toEqual(['imported', null])
    expect(full[1]!.include).toBe(true)
  })

  it('la référence bancaire identifie l’opération, quel que soit son rang dans le fichier', () => {
    const a = op(3, 'VIR SEPA DUPONT', 10000, { reference: 'R1' })
    const b = op(3, 'VIR SEPA DUPONT', 10000, { reference: 'R2' })
    const one = buildImportPreview([a, b], ctx())
    const reversed = buildImportPreview([b, a], ctx())
    expect(one[0]!.id).toBe(reversed[1]!.id)
    expect(one[1]!.id).toBe(reversed[0]!.id)
    expect(one[0]!.id).not.toBe(one[1]!.id)
  })

  it('le compte source fait partie de l’empreinte : même opération sur deux comptes, deux historiques', () => {
    const rows = [op(3, 'CARTE X1234 CAFE', -250)]
    expect(buildImportPreview(rows, ctx({ account: 'FR761234' }))[0]!.id).not.toBe(buildImportPreview(rows, ctx({ account: 'FR769999' }))[0]!.id)
    expect(fingerprintOf(rows[0]!, 'A')).not.toBe(fingerprintOf(rows[0]!, 'B'))
  })

  it('l’empreinte ignore numéros de carte et références du libellé : la même opération relue reste la même', () => {
    expect(fingerprintOf(op(3, 'CARTE X1234 03/10 CAFE DE PARIS REF 777', -250))).toBe(fingerprintOf(op(3, 'CARTE X9876 03/10 CAFE DE PARIS REF 123', -250)))
  })

  it('les imports déjà en base (ancienne formule d’identifiant) restent reconnus', () => {
    // identifiant tel que l'ancienne version le calculait : jour | montant signé | commerçant | rang
    const legacy = buildImportPreview([op(3, 'CARTE CAFE', -250)], ctx())[0]!
    expect(legacy.id).toMatch(/^imp_/)
    const asLegacy = 'imp_' + (function hash(text: string) {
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
    })('2026-10-03|-250|CAFE|0')
    const again = buildImportPreview([op(3, 'CARTE CAFE', -250)], ctx({ expenses: [stored(asLegacy, 250, day(3), 'Cafe')] }))[0]!
    expect(again).toMatchObject({ flag: 'imported', include: false })
  })

  it('l’identifiant ne bouge pas quand le montant ambigu est choisi plus tard', () => {
    const ambiguous = buildImportPreview([op(3, 'CARTE GARAGE', -1235, { ambiguous: [-1235, -1234500] })], ctx())[0]!
    expect(ambiguous.id).toBe(buildImportPreview([op(3, 'CARTE GARAGE', -1235)], ctx())[0]!.id)
  })
})

describe('suppression mémorisée', () => {
  it('une opération importée puis supprimée ne ressuscite pas au réimport du même relevé', () => {
    const rows = [op(3, 'CARTE X1234 CAFE', -250), op(5, 'CARTE X1234 LIDL', -3000)]
    const first = buildImportPreview(rows, ctx())
    const deletedId = first[0]!.id
    const again = buildImportPreview(rows, ctx({ deleted: [deletedId], expenses: [stored(first[1]!.id, 3000, day(5), 'Lidl')] }))
    expect(again[0]).toMatchObject({ flag: 'deleted', include: false })
    expect(again[1]).toMatchObject({ flag: 'imported', include: false })
  })

  it('reconnaît aussi une suppression enregistrée sous l’ancienne formule d’identifiant', () => {
    const legacy = buildImportPreview([op(3, 'CARTE CAFE', -250)], ctx())[0]!
    expect(legacy.flag).toBeNull()
  })
})

describe('doublon probable : le libellé compte', () => {
  const manual = (merchant: string | null) => [stored('m1', 4560, day(2), merchant ?? '')].map((e) => ({ ...e, merchant }))

  it('même montant, jour proche et libellé proche : doublon probable, avec comparaison côte à côte', () => {
    const [p] = buildImportPreview([op(3, 'CARTE X1234 CARREFOUR MARKET', -4560)], ctx({ expenses: manual('Carrefour') }))
    expect(p).toMatchObject({ flag: 'duplicate', include: false })
    expect(p!.duplicateOf).toMatchObject({ label: 'Carrefour', amountCents: 4560 })
  })

  it('même montant et même jour mais autre libellé : PAS un doublon, l’opération reste cochée et le rapprochement est signalé', () => {
    const [p] = buildImportPreview([op(3, 'CARTE X1234 GARAGE MARTIN', -4560)], ctx({ expenses: manual('Carrefour') }))
    expect(p).toMatchObject({ flag: null, include: true })
    expect(p!.lookalike?.label).toBe('Carrefour')
  })

  it('une saisie sans libellé ne peut pas être comparée : le montant et le jour font foi', () => {
    const [p] = buildImportPreview([op(3, 'CARTE X1234 CARREFOUR', -4560)], ctx({ expenses: manual(null) }))
    expect(p!.flag).toBe('duplicate')
  })

  it('proximité des libellés', () => {
    expect(labelSimilarity('CARTE X1 CARREFOUR MARKET', 'Carrefour')).toBe(1)
    expect(labelSimilarity('PRLV SEPA EDF CLIENTS', 'Garage Martin')).toBe(0)
  })
})

describe('anciennes dépenses automatiques', () => {
  const auto = (id: string, amountCents: number, date: Date, merchant: string) => ({ ...stored(id, amountCents, date, merchant), recurrenceId: 'sub1' })

  it('une dépense automatique ancienne qui double un prélèvement importé est proposée au remplacement', () => {
    const existing = [auto('auto1', 1599, day(5, 9), 'Netflix')]
    const [p] = buildImportPreview([op(5, 'PRLV SEPA NETFLIX.COM', -1599)], ctx({ expenses: existing }))
    expect(p!.autoTwin).toMatchObject({ id: 'auto1' })
    expect(p!.replaceAuto).toBe(true)
  })

  it('même prélèvement tombé sur le mois suivant (deux mois différents) : retrouvé dans la fenêtre', () => {
    const existing = [auto('auto1', 1599, new Date(2026, 8, 30, 12), 'Netflix')]
    const [p] = buildImportPreview([op(2, 'PRLV SEPA NETFLIX.COM', -1599)].map((r) => ({ ...r, date: new Date(2026, 9, 2, 12) })), ctx({ expenses: existing }))
    expect(p!.autoTwin?.id).toBe('auto1')
  })

  it('une dépense automatique sans rapport (autre montant, autre libellé) n’est jamais touchée', () => {
    const existing = [auto('auto1', 1599, day(5), 'Netflix')]
    expect(buildImportPreview([op(5, 'CARTE X1234 CARREFOUR', -4560)], ctx({ expenses: existing }))[0]!.autoTwin).toBeUndefined()
  })

  it('une dépense manuelle n’est pas une dépense automatique : jamais remplacée', () => {
    const existing = [stored('manuel', 1599, day(5), 'Netflix')]
    expect(buildImportPreview([op(5, 'PRLV SEPA NETFLIX.COM', -1599)], ctx({ expenses: existing }))[0]!.autoTwin).toBeUndefined()
  })
})

describe('montant ambigu', () => {
  it('une ligne au montant ambigu attend le choix de l’utilisateur : décochée, avec ses deux lectures', () => {
    const [p] = buildImportPreview([op(3, 'CARTE GARAGE', -1235, { ambiguous: [-1235, -1234500] })], ctx())
    expect(p).toMatchObject({ flag: 'ambiguous', include: false, ambiguousOptions: [-1235, -1234500] })
  })
})
