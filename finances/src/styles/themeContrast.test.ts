import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Contraste (WCAG 2.1) de chaque palette en jour et en nuit, lu directement dans `tokens.css` :
 * on teste ce qui est réellement livré, pas une copie.
 */
const css = readFileSync(resolve(process.cwd(), 'src/styles/tokens.css'), 'utf8')

type Vars = Record<string, string>

function block(selector: string): Vars {
  const start = css.indexOf(selector + ' {')
  if (start < 0) throw new Error(`Bloc introuvable : ${selector}`)
  const body = css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start))
  const vars: Vars = {}
  for (const m of body.matchAll(/--([\w-]+):\s*([^;]+);/g)) vars[m[1]!] = m[2]!.trim()
  return vars
}

const PALETTES = ['cockpit', 'maison', 'clarte'] as const
const MODES = ['light', 'dark'] as const

const theme = (palette: (typeof PALETTES)[number], mode: (typeof MODES)[number]): Vars => block(`[data-palette='${palette}'][data-theme='${mode}']`)

function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16)
  const channel = (v: number) => {
    const c = v / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255)
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number]
  return (hi + 0.05) / (lo + 0.05)
}

const REQUIRED = ['bg', 'surface', 'surface-solid', 'surface-raised', 'surface-hover', 'border', 'border-strong', 'text', 'text-muted', 'text-subtle', 'accent', 'accent-2', 'accent-gradient', 'accent-contrast', 'focus-ring', 'accent-shadow', 'income', 'expense', 'saving', 'debt', 'info', 'success', 'warning', 'danger', 'track', 'shadow', 'backdrop', 'bg-glow']
const SEMANTIC = ['income', 'expense', 'saving', 'debt', 'info', 'success', 'warning', 'danger'] as const

describe.each(PALETTES)('palette %s', (palette) => {
  describe.each(MODES)('en mode %s', (mode) => {
    const t = theme(palette, mode)

    it('définit toutes les variables (aucune couleur ne retombe sur une autre palette)', () => {
      for (const name of REQUIRED) expect(t[name], `--${name}`).toBeTruthy()
    })

    it('texte principal lisible (≥ 7:1) sur le fond et sur les cartes', () => {
      for (const surface of ['bg', 'surface-solid', 'surface-raised'] as const) expect(contrast(t.text!, t[surface]!)).toBeGreaterThanOrEqual(7)
    })

    it('texte secondaire lisible (≥ 4,5:1) et texte discret ≥ 3:1', () => {
      for (const surface of ['bg', 'surface-solid', 'surface-raised'] as const) {
        expect(contrast(t['text-muted']!, t[surface]!)).toBeGreaterThanOrEqual(4.5)
        expect(contrast(t['text-subtle']!, t[surface]!)).toBeGreaterThanOrEqual(3)
      }
    })

    it('texte des boutons lisible (≥ 4,5:1) sur l’accent', () => {
      expect(contrast(t['accent-contrast']!, t.accent!)).toBeGreaterThanOrEqual(4.5)
    })

    it('couleurs de chiffres et de graphiques lisibles (≥ 3:1) sur les cartes', () => {
      for (const tone of ['accent', ...SEMANTIC] as const) expect(contrast(t[tone]!, t['surface-solid']!), `--${tone}`).toBeGreaterThanOrEqual(3)
    })

    it('revenus et dépenses se distinguent (couleurs différentes)', () => {
      expect(t.income).not.toBe(t.expense)
    })
  })
})

describe('Cockpit Nuit reste le thème d’origine', () => {
  it('garde son fond et son accent historiques', () => {
    const t = theme('cockpit', 'dark')
    expect(t.bg).toBe('#070a12')
    expect(t.accent).toBe('#7c8bff')
  })
})

describe('chaque palette est visuellement distincte', () => {
  it('fonds et accents différents entre palettes (jour comme nuit)', () => {
    for (const mode of MODES) {
      const bgs = PALETTES.map((p) => theme(p, mode).bg)
      const accents = PALETTES.map((p) => theme(p, mode).accent)
      expect(new Set(bgs).size).toBe(3)
      expect(new Set(accents).size).toBe(3)
    }
  })
})
