import { describe, expect, it } from 'vitest'
import { DEFAULT_MODE, DEFAULT_PALETTE, MODES, PALETTES, parseMode, parsePalette, resolveMode } from './themes'

describe('thèmes', () => {
  it('propose exactement les trois ambiances demandées', () => {
    expect(PALETTES.map((p) => p.name)).toEqual(['Cockpit Nuit', 'Maison Chaleureuse', 'Clarté Bancaire'])
    expect(MODES.map((m) => m.label)).toEqual(['Jour', 'Nuit', 'Automatique'])
  })
  it('le thème par défaut reste Cockpit Nuit (rien ne change pour l’existant)', () => {
    expect(DEFAULT_PALETTE).toBe('cockpit')
    expect(DEFAULT_MODE).toBe('dark')
  })
  it('refuse toute valeur inconnue en retombant sur le défaut', () => {
    expect(parsePalette('rose')).toBe('cockpit')
    expect(parsePalette(undefined)).toBe('cockpit')
    expect(parsePalette('maison')).toBe('maison')
    expect(parseMode('x')).toBe('dark')
    expect(parseMode('system')).toBe('system')
  })
  it('« automatique » suit le téléphone, jour et nuit sont fixes', () => {
    expect(resolveMode('system', true)).toBe('light')
    expect(resolveMode('system', false)).toBe('dark')
    expect(resolveMode('dark', true)).toBe('dark')
    expect(resolveMode('light', false)).toBe('light')
  })
})
