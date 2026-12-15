import type { Cents } from '@/types'
import type { Income } from '@/types/income'
import { planAt, type EnvelopeMonth, type PlanHistory } from '@shared/envelope'
import { revenueOnly } from './revenue'
import { sumCents } from './monthlyStats'

/** Répartition mensuelle choisie par une personne : ce qu'elle met de côté avant son reste personnel. */
export interface MemberPlan {
  commonCents: Cents
  savingsCents: Cents
  investCents: Cents
}

/**
 * households/{id}/settings/budgetSplit : le plan courant de chaque membre (uid) et son HISTORIQUE par mois
 * (`history[mois]` = plan en vigueur à partir de ce mois) : changer le plan ne réécrit jamais un mois clos.
 */
export interface BudgetSplitSettings extends PlanHistory {
  plans: Record<string, MemberPlan>
  history?: Record<string, Record<string, MemberPlan>>
}

export const EMPTY_PLAN: MemberPlan = { commonCents: 0, savingsCents: 0, investCents: 0 }

export interface MemberSplit extends MemberPlan {
  memberId: string
  /** Revenus du mois reçus par cette personne (information : hors versements, jamais utilisés pour le suivi du budget commun). */
  salaryCents: Cents
  /** Ce que cette personne a RÉELLEMENT versé à l'enveloppe ce mois-ci (`commonCents` = versé réel, pas le plan). */
  plannedCents: Cents
  remainingToPayCents: Cents
  /** Sa part des dépenses communes du mois, proportionnelle à ce qu'elle a réellement versé. */
  spentShareCents: Cents
  /** Ce qu'il reste de sa contribution : versé − sa part des dépenses communes (négatif = part dépassée). */
  leftCents: Cents
}

export interface HouseholdSplit {
  members: MemberSplit[]
  /** Revenus du mois du foyer, hors versements au budget commun (des transferts). */
  incomeCents: Cents
  /** Total RÉELLEMENT versé à l'enveloppe par l'ensemble des personnes (le plan n'entre pas dans ce chiffre). */
  commonCents: Cents
  /** Total prévu au plan pour le mois. */
  plannedCommonCents: Cents
  /** Reste à verser pour atteindre le plan. */
  remainingToPayCents: Cents
  /** Report du mois précédent. */
  carryInCents: Cents
  /** Budget des dépenses communes : le budget global inscrit, sinon le disponible (report + versé réel). */
  budgetCents: Cents
  savingsCents: Cents
  investCents: Cents
  /** Dépensé sur le budget commun : dépenses communes (mensualités de prêts comprises, inscrites à leur date). */
  commonSpentCents: Cents
  /** Budget − dépensé (négatif = dépassement). */
  commonRemainingCents: Cents
}

export function planIsEmpty(plan: MemberPlan | undefined): boolean {
  return !plan || (plan.commonCents <= 0 && plan.savingsCents <= 0 && plan.investCents <= 0)
}

/**
 * Suit l'enveloppe du mois à partir de ce qui a RÉELLEMENT été versé (le plan sert de repère, jamais de chiffre
 * affiché comme réel) : ce que chacun a versé, le budget, ce qui est dépensé et ce qu'il reste, pour le foyer
 * et pour chaque personne. `envelope` vient de `computeEnvelope` ; `incomes` : revenus du mois (versements exclus).
 */
export function householdSplit(
  memberIds: string[],
  settings: BudgetSplitSettings,
  month: string,
  incomes: Income[],
  envelope: EnvelopeMonth,
  budgetOverrideCents: Cents | null = null,
): HouseholdSplit {
  const plans = planAt(settings, month) as Record<string, MemberPlan>
  const revenues = revenueOnly(incomes)
  const paidCents = envelope.paidCents
  const budgetCents = budgetOverrideCents && budgetOverrideCents > 0 ? budgetOverrideCents : envelope.availableCents
  const commonSpentCents = envelope.spentCents
  const members = memberIds.map((id): MemberSplit => {
    const plan = { ...EMPTY_PLAN, ...plans[id] }
    const paid = envelope.paidByMember[id] ?? 0
    const spentShareCents = paidCents > 0 ? Math.round((commonSpentCents * paid) / paidCents) : 0
    return {
      memberId: id,
      salaryCents: sumCents(revenues.filter((i) => i.memberId === id)),
      commonCents: paid,
      plannedCents: envelope.plannedByMember[id] ?? 0,
      remainingToPayCents: envelope.remainingToPayByMember[id] ?? 0,
      savingsCents: plan.savingsCents,
      investCents: plan.investCents,
      spentShareCents,
      leftCents: paid - spentShareCents,
    }
  })
  return {
    members,
    incomeCents: sumCents(revenues),
    commonCents: paidCents,
    plannedCommonCents: envelope.plannedCents,
    remainingToPayCents: envelope.remainingToPayCents,
    carryInCents: envelope.carryInCents,
    budgetCents,
    savingsCents: members.reduce((t, m) => t + m.savingsCents, 0),
    investCents: members.reduce((t, m) => t + m.investCents, 0),
    commonSpentCents,
    commonRemainingCents: budgetCents - commonSpentCents,
  }
}
