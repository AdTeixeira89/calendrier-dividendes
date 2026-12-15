import { Bar, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis, Cell } from 'recharts'
import { ArrowDownRight, ArrowUpRight, BarChart3 } from 'lucide-react'
import { EmptyState } from '@/components/ui'
import { toneSolid, type Tone } from '@/components/ui/tone'
import type { Category } from '@/types'
import type { CategoryVariation, FixedVariable, MonthTotal, TrackedPost } from '@/utils/analytics'
import { UNCLASSIFIED_ID, UNCLASSIFIED_LABEL } from '@/utils/unclassified'
import { formatCents } from '@/utils/money'

const explain = { fontSize: 'var(--text-sm)', marginBottom: 'var(--space-3)' } as const
const signed = (cents: number) => `${cents > 0 ? '+' : cents < 0 ? '−' : ''}${formatCents(Math.abs(cents))}`

/** Texte de la variation d'un poste : « +250 € (+50 %) » ou « nouveau ce mois-ci » ; vide si on ne peut pas comparer. */
function variationText(v: Pick<CategoryVariation, 'deltaCents' | 'deltaPercent' | 'averageBeforeCents'>): string {
  if (v.deltaCents === null) return 'Pas assez d’historique'
  if (v.averageBeforeCents === 0) return `${signed(v.deltaCents)} (nouveau poste)`
  return `${signed(v.deltaCents)}${v.deltaPercent !== null ? ` (${v.deltaPercent > 0 ? '+' : v.deltaPercent < 0 ? '−' : ''}${Math.abs(v.deltaPercent).toLocaleString('fr-FR')} %)` : ''}`
}

const shortMonth = new Intl.DateTimeFormat('fr-FR', { month: 'short' })
/** « janv », « juin », « juil » : jamais deux mois avec la même abréviation (le graphique couvre exactement 12 mois, sans ambiguïté d'année). */
function shortMonthLabel(key: string): string {
  const [y, m] = key.split('-').map(Number) as [number, number]
  const name = shortMonth.format(new Date(y, m - 1, 1)).replace('.', '')
  return name
}

/** 1. Dépenses nettes de 12 mois contre la ligne du budget commun. */
export function YearSpendChart({ months }: { months: MonthTotal[] }) {
  if (months.every((m) => m.spentCents === 0)) {
    return <EmptyState icon={<BarChart3 size={28} />} title="Rien à afficher" description="Ajoutez des dépenses communes pour suivre leur évolution." />
  }
  const data = months.map((m) => ({ month: shortMonthLabel(m.month), Dépenses: m.spentCents / 100, Budget: m.budgetCents !== null ? m.budgetCents / 100 : null, over: m.overCents > 0, key: m.month }))
  const overCount = months.filter((m) => m.overCents > 0).length
  const hasBudget = months.some((m) => m.budgetCents !== null)
  return (
    <div>
      <p className="subtle" style={explain}>
        Chaque barre est ce que le foyer a dépensé en commun sur un mois comptable (remboursements déduits). {hasBudget ? 'La ligne est le budget commun du mois : une barre qui la dépasse est colorée en rouge.' : 'Aucun budget commun n’est défini : définissez-le dans l’onglet Enveloppe pour voir la ligne.'}
        {hasBudget && (overCount > 0 ? ` Le budget a été dépassé ${overCount} mois sur 12.` : ' Le budget n’a été dépassé aucun des 12 derniers mois.')}
      </p>
      <div style={{ width: '100%', height: 240 }} role="img" aria-label="Dépenses communes des 12 derniers mois comparées au budget commun">
        <ResponsiveContainer>
          <ComposedChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid vertical={false} stroke="var(--border)" />
            <XAxis dataKey="month" tickLine={false} axisLine={false} tick={{ fill: 'var(--text-muted)', fontSize: 10 }} interval={0} />
            <YAxis hide />
            <Tooltip
              cursor={{ fill: 'var(--surface-hover)' }}
              formatter={(value) => formatCents(Math.round(Number(value) * 100))}
              contentStyle={{ background: 'var(--surface-raised)', border: '1px solid var(--border)', borderRadius: 10, fontSize: 13 }}
              labelStyle={{ color: 'var(--text)', fontWeight: 600 }}
            />
            <Bar dataKey="Dépenses" radius={[4, 4, 0, 0]} maxBarSize={22} isAnimationActive={false}>
              {data.map((d) => (
                <Cell key={d.key} fill={toneSolid(d.over ? 'danger' : 'expense')} />
              ))}
            </Bar>
            <Line dataKey="Budget" type="stepAfter" stroke="var(--text)" strokeDasharray="5 4" strokeWidth={2} dot={false} connectNulls={false} isAnimationActive={false} />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </div>
  )
}

/** 2. Catégories en barres, avec la variation contre la moyenne des 3 mois précédents. */
export function CategoryBars({ variations, categories, limit = 8 }: { variations: CategoryVariation[]; categories: Category[]; limit?: number }) {
  const byId = new Map(categories.map((c) => [c.id, c]))
  const rows = variations.filter((v) => v.currentCents > 0).slice(0, limit)
  const max = Math.max(1, ...rows.map((r) => r.currentCents))
  if (rows.length === 0) return <EmptyState icon={<BarChart3 size={28} />} title="Rien à afficher" description="Aucune dépense commune sur ce mois." />
  return (
    <div>
      <p className="subtle" style={explain}>
        Longueur de la barre = dépense du mois dans la catégorie. La flèche compare à la moyenne mensuelle des 3 mois précédents (en euros, puis en %). Rouge = hausse, vert = baisse.
      </p>
      <ul className="stack" style={{ gap: 'var(--space-3)' }}>
        {rows.map((v) => {
          const name = v.categoryId === UNCLASSIFIED_ID ? UNCLASSIFIED_LABEL : (byId.get(v.categoryId)?.name ?? 'Sans catégorie')
          const color = (v.categoryId === UNCLASSIFIED_ID ? 'warning' : (byId.get(v.categoryId)?.color ?? 'accent')) as Tone
          const up = (v.deltaCents ?? 0) > 0
          const down = (v.deltaCents ?? 0) < 0
          return (
            <li key={v.categoryId}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--space-3)', fontSize: 'var(--text-sm)' }}>
                <span>{name}</span>
                <strong className="num">{formatCents(v.currentCents)}</strong>
              </div>
              <div style={{ height: 8, borderRadius: 4, background: 'var(--surface-hover)', marginTop: 4 }} aria-hidden>
                <div style={{ width: `${Math.max(2, (v.currentCents / max) * 100)}%`, height: '100%', borderRadius: 4, background: toneSolid(color) }} />
              </div>
              <div className="subtle" style={{ fontSize: 'var(--text-xs)', marginTop: 2, display: 'flex', alignItems: 'center', gap: 4, color: up ? 'var(--danger)' : down ? 'var(--income)' : undefined }}>
                {up ? <ArrowUpRight size={12} aria-hidden /> : down ? <ArrowDownRight size={12} aria-hidden /> : null}
                {variationText(v)}
                {v.monthsCompared > 0 && v.monthsCompared < 3 ? ` · sur ${v.monthsCompared} mois` : ''}
              </div>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

/** 3. Charges fixes et variables. */
export function FixedVariableBar({ split }: { split: FixedVariable }) {
  const total = split.fixedCents + split.variableCents + split.unclassifiedCents
  if (total === 0) return <EmptyState icon={<BarChart3 size={28} />} title="Rien à afficher" description="Aucune dépense commune sur ce mois." />
  const pct = (v: number) => `${(v / total) * 100}%`
  return (
    <div>
      <p className="subtle" style={explain}>
        Fixe = ce qui revient chaque mois (prêts, assurances, impôts, logement, énergie, communication, abonnements, école, et toute dépense récurrente). Variable = le reste (courses, loisirs…). Ce qui est « à classer » n’est compté dans aucun des deux.
      </p>
      <div style={{ display: 'flex', height: 14, borderRadius: 7, overflow: 'hidden', background: 'var(--surface-hover)' }} role="img" aria-label={`Fixe ${formatCents(split.fixedCents)}, variable ${formatCents(split.variableCents)}, à classer ${formatCents(split.unclassifiedCents)}`}>
        <div style={{ width: pct(split.fixedCents), background: toneSolid('debt') }} />
        <div style={{ width: pct(split.variableCents), background: toneSolid('saving') }} />
        <div style={{ width: pct(split.unclassifiedCents), background: toneSolid('warning') }} />
      </div>
      <ul className="stack" style={{ gap: 6, marginTop: 'var(--space-3)', fontSize: 'var(--text-sm)' }}>
        {[
          { label: 'Charges fixes', cents: split.fixedCents, tone: 'debt' as Tone },
          { label: 'Dépenses variables', cents: split.variableCents, tone: 'saving' as Tone },
          ...(split.unclassifiedCents > 0 ? [{ label: UNCLASSIFIED_LABEL, cents: split.unclassifiedCents, tone: 'warning' as Tone }] : []),
        ].map((row) => (
          <li key={row.label} style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
            <span aria-hidden style={{ width: 10, height: 10, borderRadius: 3, flex: 'none', background: toneSolid(row.tone) }} />
            <span style={{ flex: 1 }}>{row.label}</span>
            <span className="subtle num">{(Math.round((row.cents / total) * 1000) / 10).toLocaleString('fr-FR')} %</span>
            <strong className="num" style={{ minWidth: 80, textAlign: 'right' }}>{formatCents(row.cents)}</strong>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** 4. Postes en hausse, en euros. */
export function RisingItems({ rising, categories }: { rising: CategoryVariation[]; categories: Category[] }) {
  const byId = new Map(categories.map((c) => [c.id, c]))
  if (rising.length === 0) return <EmptyState icon={<BarChart3 size={28} />} title="Aucune hausse" description="Aucun poste ne dépasse sa moyenne des 3 derniers mois, ou l’historique est encore trop court." />
  return (
    <div>
      <p className="subtle" style={explain}>
        Les postes qui coûtent plus que leur moyenne des 3 mois précédents, classés par hausse en euros (le % exagérerait les petits postes).
      </p>
      <ul className="stack" style={{ gap: 6, fontSize: 'var(--text-sm)' }}>
        {rising.map((v) => (
          <li key={v.categoryId} style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
            <ArrowUpRight size={14} aria-hidden style={{ color: 'var(--danger)', flex: 'none' }} />
            <span style={{ flex: 1 }}>{byId.get(v.categoryId)?.name ?? 'Sans catégorie'}</span>
            <span className="subtle num">{formatCents(v.averageBeforeCents ?? 0)} → {formatCents(v.currentCents)}</span>
            <strong className="num" style={{ color: 'var(--danger)', minWidth: 72, textAlign: 'right' }}>{signed(v.deltaCents ?? 0)}</strong>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** 5. Postes suivis séparément. */
export function TrackedPosts({ posts }: { posts: TrackedPost[] }) {
  return (
    <div>
      <p className="subtle" style={explain}>
        Ces six postes sont toujours montrés à part, même s’ils sont rangés sous « Logement » ou « Transport ». Un poste « non créé » apparaît dès que vous classez une opération dedans (file « À classer »).
      </p>
      <ul className="stack" style={{ gap: 6, fontSize: 'var(--text-sm)' }}>
        {posts.map((p) => (
          <li key={p.key} style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
            <span style={{ flex: 1 }}>{p.label}</span>
            {p.categoryId === null ? (
              <span className="subtle">non créé</span>
            ) : (
              <>
                <span className="subtle num" style={{ fontSize: 'var(--text-xs)' }}>{p.deltaCents === null ? '' : variationText(p)}</span>
                <strong className="num" style={{ minWidth: 80, textAlign: 'right' }}>{formatCents(p.currentCents)}</strong>
              </>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}
