import Anthropic from '@anthropic-ai/sdk'
import type { HouseholdFacts } from './context.js'

export interface AnsweredItem {
  label: string
  value: string
  /** Clé d'un fait du contexte (`HouseholdFacts.items[].key`) — jamais une valeur inventée. */
  source: string
}

export interface StructuredAnswer {
  data: AnsweredItem[]
  calculations: AnsweredItem[]
  estimates: AnsweredItem[]
  suggestions: string[]
}

export interface AIProvider {
  complete(question: string, facts: HouseholdFacts): Promise<StructuredAnswer>
}

export class InvalidAIResponseError extends Error {}

const SYSTEM_PROMPT = `Tu es un conseiller financier familial. Tu ne calcules jamais toi-même : tu ne fais que
citer et expliquer des faits déjà calculés, fournis dans le contexte, chacun identifié par une clé "key".

Réponds UNIQUEMENT avec un objet JSON de cette forme, sans texte autour :
{
  "data": [{ "label": string, "value": string, "source": "<key du contexte>" }],
  "calculations": [{ "label": string, "value": string, "source": "<key du contexte>" }],
  "estimates": [{ "label": string, "value": string, "source": "<key du contexte>" }],
  "suggestions": ["<conseil texte libre, sans chiffre inventé>"]
}

Règles impératives :
- Chaque "source" DOIT être une clé qui existe dans le contexte fourni. N'invente jamais de clé.
- N'écris aucun chiffre qui ne provienne pas directement d'un fait du contexte.
- "estimates" sert aux projections (ex. date d'atteinte d'un objectif) : explique le raisonnement dans "value", mais base-le sur les faits fournis.
- "suggestions" peut contenir des conseils qualitatifs, jamais de nouveaux chiffres.
- Si le contexte ne permet pas de répondre, dis-le dans "suggestions" et laisse les autres tableaux vides.`

/** Nombres écrits dans un texte (« 1 234,50 € », « 15 % », « 3 opérations »), normalisés : 1234.5, 15, 3. */
export function extractNumbers(text: string): number[] {
  const tokens = text.match(/\d+(?:[\s\u00a0\u202f]\d{3})*(?:[.,]\d+)?/g) ?? []
  return tokens.map((t) => Number(t.replace(/[\s\u00a0\u202f]/g, '').replace(',', '.'))).filter((n) => Number.isFinite(n))
}

const sameNumber = (a: number, b: number) => Math.abs(a - b) < 0.005
const knownIn = (numbers: number[], text: string) => {
  const known = extractNumbers(text)
  return numbers.every((n) => known.some((k) => sameNumber(k, n)))
}

export function validateStructuredAnswer(answer: unknown, facts: HouseholdFacts): StructuredAnswer {
  const validKeys = new Set(facts.items.map((f) => f.key))
  if (typeof answer !== 'object' || answer === null) throw new InvalidAIResponseError('Réponse IA non structurée')
  const a = answer as Record<string, unknown>

  function checkItems(field: string): AnsweredItem[] {
    const list = a[field]
    if (!Array.isArray(list)) throw new InvalidAIResponseError(`Champ "${field}" manquant ou invalide`)
    return list.map((raw) => {
      if (typeof raw !== 'object' || raw === null) throw new InvalidAIResponseError(`Élément invalide dans "${field}"`)
      const item = raw as Record<string, unknown>
      const { label, value, source } = item
      if (typeof label !== 'string' || typeof value !== 'string' || typeof source !== 'string') {
        throw new InvalidAIResponseError(`Élément mal formé dans "${field}"`)
      }
      if (!validKeys.has(source)) {
        throw new InvalidAIResponseError(`Source inconnue "${source}" dans "${field}" : donnée non vérifiable, rejetée.`)
      }
      // Chaque montant affiché est vérifié contre sa source : une donnée reprend exactement les chiffres du fait cité ;
      // un calcul ou une estimation ne peut s'appuyer que sur des chiffres présents dans le contexte.
      const numbers = extractNumbers(value)
      const cited = facts.items.find((f) => f.key === source)!
      const allFacts = facts.items.map((f) => f.value).join(' ')
      if (!knownIn(numbers, field === 'data' ? cited.value : allFacts)) {
        throw new InvalidAIResponseError(`Montant non vérifiable dans "${field}" (source "${source}") : rejeté.`)
      }
      return { label, value, source }
    })
  }

  const suggestions = a.suggestions
  if (!Array.isArray(suggestions) || suggestions.some((s) => typeof s !== 'string')) {
    throw new InvalidAIResponseError('Champ "suggestions" manquant ou invalide')
  }

  // Un conseil qualitatif ne contient aucun chiffre qui ne vienne du contexte.
  const allFactsText = facts.items.map((f) => f.value).join(' ')
  for (const suggestion of suggestions as string[]) {
    if (!knownIn(extractNumbers(suggestion), allFactsText)) throw new InvalidAIResponseError('Chiffre inventé dans un conseil : réponse rejetée.')
  }

  return {
    data: checkItems('data'),
    calculations: checkItems('calculations'),
    estimates: checkItems('estimates'),
    suggestions: suggestions as string[],
  }
}

export class ClaudeProvider implements AIProvider {
  private client: Anthropic

  constructor(apiKey: string) {
    this.client = new Anthropic({ apiKey })
  }

  async complete(question: string, facts: HouseholdFacts): Promise<StructuredAnswer> {
    const contextText = facts.items.map((f) => `- [${f.key}] ${f.label} : ${f.value}`).join('\n')
    const message = await this.client.messages.create({
      model: 'claude-sonnet-5',
      max_tokens: 1024,
      system: SYSTEM_PROMPT,
      messages: [
        {
          role: 'user',
          content: `Contexte financier du foyer (mois ${facts.month}) :\n${contextText}\n\nQuestion : ${question}`,
        },
      ],
    })

    const textBlock = message.content.find((b): b is Anthropic.TextBlock => b.type === 'text')
    if (!textBlock) throw new InvalidAIResponseError('Réponse IA vide')

    let parsed: unknown
    try {
      parsed = JSON.parse(textBlock.text)
    } catch {
      throw new InvalidAIResponseError('Réponse IA non-JSON')
    }
    return validateStructuredAnswer(parsed, facts)
  }
}
