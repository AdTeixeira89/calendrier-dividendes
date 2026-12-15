import { Timestamp } from 'firebase/firestore'
import { describe, expect, it } from 'vitest'
import type { Category } from '@/types'
import type { StatementRow } from './bankStatement'
import { buildHistoryIndex, cleanMerchant, classifyContribution, guessIncomeType, guessPaymentMethod, isInternalTransfer, merchantKey, rememberBusiness, rememberContributions, suggestCategory } from './categorize'
import { buildImportPreview } from './statementImport'
import { rememberRule } from './unclassified'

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

  it('ne généralise plus au premier mot : seul le même commerçant est reconnu, et une catégorie archivée est ignorée', () => {
    const history = buildHistoryIndex([{ merchant: 'Boulangerie Paul', categoryId: 'loisirs' }])
    expect(suggestCategory('CARTE BOULANGERIE PAUL 12', history, categories).source).toBe('history')
    // même premier mot, autre commerçant : l'historique de « Boulangerie Paul » n'est pas étendu (au mieux une règle de commerçant courant)
    expect(suggestCategory('CARTE BOULANGERIE DUPONT', history, categories).source).not.toBe('history')
    expect(suggestCategory('CARTE LIBRAIRIE DUPONT', history, categories)).toEqual({ categoryId: null, source: 'none' })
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
    const { rules } = rememberRule({ rules: {}, exact: {} }, 'CARTE X1 03/10 CARREFOUR MARKET', 'loisirs', 'merchant')
    expect(suggestCategory('PAIEMENT CB CARREFOUR MARKET 21/11', none, categories, rules)).toEqual({ categoryId: 'loisirs', source: 'memory' })
    // sans mémoire, la règle des commerçants courants s'applique toujours
    expect(suggestCategory('PAIEMENT CB CARREFOUR MARKET 21/11', none, categories).categoryId).toBe('alimentation')
  })

  it('retient le dernier choix pour ce commerçant, sans rien deviner pour un autre', () => {
    let memory = rememberRule({ rules: {}, exact: {} }, 'CB BOULANGER PARIS', 'loisirs', 'merchant')
    expect(Object.keys(memory.rules)).toEqual(['BOULANGER PARIS'])
    memory = rememberRule(memory, 'CB BOULANGER PARIS', 'alimentation', 'merchant')
    expect(suggestCategory('CB BOULANGER PARIS', none, categories, memory.rules)).toEqual({ categoryId: 'alimentation', source: 'memory' })
    expect(suggestCategory('CB BOULANGER LYON', none, categories, memory.rules).source).toBe('none')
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
    let memory = { rules: {}, exact: {} }
    for (let i = 0; i < 2100; i++) memory = rememberRule(memory, `MAGASIN${String.fromCharCode(65 + (i % 26))}${String.fromCharCode(65 + (Math.floor(i / 26) % 26))}${String.fromCharCode(65 + Math.floor(i / 676))} BIO`, 'loisirs', 'merchant')
    expect(Object.keys(memory.rules).length).toBeLessThanOrEqual(2000)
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

describe('versements au budget commun : jamais d’attribution silencieuse', () => {
  const members = [
    { uid: 'adao', displayName: 'Adao' },
    { uid: 'angelique', displayName: 'Angélique' },
  ]
  const planned = { adao: 150000, angelique: 150000 }

  it('un prénom dans le libellé SUGGÈRE la personne, sans l’attribuer', () => {
    expect(classifyContribution('VIR M ADAO TEIXEIRA', 150000, members, {})).toEqual({ confirmed: null, suggested: ['adao'] })
    expect(classifyContribution('VIR MME ANGELIQUE TEIXEIRA', 99000, members, {})).toEqual({ confirmed: null, suggested: ['angelique'] })
  })

  it('un montant égal au plan de deux personnes ne désigne personne : les deux sont proposées', () => {
    expect(classifyContribution('VIR SEPA 0482', 150000, members, planned)).toEqual({ confirmed: null, suggested: ['adao', 'angelique'] })
    expect(classifyContribution('VIR SEPA 0482', 150000, members, { adao: 150000, angelique: 90000 })).toEqual({ confirmed: null, suggested: ['adao'] })
    expect(classifyContribution('VIR SEPA 0482', 4200, members, planned)).toEqual({ confirmed: null, suggested: [] })
  })

  it('seule une règle confirmée par l’utilisateur attribue automatiquement', () => {
    const memory = rememberContributions([{ label: 'VIR SEPA 0482', memberId: 'angelique' }])
    expect(classifyContribution('VIR SEPA 0482', 150000, members, planned, memory)).toEqual({ confirmed: 'angelique', suggested: [] })
    expect(rememberContributions([{ label: 'VIR SEPA 0482', memberId: null }], memory)).toEqual({})
  })

  it('mauvaise attribution évitée : la règle retenue est écartée si le libellé cite une autre personne', () => {
    const memory = rememberContributions([{ label: 'VIR M ADAO TEIXEIRA', memberId: 'adao' }])
    expect(classifyContribution('VIR M ADAO TEIXEIRA', 150000, members, planned, memory).confirmed).toBe('adao')
    const wrong = { [merchantKey('VIR COMPTE COMMUN ANGELIQUE')]: 'adao' }
    expect(classifyContribution('VIR COMPTE COMMUN ANGELIQUE', 150000, members, planned, wrong)).toEqual({ confirmed: null, suggested: ['adao', 'angelique'] })
  })

  it('aperçu : un versement non confirmé attend l’utilisateur, décoché, avec les personnes possibles', () => {
    const preview = buildImportPreview([row(2, 'VIR M ADAO TEIXEIRA', 150000), row(5, 'CARTE X1 CARREFOUR', -4200)], { ...noHistory, members, plannedCommon: planned })
    expect(preview[0]).toMatchObject({ contributorId: null, contributorSuggestions: ['adao'], flag: 'toConfirm', include: false })
    expect(preview[1]).toMatchObject({ contributorSuggestions: [], flag: null, include: true })
  })

  it('aperçu : une règle confirmée importe le versement, à la date du relevé', () => {
    const memory = rememberContributions([{ label: 'VIR M ADAO TEIXEIRA', memberId: 'adao' }])
    const preview = buildImportPreview([row(2, 'VIR M ADAO TEIXEIRA', 150000)], { ...noHistory, members, plannedCommon: planned, contributions: memory })
    expect(preview[0]).toMatchObject({ contributorId: 'adao', flag: null, include: true })
    expect(preview[0]!.date.getDate()).toBe(2)
  })
})

describe('les deux côtés d’un versement ne comptent qu’une fois', () => {
  const members = [{ uid: 'adao', displayName: 'Adao' }]
  const memory = rememberContributions([{ label: 'VIR M ADAO TEIXEIRA', memberId: 'adao' }])
  const ctx = { ...noHistory, members, plannedCommon: {}, contributions: memory }

  it('importer les deux relevés : le virement sortant n’est pas ajouté aux dépenses', () => {
    const preview = buildImportPreview([row(2, 'VIR M ADAO TEIXEIRA', 150000), row(1, 'VIR SEPA VERS COMPTE COMMUN', -150000)], ctx)
    const [credit, debit] = preview
    expect(credit).toMatchObject({ kind: 'income', contributorId: 'adao', include: true })
    expect(debit).toMatchObject({ kind: 'expense', flag: 'pairedTransfer', include: false })
  })

  it('un seul côté par versement : deux virements sortants identiques, un seul versement', () => {
    const preview = buildImportPreview([row(2, 'VIR M ADAO TEIXEIRA', 150000), row(1, 'VIR VERS COMMUN', -150000), row(2, 'VIR VERS COMMUN', -150000)], ctx)
    expect(preview.filter((p) => p.flag === 'pairedTransfer')).toHaveLength(1)
  })

  it('le côté sortant arrivant après un versement déjà enregistré est ignoré', () => {
    const existing = [{ id: 'old', amountCents: 150000, date: Timestamp.fromDate(new Date(2026, 9, 3, 12)), type: 'contribution' as const }]
    const preview = buildImportPreview([row(2, 'VIR SEPA VERS COMPTE COMMUN', -150000)], { ...noHistory, incomes: existing as never, members })
    expect(preview[0]).toMatchObject({ flag: 'pairedTransfer', include: false })
  })

  it('un montant égal sans libellé de virement n’est pas pris pour l’autre côté (une vraie dépense reste importée)', () => {
    const preview = buildImportPreview([row(2, 'VIR M ADAO TEIXEIRA', 150000), row(2, 'CARTE X1 GARAGE MARTIN', -150000)], ctx)
    expect(preview[1]).toMatchObject({ flag: null, include: true })
  })

  it('un versement déjà compté en dépense est signalé', () => {
    const existing = [{ id: 'dep1', amountCents: 150000, date: Timestamp.fromDate(new Date(2026, 9, 1, 12)), merchant: 'Vir Vers Compte Commun', categoryId: 'autres', categoryPending: false }]
    const preview = buildImportPreview([row(2, 'VIR M ADAO TEIXEIRA', 150000)], { ...noHistory, expenses: existing, members, plannedCommon: {}, contributions: memory })
    expect(preview[0]!.pairedExpenseId).toBe('dep1')
  })
})
