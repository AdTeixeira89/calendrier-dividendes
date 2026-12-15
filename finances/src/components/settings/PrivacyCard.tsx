import { useEffect, useState } from 'react'
import { Lock, Users } from 'lucide-react'
import { Card, Notice } from '@/components/ui'
import { useCurrentUser } from '@/hooks/useAuth'
import { useHousehold } from '@/hooks/useHousehold'
import { watchPrivacyReport, type PrivacyReport } from '@/services/privacyService'

/**
 * Explique, en clair, ce qui est privé et ce qui est partagé dans le foyer, et rappelle ce que la mise à niveau
 * de la confidentialité a rendu privé pour cette personne.
 */
export function PrivacyCard() {
  const user = useCurrentUser()
  const { household } = useHousehold()
  const [report, setReport] = useState<PrivacyReport | null>(null)

  useEffect(() => watchPrivacyReport(household.id, user.uid, setReport, () => setReport(null)), [household.id, user.uid])

  return (
    <Card title="Confidentialité" subtitle="Ce que seul vous voyez, ce que le foyer partage">
      <div className="stack">
        <div>
          <p className="row" style={{ gap: 6, fontWeight: 600 }}>
            <Lock size={16} aria-hidden /> Privé par défaut : vous seul
          </p>
          <ul className="subtle" style={{ fontSize: 'var(--text-sm)', paddingLeft: 18, marginTop: 4 }}>
            <li>Vos dépenses de votre espace personnel, y compris celles d’un relevé importé</li>
            <li>Vos revenus personnels (salaire…) et votre épargne personnelle</li>
            <li>Vos documents et vos tickets, tant que vous ne les partagez pas</li>
            <li>Votre mémoire de classement des relevés (commerçants, catégories)</li>
          </ul>
          <p className="subtle" style={{ fontSize: 'var(--text-sm)', marginTop: 4 }}>
            Ni l’autre membre, ni un lecteur invité, ni le journal du foyer n’y ont accès. Seul vous les lisez, les modifiez et les supprimez.
          </p>
        </div>
        <div>
          <p className="row" style={{ gap: 6, fontWeight: 600 }}>
            <Users size={16} aria-hidden /> Partagé avec le foyer, seulement si vous le choisissez
          </p>
          <ul className="subtle" style={{ fontSize: 'var(--text-sm)', paddingLeft: 18, marginTop: 4 }}>
            <li>Les dépenses de l’espace « Communes » et le budget commun</li>
            <li>Les versements de chacun au budget commun</li>
            <li>Les revenus, l’épargne et les documents que vous marquez « Partagé »</li>
            <li>Les catégories, les prêts, le patrimoine et les réglages du foyer</li>
          </ul>
        </div>
        <p className="subtle" style={{ fontSize: 'var(--text-sm)' }}>
          Le journal des modifications est tenu par le serveur : personne ne peut y ajouter une fausse ligne ni en effacer. Quand vous rendez une dépense privée, il note seulement
          « dépense privatisée », sans montant, libellé ni ticket.
        </p>
        {report && report.lines.length > 0 && (
          <Notice tone="info">
            <strong>Mise à niveau de la confidentialité</strong>
            <ul style={{ paddingLeft: 18, marginTop: 4 }}>
              {report.lines.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </Notice>
        )}
      </div>
    </Card>
  )
}
