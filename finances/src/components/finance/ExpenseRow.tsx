import type { Category, Expense } from '@/types'
import { BUSINESS_LABELS } from '@/types/expense'
import { formatCents } from '@/utils/money'
import { UNCLASSIFIED_LABEL, isUnclassified } from '@/utils/unclassified'
import { CategoryIcon } from './CategoryIcon'
import styles from './TransactionRow.module.css'

export function ExpenseRow({ expense, category, onClick }: { expense: Expense; category: Category | undefined; onClick: () => void }) {
  const pending = isUnclassified(expense)
  const day = expense.date.toDate().toLocaleDateString('fr-FR', { day: '2-digit', month: 'short' })
  return (
    <button type="button" className={styles.row} onClick={onClick}>
      <CategoryIcon icon={pending ? 'receipt' : (category?.icon ?? 'more-horizontal')} color={pending ? 'warning' : (category?.color ?? 'expense')} />
      <span className={styles.info}>
        <strong>{expense.merchant || category?.name || 'Dépense'}</strong>
        <span className="subtle">
          {day} · {pending ? UNCLASSIFIED_LABEL : (category?.name ?? 'Sans catégorie')}
          {expense.business ? ` · ${BUSINESS_LABELS[expense.business]}` : expense.scope === 'personal' && ' · Personnelle'}
          {expense.recurrenceId && ' · Automatique'}
        </span>
      </span>
      <span className={`${styles.amount} num`}>−{formatCents(expense.amountCents)}</span>
    </button>
  )
}
