import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { CheckCircle2, Lock } from 'lucide-react'
import { PageHeader } from '@/components/layout/PageHeader'
import { Button, Card, EmptyState, Notice, Select } from '@/components/ui'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { useCurrentUser } from '@/hooks/useAuth'
import { groupByParent, useCategories } from '@/hooks/useCategories'
import { useHousehold } from '@/hooks/useHousehold'
import { usePendingExpenses } from '@/hooks/usePendingExpenses'
import { saveCategoryRules } from '@/services/categoryRulesService'
import { ensureQuickCategory } from '@/services/categoryService'
import { classifyExpense, keepPrivate } from '@/services/expenseService'
import type { Expense } from '@/types'
import { toUserMessage } from '@/utils/firebaseErrors'
import { formatCents } from '@/utils/money'
import { QUICK_CATEGORIES, pendingMatches, quickTargetId, type QuickCategory, type RuleScope } from '@/utils/unclassified'
import styles from './AClasserPage.module.css'

const labelOf = (e: Pick<Expense, 'merchant' | 'note'>) => e.note || e.merchant || 'Opération'

interface Followup {
  label: string
  categoryId: string
  categoryName: string
  scope: RuleScope
  exceptId: string
}

/**
 * File « À classer » : chaque opération importée dont la catégorie est inconnue attend ici, avec son compteur.
 * Un toucher la classe ET retient la règle pour ce libellé exact ; l'utilisateur peut étendre à ce commerçant, ou
 * l'appliquer aux opérations identiques en attente (aperçu, puis confirmation). Rien n'est appris sans ce geste.
 */
export function AClasserPage() {
  const user = useCurrentUser()
  const { household, canWrite } = useHousehold()
  const categories = useCategories(household.id, 'expense')
  const pending = usePendingExpenses(household.id)
  const [followup, setFollowup] = useState<Followup | null>(null)
  const [skipped, setSkipped] = useState<Set<string>>(new Set())
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const groups = categories ? groupByParent(categories) : []
  const nameOfCategory = (id: string) => categories?.find((c) => c.id === id)?.name ?? QUICK_CATEGORIES.find((q) => `qc-${q.key}` === id)?.label ?? 'cette catégorie'
  const totalCents = pending?.reduce((t, e) => t + e.amountCents, 0) ?? 0
  const matches = useMemo(() => (followup && pending ? pendingMatches(pending, followup.label, followup.scope, followup.exceptId) : []), [followup, pending])
  const selectedMatches = matches.filter((m) => !skipped.has(m.id))

  async function classify(expense: Expense, categoryId: string, quick?: QuickCategory) {
    if (!categories) return
    setError(null)
    try {
      // Raccourci sans catégorie équivalente : elle est créée (identifiant fixe), puis l'opération y est rangée.
      if (quick) await ensureQuickCategory(household.id, quick, categories, user)
      await classifyExpense(household.id, expense, categoryId, user)
      // Le geste de l'utilisateur EST la confirmation : règle pour ce libellé exact, la plus étroite.
      await saveCategoryRules(household.id, [{ label: labelOf(expense), categoryId, confirmed: true, scope: 'exact' }], user, { categories })
      setSkipped(new Set())
      setFollowup({ label: labelOf(expense), categoryId, categoryName: quick?.label ?? nameOfCategory(categoryId), scope: 'exact', exceptId: expense.id })
    } catch (err) {
      setError(toUserMessage(err))
    }
  }

  async function widenToMerchant() {
    if (!followup || !categories) return
    setFollowup({ ...followup, scope: 'merchant' })
    setSkipped(new Set())
    await saveCategoryRules(household.id, [{ label: followup.label, categoryId: followup.categoryId, confirmed: true, scope: 'merchant' }], user, { categories }).catch((err: unknown) => setError(toUserMessage(err)))
  }

  async function applyToMatches() {
    if (!followup) return
    setBusy(true)
    try {
      for (const match of selectedMatches) await classifyExpense(household.id, match, followup.categoryId, user)
      setFollowup(null)
    } catch (err) {
      setError(toUserMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="stack animate-in">
      <PageHeader
        title="À classer"
        subtitle={pending === undefined ? undefined : pending.length === 0 ? 'Tout est classé.' : `${pending.length} opération${pending.length > 1 ? 's' : ''} · ${formatCents(totalCents)}`}
      />
      {error && <Notice tone="danger">{error}</Notice>}

      {followup && (
        <Card title={`Classé en ${followup.categoryName}`} subtitle="Règle retenue pour les prochains relevés">
          <div className="stack">
            <SegmentedControl
              label="Retenir pour"
              value={followup.scope}
              onChange={(scope) => (scope === 'merchant' ? void widenToMerchant() : setFollowup({ ...followup, scope: 'exact' }))}
              options={[
                { value: 'exact', label: 'Ce libellé exact' },
                { value: 'merchant', label: 'Ce commerçant' },
              ]}
            />
            <p className="subtle" style={{ fontSize: 'var(--text-sm)' }}>
              {followup.scope === 'exact' ? 'Seul ce libellé (sans numéros ni références) sera reconnu.' : 'Tout libellé de ce commerçant sera reconnu.'}
            </p>
            {matches.length > 0 ? (
              <>
                <p>
                  <strong>{matches.length}</strong> autre{matches.length > 1 ? 's' : ''} opération{matches.length > 1 ? 's' : ''} en attente {followup.scope === 'exact' ? 'avec ce libellé' : 'chez ce commerçant'} :
                </p>
                <ul className={styles.preview}>
                  {matches.map((m) => (
                    <li key={m.id}>
                      <label className={styles.previewRow}>
                        <input
                          type="checkbox"
                          checked={!skipped.has(m.id)}
                          onChange={(e) =>
                            setSkipped((prev) => {
                              const next = new Set(prev)
                              if (e.target.checked) next.delete(m.id)
                              else next.add(m.id)
                              return next
                            })
                          }
                          aria-label={`Classer aussi ${labelOf(m)}`}
                        />
                        <span>
                          {m.date.toDate().toLocaleDateString('fr-FR', { day: '2-digit', month: 'short' })} · {labelOf(m)}
                        </span>
                        <span className="num">{formatCents(m.amountCents)}</span>
                      </label>
                    </li>
                  ))}
                </ul>
                <Button loading={busy} disabled={selectedMatches.length === 0} onClick={() => void applyToMatches()}>
                  Appliquer à {selectedMatches.length} opération{selectedMatches.length > 1 ? 's' : ''}
                </Button>
              </>
            ) : (
              <p className="subtle" style={{ fontSize: 'var(--text-sm)' }}>
                Aucune autre opération en attente avec {followup.scope === 'exact' ? 'ce libellé' : 'ce commerçant'}.
              </p>
            )}
            <Button variant="ghost" onClick={() => setFollowup(null)}>
              Terminé
            </Button>
          </div>
        </Card>
      )}

      {pending !== undefined && pending.length === 0 && !followup && (
        <Card>
          <EmptyState icon={<CheckCircle2 size={28} />} title="Rien à classer" description="Les opérations importées dont la catégorie est inconnue arrivent ici. Elles ne sont jamais rangées sans votre accord." />
          <Link to="/importer-releve" className="subtle" style={{ display: 'block', textAlign: 'center', paddingBottom: 'var(--space-3)' }}>
            Importer un relevé
          </Link>
        </Card>
      )}

      <ul className="stack" style={{ gap: 'var(--space-3)' }}>
        {pending?.map((expense) => (
          <li key={expense.id}>
            <Card>
              <div className={styles.top}>
                <strong>{labelOf(expense)}</strong>
                <span className="num">−{formatCents(expense.amountCents)}</span>
              </div>
              <p className="subtle" style={{ fontSize: 'var(--text-sm)' }}>
                {expense.date.toDate().toLocaleDateString('fr-FR', { day: '2-digit', month: 'long', year: 'numeric' })} ·{' '}
                {expense.account ? `Fichier « ${expense.account} »` : 'Relevé importé'} · {expense.private ? 'Espace privé' : 'Communes'}
              </p>
              {canWrite && categories && (
                <div className={styles.chips} role="group" aria-label={`Classer ${labelOf(expense)}`}>
                  {QUICK_CATEGORIES.map((quick) => (
                    <button key={quick.key} type="button" className={styles.chip} onClick={() => void classify(expense, quickTargetId(quick, categories), quick)}>
                      {quick.label}
                    </button>
                  ))}
                  {!expense.private && (
                    <button type="button" className={`${styles.chip} ${styles.privateChip}`} onClick={() => void keepPrivate(household.id, expense, user).catch((err: unknown) => setError(toUserMessage(err)))}>
                      <Lock size={14} aria-hidden /> Personnel privé
                    </button>
                  )}
                </div>
              )}
              {canWrite && categories && (
                <Select label="Autre catégorie" value="" onChange={(e) => e.target.value && void classify(expense, e.target.value)}>
                  <option value="">Choisir…</option>
                  {groups.map((group) => (
                    <optgroup key={group.id} label={group.name}>
                      <option value={group.id}>{group.name}</option>
                      {group.children.map((child) => (
                        <option key={child.id} value={child.id}>
                          {group.name} › {child.name}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </Select>
              )}
            </Card>
          </li>
        ))}
      </ul>
    </div>
  )
}
