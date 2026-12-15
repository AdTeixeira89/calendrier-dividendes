import { describe, expect, it } from 'vitest'
import { checkStatementBalances, decodeStatement, parseAmountDetailed, parseBankCsv, parseBankTable, parseStatementAmount, parseStatementDate } from './bankStatement'
import { cellToText } from './statementFile'

const ok = (text: string) => {
  const result = parseBankCsv(text)
  if (!result.ok) throw new Error(result.error)
  return result
}
const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

describe('parseStatementAmount', () => {
  it.each([
    ['45,60', 4560],
    ['-45,60', -4560],
    ['1 234,56', 123456],
    ['1 234,56', 123456],
    ['1.234,56', 123456],
    ['1,234.56', 123456],
    ['(12,50)', -1250],
    ['12,50-', -1250],
    ['+12.5', 1250],
    ['12,50 €', 1250],
    ['0,05', 5],
  ])('%s → %i centimes', (raw, cents) => expect(parseStatementAmount(raw)).toBe(cents))

  it.each(['', 'abc', '12,34,56,7', '--5'])('refuse « %s »', (raw) => expect(parseStatementAmount(raw)).toBeNull())
})

describe('parseStatementDate', () => {
  it('accepte les formats courants et refuse les dates impossibles', () => {
    expect(day(parseStatementDate('24/09/2026')!)).toBe('2026-09-24')
    expect(day(parseStatementDate('24-09-26')!)).toBe('2026-09-24')
    expect(day(parseStatementDate('2026-09-24 10:32:00')!)).toBe('2026-09-24')
    expect(day(parseStatementDate('24.09.2026')!)).toBe('2026-09-24')
    expect(parseStatementDate('31/02/2026')).toBeNull()
    expect(parseStatementDate('Solde')).toBeNull()
  })
})

describe('parseBankCsv', () => {
  it('lit un relevé « Date;Libellé;Débit;Crédit » (virgule décimale, milliers avec espace)', () => {
    const { rows, skipped } = ok(
      ['Date;Libellé;Débit;Crédit', '03/10/2026;CARTE X1234 CARREFOUR MARKET;45,60;', '01/10/2026;VIR SALAIRE ENTREPRISE;;2 150,00'].join('\n'),
    )
    expect(skipped).toBe(0)
    expect(rows.map((r) => [day(r.date), r.amountCents])).toEqual([
      ['2026-10-03', -4560],
      ['2026-10-01', 215000],
    ])
    expect(rows[0]!.label).toBe('CARTE X1234 CARREFOUR MARKET')
  })

  it('lit un montant signé unique, des lignes d’en-tête de banque avant le tableau et des champs entre guillemets', () => {
    const { rows } = ok(
      [
        'Compte courant n° 00012345678',
        'Période du 01/09/2026 au 30/09/2026',
        '',
        'Date opération;Date valeur;Libellé;Montant;Devise',
        '"29/09/2026";"30/09/2026";"PRLV SEPA ORANGE; FACTURE 09";"-39,99";"EUR"',
      ].join('\n'),
    )
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ label: 'PRLV SEPA ORANGE; FACTURE 09', amountCents: -3999 })
    expect(day(rows[0]!.date)).toBe('2026-09-29')
  })

  it('lit un export anglais séparé par des virgules (montants avec point décimal)', () => {
    const { rows } = ok(['Date,Description,Amount,Balance', '2026-09-24,"Coffee, Paris",-3.50,100.00', '2026-09-25,Refund,12.00,112.00'].join('\n'))
    expect(rows.map((r) => r.amountCents)).toEqual([-350, 1200])
    expect(rows[0]!.label).toBe('Coffee, Paris')
  })

  it('sans en-tête, devine les colonnes d’après leur contenu', () => {
    const { rows } = ok(['03/10/2026;CARREFOUR MARKET;-45,60', '02/10/2026;EDF;-82,10', '01/10/2026;SALAIRE;2150,00'].join('\n'))
    expect(rows.map((r) => r.amountCents)).toEqual([-4560, -8210, 215000])
    expect(rows[2]!.label).toBe('SALAIRE')
  })

  it('compte les lignes inexploitables (totaux, soldes) sans faire échouer l’import', () => {
    const { rows, skipped } = ok(['Date;Libellé;Débit;Crédit', '03/10/2026;CARREFOUR;10,00;', 'Total;;10,00;', '04/10/2026;;5,00;'].join('\n'))
    expect(rows).toHaveLength(1)
    expect(skipped).toBe(2)
  })

  it('un débit saisi en négatif reste une dépense', () => {
    const { rows } = ok(['Date;Libellé;Débit;Crédit', '03/10/2026;CARREFOUR;-10,00;'].join('\n'))
    expect(rows[0]!.amountCents).toBe(-1000)
  })

  it('explique clairement un fichier qui n’est pas un relevé', () => {
    expect(parseBankCsv('juste du texte')).toMatchObject({ ok: false })
    expect(parseBankCsv('a;b;c\n1;2;3')).toMatchObject({ ok: false, error: expect.stringContaining('Colonnes non reconnues') })
  })
})

describe('decodeStatement', () => {
  it('relit un fichier Windows-1252 (accents des banques françaises) et ignore le BOM UTF-8', () => {
    const latin1 = Uint8Array.from([...'Libell'].map((c) => c.charCodeAt(0)).concat([0xe9]))
    expect(decodeStatement(latin1.buffer)).toBe('Libellé')
    const utf8 = new TextEncoder().encode('﻿Libellé')
    expect(decodeStatement(utf8.buffer as ArrayBuffer)).toBe('Libellé')
  })
})

describe('Sens, soldes et montants ambigus', () => {
  it('colonne « Sens » : un montant en valeur absolue prend son signe du sens (les dépenses ne deviennent pas des revenus)', () => {
    const { rows } = ok(['Date;Libellé;Montant;Sens', '03/10/2026;CARREFOUR MARKET;45,60;D', '02/10/2026;SALAIRE ENTREPRISE;2 150,00;C', '01/10/2026;EDF;82,10;Débit'].join('\n'))
    expect(rows.map((r) => r.amountCents)).toEqual([-4560, 215000, -8210])
  })

  it('une colonne « Solde » avec titre n’est jamais lue comme montant', () => {
    const { rows } = ok(['Date;Libellé;Débit;Crédit;Solde', '03/10/2026;CARREFOUR;45,60;;1 954,40', '02/10/2026;SALAIRE;;2 150,00;2 000,00'].join('\n'))
    expect(rows.map((r) => r.amountCents)).toEqual([-4560, 215000])
    expect(rows.map((r) => r.balanceCents)).toEqual([195440, 200000])
  })

  it('sans titres : un solde courant est reconnu à sa cohérence et n’est pas pris pour le montant', () => {
    const { rows } = ok(['01/10/2026;SALAIRE;2000,00;2000,00', '02/10/2026;LOYER;-750,00;1250,00', '03/10/2026;COURSES;-45,60;1204,40', '04/10/2026;EDF;-82,10;1122,30'].join('\n'))
    expect(rows.map((r) => r.amountCents)).toEqual([200000, -75000, -4560, -8210])
  })

  it('sans titres et sans moyen de trancher : bloqué avec une explication, rien n’est deviné', () => {
    const result = parseBankCsv(['01/10/2026;ACHAT;10,00;99,00', '02/10/2026;ACHAT;20,00;12,00', '03/10/2026;ACHAT;30,00;45,00'].join('\n'))
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining('impossible de savoir laquelle est le montant') })
  })

  it('« 12,345 » et « 1.234 » sont ambigus : les deux lectures sont proposées, jamais devinées', () => {
    expect(parseAmountDetailed('12,345')).toEqual({ cents: 1235, alternatives: [1235, 1234500] })
    expect(parseAmountDetailed('1.234')).toEqual({ cents: 123, alternatives: [123, 123400] })
    expect(parseAmountDetailed('-12,345')).toEqual({ cents: -1235, alternatives: [-1235, -1234500] })
    // sans ambiguïté
    expect(parseAmountDetailed('1.234.567')).toEqual({ cents: 123456700 })
    expect(parseAmountDetailed('1 234,56')).toEqual({ cents: 123456 })
    expect(parseAmountDetailed('12,34,56,7')).toBeNull()
  })

  it('Excel : un nombre 12,345 € garde sa valeur exacte au lieu de devenir 12 345 €', () => {
    expect(cellToText(12.345)).toBe('n:12.345')
    expect(parseAmountDetailed(cellToText(12.345))).toEqual({ cents: 1235, alternatives: [1235, 1234500] })
    expect(parseAmountDetailed(cellToText(12.5))).toEqual({ cents: 1250 })
    expect(parseAmountDetailed(cellToText(-4560.1))).toEqual({ cents: -456010 })
    const result = parseBankTable([['Date', 'Libellé', 'Montant'], ['03/10/2026', 'GARAGE', cellToText(12.345)], ['04/10/2026', 'EDF', cellToText(-82.1)]], { excelSerials: true })
    if (!result.ok) throw new Error(result.error)
    expect(result.rows[0]).toMatchObject({ amountCents: 1235, ambiguous: [1235, 1234500] })
    expect(result.rows[1]!.ambiguous).toBeUndefined()
  })

  it('débit ET crédit renseignés sur la même ligne : les deux lectures sont proposées', () => {
    const { rows } = ok(['Date;Libellé;Débit;Crédit', '03/10/2026;REMBOURSEMENT PARTIEL;10,00;4,00'].join('\n'))
    expect(rows[0]!.ambiguous).toEqual([-1000, 400])
  })

  it('lit la référence bancaire et le compte d’en-tête', () => {
    const { rows, info } = ok(['Compte courant n° 00012345678', 'Date;Libellé;Montant;Référence', '03/10/2026;PRLV EDF;-82,10;REF884210'].join('\n'))
    expect(rows[0]!.reference).toBe('REF884210')
    expect(info.accountHint).toBe('00012345678')
  })
})

describe('contrôle de cohérence avec les soldes du relevé', () => {
  it('soldes d’ouverture et de clôture : la somme des opérations doit les relier', () => {
    const text = ['Ancien solde;;;1000,00', 'Date;Libellé;Montant', '02/10/2026;SALAIRE;2000,00', '03/10/2026;LOYER;-750,00', 'Nouveau solde;;;2250,00'].join('\n')
    const result = ok(text)
    expect(result.info).toMatchObject({ openingBalanceCents: 100000, closingBalanceCents: 225000 })
    expect(checkStatementBalances(result.rows, result.info)).toMatchObject({ status: 'ok', gapCents: 0 })
  })

  it('une opération manquante est signalée avec l’écart', () => {
    const text = ['Ancien solde;;;1000,00', 'Date;Libellé;Montant', '02/10/2026;SALAIRE;2000,00', 'Nouveau solde;;;2250,00'].join('\n')
    const result = ok(text)
    expect(checkStatementBalances(result.rows, result.info)).toMatchObject({ status: 'mismatch', gapCents: 75000 })
  })

  it('soldes ligne à ligne, relevé du plus récent au plus ancien ou l’inverse', () => {
    const asc = ok(['Date;Libellé;Montant;Solde', '01/10/2026;SALAIRE;2000,00;2000,00', '02/10/2026;LOYER;-750,00;1250,00', '03/10/2026;COURSES;-50,00;1200,00'].join('\n'))
    expect(checkStatementBalances(asc.rows, asc.info).status).toBe('ok')
    const desc = ok(['Date;Libellé;Montant;Solde', '03/10/2026;COURSES;-50,00;1200,00', '02/10/2026;LOYER;-750,00;1250,00', '01/10/2026;SALAIRE;2000,00;2000,00'].join('\n'))
    expect(checkStatementBalances(desc.rows, desc.info).status).toBe('ok')
    const broken = ok(['Date;Libellé;Montant;Solde', '01/10/2026;SALAIRE;2000,00;2000,00', '02/10/2026;LOYER;-750,00;1250,00', '03/10/2026;COURSES;-50,00;1100,00', '04/10/2026;EDF;-10,00;1090,00'].join('\n'))
    expect(checkStatementBalances(broken.rows, broken.info)).toMatchObject({ status: 'mismatch' })
  })

  it('sans solde dans le relevé : la cohérence ne peut pas être vérifiée, et le dit', () => {
    const r = ok(['Date;Libellé;Montant', '01/10/2026;SALAIRE;2000,00'].join('\n'))
    expect(checkStatementBalances(r.rows, r.info).status).toBe('unknown')
  })
})

describe('décodage UTF-16', () => {
  const utf16le = (text: string, bom: boolean) => {
    const bytes: number[] = bom ? [0xff, 0xfe] : []
    for (const ch of text) bytes.push(ch.charCodeAt(0) & 0xff, ch.charCodeAt(0) >> 8)
    return Uint8Array.from(bytes).buffer
  }

  it('relit un relevé UTF-16 (avec ou sans BOM) : accents et séparateurs intacts', () => {
    const csv = 'Date;Libellé;Montant\n03/10/2026;PRÉLÈVEMENT EDF;-82,10'
    expect(decodeStatement(utf16le(csv, true))).toBe(csv)
    expect(decodeStatement(utf16le(csv, false))).toBe(csv)
    const parsed = parseBankCsv(decodeStatement(utf16le(csv, true)))
    expect(parsed.ok && parsed.rows[0]!.label).toBe('PRÉLÈVEMENT EDF')
  })
})
