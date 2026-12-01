import { Timestamp } from 'firebase/firestore'
import { describe, expect, it } from 'vitest'
import type { Category } from '@/types'
import type { StatementRow } from './bankStatement'
import { buildHistoryIndex, cleanMerchant, guessContributor, guessIncomeType, guessPaymentMethod, isInternalTransfer, merchantKey, rememberBusiness, rememberCategories, rememberContributions, suggestCategory } from './categorize'
import { buildImportPreview } from './statementImport'

const stamp = Timestamp.now()
const cat = (id: string, name: string): Category => ({ id, name, kind: 'expense', parentId: null, icon: 'x', color: 'coral', order: 0, archived: false, householdId: 'h', createdBy: 'u', createdAt: stamp, updatedBy: 'u', updatedAt: stamp })
const categories = ['Alimentation', 'Transport', 'Énergie', 'Communication', 'Loisirs', 'Finances', 'Autres'].map((n) => cat(n.toLowerCase(), n))
const row = (day: number, label: string, amountCents: number): StatementRow => ({ date: new Date(2026, 9, day, 12), label, amountCents })
const noHistory = { categories, expenses: [], incomes: [] }

describe('libellés bancaires', () => {
  it('garde le nom du commerçant', () => {
    expect(merchantKey('CARTE X1234 03/10 CARREFOUR MARKET')).toBe('CARREFOUR MARKET')
    expect(merchantKey('PRLV SEPA EDF CLIENTS PARTICULIERS REF 8842')).toBe('EDF CLIENTS PARTICULIERS')
    expect(cleanMerchant('CARTE X1234 03/10 CARREFOUR MARKET')).toBe('Carrefour Market')
  })

  it('reconnaît virements internes, revenus et moyens de paiement', () => {
    expect(isInternalTransfer('VIR SEPA VERS LIVRET A')).toBe(true)
    expect(isInternalTransfer('VIREMENT INTERNE')).toBe(true)
    expect(isInternalTransfer('VIR SEPA SALAIRE ENTREPRISE')).toBe(false)
    expect(guessIncomeType('VIR SALAIRE ENTREPRISE')).toEqual({ type: 'salary', monthly: true })
    expect(guessIncomeType('CAF ALLOCATIONS')).toEqual({ type: 'benefits', monthly: false })
    expect(guessPaymentMethod('CARTE X1234 CARREFOUR')).toBe('card')
    expect(guessPaymentMethod('PRLV SEPA EDF')).toBe('direct_debit')
  })
})

describe('suggestCategory', () => {
  it('applique les règles de commerçants courants', () => {
    const none = buildHistoryIndex([])
    expect(suggestCategory('CARTE X1 CARREFOUR MARKET', none, categories)).toEqual({ categoryId: 'alimentation', source: 'rule' })
    expect(suggestCategory('PRLV SEPA EDF CLIENTS', none, categories)).toEqual({ categoryId: 'énergie', source: 'rule' })
    expect(suggestCategory('PAIEMENT NETFLIX.COM', none, categories).categoryId).toBe('loisirs')
    expect(suggestCategory('PRLV SEPA NETFLIX', none, categories).categoryId).toBe('loisirs')
  })

  it('préfère ce que le foyer a déjà rangé, même contre une règle', () => {
    const history = buildHistoryIndex([
      { merchant: 'Marché de la Place', categoryId: 'loisirs' },
      { merchant: 'Carrefour Market', categoryId: 'autres' },
    ])
    expect(suggestCategory('CARTE MARCHE DE LA PLACE', history, categories)).toEqual({ categoryId: 'loisirs', source: 'history' })
    expect(suggestCategory('CARTE X9 CARREFOUR MARKET', history, categories)).toEqual({ categoryId: 'autres', source: 'history' })
  })

  it('reconnaît le même commerçant à son premier mot, et ignore une catégorie archivée', () => {
    const history = buildHistoryIndex([{ merchant: 'Boulangerie Paul', categoryId: 'loisirs' }])
    expect(suggestCategory('CARTE BOULANGERIE PAUL PARIS 12', history, categories).source).toBe('history')
    const archived = categories.map((c) => (c.id === 'loisirs' ? { ...c, archived: true } : c))
    expect(suggestCategory('CARTE BOULANGERIE PAUL', history, archived).categoryId).toBe('alimentation')
  })

  it('laisse à choisir un commerçant inconnu (jamais de catégorie inventée)', () => {
    expect(suggestCategory('CARTE X1 QUINCAILLERIE DUPONT', buildHistoryIndex([]), categories)).toEqual({ categoryId: null, source: 'none' })
  })

  it('« Paul » (prénom) n’est plus rangé en Alimentation', () => {
    expect(suggestCategory('VIR SEPA PAUL DUPONT', buildHistoryIndex([]), categories).categoryId).toBe(null)
    expect(suggestCategory('CARTE X1 CAFE DE PARIS', buildHistoryIndex([]), categories).categoryId).toBe('alimentation')
  })
})

describe('buildImportPreview', () => {
  it('sépare dépenses et revenus, nettoie les noms, coche par défaut', () => {
    const preview = buildImportPreview([row(3, 'CARTE X1 CARREFOUR MARKET', -4560), row(1, 'VIR SALAIRE ENTREPRISE', 215000)], noHistory)
    expect(preview.map((p) => [p.kind, p.amountCents, p.merchant, p.include])).toEqual([
      ['expense', 4560, 'Carrefour Market', true],
      ['income', 215000, 'Salaire Entreprise', true],
    ])
    expect(preview[1]).toMatchObject({ incomeType: 'salary', incomeMonthly: true })
  })

  it('décoche les virements entre ses propres comptes', () => {
    const [p] = buildImportPreview([row(2, 'VIR SEPA VERS LIVRET A', -20000)], noHistory)
    expect(p).toMatchObject({ flag: 'transfer', include: false })
  })

  it('repère une saisie manuelle déjà faite (même montant, ±1 jour) et ne la consomme qu’une fois', () => {
    const existing = [{ id: 'manuel', amountCents: 4560, date: Timestamp.fromDate(new Date(2026, 9, 2, 12)), merchant: 'Carrefour', categoryId: 'alimentation' }]
    const preview = buildImportPreview([row(3, 'CARTE CARREFOUR', -4560), row(3, 'CARTE CARREFOUR', -4560)], { categories, expenses: existing, incomes: [] })
    expect(preview.map((p) => p.flag)).toEqual(['duplicate', null])
    expect(preview[0]!.include).toBe(false)
    expect(preview[1]!.include).toBe(true)
  })

  it('donne des identifiants stables et distincts pour deux opérations identiques le même jour', () => {
    const rows = [row(3, 'CARTE CAFE', -250), row(3, 'CARTE CAFE', -250)]
    const a = buildImportPreview(rows, noHistory)
    const b = buildImportPreview(rows, noHistory)
    expect(a[0]!.id).not.toBe(a[1]!.id)
    expect(a.map((p) => p.id)).toEqual(b.map((p) => p.id))
    expect(a[0]!.id).toMatch(/^imp_[0-9a-z]+$/)
  })

  it('marque « déjà importée » une opération dont l’identifiant existe déjà', () => {
    const [first] = buildImportPreview([row(3, 'CARTE CAFE', -250)], noHistory)
    const existing = [{ id: first!.id, amountCents: 250, date: Timestamp.fromDate(new Date(2026, 9, 3, 12)), merchant: 'Cafe', categoryId: 'autres' }]
    const [again] = buildImportPreview([row(3, 'CARTE CAFE', -250)], { categories, expenses: existing, incomes: [] })
    expect(again).toMatchObject({ flag: 'imported', include: false })
  })
})

describe('mémoire des catégories choisies à l’import', () => {
  const none = buildHistoryIndex([])

  it('propose d’office la catégorie déjà choisie pour ce commerçant, avant les règles et l’historique', () => {
    const rules = rememberCategories([{ label: 'CARTE X1 03/10 CARREFOUR MARKET', categoryId: 'loisirs' }])
    expect(suggestCategory('PAIEMENT CB CARREFOUR MARKET 21/11', none, categories, rules)).toEqual({ categoryId: 'loisirs', source: 'memory' })
    // sans mémoire, la règle des commerçants courants s'applique toujours
    expect(suggestCategory('PAIEMENT CB CARREFOUR MARKET 21/11', none, categories).categoryId).toBe('alimentation')
  })

  it('retient le dernier choix, ignore les lignes sans catégorie, retrouve un commerçant au même premier mot', () => {
    let rules = rememberCategories([{ label: 'CB BOULANGER PARIS', categoryId: 'loisirs' }, { label: 'CB INCONNU', categoryId: null }])
    expect(Object.keys(rules)).toEqual(['BOULANGER PARIS'])
    rules = rememberCategories([{ label: 'CB BOULANGER PARIS', categoryId: 'alimentation' }], rules)
    expect(suggestCategory('CB BOULANGER LYON', none, categories, rules)).toEqual({ categoryId: 'alimentation', source: 'memory' })
  })

  it('ne retient pas une catégorie archivée ou disparue', () => {
    const rules = { 'MA SALLE': 'supprimee' }
    expect(suggestCategory('CB MA SALLE', none, categories, rules).source).not.toBe('memory')
  })

  it('une catégorie posée par défaut à l’import n’apprend rien', () => {
    const history = buildHistoryIndex([{ merchant: 'Boulanger', categoryId: 'autres', categoryPending: true }, { merchant: 'Boulanger', categoryId: 'loisirs' }])
    expect(suggestCategory('CB BOULANGER', history, categories).categoryId).toBe('loisirs')
  })

  it('borne la taille de la mémoire en oubliant les plus anciennes', () => {
    const many = Array.from({ length: 2100 }, (_, i) => ({ label: `MAGASIN${String.fromCharCode(65 + (i % 26))}${String.fromCharCode(65 + (Math.floor(i / 26) % 26))}${String.fromCharCode(65 + Math.floor(i / 676))} BIO`, categoryId: 'loisirs' }))
    expect(Object.keys(rememberCategories(many)).length).toBeLessThanOrEqual(2000)
  })
})

describe('frais d’entreprise retenus à l’import', () => {
  it('coche d’office, au relevé suivant, un commerçant déjà coché ; le dernier choix compte', () => {
    let memory = rememberBusiness([{ label: 'PRLV SEPA ADOBE SYSTEMS 11/10', business: 'subscription' }, { label: 'CB PAPETERIE', business: 'other' }])
    const preview = buildImportPreview([row(3, 'PRLV SEPA ADOBE SYSTEMS 05/11', -5999), row(4, 'CB CARREFOUR MARKET', -2000)], { ...noHistory, business: memory })
    expect(preview.map((p) => p.business)).toEqual(['subscription', null])
    memory = rememberBusiness([{ label: 'CB PAPETERIE', business: null }], memory) // décoché : oublié
    expect(Object.keys(memory)).toEqual(['ADOBE SYSTEMS'])
  })

  it('un revenu n’est jamais un frais d’entreprise', () => {
    const [income] = buildImportPreview([row(3, 'VIR SALAIRE', 250000)], { ...noHistory, business: { SALAIRE: 'other' } })
    expect(income!.business).toBeNull()
  })
})

describe('versements au budget commun', () => {
  const members = [
    { uid: 'adao', displayName: 'Adao' },
    { uid: 'angelique', displayName: 'Angélique' },
  ]
  const planned = { adao: 150000, angelique: 150000 }

  it('reconnaît le prénom dans le libellé', () => {
    expect(guessContributor('VIR M ADAO TEIXEIRA', 150000, members, {})).toBe('adao')
    expect(guessContributor('VIR MME ANGELIQUE TEIXEIRA', 99000, members, {})).toBe('angelique')
  })

  it('ne devine pas au seul montant quand deux personnes versent la même somme', () => {
    expect(guessContributor('VIR SEPA 0482', 150000, members, planned)).toBeNull()
    expect(guessContributor('VIR SEPA 0482', 150000, members, { adao: 150000, angelique: 90000 })).toBe('adao')
  })

  it('applique en priorité ce qui a été indiqué à un import précédent', () => {
    const memory = rememberContributions([{ label: 'VIR SEPA 0482', memberId: 'angelique' }])
    expect(guessContributor('VIR SEPA 0482', 150000, members, planned, memory)).toBe('angelique')
    expect(rememberContributions([{ label: 'VIR SEPA 0482', memberId: null }], memory)).toEqual({})
  })

  it('marque le revenu de l’aperçu avec la personne reconnue, à la date du relevé', () => {
    const preview = buildImportPreview(
      [row(2, 'VIR M ADAO TEIXEIRA', 150000), row(4, 'VIR MME ANGELIQUE TEIXEIRA', 150000), row(5, 'CARTE X1 CARREFOUR', -4200)],
      { ...noHistory, members, plannedCommon: planned },
    )
    expect(preview.map((p) => p.contributorId)).toEqual(['adao', 'angelique', null])
    expect(preview.map((p) => p.date.getDate())).toEqual([2, 4, 5])
  })
})
