/**
 * Thèmes de l'application : une PALETTE (l'ambiance) × un MODE (jour / nuit / automatique).
 * Les couleurs vivent uniquement dans `styles/tokens.css` (variables CSS) : rien n'est codé en dur dans les écrans.
 */

export type ThemePalette = 'cockpit' | 'maison' | 'clarte'
/** `dark` = nuit, `light` = jour, `system` = automatique (suit le téléphone). Valeurs conservées pour les anciens réglages. */
export type ThemeMode = 'dark' | 'light' | 'system'

export interface PaletteInfo {
  id: ThemePalette
  name: string
  tagline: string
}

export const PALETTES: PaletteInfo[] = [
  { id: 'cockpit', name: 'Cockpit Nuit', tagline: 'Fond nuit, accents indigo et menthe : le thème d’origine.' },
  { id: 'maison', name: 'Maison Chaleureuse', tagline: 'Crème, terracotta et olive : douce et accueillante.' },
  { id: 'clarte', name: 'Clarté Bancaire', tagline: 'Blanc, bleu et ardoise : sobre et lisible.' },
]

export const MODES: { value: ThemeMode; label: string; hint: string }[] = [
  { value: 'light', label: 'Jour', hint: 'Toujours clair' },
  { value: 'dark', label: 'Nuit', hint: 'Toujours sombre' },
  { value: 'system', label: 'Automatique', hint: 'Suit votre téléphone' },
]

export const DEFAULT_PALETTE: ThemePalette = 'cockpit'
export const DEFAULT_MODE: ThemeMode = 'dark'

export const parsePalette = (value: unknown): ThemePalette => (value === 'maison' || value === 'clarte' || value === 'cockpit' ? value : DEFAULT_PALETTE)
export const parseMode = (value: unknown): ThemeMode => (value === 'light' || value === 'dark' || value === 'system' ? value : DEFAULT_MODE)

/** Mode réellement appliqué : « automatique » suit le réglage clair/sombre du téléphone. */
export function resolveMode(mode: ThemeMode, systemLight: boolean): 'light' | 'dark' {
  return mode === 'system' ? (systemLight ? 'light' : 'dark') : mode
}

export const THEME_STORAGE = { mode: 'foyer.theme', palette: 'foyer.palette', sync: 'foyer.themeSync' } as const
