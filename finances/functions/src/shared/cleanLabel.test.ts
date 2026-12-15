import { describe, expect, it } from 'vitest'
import { cleanBankLabel } from './cleanLabel.js'

describe('cleanBankLabel', () => {
  it('retire numéro de carte masqué et date, garde le commerçant', () => {
    expect(cleanBankLabel('CARTE X1234 03/10 CARREFOUR MARKET')).toBe('Carte Carrefour Market')
    expect(cleanBankLabel('PAIEMENT CB 4974 **** **** 1234 BOULANGERIE DUPONT 12H34')).toBe('Paiement Cb Boulangerie Dupont')
  })

  it('retire références, mandats et identifiants créancier', () => {
    const cleaned = cleanBankLabel('PRLV SEPA EDF CLIENTS PARTICULIERS REF 8842105 MANDAT ABC12345 ICS FR12ZZZ123456')
    expect(cleaned).toBe('Prlv Sepa Edf Clients Particuliers')
    expect(cleaned).not.toMatch(/\d/)
  })

  it('retire IBAN, e-mail, téléphone et longues suites de chiffres', () => {
    const cleaned = cleanBankLabel('VIR SEPA M ADAO TEIXEIRA FR76 3000 6000 0112 3456 7890 189 adao@mail.fr 06 12 34 56 78 REMB 123456789')
    expect(cleaned).not.toMatch(/FR76|@|06 12|123456789|7890/)
    expect(cleaned).toContain('Adao Teixeira')
  })

  it('garde un libellé lisible : casse mixte conservée, montants courts conservés', () => {
    expect(cleanBankLabel('Virement Loyer novembre 750')).toBe('Virement Loyer novembre 750')
    expect(cleanBankLabel('SALAIRE ENTREPRISE SA')).toBe('Salaire Entreprise Sa')
  })

  it('ne renvoie jamais un libellé vide et borne la longueur', () => {
    expect(cleanBankLabel('X1234 03/10 123456789')).toBe('Opération bancaire')
    expect(cleanBankLabel('A '.repeat(200)).length).toBeLessThanOrEqual(120)
  })
})
