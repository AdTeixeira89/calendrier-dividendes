import { PageHeader } from '@/components/layout/PageHeader'
import { CategoryBreakdownChart } from '@/components/finance/CategoryBreakdownChart'
import { MonthNav } from '@/components/finance/MonthNav'
import { TrendChart } from '@/components/finance/TrendChart'
import { CategoryBars, FixedVariableBar, RisingItems, TrackedPosts, YearSpendChart } from '@/components/finance/AnalyticsCards'
import { useAnalytics } from '@/hooks/useAnalytics'
import { Link } from 'react-router-dom'
import { Card, Notice, StatCard } from '@/components/ui'
import { budgetPeriodCaption } from '@/utils/budgetMonth'
import { formatCents } from '@/utils/money'
import { unclassifiedShare } from '@/utils/unclassified'
import { useCategories } from '@/hooks/useCategories'
import { useHousehold } from '@/hooks/useHousehold'
import { useMonthNav } from '@/hooks/useMonthNav'
import { useCommonBudget } from '@/hooks/useCommonBudget'
import { useCommonMonthlyExpenses } from '@/hooks/useMonthlyExpenses'
import { useTrend } from '@/hooks/useTrend'
import { useMonthlyIncomes } from '@/hooks/useMonthlyIncomes'
import { summarizeMonth } from '@/utils/monthlyStats'
import { formatPercent } from '@/utils/money'

export function AnalysePage() {
  const { household } = useHousehold()
  const { month, setMonth } = useMonthNav('budget')
  const categories = useCategories(household.id, 'expense')
  const expenses = useCommonMonthlyExpenses(household.id, month)
  const trend = useTrend(household.id, month, 6)
  const analytics = useAnalytics(month)
  const incomes = useMonthlyIncomes(household.id, month)
  // Taux d'épargne RÉEL : (revenus − dépenses nettes des remboursements) ÷ revenus, la même définition que partout.
  const realRate = expenses && incomes ? summarizeMonth(expenses, incomes).savingsRate : null
  const commonBudget = useCommonBudget(month)
  const hasBudget = Boolean(commonBudget && commonBudget.split.budgetCents > 0)
  // Épargne = ce qui est réellement mis de côté (épargne + investissement prévus), jamais « revenus − dépenses ».
  const savingsRate = commonBudget && commonBudget.split.incomeCents > 0 && commonBudget.split.savingsCents + commonBudget.split.investCents > 0 ? ((commonBudget.split.savingsCents + commonBudget.split.investCents) / commonBudget.split.incomeCents) * 100 : null


  return (
    <div className="stack animate-in">
      <PageHeader title="Analyse" subtitle="La répartition et l'évolution de vos finances." />
      <MonthNav month={month} onChange={setMonth} kind="budget" />
      <p className="subtle" style={{ fontSize: 'var(--text-sm)', marginTop: 'calc(var(--space-2) * -1)' }}>
        {budgetPeriodCaption(month)}
      </p>

      <section className="grid-cards" style={{ gridTemplateColumns: 'repeat(2, minmax(0,1fr))' }}>
        <StatCard
          label="Taux d'épargne"
          amount={null}
          displayValue={realRate === null ? '—' : formatPercent(realRate, { digits: Number.isInteger(realRate) ? 0 : 1 })}
          tone="saving"
          footnote={realRate === null ? 'Aucun revenu ce mois-ci' : '(revenus − dépenses nettes) ÷ revenus'}
        />
        <StatCard
          label="Épargne prévue"
          amount={null}
          displayValue={savingsRate === null ? '—' : formatPercent(savingsRate)}
          tone="saving"
          footnote={savingsRate === null ? 'Réglez la répartition des revenus' : 'Épargne et investissement prévus ÷ revenus'}
        />
        <StatCard
          label="Reste à vivre"
          amount={hasBudget ? commonBudget!.split.commonRemainingCents : null}
          tone="accent"
          footnote={hasBudget ? 'Reste du budget des dépenses communes' : 'Définissez le budget commun'}
        />
      </section>

      <Card title="Dépenses par catégorie">
        <p className="subtle" style={{ fontSize: 'var(--text-sm)', marginBottom: 'var(--space-3)' }}>
          Part de chaque catégorie dans les dépenses communes du mois comptable.
        </p>
        {expenses && unclassifiedShare(expenses).count > 0 && (
          <Link to="/a-classer" style={{ textDecoration: 'none' }}>
            <Notice tone="warning">
              {formatCents(unclassifiedShare(expenses).cents)} ({unclassifiedShare(expenses).percent} % des dépenses) restent à classer : cette répartition est incomplète tant que la file « À classer » n’est pas vide.
            </Notice>
          </Link>
        )}
        {categories && expenses ? <CategoryBreakdownChart expenses={expenses} categories={categories} /> : null}
      </Card>

      <Card title="Dépenses sur 12 mois" subtitle="Contre le budget commun">
        {analytics ? <YearSpendChart months={analytics.months} /> : null}
      </Card>

      <Card title="Catégories du mois" subtitle="Variation sur 3 mois">
        {analytics ? <CategoryBars variations={analytics.variations} categories={analytics.categories} /> : null}
      </Card>

      <Card title="Charges fixes et variables">{analytics ? <FixedVariableBar split={analytics.fixedVariable} /> : null}</Card>

      <Card title="Postes en hausse" subtitle="En euros, contre la moyenne des 3 mois précédents">
        {analytics ? <RisingItems rising={analytics.rising} categories={analytics.categories} /> : null}
      </Card>

      <Card title="Postes suivis" subtitle="Foncier, prêts immobiliers, assurances, voiture, courses, école">
        {analytics ? <TrackedPosts posts={analytics.tracked} /> : null}
      </Card>

      <Card title="Revenus vs dépenses" subtitle="6 derniers mois">
        <p className="subtle" style={{ fontSize: 'var(--text-sm)', marginBottom: 'var(--space-3)' }}>
          Revenus : salaires et autres entrées (ni versements au budget commun, ni remboursements). Dépenses : communes, remboursements déduits.
        </p>
        {trend ? <TrendChart points={trend} /> : null}
      </Card>
    </div>
  )
}
