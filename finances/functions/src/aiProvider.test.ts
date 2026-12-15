import { describe, expect, it } from 'vitest'
import { InvalidAIResponseError, extractNumbers, validateStructuredAnswer } from './aiProvider.js'
import type { HouseholdFacts } from './context.js'

const facts: HouseholdFacts = {
  month: '2026-09',
  items: [
    { key: 'total_income', label: 'Revenus du mois', value: '3 000,00 €' },
    { key: 'total_expenses', label: 'Dépenses du mois', value: '2 200,00 €' },
  ],
}

describe('validateStructuredAnswer', () => {
  it('accepte une réponse dont toutes les sources existent dans le contexte', () => {
    const answer = {
      data: [{ label: 'Revenus', value: '3 000,00 €', source: 'total_income' }],
      calculations: [],
      estimates: [],
      suggestions: ['Continuez ainsi.'],
    }
    expect(validateStructuredAnswer(answer, facts)).toEqual(answer)
  })

  it("rejette une réponse citant une source qui n'existe pas dans le contexte (donnée inventée)", () => {
    const answer = {
      data: [{ label: 'Patrimoine net', value: '50 000,00 €', source: 'net_worth' }],
      calculations: [],
      estimates: [],
      suggestions: [],
    }
    expect(() => validateStructuredAnswer(answer, facts)).toThrow(InvalidAIResponseError)
  })

  it('rejette une réponse mal formée (champ manquant)', () => {
    expect(() => validateStructuredAnswer({ data: [] }, facts)).toThrow(InvalidAIResponseError)
  })

  it('rejette un élément sans source', () => {
    const answer = { data: [{ label: 'x', value: 'y' }], calculations: [], estimates: [], suggestions: [] }
    expect(() => validateStructuredAnswer(answer, facts)).toThrow(InvalidAIResponseError)
  })
})

describe('chaque montant affiché est vérifié contre sa source', () => {
  const answer = (data: unknown[], extra: Record<string, unknown> = {}) => ({ data, calculations: [], estimates: [], suggestions: [], ...extra })

  it('lit les nombres d’un texte français', () => {
    expect(extractNumbers('3 000,00 € dont 15 % et 2 opérations')).toEqual([3000, 15, 2])
    expect(extractNumbers('1 234,50 €')).toEqual([1234.5])
  })

  it('rejette une donnée dont le montant diffère de celui du fait cité', () => {
    expect(() => validateStructuredAnswer(answer([{ label: 'Revenus', value: '3 500,00 €', source: 'total_income' }]), facts)).toThrow(InvalidAIResponseError)
  })

  it('accepte le même montant écrit autrement (espaces insécables)', () => {
    expect(() => validateStructuredAnswer(answer([{ label: 'Revenus', value: '3 000,00 €', source: 'total_income' }]), facts)).not.toThrow()
  })

  it('un calcul ne peut s’appuyer que sur des chiffres du contexte', () => {
    const ok = { calculations: [{ label: 'Écart', value: '3 000,00 € moins 2 200,00 €', source: 'total_income' }] }
    expect(() => validateStructuredAnswer(answer([], ok), facts)).not.toThrow()
    const bad = { calculations: [{ label: 'Écart', value: '742,13 €', source: 'total_income' }] }
    expect(() => validateStructuredAnswer(answer([], bad), facts)).toThrow(InvalidAIResponseError)
  })

  it('rejette un conseil qui contient un chiffre inventé', () => {
    expect(() => validateStructuredAnswer(answer([], { suggestions: ['Mettez 450 € de côté.'] }), facts)).toThrow(InvalidAIResponseError)
    expect(() => validateStructuredAnswer(answer([], { suggestions: ['Gardez vos 2 200,00 € sous contrôle.'] }), facts)).not.toThrow()
  })
})
