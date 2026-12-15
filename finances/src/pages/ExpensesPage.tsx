import { useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Briefcase, Camera, Copy, FileUp, Plus, Receipt, Settings2, Trash2 } from 'lucide-react'
import { PageHeader } from '@/components/layout/PageHeader'
import { BudgetSection } from '@/components/finance/BudgetSection'
import { ExpenseFormSheet, type ExpenseFormInitial } from '@/components/finance/ExpenseFormSheet'
import { MonthNav } from '@/components/finance/MonthNav'
import { ExpenseRow } from '@/components/finance/ExpenseRow'
import { ScanReceiptSheet } from '@/components/finance/ScanReceiptSheet'
import { SpendingPaceChart } from '@/components/finance/SpendingPaceChart'
import { Button, Card, ConfirmButton, EmptyState, Notice, Select, StatCard } from '@/components/ui'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { useCurrentUser } from '@/hooks/useAuth'
import { groupByParent, useCategories } from '@/hooks/useCategories'
import { useCommonBudget } from '@/hooks/useCommonBudget'
import { useHousehold } from '@/hooks/useHousehold'
import { useMonthNav } from '@/hooks/useMonthNav'
import { useMonthlyExpenses } from '@/hooks/useMonthlyExpenses'
import type { Expense } from '@/types'
import { formatCents } from '@/utils/money'
import { currentBudgetMonthKey, formatBudgetPeriod } from '@/utils/budgetMonth'
import { previousMonthKey } from '@/utils/month'
import { businessTotals, withoutBusiness } from '@/utils/business'
import { extraDuplicates, findDuplicateGroups } from '@/utils/duplicates'
import { deleteExpense } from '@/services/expenseService'
import { COMMON_SPACE, inSpace, type Space } from '@/utils/spaces'
import { spendingPace } from '@/utils/spendingPace'
import { sumCents } from '@/utils/monthlyStats'
import { unclassifiedShare } from '@/utils/unclassified'

/** Deux boutons côte à côte sur petit écran : le libellé passe à la ligne plutôt que de faire déborder la page. */
const WRAP_LABEL = { whiteSpace: 'normal', lineHeight: 1.2, padding: '6px var(--space-2)' } as const

export function ExpensesPage() {
  const { household, members, canWrite } = useHousehold()
  const user = useCurrentUser()
  const { month, setMonth } = useMonthNav('budget')
  const categories = useCategories(household.id, 'expense')
  const allExpenses = useMonthlyExpenses(household.id, month)
  const commonBudget = useCommonBudget(month)
  const prevMonth = previousMonthKey(month)
  const allPrevExpenses = useMonthlyExpenses(household.id, prevMonth)
  const [params, setParams] = useSearchParams()
  // Trois espaces séparés : Communes, puis un par membre ; ni totaux ni listes ne se mélangent.
  const requested = params.get('espace')
  // Deux espaces seulement : Communes, et le sien (privé). Celui d'un autre membre n'est lisible que par lui.
  const space: Space = requested && requested === user.uid ? requested : COMMON_SPACE
  const spaceMember = members.find((m) => m.uid === space)
  const expenses = allExpenses && inSpace(allExpenses, space)
  const prevExpenses = allPrevExpenses && inSpace(allPrevExpenses, space)
  const setSpace = (next: Space) =>
    setParams(
      (p) => {
        const copy = new URLSearchParams(p)
        if (next === COMMON_SPACE) copy.delete('espace')
        else copy.set('espace', next)
        return copy
      },
      { replace: true },
    )
  const [editing, setEditing] = useState<Expense | undefined>(undefined)
  // Résultat du scan d'un ticket : ouvre le formulaire de dépense pré-rempli, à valider par l'utilisateur.
  const [scanned, setScanned] = useState<ExpenseFormInitial | undefined>(undefined)
  const sheetOpen = params.has('ajouter') || Boolean(editing) || Boolean(scanned)

  function closeParam(name: string) {
    if (!params.has(name)) return
    const next = new URLSearchParams(params)
    next.delete(name)
    setParams(next, { replace: true })
  }

  function closeSheet() {
    setEditing(undefined)
    setScanned(undefined)
    closeParam('ajouter')
  }

  // Frais d'entreprise : suivis à part, hors du total et du rythme des dépenses personnelles.
  const business = expenses ? businessTotals(expenses) : null
  const spending = expenses && withoutBusiness(expenses)
  // Doublons probables du mois affiché (même jour, même montant, même commerçant) : à relire et à supprimer.
  const duplicateGroups = useMemo(() => findDuplicateGroups(expenses ?? []), [expenses])
  const duplicateCount = extraDuplicates(duplicateGroups).length
  const [onlyDuplicates, setOnlyDuplicates] = useState(false)
  const [deleting, setDeleting] = useState(false)
  // Filtre par catégorie : une catégorie « parent » inclut ses sous-catégories.
  const [categoryFilter, setCategoryFilter] = useState('')
  const categoryGroups = useMemo(() => groupByParent(categories ?? []), [categories])
  const filterIds = useMemo(() => {
    if (!categoryFilter) return null
    const group = categoryGroups.find((g) => g.id === categoryFilter)
    return new Set([categoryFilter, ...(group?.children.map((c) => c.id) ?? [])])
  }, [categoryFilter, categoryGroups])
  const inFilter = (list: Expense[]) => (filterIds ? list.filter((e) => filterIds.has(e.categoryId)) : list)
  const filterName = categories?.find((c) => c.id === categoryFilter)?.name
  const shown = inFilter(onlyDuplicates && duplicateCount > 0 ? duplicateGroups.flat() : (expenses ?? []))
  const extraIds = new Set(extraDuplicates(duplicateGroups).map((d) => d.id))

  async function removeDuplicates(list: Expense[]) {
    setDeleting(true)
    try {
      for (const expense of list) await deleteExpense(household.id, expense, user)
    } finally {
      setDeleting(false)
    }
  }

  const total = spending ? sumCents(spending) : null
  const loading = categories === undefined || expenses === undefined
  const toPaceInput = (list: Expense[]) => list.map((e) => ({ amountCents: e.amountCents, date: e.date.toDate() }))
  const pace = spending && prevExpenses && (spending.length > 0 || prevExpenses.length > 0) ? spendingPace(month, toPaceInput(spending), prevMonth, toPaceInput(withoutBusiness(prevExpenses))) : null
  // Budget global des dépenses communes : repère du graphique, affiché dans l'espace Communes seulement.
  const budgetTotal = space === COMMON_SPACE && commonBudget && commonBudget.split.budgetCents > 0 ? commonBudget.split.budgetCents : null

  return (
    <div className="stack animate-in">
      <PageHeader
        title="Dépenses"
        action={
          <Link to="/categories">
            <Button variant="ghost" size="sm" icon={<Settings2 size={16} />}>
              Catégories
            </Button>
          </Link>
        }
      />

      <MonthNav month={month} onChange={setMonth} kind="budget" />
      <p className="subtle" style={{ fontSize: 'var(--text-sm)', textAlign: 'center', marginTop: 'calc(var(--space-2) * -1)' }}>
        Dépenses {formatBudgetPeriod(month)} · celles du 1er au 5 comptent pour le mois précédent
      </p>

      <SegmentedControl label="Espace" value={space} onChange={setSpace} options={[{ value: COMMON_SPACE, label: 'Communes' }, { value: user.uid, label: `${spaceMember?.displayName ?? members.find((m) => m.uid === user.uid)?.displayName ?? 'Moi'} (privé)` }]} />

      <StatCard label={spaceMember ? `Dépenses de ${spaceMember.displayName}` : 'Total des dépenses communes'} amount={total} tone="expense" icon={<Receipt size={16} />} higherIsBetter={false} footnote={expenses && unclassifiedShare(expenses).count > 0 ? <Link to="/a-classer">dont {formatCents(unclassifiedShare(expenses).cents)} à classer ({unclassifiedShare(expenses).count})</Link> : undefined} />

      {business && business.count > 0 && (
        <StatCard
          label="Frais d'entreprise"
          amount={business.totalCents}
          tone="warning"
          icon={<Briefcase size={16} />}
          footnote={`Abonnements ${formatCents(business.subscriptionCents, 'EUR', { compact: true })} · Autres frais ${formatCents(business.otherCents, 'EUR', { compact: true })}`}
        />
      )}

      {pace && (
        <Card title="Rythme des dépenses" subtitle="Cumul jour après jour, comparé au mois précédent">
          <SpendingPaceChart points={pace} budgetCents={budgetTotal} />
        </Card>
      )}

      {space === COMMON_SPACE && <BudgetSection month={month} />}

      {canWrite && (
        <Button icon={<Plus size={18} />} onClick={() => setParams((p) => new URLSearchParams({ ...Object.fromEntries(p), ajouter: '1' }))}>
          Ajouter une dépense
        </Button>
      )}
      {canWrite && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 'var(--space-3)' }}>
          <Button variant="secondary" block style={WRAP_LABEL} icon={<Camera size={18} />} onClick={() => setParams((p) => new URLSearchParams({ ...Object.fromEntries(p), scanner: '1' }))}>
            Scanner un ticket
          </Button>
          <Link to="/importer-releve" style={{ display: 'block', minWidth: 0 }}>
            <Button variant="secondary" block style={WRAP_LABEL} icon={<FileUp size={18} />}>
              Importer un relevé
            </Button>
          </Link>
        </div>
      )}

      <Card
        title="Transactions"
        subtitle={
          expenses && expenses.length > 0
            ? filterIds
              ? `${shown.length} dépense${shown.length > 1 ? 's' : ''} · ${filterName ?? 'catégorie'} · ${formatCents(sumCents(shown))}`
              : `${expenses.length} dépense${expenses.length > 1 ? 's' : ''} sur la période`
            : undefined
        }
        padded={expenses !== undefined && expenses.length === 0}
      >
        {canWrite && duplicateCount > 0 && (
          <div className="stack" style={{ marginBottom: 'var(--space-3)' }}>
            <Notice tone="warning">
              <span className="row" style={{ gap: 6 }}>
                <Copy size={16} aria-hidden />
                {duplicateCount} doublon{duplicateCount > 1 ? 's' : ''} possible{duplicateCount > 1 ? 's' : ''} (même jour, même montant, même commerçant).
              </span>
            </Notice>
            <div className="row" style={{ flexWrap: 'wrap' }}>
              <Button size="sm" variant="secondary" onClick={() => setOnlyDuplicates((v) => !v)}>
                {onlyDuplicates ? 'Voir toutes les dépenses' : 'Voir seulement les doublons'}
              </Button>
              <ConfirmButton
                label={`Supprimer les ${duplicateCount} doublon${duplicateCount > 1 ? 's' : ''}`}
                icon={<Trash2 size={16} />}
                question={`Garder une seule dépense de chaque groupe (la plus ancienne) et supprimer les ${duplicateCount} autre${duplicateCount > 1 ? 's' : ''} ?`}
                confirmLabel="Oui, supprimer les doublons"
                disabled={deleting}
                onConfirm={() => void removeDuplicates(extraDuplicates(duplicateGroups))}
              />
            </div>
          </div>
        )}
        {!loading && expenses.length > 0 && categoryGroups.length > 0 && (
          <div style={{ marginBottom: 'var(--space-3)' }}>
            <Select label="Filtrer par catégorie" value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)}>
              <option value="">Toutes les catégories</option>
              {categoryGroups.map((group) => (
                <optgroup key={group.id} label={group.name}>
                  <option value={group.id}>{group.children.length > 0 ? `${group.name} (toutes)` : group.name}</option>
                  {group.children.map((child) => (
                    <option key={child.id} value={child.id}>
                      {group.name} › {child.name}
                    </option>
                  ))}
                </optgroup>
              ))}
            </Select>
          </div>
        )}
        {loading ? null : expenses.length === 0 ? (
          <EmptyState icon={<Receipt size={28} />} title="Aucune dépense ce mois-ci" description="Ajoutez votre première dépense pour ce mois." />
        ) : (
          <ul className="stack" style={{ gap: 2 }}>
            {shown.length === 0 && <li className="subtle" style={{ padding: 'var(--space-3)' }}>Aucune dépense dans cette catégorie ce mois-ci.</li>}
            {shown.map((expense) => (
              <li key={expense.id}>
                <ExpenseRow expense={expense} category={categories?.find((c) => c.id === expense.categoryId)} onClick={() => setEditing(expense)} />
                {canWrite && extraIds.has(expense.id) && (
                  <div className="row" style={{ justifyContent: 'space-between', gap: 'var(--space-2)', padding: '0 var(--space-2) var(--space-2)' }}>
                    <span className="subtle" style={{ fontSize: 'var(--text-sm)' }}>
                      Doublon possible
                    </span>
                    <ConfirmButton
                      label="Supprimer ce doublon"
                      icon={<Trash2 size={16} />}
                      question="Supprimer cette dépense en double ?"
                      confirmLabel="Oui, supprimer"
                      disabled={deleting}
                      onConfirm={() => void removeDuplicates([expense])}
                    />
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>

      {categories !== undefined && (
        <ExpenseFormSheet
          key={`${editing?.id ?? scanned?.receiptPath ?? 'new'}:${space}`}
          open={sheetOpen}
          onClose={closeSheet}
          categories={categories}
          expense={editing}
          defaultDate={monthDefaultDate(month)}
          defaultSpace={space}
          initial={scanned}
        />
      )}

      <ScanReceiptSheet
        open={params.has('scanner')}
        onClose={() => closeParam('scanner')}
        onExtracted={(initial) => {
          closeParam('scanner')
          setScanned(initial)
        }}
      />
    </div>
  )
}

function monthDefaultDate(month: string): string {
  if (month !== currentBudgetMonthKey()) return `${month}-06`
  // Date locale (pas UTC) : autour de minuit, un jour de décalage changerait de mois budgétaire.
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}
