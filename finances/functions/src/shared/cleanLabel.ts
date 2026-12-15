/**
 * Libellé bancaire « nettoyé » avant tout stockage : on garde de quoi reconnaître l'opération
 * (commerçant, nature du paiement), on retire ce qui identifie un moyen de paiement ou un contrat
 * (numéros de carte, IBAN, références, mandats, identifiants créanciers, e-mails, téléphones).
 * Partagé entre l'application (import) et les Cloud Functions (migration des notes déjà stockées).
 */

const MAX_LENGTH = 120

// Les motifs sont appliqués dans cet ordre : les plus spécifiques d'abord.
const PATTERNS: RegExp[] = [
  /[\w.+-]+@[\w-]+\.[\w.-]+/g, // adresse e-mail
  /\b[A-Z]{2}\d{2}(?:[ -]?[A-Z0-9]{4}){2,7}(?:[ -]?[A-Z0-9]{1,3})?\b/g, // IBAN (FR76 3000 …)
  /\b[A-Z]{2}\d{2}ZZZ[A-Z0-9]+\b/g, // identifiant créancier SEPA (ICS)
  /(?:\b\d[ -]?){12,19}\b/g, // numéro de carte ou de compte (12 à 19 chiffres)
  /\b\d{4}[ ]?[*xX•]{4,}[ *xX•\d]*\d{2,4}\b/g, // carte masquée 4974 **** **** 1234
  /(?<![\w])[*xX•]{1,}\d{3,4}\b/g, // *1234, XXXX1234
  /\b[xX]\d{3,4}\b/g, // X1234
  /\b(?:REFERENCE|REF|RUM|MANDAT|MDT|ICS|NNE|IDENT|ID|NUM|NO|N°)(?![A-Za-z])\s*[:.#-]?\s*(?=[A-Z0-9/-]*\d)[A-Z0-9][A-Z0-9/-]{3,}\b/gi, // « REF 884210 », « MANDAT ABC123 »
  /\b(?:\+?33|0)\s?[1-9](?:[ .-]?\d{2}){4}\b/g, // téléphone
  /\b\d{1,2}[/.]\d{1,2}(?:[/.]\d{2,4})?\b/g, // date glissée dans le libellé (03/10, 03/10/26)
  /\b\d{1,2}[hH]\d{2}\b/g, // heure (12H34)
  /\b\d{5,}\b/g, // toute longue suite de chiffres restante
  /\b(?=[A-Z0-9-]*\d)(?=[A-Z0-9-]*[A-Z])[A-Z0-9-]{7,}\b/g, // code mêlant lettres et chiffres (P1234567AB)
]

function titleCase(text: string): string {
  return text.toLowerCase().replace(/(^|[\s'’(-])(\S)/g, (_, sep: string, c: string) => sep + c.toUpperCase())
}

export function cleanBankLabel(label: string): string {
  let text = ` ${label} `
  for (const pattern of PATTERNS) text = text.replace(pattern, ' ')
  text = text
    .replace(/\b(?:REFERENCE|REF|RUM|MANDAT|MDT|ICS|NNE|IDENT)\b/gi, ' ') // mot-clé resté sans sa valeur
    .replace(/[*•#]+/g, ' ')
    .replace(/\s[:;,.\-/]+(?=\s)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  // Libellé tout en majuscules (cas courant des banques) : on le rend lisible.
  if (text && text === text.toUpperCase()) text = titleCase(text)
  return (text || 'Opération bancaire').slice(0, MAX_LENGTH)
}
