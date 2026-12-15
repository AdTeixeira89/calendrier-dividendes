import { Link } from 'react-router-dom'
import { CheckCircle2, Circle, Scale } from 'lucide-react'
import { PageHeader } from '@/components/layout/PageHeader'
import { MonthNav } from '@/components/finance/MonthNav'
import { Card, EmptyState, Notice, ProgressBar } from '@/components/ui'
import { useEnvelope } from '@/hooks/useEnvelope'
import { useHousehold } from '@/hooks/useHousehold'
import { useMonthNav } from '@/hooks/useMonthNav'
import { formatBudgetPeriod } from '@/utils/budgetMonth'
import { formatMonthKey } from '@/utils/month'
import { formatCents } from '@/utils/money'

const eur = (cents: number) => formatCents(cents, 'EUR', { compact: true })

/**
 * Enveloppe commune du mois : ce que chacun a RÉELLEMENT versé contre ce qui était prévu, ce qui est dépensé,
 * le solde avec report d'un mois sur l'autre, et le reste prévisionnel.
 */
export function EnveloppePage() {
  const { members } = useHousehold()
  const { month, setMonth } = useMonthNav('budget')
  const view = useEnvelope(month)
  const nameOf = (uid: string) => members.find((m) => m.uid === uid)?.displayName ?? 'Membre'

  if (!view) return <PageHeader title="Enveloppe commune" />
  const { thisMonth: current, fixedCharges, fixedRemainingCents, forecastCents } = view
  const noPayment = view.months.every((m) => m.paidCents === 0)
  const over = current.overrunCents > 0

  return (
    <div className="stack animate-in">
      <PageHeader title="Enveloppe commune" subtitle="Ce que chacun a vraiment versé, contre le plan." />
      <MonthNav month={month} onChange={setMonth} kind="budget" />
      <p className="subtle" style={{ fontSize: 'var(--text-sm)', textAlign: 'center', marginTop: 'calc(var(--space-2) * -1)' }}>
        {formatMonthKey(month)} · {formatBudgetPeriod(month)} (versements et dépenses du même mois)
      </p>

      {noPayment ? (
        <Card>
          <EmptyState
            icon={<Scale size={28} />}
            title="Aucun versement enregistré"
            description="Importez votre relevé : un virement vers le compte commun est proposé comme versement, à confirmer. Ou ajoutez un revenu de type « Versement au budget commun »."
          />
          <Link to="/importer-releve" className="subtle" style={{ display: 'block', textAlign: 'center', paddingBottom: 'var(--space-3)' }}>
            Importer un relevé
          </Link>
        </Card>
      ) : (
        <Card title="Reste prévisionnel" subtitle="Enveloppe disponible − déjà dépensé − charges fixes encore attendues">
          <p className="num" style={{ fontSize: 'var(--text-2xl)', fontWeight: 700, color: forecastCents < 0 ? 'var(--danger)' : undefined }}>
            {forecastCents < 0 ? `−${eur(-forecastCents)}` : eur(forecastCents)}
          </p>
          <p className="subtle" style={{ fontSize: 'var(--text-sm)' }}>
            {eur(current.availableCents)} disponibles − {eur(current.spentCents)} dépensés − {eur(fixedRemainingCents)} de charges fixes attendues
          </p>
          {forecastCents < 0 && (
            <Notice tone="warning">Avec les charges fixes encore attendues, l’enveloppe ne suffira pas ce mois-ci.</Notice>
          )}
        </Card>
      )}

      <Card title="Versements du mois" subtitle="Réel contre plan, par personne">
        <ul className="stack" style={{ gap: 'var(--space-3)' }}>
          {Object.keys(current.plannedByMember).map((uid) => {
            const planned = current.plannedByMember[uid]!
            const paid = current.paidByMember[uid]!
            const remaining = current.remainingToPayByMember[uid]!
            const surplus = current.surplusByMember[uid]!
            return (
              <li key={uid} className="stack" style={{ gap: 4 }}>
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <strong>{nameOf(uid)}</strong>
                  <span className="num">
                    {eur(paid)} <span className="subtle">sur {eur(planned)} prévus</span>
                  </span>
                </div>
                <ProgressBar value={planned > 0 ? (paid / planned) * 100 : paid > 0 ? 100 : 0} tone={remaining > 0 ? 'warning' : 'saving'} label={`Versé par ${nameOf(uid)}`} />
                <span className="subtle" style={{ fontSize: 'var(--text-sm)' }}>
                  {remaining > 0 ? `Reste à verser : ${eur(remaining)}` : surplus > 0 ? `Versé en plus du plan : ${eur(surplus)}` : planned > 0 ? 'Versement complet' : 'Aucun versement prévu'}
                </span>
              </li>
            )
          })}
        </ul>
        {current.unattributedPaidCents > 0 && (
          <Notice tone="warning">{eur(current.unattributedPaidCents)} de versements ne sont attribués à aucune personne du foyer : ouvrez-les dans Revenus pour indiquer qui a versé.</Notice>
        )}
        <p className="num" style={{ marginTop: 'var(--space-2)' }}>
          Total versé {eur(current.paidCents)} sur {eur(current.plannedCents)} prévus
          {current.remainingToPayCents > 0 && <span className="subtle"> · reste à verser {eur(current.remainingToPayCents)}</span>}
        </p>
      </Card>

      <Card title="Solde de l’enveloppe" subtitle="Le surplus ou le déficit se reporte au mois suivant">
        <ul className="stack" style={{ gap: 6 }}>
          <Line label="Report du mois précédent" value={current.carryInCents} signed />
          <Line label="Versé ce mois-ci" value={current.paidCents} />
          <Line label="Dépensé (dépenses communes, prêts compris)" value={-current.spentCents} signed />
          <Line label="Solde de fin de mois" value={current.balanceCents} signed strong />
        </ul>
        {over && (
          <Notice tone="danger">
            Dépassement de {eur(current.overrunCents)}. Dépenses communes enregistrées par :{' '}
            {Object.entries(current.advancedByMember)
              .filter(([, cents]) => cents > 0)
              .map(([uid, cents]) => `${nameOf(uid)} (${eur(cents)} avancés)`)
              .join(', ') || 'personne en particulier'}
            .
          </Notice>
        )}
      </Card>

      <Card title="Charges fixes attendues" subtitle="Mensualités de prêts, rapprochées des dépenses du mois" padded={fixedCharges.length === 0}>
        {fixedCharges.length === 0 ? (
          <EmptyState icon={<Scale size={28} />} title="Aucune charge fixe connue" description="Les mensualités de vos prêts (page Dette) apparaissent ici." />
        ) : (
          <ul className="stack" style={{ gap: 6 }}>
            {fixedCharges.map((c) => (
              <li key={c.id} className="row" style={{ justifyContent: 'space-between' }}>
                <span className="row" style={{ gap: 6 }}>
                  {c.paid ? <CheckCircle2 size={16} aria-hidden style={{ color: 'var(--income)' }} /> : <Circle size={16} aria-hidden className="subtle" />}
                  {c.name}
                </span>
                <span className="num">
                  {eur(c.expectedCents)} <span className="subtle">{c.paid ? 'prélevée' : 'attendue'}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {view.months.length > 1 && (
        <Card title="Mois précédents" subtitle="Solde de fin de mois, reporté d’un mois sur l’autre">
          <ul className="stack" style={{ gap: 6 }}>
            {[...view.months].reverse().map((m) => (
              <li key={m.month} className="row" style={{ justifyContent: 'space-between' }}>
                <span>{formatMonthKey(m.month)}</span>
                <span className="num" style={{ color: m.balanceCents < 0 ? 'var(--danger)' : undefined }}>
                  {m.balanceCents < 0 ? `−${eur(-m.balanceCents)}` : eur(m.balanceCents)}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card title="Comment lire cet écran">
        <ul className="subtle" style={{ fontSize: 'var(--text-sm)', paddingLeft: 18 }}>
          <li>« Versé » vient des virements réellement importés ou saisis (revenu de type « Versement au budget commun »). Le plan n’est qu’un repère.</li>
          <li>Un versement est un transfert vers l’enveloppe : il n’entre ni dans vos revenus, ni dans le taux d’épargne, ni dans les tendances.</li>
          <li>Le plan est enregistré mois par mois : le modifier ne change jamais un mois clos.</li>
          <li>Le report démarre au premier versement enregistré. Le solde d’un mois s’ajoute au suivant, qu’il soit positif ou négatif.</li>
          <li>Les mensualités de prêts sont « attendues » tant qu’aucune dépense du mois ne les couvre : rien n’est créé d’avance.</li>
        </ul>
      </Card>
    </div>
  )
}

function Line({ label, value, signed, strong }: { label: string; value: number; signed?: boolean; strong?: boolean }) {
  const text = value < 0 ? `−${eur(-value)}` : signed && value > 0 ? `+${eur(value)}` : eur(value)
  return (
    <li className="row" style={{ justifyContent: 'space-between', fontWeight: strong ? 700 : undefined }}>
      <span>{label}</span>
      <span className="num" style={{ color: value < 0 && strong ? 'var(--danger)' : undefined }}>
        {text}
      </span>
    </li>
  )
}
