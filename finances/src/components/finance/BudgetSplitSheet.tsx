import { useState, type FormEvent } from 'react'
import { Button, Notice, Sheet } from '@/components/ui'
import { useCurrentUser } from '@/hooks/useAuth'
import { useHousehold } from '@/hooks/useHousehold'
import { planAt } from '@shared/envelope'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { saveBudgetSplit } from '@/services/budgetSplitService'
import { currentBudgetMonthKey } from '@/utils/budgetMonth'
import { formatMonthKey, shiftMonth } from '@/utils/month'
import type { Cents } from '@/types'
import { EMPTY_PLAN, type BudgetSplitSettings, type MemberPlan } from '@/utils/budgetSplit'
import { toUserMessage } from '@/utils/firebaseErrors'
import { AmountField } from './AmountField'

interface BudgetSplitSheetProps {
  open: boolean
  onClose: () => void
  householdId: string
  settings: BudgetSplitSettings
}

type Field = keyof MemberPlan

export function BudgetSplitSheet({ open, onClose, householdId, settings }: BudgetSplitSheetProps) {
  const user = useCurrentUser()
  const { members } = useHousehold()
  const current = currentBudgetMonthKey()
  const next = shiftMonth(current, 1)
  // Le plan s'applique à partir du mois choisi : les mois clos gardent leur plan d'origine.
  const [from, setFrom] = useState(current)
  const [plans, setPlans] = useState<Record<string, MemberPlan>>(() => {
    const inForce = planAt(settings, current) as Record<string, MemberPlan>
    return Object.fromEntries(members.map((m) => [m.uid, inForce[m.uid] ?? EMPTY_PLAN]))
  })
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  function setField(uid: string, field: Field, cents: Cents | null) {
    setPlans((prev) => ({ ...prev, [uid]: { ...(prev[uid] ?? EMPTY_PLAN), [field]: cents ?? 0 } }))
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    setError(null)
    setLoading(true)
    try {
      await saveBudgetSplit(householdId, settings, plans, from, current, user)
      onClose()
    } catch (err) {
      setError(toUserMessage(err))
    } finally {
      setLoading(false)
    }
  }

  return (
    <Sheet open={open} onClose={onClose} title="Répartition des revenus">
      <form className="stack" onSubmit={onSubmit} noValidate>
        {error && <Notice tone="danger">{error}</Notice>}
        <p className="subtle" style={{ fontSize: 'var(--text-sm)' }}>
          Montants mensuels PRÉVUS. « Versé au budget commun » est ce que chaque personne doit mettre dans les dépenses du foyer : l’app le compare à ce qui a réellement été versé (relevés importés). Épargne et investissement restent à part.
        </p>
        <SegmentedControl
          label="Ce plan s’applique à partir de"
          value={from}
          onChange={setFrom}
          options={[
            { value: current, label: formatMonthKey(current) },
            { value: next, label: formatMonthKey(next) },
          ]}
        />
        <p className="subtle" style={{ fontSize: 'var(--text-sm)' }}>
          Les mois déjà clos gardent leur plan : ils ne sont jamais réécrits.
        </p>
        {members.map((m) => {
          const plan = plans[m.uid] ?? EMPTY_PLAN
          return (
            <fieldset key={m.uid} className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
              <legend style={{ fontWeight: 600, marginBottom: 8 }}>{m.displayName}</legend>
              <AmountField label="Versé au budget commun" value={plan.commonCents || null} onChange={(c) => setField(m.uid, 'commonCents', c)} />
              <div className="row" style={{ alignItems: 'flex-start' }}>
                <AmountField label="Épargne" value={plan.savingsCents || null} onChange={(c) => setField(m.uid, 'savingsCents', c)} />
                <AmountField label="Investissement" value={plan.investCents || null} onChange={(c) => setField(m.uid, 'investCents', c)} />
              </div>
            </fieldset>
          )
        })}
        <Button type="submit" size="lg" block loading={loading}>
          Enregistrer
        </Button>
      </form>
    </Sheet>
  )
}
