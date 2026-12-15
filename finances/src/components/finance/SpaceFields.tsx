import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { useCurrentUser } from '@/hooks/useAuth'
import { useHousehold } from '@/hooks/useHousehold'
import { COMMON_SPACE, type Space } from '@/utils/spaces'

interface SpaceFieldsProps {
  space: Space
  onSpace: (space: Space) => void
}

/**
 * Où ranger la donnée : Communes (visible de tout le foyer) ou son espace personnel — privé : seul son
 * propriétaire le voit, les autres membres n'ont aucun accès.
 */
export function SpaceFields({ space, onSpace }: SpaceFieldsProps) {
  const user = useCurrentUser()
  const { members } = useHousehold()
  const me = members.find((m) => m.uid === user.uid)?.displayName ?? 'Moi'
  const options = [
    { value: COMMON_SPACE, label: 'Communes' },
    { value: user.uid, label: `${me} (privé)` },
  ]

  return (
    <>
      <SegmentedControl label="Espace" value={space} onChange={onSpace} options={options} />
      <p className="subtle" style={{ fontSize: 'var(--text-sm)' }}>
        {space === COMMON_SPACE ? 'Visible par tous les membres du foyer.' : 'Privé : seul vous la voyez, même dans le suivi du foyer.'}
      </p>
    </>
  )
}
