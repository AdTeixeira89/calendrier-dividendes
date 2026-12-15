import { useState } from 'react'
import { Card, Notice, Select } from '@/components/ui'
import { useCurrentUser } from '@/hooks/useAuth'
import { useHousehold } from '@/hooks/useHousehold'
import { useAiSettings, useMonthStart } from '@/hooks/useMonthStart'
import { saveAiSettings, saveMonthStart } from '@/services/monthStartService'
import { formatBudgetPeriod, currentBudgetMonthKey } from '@/utils/budgetMonth'
import { toUserMessage } from '@/utils/firebaseErrors'
import styles from './Settings.module.css'

const DAYS = Array.from({ length: 28 }, (_, i) => i + 1)

/** Jour de début du mois comptable (même règle pour dépenses, revenus, enveloppe, graphiques, alertes et rapport) et consentement IA. */
export function MonthStartCard() {
  const user = useCurrentUser()
  const { household } = useHousehold()
  const day = useMonthStart(household.id)
  const ai = useAiSettings(household.id)
  const [error, setError] = useState<string | null>(null)

  async function run(action: () => Promise<void>) {
    setError(null)
    try {
      await action()
    } catch (err) {
      setError(toUserMessage(err))
    }
  }

  return (
    <Card title="Mois comptable" subtitle="Quand commence votre mois ?">
      <div className="stack">
        {error && <Notice tone="danger">{error}</Notice>}
        <Select label="Mon mois commence le" value={String(day ?? 6)} onChange={(e) => void run(() => saveMonthStart(household.id, Number(e.target.value), user))}>
          {DAYS.map((d) => (
            <option key={d} value={d}>
              {d === 1 ? '1er du mois (mois civil)' : `${d} du mois`}
            </option>
          ))}
        </Select>
        <p className="subtle" style={{ fontSize: 'var(--text-sm)' }}>
          Le même jour s’applique partout : dépenses, revenus, enveloppe, graphiques, alertes et rapport mensuel. Mois en cours : {formatBudgetPeriod(currentBudgetMonthKey())}. Rien n’est modifié dans vos données : seules les opérations changent de mois à l’affichage.
        </p>
        <label className={styles.ruleHead}>
          <span className={styles.ruleText}>
            <strong>Assistant IA : citer mes crédits et objectifs par leur nom</strong>
          </span>
          <input type="checkbox" role="switch" className={styles.switch} checked={ai?.shareNames ?? false} onChange={(e) => void run(() => saveAiSettings(household.id, e.target.checked, user))} />
        </label>
        <p className="subtle" style={{ fontSize: 'var(--text-sm)' }}>
          Par défaut, l’IA ne reçoit que des totaux (jamais le nom d’un prêt ni d’un projet personnel). Activez l’option seulement si vous voulez des conseils nommés.
        </p>
      </div>
    </Card>
  )
}
