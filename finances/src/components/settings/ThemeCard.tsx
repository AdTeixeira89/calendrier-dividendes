import { useCurrentUser } from '@/hooks/useAuth'
import { useHousehold } from '@/hooks/useHousehold'
import { useTheme } from '@/hooks/useTheme'
import { reportSyncError } from '@/services/repository'
import { saveThemePrefs } from '@/services/themeService'
import { MODES, PALETTES, type ThemeMode, type ThemePalette } from '@/utils/themes'
import { Card } from '@/components/ui'
import styles from './ThemeCard.module.css'

/** Aperçu d'une palette, en jour (gauche) et en nuit (droite) : colorié par les variables du thème, sans aucune couleur en dur. */
function Thumbnail({ palette }: { palette: ThemePalette }) {
  return (
    <span className={styles.thumb} aria-hidden>
      {(['light', 'dark'] as const).map((mode) => (
        <span key={mode} className={styles.half} data-palette={palette} data-theme={mode}>
          <span className={styles.bar} />
          <span className={styles.card}>
            <span className={styles.line} />
            <span className={styles.amount} />
          </span>
          <span className={styles.dots}>
            <i style={{ background: 'var(--income)' }} />
            <i style={{ background: 'var(--expense)' }} />
            <i style={{ background: 'var(--saving)' }} />
          </span>
        </span>
      ))}
    </span>
  )
}

/** Choix du thème : une ambiance (3 palettes) × jour / nuit / automatique. Mémorisé sur l'appareil ; synchronisable. */
export function ThemeCard() {
  const user = useCurrentUser()
  const { household } = useHousehold()
  const { palette, preference, sync, setPalette, setPreference, setSync } = useTheme()

  function push(next: { palette: ThemePalette; mode: ThemeMode }) {
    if (sync) void saveThemePrefs(household.id, next, user).catch(reportSyncError)
  }

  return (
    <Card title="Apparence" subtitle="Choisissez l’ambiance, puis jour, nuit ou automatique.">
      <div className="stack">
        <div className={styles.palettes} role="radiogroup" aria-label="Ambiance">
          {PALETTES.map((p) => (
            <button
              key={p.id}
              type="button"
              role="radio"
              aria-checked={palette === p.id}
              className={[styles.palette, palette === p.id && styles.selected].filter(Boolean).join(' ')}
              onClick={() => {
                setPalette(p.id)
                push({ palette: p.id, mode: preference })
              }}
            >
              <Thumbnail palette={p.id} />
              <span className={styles.name}>{p.name}</span>
              <span className={styles.tagline}>{p.tagline}</span>
            </button>
          ))}
        </div>

        <div className={styles.modes} role="radiogroup" aria-label="Jour ou nuit">
          {MODES.map((m) => (
            <button
              key={m.value}
              type="button"
              role="radio"
              aria-checked={preference === m.value}
              className={[styles.mode, preference === m.value && styles.selected].filter(Boolean).join(' ')}
              onClick={() => {
                setPreference(m.value)
                push({ palette, mode: m.value })
              }}
            >
              <strong>{m.label}</strong>
              <span>{m.hint}</span>
            </button>
          ))}
        </div>

        <label className={styles.syncRow}>
          <span>
            <strong>Retrouver mon thème sur mes autres appareils</strong>
            <span className="subtle"> Sinon, le thème reste propre à cet appareil.</span>
          </span>
          <input
            type="checkbox"
            role="switch"
            checked={sync}
            onChange={(e) => {
              setSync(e.target.checked)
              if (e.target.checked) void saveThemePrefs(household.id, { palette, mode: preference }, user).catch(reportSyncError)
            }}
          />
        </label>
      </div>
    </Card>
  )
}
