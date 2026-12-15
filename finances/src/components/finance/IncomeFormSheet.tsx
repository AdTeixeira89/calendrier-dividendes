import { useState, type FormEvent } from 'react'
import { Trash2 } from 'lucide-react'
import { Button, ConfirmButton, Notice, Select, Sheet, TextArea, TextField } from '@/components/ui'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { useCurrentUser } from '@/hooks/useAuth'
import { useCategories } from '@/hooks/useCategories'
import { useHousehold } from '@/hooks/useHousehold'
import { fromTimestamp, toTimestamp } from '@/services/expenseService'
import { createIncome, deleteIncome, updateIncome } from '@/services/incomeService'
import type { Cents, Income, Scope } from '@/types'
import { INCOME_FREQUENCY_LABELS, INCOME_TYPE_LABELS, type IncomeFrequency, type IncomeType } from '@/types/income'
import { toUserMessage } from '@/utils/firebaseErrors'
import { AmountField } from './AmountField'

interface IncomeFormSheetProps {
  open: boolean
  onClose: () => void
  income?: Income
  defaultDate: string
}

const TYPES: IncomeType[] = ['salary', 'bonus', 'overtime', 'benefits', 'rental', 'secondary', 'reimbursement', 'contribution', 'other']
const FREQUENCIES: IncomeFrequency[] = ['monthly', 'yearly', 'one_off']

export function IncomeFormSheet({ open, onClose, income, defaultDate }: IncomeFormSheetProps) {
  const user = useCurrentUser()
  const { household, members } = useHousehold()
  const [amountCents, setAmountCents] = useState<Cents | null>(income?.amountCents ?? null)
  const [date, setDate] = useState(income ? fromTimestamp(income.date) : defaultDate)
  const [type, setType] = useState<IncomeType>(income?.type ?? 'salary')
  const [label, setLabel] = useState(income?.label ?? '')
  const [memberId, setMemberId] = useState(income?.memberId ?? user.uid)
  const [chosenScope, setScope] = useState<Scope>(income ? (income.private ? 'personal' : 'shared') : 'personal')
  // Un versement au budget commun est un transfert vers l'enveloppe du foyer : toujours partagé (l'autre membre doit le voir).
  const scope: Scope = type === 'contribution' ? 'shared' : chosenScope
  const [frequency, setFrequency] = useState<IncomeFrequency>(income?.frequency ?? 'monthly')
  const [note, setNote] = useState(income?.note ?? '')
  const [refundCategoryId, setRefundCategoryId] = useState(income?.refundCategoryId ?? '')
  const expenseCategories = useCategories(household.id, 'expense')
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    if (amountCents === null || amountCents <= 0) return setError('Renseignez un montant.')
    setError(null)
    setLoading(true)
    const data = {
      amountCents,
      date: toTimestamp(date),
      type,
      label: label.trim() || null,
      // Un revenu personnel est toujours celui de son auteur (il vit dans son espace privé).
      memberId: scope === 'personal' ? user.uid : memberId || null,
      scope,
      frequency,
      note: note.trim() || null,
      // Un remboursement annule une dépense : sa catégorie permet de la retirer au bon endroit (jamais devinée).
      refundCategoryId: type === 'reimbursement' ? refundCategoryId || null : null,
    }
    try {
      const isPrivate = scope === 'personal'
      if (income) await updateIncome(household.id, income, data, user, isPrivate)
      else await createIncome(household.id, data, user, isPrivate)
      onClose()
    } catch (err) {
      setError(toUserMessage(err))
    } finally {
      setLoading(false)
    }
  }

  async function onDelete() {
    if (!income) return
    setLoading(true)
    try {
      await deleteIncome(household.id, income, user)
      onClose()
    } catch (err) {
      setError(toUserMessage(err))
      setLoading(false)
    }
  }

  return (
    <Sheet open={open} onClose={onClose} title={income ? 'Modifier le revenu' : 'Nouveau revenu'}>
      <form className="stack" onSubmit={onSubmit} noValidate>
        {error && <Notice tone="danger">{error}</Notice>}
        <div className="row" style={{ alignItems: 'flex-start' }}>
          <AmountField value={amountCents} onChange={setAmountCents} autoFocus={!income} />
          <TextField label="Date" type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
        </div>
        <div className="row" style={{ alignItems: 'flex-start' }}>
          <Select label="Type" value={type} onChange={(e) => setType(e.target.value as IncomeType)}>
            {TYPES.map((t) => (
              <option key={t} value={t}>
                {INCOME_TYPE_LABELS[t]}
              </option>
            ))}
          </Select>
          {scope === 'shared' && (
            <Select label="Reçu par" value={memberId} onChange={(e) => setMemberId(e.target.value)}>
              {members.map((m) => (
                <option key={m.uid} value={m.uid}>
                  {m.displayName}
                </option>
              ))}
            </Select>
          )}
        </div>
        {type === 'reimbursement' && (
          <Select label="Dépense remboursée (catégorie)" value={refundCategoryId} onChange={(e) => setRefundCategoryId(e.target.value)}>
            <option value="">Je ne sais pas</option>
            {(expenseCategories ?? []).map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        )}
        <TextField label="Libellé (facultatif)" placeholder="Ex. Employeur, locataire…" maxLength={120} value={label} onChange={(e) => setLabel(e.target.value)} />
        <SegmentedControl label="Fréquence" value={frequency} onChange={setFrequency} options={FREQUENCIES.map((f) => ({ value: f, label: INCOME_FREQUENCY_LABELS[f] }))} />
        {type !== 'contribution' && <SegmentedControl label="Portée" value={scope} onChange={setScope} options={[{ value: 'personal', label: 'Privé (vous seul)' }, { value: 'shared', label: 'Partagé avec le foyer' }]} />}
        <p className="subtle" style={{ fontSize: 'var(--text-sm)' }}>
          {type === 'reimbursement' ? 'Un remboursement n’est pas un revenu : il vient en déduction des dépenses de la catégorie choisie. Choisissez « Partagé » si la dépense remboursée est une dépense commune du foyer ; « Privé » pour une dépense personnelle.' : type === 'contribution' ? 'Un versement au budget commun est un transfert vers l’enveloppe du foyer : il est partagé et ne compte pas dans vos revenus.' : scope === 'personal' ? 'Ce revenu reste privé : seul vous le voyez.' : 'Tous les membres du foyer verront ce revenu.'}
        </p>
        <TextArea label="Commentaire (facultatif)" maxLength={280} value={note} onChange={(e) => setNote(e.target.value)} />
        <Button type="submit" size="lg" block loading={loading}>
          {income ? 'Enregistrer' : 'Ajouter le revenu'}
        </Button>
        {income && (
          <ConfirmButton label="Supprimer" icon={<Trash2 size={18} />} question="Supprimer ce revenu ?" onConfirm={() => void onDelete()} disabled={loading} />
        )}
      </form>
    </Sheet>
  )
}
