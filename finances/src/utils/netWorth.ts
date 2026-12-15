import type { Asset, Cents, Debt } from '@/types'
import type { MonthKey } from './month'
import { monthRange } from './month'

function activeAssets(assets: Asset[]): Asset[] {
  return assets.filter((a) => !a.archived)
}

export function totalAssetsCents(assets: Asset[]): Cents {
  return activeAssets(assets).reduce((total, a) => total + a.valueCents, 0)
}

export function totalDebtsOutstandingCents(debts: Debt[]): Cents {
  return debts.filter((d) => !d.archived).reduce((total, d) => total + d.outstandingCents, 0)
}

/** Patrimoine net = actifs − dettes restant dues. */
export function netWorthCents(assets: Asset[], debts: Debt[]): Cents {
  return totalAssetsCents(assets) - totalDebtsOutstandingCents(debts)
}

export interface TypeTotal {
  type: Asset['type']
  valueCents: Cents
}

/** Valeur totale des actifs par type, du plus gros au plus petit poste. */
export function totalsByAssetType(assets: Asset[]): TypeTotal[] {
  const byType = new Map<Asset['type'], Cents>()
  for (const a of activeAssets(assets)) {
    byType.set(a.type, (byType.get(a.type) ?? 0) + a.valueCents)
  }
  return [...byType.entries()].map(([type, valueCents]) => ({ type, valueCents })).sort((a, b) => b.valueCents - a.valueCents)
}

/**
 * Valeur connue d'un actif à une date donnée, d'après son historique de
 * valorisations. `null` si l'actif n'avait pas encore été valorisé à cette
 * date (jamais une valeur inventée).
 */
export function assetValueAt(asset: Asset, date: Date): Cents | null {
  const timeline = [...asset.history.map((h) => ({ date: h.date.toDate(), valueCents: h.valueCents })), { date: asset.valuedAt.toDate(), valueCents: asset.valueCents }].sort(
    (a, b) => a.date.getTime() - b.date.getTime(),
  )
  let known: Cents | null = null
  for (const point of timeline) {
    if (point.date.getTime() > date.getTime()) break
    known = point.valueCents
  }
  return known
}

/**
 * Capital restant dû d'une dette à une date, d'après son historique (valeur à chaque mise à jour). Sans historique, on ne
 * connaît que la valeur actuelle, valable depuis la dernière mise à jour. `null` avant : jamais la valeur d'aujourd'hui
 * plaquée sur le passé.
 */
export function debtValueAt(debt: Debt, date: Date): Cents | null {
  const timeline = (debt.outstandingHistory?.length ? debt.outstandingHistory : [{ valueCents: debt.outstandingCents, date: debt.updatedAt ?? debt.createdAt }])
    .map((h) => ({ date: h.date.toDate(), valueCents: h.valueCents }))
    .sort((a, b) => a.date.getTime() - b.date.getTime())
  let known: Cents | null = null
  for (const point of timeline) {
    if (point.date.getTime() > date.getTime()) break
    known = point.valueCents
  }
  return known
}

export interface NetWorthPoint {
  month: MonthKey
  netWorthCents: Cents
}

/**
 * Évolution du patrimoine net sur une liste de mois, SANS réécrire le passé : actifs ET dettes sont reconstitués depuis
 * leur historique de valorisation. Un mois n'est affiché que si tous les actifs et toutes les dettes y sont connus ;
 * avant, le suivi n'avait pas commencé : afficher une valeur serait une donnée inventée.
 */
export function netWorthTrend(assets: Asset[], debts: Debt[], months: MonthKey[]): NetWorthPoint[] {
  const points: NetWorthPoint[] = []
  for (const month of months) {
    const { end } = monthRange(month)
    const asOf = new Date(end.getTime() - 1)
    const assetValues = activeAssets(assets).map((a) => assetValueAt(a, asOf))
    const debtValues = debts.filter((d) => !d.archived).map((d) => debtValueAt(d, asOf))
    if (assetValues.every((v) => v === null)) continue
    // Une dette dont on ne connaît pas encore le capital à cette date : le mois n'est pas affichable.
    if (debtValues.some((v) => v === null)) continue
    const assetsTotal = assetValues.reduce<Cents>((total, v) => total + (v ?? 0), 0)
    const debtsTotal = debtValues.reduce<Cents>((total, v) => total + (v ?? 0), 0)
    points.push({ month, netWorthCents: assetsTotal - debtsTotal })
  }
  return points
}
