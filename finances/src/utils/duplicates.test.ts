import { Timestamp } from 'firebase/firestore'
import { describe, expect, it } from 'vitest'
import type { Expense } from '@/types'
import { extraDuplicates, findDuplicateGroups } from './duplicates'

const e = (id: string, day: number, amountCents: number, merchant: string | null, created = 1000): Expense =>
  ({ id, date: Timestamp.fromDate(new Date(2026, 9, day, 12)), amountCents, merchant, createdAt: Timestamp.fromMillis(created) }) as Expense

describe('doublons probables', () => {
  it('regroupe même jour + même montant + même commerçant, en gardant la plus ancienne saisie', () => {
    const list = [e('b', 5, 8742, 'Carrefour Market', 2000), e('a', 5, 8742, 'CARREFOUR MARKET', 1000), e('c', 5, 8742, 'Lidl', 1000), e('d', 6, 8742, 'Carrefour Market')]
    const groups = findDuplicateGroups(list)
    expect(groups).toHaveLength(1)
    expect(groups[0]!.map((x) => x.id)).toEqual(['a', 'b'])
    expect(extraDuplicates(groups).map((x) => x.id)).toEqual(['b'])
  })

  it('ne confond pas deux montants, deux jours ou deux commerçants différents', () => {
    expect(findDuplicateGroups([e('a', 5, 1000, 'Boulangerie'), e('b', 5, 1001, 'Boulangerie'), e('c', 6, 1000, 'Boulangerie'), e('d', 5, 1000, 'Pharmacie')])).toEqual([])
  })

  it('traite deux dépenses sans commerçant, mêmes jour et montant, comme des doublons', () => {
    expect(findDuplicateGroups([e('a', 5, 500, null), e('b', 5, 500, null)])).toHaveLength(1)
  })

  it('trois exemplaires : deux à supprimer', () => {
    const groups = findDuplicateGroups([e('a', 5, 500, 'X', 1), e('b', 5, 500, 'X', 2), e('c', 5, 500, 'X', 3)])
    expect(extraDuplicates(groups).map((x) => x.id)).toEqual(['b', 'c'])
  })
})
