import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react'
import { currentBudgetMonthKey } from '@/utils/budgetMonth'
import { currentMonthKey, formatMonthKey, lastMonths, previousMonthKey, shiftMonth, type MonthKey } from '@/utils/month'
import styles from './MonthNav.module.css'

/** `budget` : le « en cours » suit le mois budgétaire (du 6 au 5) des pages de dépenses. */
export function MonthNav({ month, onChange, kind = 'calendar' }: { month: MonthKey; onChange: (month: MonthKey) => void; kind?: 'calendar' | 'budget' }) {
  const current = kind === 'budget' ? currentBudgetMonthKey() : currentMonthKey()
  // Filtre par mois : les 3 dernières années jusqu'au mois prochain, plus le mois affiché s'il est plus ancien.
  const options = lastMonths(shiftMonth(current, 1), 37).reverse()
  if (!options.includes(month)) options.push(month)
  return (
    <div className={styles.nav}>
      <button type="button" className={styles.arrow} onClick={() => onChange(previousMonthKey(month))} aria-label="Mois précédent">
        <ChevronLeft size={20} />
      </button>
      <label className={styles.label}>
        {formatMonthKey(month)}
        {month === current && <span className={styles.badge}>en cours</span>}
        <ChevronDown size={16} aria-hidden className={styles.caret} />
        <select className={styles.picker} value={month} onChange={(e) => onChange(e.target.value)} aria-label="Choisir le mois">
          {options.map((m) => (
            <option key={m} value={m}>
              {formatMonthKey(m)}
            </option>
          ))}
        </select>
      </label>
      <button type="button" className={styles.arrow} onClick={() => onChange(shiftMonth(month, 1))} aria-label="Mois suivant">
        <ChevronRight size={20} />
      </button>
    </div>
  )
}
