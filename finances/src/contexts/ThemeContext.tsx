import { createContext, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { DEFAULT_MODE, DEFAULT_PALETTE, THEME_STORAGE, parseMode, parsePalette, resolveMode, type ThemeMode, type ThemePalette } from '@/utils/themes'

/** Ancien nom conservé : le « mode » est l'ancienne préférence clair / sombre / système. */
export type ThemePreference = ThemeMode

export interface ThemeState {
  /** Mode choisi : jour, nuit ou automatique. */
  preference: ThemeMode
  palette: ThemePalette
  resolved: 'dark' | 'light'
  /** Retrouver le thème sur ses autres appareils (stocké dans l'espace privé du membre). */
  sync: boolean
  setPreference: (preference: ThemeMode) => void
  setPalette: (palette: ThemePalette) => void
  setSync: (sync: boolean) => void
  /** Applique un thème reçu d'un autre appareil, sans le réécrire à distance. */
  applyRemote: (palette: ThemePalette, mode: ThemeMode) => void
}

export const ThemeContext = createContext<ThemeState | null>(null)

function read(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null // stockage indisponible (navigation privée) : thème par défaut
  }
}

function write(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch {
    // ignoré : le choix restera valable pour la session
  }
}

const lightQuery = () => window.matchMedia('(prefers-color-scheme: light)')

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [preference, setPreferenceState] = useState<ThemeMode>(() => parseMode(read(THEME_STORAGE.mode) ?? DEFAULT_MODE))
  const [palette, setPaletteState] = useState<ThemePalette>(() => parsePalette(read(THEME_STORAGE.palette) ?? DEFAULT_PALETTE))
  const [sync, setSyncState] = useState(() => read(THEME_STORAGE.sync) === '1')
  const [systemLight, setSystemLight] = useState(() => lightQuery().matches)

  useEffect(() => {
    const query = lightQuery()
    const onChange = () => setSystemLight(query.matches)
    query.addEventListener('change', onChange)
    return () => query.removeEventListener('change', onChange)
  }, [])

  const resolved = resolveMode(preference, systemLight)

  useEffect(() => {
    const root = document.documentElement
    root.dataset.theme = resolved
    root.dataset.palette = palette
    // La couleur de la barre du navigateur suit le fond du thème appliqué.
    const bg = getComputedStyle(root).getPropertyValue('--bg').trim()
    if (bg) document.querySelector('meta[name="theme-color"]')?.setAttribute('content', bg)
  }, [resolved, palette])

  const setPreference = useCallback((next: ThemeMode) => {
    setPreferenceState(next)
    write(THEME_STORAGE.mode, next)
  }, [])
  const setPalette = useCallback((next: ThemePalette) => {
    setPaletteState(next)
    write(THEME_STORAGE.palette, next)
  }, [])
  const setSync = useCallback((next: boolean) => {
    setSyncState(next)
    write(THEME_STORAGE.sync, next ? '1' : '0')
  }, [])
  const applyRemote = useCallback((nextPalette: ThemePalette, nextMode: ThemeMode) => {
    setPaletteState(nextPalette)
    setPreferenceState(nextMode)
    write(THEME_STORAGE.palette, nextPalette)
    write(THEME_STORAGE.mode, nextMode)
  }, [])

  const value = useMemo(() => ({ preference, palette, resolved, sync, setPreference, setPalette, setSync, applyRemote }), [preference, palette, resolved, sync, setPreference, setPalette, setSync, applyRemote])
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
}
