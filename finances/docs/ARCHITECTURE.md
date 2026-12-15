# Monelya — Architecture

Application de gestion financière familiale : PWA React + TypeScript + Firebase.
Principe UX absolu : **comprendre sa situation financière en moins de 30 secondes.**

---

## 1. Architecture globale

```
┌──────────────────────── Client (PWA, mobile first) ────────────────────────┐
│  pages/        écrans (routes)                                             │
│  components/   design system (ui/) + navigation (layout/) + charts/        │
│  hooks/        accès aux contextes (auth, foyer, thème, réseau)            │
│  services/     SEULE couche qui parle à Firebase                           │
│  domain calc   utils/ : calculs purs et testés (montants, %, projections)  │
│  ai/  ocr/     adaptateurs interchangeables (phases 4-5)                   │
└──────────────┬─────────────────────────────────────────────┬───────────────┘
               │ SDK Firebase (cache IndexedDB, hors-ligne)  │ HTTPS (callable)
      ┌────────▼────────┐  ┌───────────────┐        ┌────────▼──────────────┐
      │ Firestore       │  │ Storage       │        │ Cloud Functions        │
      │ données foyer   │  │ tickets, PDF  │        │ IA, OCR, bilans,       │
      │ + Security Rules│  │ + Rules       │        │ suppression de foyer   │
      └─────────────────┘  └───────────────┘        └───────────────────────┘
```

Règles de conception :

- **Les pages n'appellent jamais Firestore directement** : elles passent par `services/`. Changer de backend
  (ou ajouter une synchro bancaire plus tard) ne touche pas l'interface.
- **Tous les montants sont des entiers en centimes** (`amountCents`) : aucune erreur d'arrondi.
- **Les calculs financiers sont des fonctions pures** (`utils/`) testées unitairement ; l'IA les réutilise
  au lieu de calculer elle-même.
- **Les écritures du foyer sont journalisées côté serveur** (`auditLog`, Cloud Function `auditHousehold`) : aucun client ne peut y écrire. Le personnel n'y figure pas.
- **Hors-ligne** : cache Firestore persistant (IndexedDB, multi-onglets) + service worker (coquille de l'app).

## 2. Stack technique

| Besoin | Choix | Pourquoi |
| --- | --- | --- |
| UI | React 19 + TypeScript strict | Écosystème, typage fort (`strict`, `noUncheckedIndexedAccess`) |
| Build | Vite | Rapide, PWA via `vite-plugin-pwa` (Workbox) |
| Routage | React Router | Routes protégées, `basename` configurable |
| Style | CSS Modules + tokens CSS | Zéro runtime, thèmes sombre/clair par variables |
| Icônes | lucide-react | Modernes, tree-shakées |
| Police | Inter Variable (auto-hébergée) | Lisible, chiffres tabulaires, fonctionne hors-ligne |
| Backend | Firebase Auth, Firestore, Storage, Functions | Temps réel multi-appareils, règles de sécurité déclaratives |
| Graphiques (phase 2) | Recharts | Déclaratif, responsive, léger |
| OCR (phase 4) | Tesseract.js (local) + extraction IA (Function) | Voir §7 |
| IA (phase 5) | Adaptateur fournisseur (Claude par défaut) via Cloud Function | Voir §6 |
| Tests | Vitest, Testing Library, `@firebase/rules-unit-testing` + émulateurs | Règles de sécurité testées |
| Hébergement | Firebase Hosting (recommandé) ou GitHub Pages | Rewrites SPA + en-têtes de sécurité |

## 3. Architecture Firebase

- **Authentication** : e-mail / mot de passe (création, connexion, déconnexion, mot de passe oublié,
  session persistante IndexedDB). Fournisseurs Google/Apple ajoutables sans changer le modèle.
- **Firestore** : toutes les données d'un foyer sous `households/{householdId}/…`.
- **Storage** : `households/{householdId}/{receipts|documents}/{fichier}` — images et PDF < 15 Mo.
- **Cloud Functions** (à partir de la phase 4) : appels OCR/IA (clés API jamais dans le client),
  bilan mensuel planifié, suppression récursive d'un foyer, export PDF.
- **Émulateurs** : tout le développement et les tests de règles tournent en local (`demo-finances`).

## 4. Structure Firestore détaillée

```
users/{uid}
  displayName, email, activeHouseholdId, createdAt, updatedAt

invites/{code}                          ← code aléatoire, usage unique, 7 jours max
  householdId, householdName, createdBy, createdAt, expiresAt, usedBy, usedAt

households/{householdId}
  name, currency ("EUR"), ownerId,
  memberIds: [uid…]                     ← appartenance (requêtes array-contains)
  roles: { uid: "owner"|"member"|"viewer" }
  createdAt, createdBy, updatedAt, updatedBy
  │
  ├── members/{uid}        uid, displayName, email, role, joinedAt, inviteCode?
  ├── auditLog/{id}        entityType, entityId, action, before, after, changedFields, by, at
  │
  │   ── Données financières (champs communs : householdId, createdBy, createdAt, updatedBy, updatedAt)
  ├── categories/{id}      name, parentId|null, kind (expense|income), icon, color, order, archived
  ├── budgets/{YYYY-MM}    lines: { categoryId: amountCents }
  ├── expenses/{id}        amountCents, date, categoryId, subcategoryId, merchant, paymentMethod,
  │                        memberId, scope (personal|shared), kind (one_off|recurring|exceptional),
  │                        recurrenceId?, note, attachmentIds[], source (manual|ocr|import|bank)
  ├── incomes/{id}         amountCents, date, type (salary|bonus|allowance|rental|…), memberId,
  │                        scope, frequency (monthly|yearly|one_off), recurrenceId?, note
  ├── debts/{id}           type (mortgage|works|consumer|car|personal|other), lender, contractNumber?,
  │                        principalCents, outstandingCents, annualRate, termMonths, startDate,
  │                        monthlyPaymentCents, insuranceCents, feesCents
  ├── savingsGoals/{id}    name, targetCents, currentCents, targetDate?, plannedMonthlyCents
  ├── goals/{id}           type, label, targetCents, linkedEntity?, targetDate?
  ├── subscriptions/{id}   name, amountCents, period (monthly|yearly), nextDate, usage?, categoryId
  ├── assets/{id}          type (account|savings|investment|real_estate|vehicle|other), valueCents,
  │                        valuedAt, history[]
  ├── documents/{id}       storagePath, mimeType, kind (receipt|invoice|statement|contract…),
  │                        status (uploaded|extracted|validated|rejected), extraction {…}, linkedIds[]
  ├── receipts/{id}        documentId, merchant, date, totalCents, vatCents?, lines[{label,qty,unitCents}]
  ├── alerts/{id}          rule, threshold, enabled, lastTriggeredAt
  ├── reports/{YYYY-MM}    bilan mensuel figé (chiffres + texte IA + sources)
  └── settings/{id}        préférences du foyer (alertes, budget par défaut…)
```

Choix clés :

- **Sous-collections par foyer** : l'isolation est structurelle et les règles restent simples.
- `householdId` est dupliqué dans chaque document (exports, `collectionGroup` futurs, contrôles).
- `source` sur les transactions prépare l'import bancaire futur sans changer le schéma.
- Les agrégats mensuels (phase 2) seront calculés côté client depuis le cache ; un document
  `reports/{YYYY-MM}` fige chaque bilan pour l'historique et l'IA.
- Index composites déclarés dans `firestore.indexes.json` (dépenses par catégorie / membre / portée + date).

## 5. Utilisateurs, foyers et sécurité

```
USER ──(memberIds / roles)──▶ HOUSEHOLD ──▶ DONNÉES FINANCIÈRES
```

- Un utilisateur crée un foyer → il en est `owner`.
- Il génère une **invitation** (code de 10 caractères, ~49 bits d'entropie, usage unique, 7 jours).
- Son/sa conjoint(e) crée son compte, saisit le code (ou ouvre le lien) → rejoint comme `member`.
- Rôles prévus : `owner`, `member`, `viewer` (lecture seule : enfant, conseiller).
- Chaque donnée garde `createdBy` (« Ajouté par ») et peut porter `memberId` + `scope` (personnel / commun).

**Security Rules** (`firestore.rules`, `storage.rules`) — refus par défaut :

| Ressource | Lecture | Écriture |
| --- | --- | --- |
| `users/{uid}` | soi uniquement | soi uniquement ; `activeHouseholdId` doit pointer vers un foyer dont on est membre |
| `invites/{code}` | lecture unitaire si connecté, **jamais de liste** | création par un membre (≤ 7 j) ; consommation atomique à l'adhésion |
| `households/{hid}` | membres | membre : nom/devise ; owner : membres et rôles ; adhésion uniquement via invitation valide ; départ volontaire |
| `members/{uid}` | membres | création contrôlée (fondateur ou invitation), nom modifiable par soi |
| données financières | membres | `owner`/`member` ; métadonnées (`createdBy`, dates serveur, `householdId`) vérifiées et immuables ; montants entiers |
| `auditLog` | membres (lecture) | écrit par le serveur seul ; aucune écriture client |
| Storage | membres | images/PDF < 15 Mo dans `receipts/` ou `documents/` |

Ces règles sont couvertes par 26 tests exécutés contre les émulateurs (`npm run test:rules`).

## 6. Architecture IA (phase 5)

```
Question ──▶ ai/context.ts ──▶ faits calculés (fonctions pures, sources citées)
                                  │
                                  ▼
                   Cloud Function `askFinance` ──▶ AIProvider (interface)
                                  │                 ├─ ClaudeProvider (défaut)
                                  │                 └─ autre fournisseur…
                                  ▼
                   Réponse structurée : DONNÉES / CALCULS / ESTIMATION / SUGGESTION
```

- **L'IA ne calcule pas, elle explique** : les chiffres (totaux, taux d'épargne, capital restant, projections)
  sont produits par du code déterministe et testé, puis transmis au modèle comme faits sourcés.
- Réponse au format JSON imposé (`data[]`, `calculations[]`, `estimates[]`, `suggestions[]`), chaque chiffre
  référençant sa source ; un validateur rejette toute valeur absente du contexte → **aucune donnée inventée**.
- Interface `AIProvider { complete(request): Promise<StructuredAnswer> }` : changer de fournisseur = un adaptateur.
- La clé API reste dans la Cloud Function (Secret Manager) ; le client n'envoie que les agrégats nécessaires.
- Bilan mensuel : Function planifiée le 1er du mois → `reports/{YYYY-MM}`.

## 6 bis. Alertes et notifications push (phase 7)

```
functions/src/shared/alerts.ts   règles pures (budget, dépenses > revenus, prélèvement, taux d'épargne)
        │                         partagées par les deux côtés (alias @shared côté app)
        ├─▶ app : carte « Alertes » de l'accueil, recalculée en direct
        └─▶ Cloud Function dailyAlerts (9 h, Europe/Paris) ─▶ Web Push (VAPID) ─▶ public/push-sw.js
```

- Réglages communs au foyer : `settings/alerts` ; alertes déjà notifiées : `alerts/notified` (une alerte n'est envoyée qu'une fois).
- Appareils abonnés : `users/{uid}/pushSubscriptions/{empreinte}` (lecture/écriture par leur seul propriétaire).
- Web Push standard, sans Firebase Messaging : clé publique VAPID dans `shared/push.ts`, clé privée dans Secret Manager (`VAPID_PRIVATE_KEY`).
- Sur iPhone, les notifications exigent l'app installée sur l'écran d'accueil (iOS 16.4+).

## 6 ter. Dépenses automatiques (abonnements et charges fixes)

Un abonnement ou une charge fixe (`subscriptions`) crée **une vraie dépense par mois** (`expenses`), à l'ouverture
de l'app (`useRecurringExpenses`, monté dans la coque). Liste, budgets, graphiques, alertes et exports fonctionnent
donc sans cas particulier.

- Identifiant fixe `{abonnement}_{AAAA-MM}` : une occurrence n'existe qu'une fois, même si deux appareils s'ouvrent ensemble.
- `startMonth` : premier mois généré ; les mois manqués (app non ouverte) sont rattrapés jusqu'au mois en cours.
- Mensuel : chaque mois. Annuel : mois anniversaire seulement, montant entier. Jour = jour du prélèvement, borné à la fin du mois.
- Supprimer une dépense automatique mémorise le mois (`skippedMonths`) : elle ne revient pas.
- Modifier l'abonnement met à jour le mois en cours ; les mois passés restent tels quels.
- Formulaire de dépense : « Même montant chaque mois » crée la charge fixe, qui prend le relais dès le mois suivant.
- Les mensualités de prêts restent, elles, un total calculé (non matérialisé en dépenses).
- **Revenus fixes** : retirés (voir « 6 quindecies »).

## 6 quater. Import de relevé bancaire (CSV)

Page `/importer-releve`. Tout se passe dans le navigateur : le fichier n'est jamais envoyé, seules les opérations validées sont écrites.

```
fichier ─▶ decodeStatement (UTF-8, sinon Windows-1252) ─▶ parseBankCsv (séparateur, en-tête, colonnes détectés)
        ─▶ buildImportPreview ─▶ écran de relecture (cases, catégories) ─▶ importStatement ─▶ expenses / incomes
```

- Catégorie suggérée : d'abord l'historique du foyer (commerçant → catégorie la plus fréquente sur 12 mois), puis des règles de commerçants courants ; sinon « À vérifier » (jamais inventée, « Autres » par défaut).
- Décochés d'office : virements entre ses comptes, opérations déjà importées, doublons probables d'une saisie manuelle (même montant, ±1 jour).
- Idempotent : l'identifiant d'une opération (`imp_` + empreinte de date, montant, libellé, rang) est déduit de son contenu ; réimporter un relevé, ou un relevé qui en chevauche un autre, ne crée rien en double.
- Écriture par lots de 400 (`createItemsOnce` / `createPrivateItemsOnce`) ; le journal est tenu par le serveur.

## 7. Architecture OCR (phase 4)

```
Photo / PDF ─▶ compression client ─▶ Storage (households/{hid}/receipts)
            ─▶ documents/{id} status=uploaded
            ─▶ extraction : Tesseract.js (local, gratuit) ou Function IA-vision (tickets complexes)
            ─▶ documents/{id}.extraction = { merchant, date, totalCents, lines[], vat, confidence }
            ─▶ ÉCRAN DE VALIDATION (champs pré-remplis, modifiables, catégorie suggérée)
            ─▶ l'utilisateur valide ─▶ expense + receipt créés, status=validated
```

**Aucune donnée OCR n'est enregistrée comme dépense sans validation humaine** : l'extraction reste un
brouillon (`status = extracted`) jusqu'au clic « Valider ».

## 8. Arborescence

```
finances/
├── docs/ARCHITECTURE.md
├── public/                     icônes PWA (générées depuis favicon.svg)
├── src/
│   ├── components/
│   │   ├── ui/                 design system : Button, Card, TextField, StatCard, ProgressBar, Sheet…
│   │   ├── layout/             AppShell, BottomNav, SideNav, TopBar, QuickAddSheet, StatusBanners
│   │   └── charts/             (phase 2)
│   ├── contexts/               AuthContext, HouseholdContext, ThemeContext
│   ├── firebase/               config, client (init + émulateurs), chemins typés
│   ├── hooks/                  useAuth, useHousehold, useTheme, useOnlineStatus
│   ├── pages/                  auth/, onboarding/, Home, Household, Settings, More…
│   ├── routes/                 garde-fous (PublicOnly, RequireAuth, RequireHousehold)
│   ├── services/               authService, userService, householdService, repository (audit)
│   ├── types/                  modèles TypeScript
│   ├── utils/                  money, dates, diff, inviteCode, firebaseErrors
│   ├── ai/  ocr/               (phases 4-5)
│   └── styles/                 tokens.css, global.css
├── tests/rules/                tests des Security Rules (émulateurs)
├── firestore.rules  storage.rules  firestore.indexes.json  firebase.json
└── vite.config.ts  pwa-assets.config.ts  tsconfig*.json  eslint.config.js
```

## 9. Design system « Cockpit »

- **Thème sombre futuriste par défaut** (fond nuit `#070a12`, halos indigo/menthe), thème clair complet,
  choix « Système ». Tous les composants consomment des **tokens CSS** (`styles/tokens.css`).
- **Couleurs sémantiques fixes** : revenus = menthe, dépenses = corail, épargne = indigo, dette = ambre.
  L'accent dégradé indigo → menthe est réservé aux actions principales.
- **Typographie** : Inter Variable, chiffres tabulaires (`.num`) pour aligner les montants.
- **Surfaces** : cartes en verre dépoli, rayon 20 px, bordure fine, ombre douce ; espacement sur une grille de 4 px.
- **Mouvement** : micro-animations courtes (140–240 ms, `ease-out`), barres de progression animées,
  respect de `prefers-reduced-motion`.
- **Mobile first** : barre de navigation basse (Accueil, Dépenses, [+], Épargne, Dette, Analyse), cibles
  tactiles ≥ 44 px, zones sûres iOS, champs à 16 px (pas de zoom iOS), feuilles modales glissant du bas.
  Desktop ≥ 1024 px : rail latéral avec navigation principale + secondaire.
- **Accessibilité** : rôles ARIA (progressbar, radiogroup, dialog), focus visible, contrastes AA.

## 10. Plan de développement

| Phase | Contenu | État |
| --- | --- | --- |
| **1 — Socle** | Projet, React/TS strict, PWA, Firebase (Auth, Firestore, Storage), Security Rules testées, utilisateurs, foyers, invitations, navigation, design system, journal d'audit (architecture) | ✅ |
| 2 — Finances de base | Catégories (par défaut + personnalisables), dépenses, revenus, budget prévu/réel/écart, dashboard réel, vue mensuelle, graphiques, recherche | ✅ |
| 3 — Épargne & dettes | Objectifs d'épargne, prêts (amortissement, % remboursé, date de fin), page « Ma dette », charges fixes, abonnements, échéances | ✅ |
| 4 — Documents | Scanner de tickets, OCR, import PDF, stockage, écran de validation | ✅ |
| 5 — IA | Bilan mensuel, questions/réponses, mode conseiller, projections 3/6/12 mois | ✅ (clé IA à configurer) |
| 6 — Patrimoine | Actifs, passifs, patrimoine net et évolution | ✅ |
| 7 — Finitions | Alertes/notifications, exports CSV/PDF, offline étendu, accessibilité, tests E2E | 🟡 alertes + push, rythme des dépenses, export CSV/texte |

## Risques techniques identifiés

| Risque | Mitigation |
| --- | --- |
| Coût/latence des règles (`get()` du foyer à chaque accès) | 1 lecture mise en cache par requête ; rôles et membres dans le même document |
| OCR peu fiable sur tickets froissés | Validation humaine obligatoire, extraction IA en secours, correction manuelle |
| IA qui « invente » | Calculs déterministes, sortie JSON validée contre le contexte, sources citées |
| Hors-ligne et conflits entre deux appareils | Écritures Firestore en file d'attente, dernier écrit gagne par champ, journal d'audit |
| Safari iOS (PWA) : stockage purgé après inactivité, pas de push avant installation | Données toujours côté Firebase ; notifications prévues via Web Push sur PWA installée (iOS ≥ 16.4) |
| Taille du SDK Firebase (~190 ko gzip) | Chunk séparé mis en cache par le service worker |
| Suppression d'un foyer (sous-collections) | Interdite côté client ; Cloud Function dédiée |
| Clés IA/OCR exposées | Appels uniquement via Cloud Functions + Secret Manager |

## 6 quinquies. Espaces de dépenses, confidentialité et reprise mensuelle

- **Trois espaces** : « Communes » (`scope: shared`) et un espace par membre (`scope: personal`, `memberId`). Les totaux, alertes, graphiques de l'accueil, rapports et contexte IA ne comptent que les dépenses communes (`utils/spaces.ts`, filtres équivalents dans `functions/`).
- **Dépenses privées** : voir « 6 septdecies » (elles sont désormais l'espace personnel de chacun).
- **Reprise mensuelle** (`hooks/useMonthlyCopies.ts`, `utils/recurringCopies.ts`) : les dépenses de type « Récurrente » du mois précédent sont recopiées (id `{origine}_{AAAA-MM}`, idempotent entre appareils), à partir de leur jour ; une reprise supprimée à la main est mémorisée (`settings/recurringCopies`) et ne revient pas. Les règles issues d'un abonnement gardent leur propre mécanisme.

## 6 sexies. Budget global des dépenses communes

- **Un seul budget** : `settings/budgetGlobal.totalCents` (facultatif) ; à défaut, le total des sommes versées au budget commun (`settings/budgetSplit`). Règle partagée app/functions : `functions/src/shared/budget.ts`. Les anciens budgets par catégorie (`budgets/{mois}`) ne sont plus lus ni demandés.
- **Suivi** (`utils/budgetSplit.ts`, `hooks/useCommonBudget.ts`) : dépensé = dépenses communes + mensualités de prêts ; reste du foyer = budget − dépensé ; reste de chaque personne = ce qu'elle a versé − sa part des dépenses (proportionnelle à son versement). Le salaire n'intervient pas.
- « Épargne » (accueil) = total des objectifs d'épargne ; le solde « revenus − dépenses » n'est jamais présenté comme de l'épargne.

## 6 septies. Accueil personnalisable, prêts en dépenses, répartition par catégorie

- **Préférences d'accueil** (`settings/prefs-{uid}`, sans journal) : « Dépenses » et « Épargne » s'affichent en Communes (défaut) ou Perso, par titulaire de compte, d'un appareil à l'autre (`hooks/useHomePrefs.ts`). Le graphique et la carte Dépenses suivent la même préférence.
- **Mensualités de prêt** (`utils/debtExpenses.ts`, `hooks/useDebtExpenses.ts`) : une dépense commune `{prêt}_{AAAA-MM}` (catégorie « Crédits », créée au besoin) est inscrite au jour de la date de début du prêt, chaque mois, à partir de la saisie du prêt jusqu'à la fin de sa durée. Plus aucun ajout « fantôme » des mensualités aux totaux.
- **Répartition par catégorie** (`utils/categoryBreakdown.ts`) : regroupe sous-catégories dans leur parent, additionne, trie, calcule les parts et regroupe le reste en « Autres » ; alimente le diagramme de la page Analyse.

## 6 octies. Mois budgétaire (du 6 au 5)

- Les **dépenses** sont comptées par mois budgétaire : du 6 d'un mois au 5 du suivant ; une dépense du 1er au 5 compte pour le mois précédent (`functions/src/shared/budgetMonth.ts`, partagé app/functions ; constante `BUDGET_MONTH_START_DAY`).
- S'appliquent : listes et totaux, graphiques (accueil, analyse, rythme des dépenses), budget commun, alertes (app et fonction quotidienne), bilan mensuel (envoyé le 6), export. Les **revenus** restent par mois civil.
- **Exception : les dépenses récurrentes** (type « Récurrente », abonnements, mensualités de prêt, reprises automatiques) comptent toujours dans le **mois civil de leur date de prélèvement** : le prélèvement du 5 octobre est une dépense d'octobre (`expenseMonthKey`, `isRecurringExpense`). Les lectures couvrent donc du 1er du mois au 6 suivant puis filtrent.
- Inchangés : les dates des dépenses, la création des récurrentes / mensualités de prêt / reprises (par mois civil, à leur date), la détection de doublons à l'import.

## 6 nonies. Import de relevé Excel

- `utils/statementFile.ts` : le format est détecté d'après le contenu (ZIP = .xlsx, binaire OLE = .xls refusé avec explication, sinon CSV). Les classeurs sont lus par `read-excel-file`, chargé à la demande ; la première feuille ressemblant à un relevé est utilisée.
- `utils/bankStatement.ts` : `parseBankTable` (commun CSV / Excel) détecte en-tête et colonnes (date, libellé, montant ou débit/crédit) ; les dates stockées en numéros de série Excel sont reconnues.
- Page d'import : chaque ligne est modifiable (libellé, date, montant, type dépense/revenu, catégorie) avant validation ; espace de destination au choix ; un relevé réimporté ne crée pas de doublon.

## 6 decies. Mémoire des catégories à l'import

- Chaque catégorie choisie ou confirmée lors d'un import est retenue (`settings/categoryRules`, commerçant → catégorie, sans journal, 2 000 entrées max) et proposée d'office aux relevés suivants ; le dernier choix remplace le précédent. Priorité : mémoire > historique des dépenses > règles de commerçants courants.
- Une ligne importée sans catégorie reconnue ni choisie est rangée en « Autres » avec `categoryPending` : elle n'apprend rien (jusqu'à ce qu'on la modifie).

## 6 undecies. Dépenses récurrentes retirées

Le suivi se fait par import mensuel de relevé : le menu « Dépenses récurrentes », l'option « Même montant chaque mois », le type « Récurrente » (pour les nouvelles dépenses) et les créations automatiques (abonnements, reprises du mois précédent, mensualités de prêt) sont retirés pour ne pas doubler ce que le relevé contient. Les dépenses déjà créées restent ; le code pur (`utils/recurringExpenses`, `recurringCopies`, `debtExpenses`) est conservé, non branché.

## 6 duodecies. Frais d'entreprise

- Dans un **espace personnel**, chaque dépense peut être marquée `business: 'subscription' | 'other'` (abonnement pro / autres frais pro) : à l'import (case par ligne, type deviné par mots-clés) ou dans le formulaire. Jamais dans l'espace commun.
- Catégories « Abonnements pro » et « Frais pro » créées au besoin (identifiants fixes `pro-abonnements`, `pro-autres`), proposées d'office aux lignes cochées sans autre catégorie.
- Mémoire (`settings/categoryRules.business`) : un commerçant coché l'est d'office aux relevés suivants ; décocher l'oublie.
- Les frais d'entreprise sont suivis à part (carte « Frais d'entreprise » sur la page Dépenses) et exclus des totaux, graphiques et du rythme des dépenses personnelles.

## 6 terdecies. Filtre par mois et doublons

- `MonthNav` : le libellé du mois est un sélecteur natif (36 mois en arrière jusqu'au mois prochain) en plus des flèches.
- `utils/duplicates.ts` : doublons probables = même jour, même montant, même commerçant (normalisé) ; la plus ancienne saisie est gardée. La page Dépenses signale le nombre, propose de n'afficher que les doublons, de supprimer l'un d'eux, ou tous d'un coup (confirmation en deux temps).

## 6 quaterdecies. Versements au budget commun lus dans le relevé

- Un virement reçu peut être le versement d'un membre au compte commun : `PreviewRow.contributorId`. Détection (`guessContributor`, `utils/categorize.ts`), dans l'ordre : ce que le foyer a déjà indiqué pour cet expéditeur (`settings/categoryRules.contributions`, clé `merchantKey`) ; le prénom du membre lu dans le libellé ; le montant égal au versement prévu d'une seule personne (jamais deviné si deux personnes versent la même somme).
- Sur l'écran d'aperçu, chaque revenu propose « Revenu ordinaire / Versement de <prénom> » ; le choix est retenu pour les relevés suivants.
- À l'import (`importStatement`), le revenu est créé avec `type: 'contribution'`, `memberId` = la personne, `label: "Versement de <prénom>"`, `frequency: 'one_off'` et `date` = la date du relevé. L'identifiant déterministe évite tout doublon en cas de réimport.

## 6 quindecies. Retrait des revenus fixes automatiques

- La carte « Revenus fixes », l'option « Même montant chaque mois » du formulaire de revenu et la création automatique à l'ouverture de l'app (`useAutoIncomes`) sont supprimées : le salaire arrive par le relevé importé, un revenu fixe le compterait deux fois.
- Les revenus déjà créés sont conservés (la mention « Automatique » reste sur ceux qui l'étaient) ; la collection `recurringIncomes` n'est plus lue ni écrite. `utils/recurringIncomes.ts` reste, non câblé.

## 6 sexdecies. Filtre par catégorie (Dépenses)

- Dans la carte « Transactions », un sélecteur « Filtrer par catégorie » (état local, non mémorisé) : une catégorie parent inclut ses sous-catégories. Le sous-titre indique alors le nombre de dépenses et leur total pour la catégorie. Il se combine avec le mois, l'espace et la vue « doublons ».

## 6 septdecies. Confidentialité réelle du personnel

**Principe : ce qui est personnel est privé.** Les collections du foyer (`expenses`, `incomes`, `savingsGoals`, `documents`) ne contiennent que ce qui est explicitement partagé (`scope: 'shared'`). Le personnel vit sous `households/{hid}/members/{uid}/` :

| Espace privé | Contenu | Jumelle partagée |
| --- | --- | --- |
| `privateExpenses` | dépenses de l'espace personnel, y compris importées, frais d'entreprise | `expenses` |
| `privateIncomes` | revenus personnels (salaire…) | `incomes` |
| `privateSavingsGoals` | épargne personnelle | `savingsGoals` |
| `privateDocuments` | documents (privés par défaut) | `documents` |
| `privateSettings/categoryRules` | mémoire de classement des imports (commerçants, catégories, frais pro, versements) | — |
| `privacyReports/latest`, `privateArchive` | rapport de migration, anciens abonnements / revenus fixes personnels (écrits par le serveur) | — |

- **Règles Firestore** (`firestore.rules`) : seul le propriétaire lit, écrit, supprime (lecteur inclus : aucun accès aux espaces des autres). Les collections du foyer **refusent** toute donnée `scope: 'personal'`. Schéma strict par collection : champs autorisés (`keys().hasOnly`), champs obligatoires, types, bornes (montants entiers 1 → 1 Md€, textes bornés, énumérations), propriétaire (`memberId`), fichiers cités limités au dossier du bon foyer. Réglages du foyer : identifiants connus seulement ; préférences d'affichage lisibles par leur titulaire seul.
- **Storage** : `households/{hid}/private/{uid}/{receipts|documents}/` lisible, déposable, supprimable par `{uid}` seul ; `households/{hid}/{receipts|documents}/` pour le partagé. Un ticket scanné est d'abord privé ; joint à une dépense commune, il est déplacé chez le foyer par le serveur (et inversement à la privatisation).
- **Journal d'audit** : `allow write: if false` côté client. La Cloud Function `auditHousehold` (déclencheur Firestore avec identité de l'auteur, `functions/src/audit.ts`) écrit les entrées des collections partagées. Une donnée **privatisée** (supprimée du partagé, présente chez un membre) n'y laisse que `action: 'privatize'` — sans montant, libellé, note ni ticket. Les écritures du serveur (migration, déplacement de fichier) ne sont pas journalisées.
- **Libellés bancaires** : `cleanBankLabel` (`functions/src/shared/cleanLabel.ts`, partagé app / serveur) retire numéros de carte, IBAN, références, mandats, identifiants créancier, e-mails, téléphones, dates et codes avant stockage (`note` d'un import). Le libellé brut ne sert qu'à l'aperçu et à la reconnaissance, jamais stocké.
- **Lecture** : `services/privateSpace.ts` fusionne le partagé et l'espace privé de l'utilisateur (indicateur d'appareil `private: true`, jamais écrit). Un changement d'espace (Communes ⇄ privé) déplace la donnée avec son identifiant (`moveItem`).
- **Import de relevé** : dépenses dans Communes (partagées) ou dans son espace privé ; revenus personnels privés, versements au budget commun partagés. On ne peut plus importer dans l'espace d'un autre membre.
- **Migration** (`migratePrivacy`, `functions/src/privacyMigration.ts`) : appelée par l'app au premier lancement après la mise à jour (`usePrivacyMigration`), idempotente, avec verrou. Déplace le personnel chez son propriétaire sans perte (même identifiant, mêmes champs, fichiers déplacés), remet les données au schéma strict, nettoie les libellés, reprend la mémoire d'import dans chaque espace privé, efface du journal le détail des données devenues privées. Chaque membre reçoit un rapport (`privacyReports/latest`) affiché dans Réglages → Confidentialité. Documents existants : devenus privés pour leur auteur (à partager à nouveau si besoin).
- **Fonctions serveur** : lisent uniquement les collections partagées (alertes, bilan, IA) : le personnel n'entre jamais dans un calcul servi au foyer.
- **Reste partagé par conception** : budget global, plans de répartition de chacun (`settings/budgetSplit`, dont les montants d'épargne et d'investissement prévus), catégories, prêts, patrimoine.

## 6 octodecies. Enveloppe commune : réel contre plan

- **Calcul unique** `functions/src/shared/envelope.ts` (testé, partagé app / serveur) : pour un mois budgétaire (du 6 au 5), versé RÉEL de chaque membre, plan du mois, reste à verser, surplus, dépensé (dépenses communes, prêts compris), report du mois précédent, solde, dépassement et qui l'a avancé (réparti selon ce que chacun a enregistré), reste prévisionnel = disponible − dépensé − charges fixes encore attendues.
- **Un versement est un transfert, jamais un revenu** : revenu de type `contribution`, toujours partagé. `revenueOnly` / `isTransferType` l'excluent des revenus, du taux d'épargne, des tendances, des alertes et du contexte IA (app et Cloud Functions).
- **Budget commun** = budget global inscrit, sinon disponible (report + versé réel) ; plus jamais le plan. Sans versement enregistré, l'écran le dit au lieu d'afficher 3 000 €.
- **Plan historisé** : `settings/budgetSplit` = `plans` (courant) + `history[mois]` (plan en vigueur à partir de ce mois ; `0000-00` = plan d'avant l'historique). `withPlanFrom` refuse un mois clos : changer le plan ne réécrit jamais le passé.
- **Report** : démarre au premier versement enregistré (pas de faux déficit avant), 12 mois au plus.
- **Charges fixes attendues** : mensualités de prêts (assurance comprise) non couvertes par une dépense du mois (montant à 1 % près ou organisme cité) ; rien n'est créé d'avance.
- **Import** : un virement reçu n'est attribué automatiquement que par une règle confirmée par l'utilisateur et sans conflit avec le libellé ; prénom ou montant ne font que SUGGÉRER (ligne « à confirmer », décochée, jamais cochée par « Tout cocher »). Les deux côtés d'un versement (sortant du compte personnel, entrant sur le compte commun ; même montant à 4 jours, libellé de virement) ne comptent qu'une fois : le côté sortant est ignoré.
- **Écran** `/enveloppe` (Plus → Enveloppe commune) : reste prévisionnel, versements réel contre plan, solde avec report, dépassement, charges fixes, mois précédents.

## 6 novodecies. File « À classer » et mémoire de classement

- **Un inconnu n'est jamais rangé sans accord** : une opération importée sans catégorie reconnue ni choisie reçoit l'identifiant RÉSERVÉ `a-classer` (`utils/unclassified.ts`) avec `categoryPending: true`. Ce n'est pas une catégorie du foyer : renommer ou supprimer « Autres » n'y change rien. Les anciens imports rangés en « Autres » avec le marqueur sont dans la file aussi.
- **Écran `/a-classer`** (Plus → À classer) : compteur, et pour chaque opération sa date, son libellé nettoyé, son montant, le fichier d'origine (`account`) et l'espace. Huit raccourcis en un toucher (Impôts, Foncier, Prêt immobilier, Assurance, Voiture, Courses, École, Habits enfants — catégorie existante retrouvée par nom, sinon créée avec l'identifiant fixe `qc-…`), un sélecteur pour toute autre catégorie, et « Personnel privé » (l'opération passe dans l'espace privé de celui qui la classe).
- **Règle mémorisée seulement après un geste humain**, avec sa portée : un toucher retient « ce libellé exact » (`exact`, libellé nettoyé sans numéros ni références) ; « Ce commerçant » élargit (`rules`, mots utiles du libellé). `exact` passe avant `rules`. Dans l'aperçu d'import, seul un choix explicite dans le menu est retenu (`categoryConfirmed`) ; une suggestion (règle de commerçant courant, historique) n'apprend jamais rien.
- **Plus de généralisation au premier mot** (mémoire et historique) ; les règles dont la catégorie a disparu ou est archivée sont retirées à l'enregistrement (`pruneDeadRules`).
- **Rétroactivité avec aperçu** : après un classement, les autres opérations en attente du même libellé (ou commerçant) sont listées, décochables ; rien n'est appliqué avant « Appliquer à N opérations ».
- **Part non classée signalée** : compteur sur l'Accueil, « dont X € à classer » sous le total des Dépenses, bandeau au-dessus du diagramme par catégorie (qui isole une part « À classer »).
- Mémoire stockée dans l'espace privé de chaque membre (`privateSettings/categoryRules` : `rules`, `exact`, `business`, `contributions`).

## 6 vicies. Import bancaire robuste, zéro doublon

- **Lecture** (`utils/bankStatement.ts`) : séparateurs `;` `,` tabulation, virgule décimale, UTF-8 / Windows-1252 / **UTF-16** (avec ou sans BOM). Colonnes détectées par leur titre : date, libellé, montant, débit / crédit, **Sens** (D/C : le montant en valeur absolue prend le signe du sens), **référence** bancaire, **solde**. Un solde n'est **jamais** lu comme montant ; sans titres, il est reconnu à sa cohérence avec le montant (`solde[i] = solde[i-1] + montant[i]`), et si l'on ne peut pas trancher l'import est **bloqué avec une explication**.
- **Montants ambigus jamais devinés** : « 12,345 » ou « 1.234 » (un séparateur + 3 chiffres), un nombre Excel à plus de deux décimales, une ligne avec débit ET crédit : les lectures possibles sont proposées à l'utilisateur (`ambiguous`), la ligne reste décochée tant qu'il n'a pas choisi. Les cellules numériques Excel gardent leur valeur exacte (`n:12.345`) au lieu de devenir du texte français.
- **Empreinte anti-doublon** (`fingerprintOf`) : compte lu dans l'en-tête, jour, montant en centimes, libellé nettoyé (sans numéros ni références) et référence bancaire si présente ; l'identifiant `imp_…` en dérive. Elle ne dépend ni du rang dans le fichier (hors opérations strictement identiques), ni de ce que l'utilisateur modifie dans l'aperçu : deux relevés qui se chevauchent donnent les mêmes identifiants. Les identifiants de l'ancienne formule restent reconnus.
- **Certains** (jamais réactivés par « Tout cocher ») : déjà importée, supprimée auparavant, autre côté d'un versement. **Probable** : même montant, jour proche ET libellé proche (`labelSimilarity`), avec comparaison côte à côte ; même montant avec un autre libellé = simple signalement.
- **Suppression mémorisée** : supprimer une opération importée enregistre son identifiant (`settings/importTombstones` pour le commun, `privateSettings/importTombstones` pour le privé) : elle ne ressuscite pas au réimport.
- **Contrôle de cohérence** (`checkStatementBalances`) : somme des opérations comparée aux soldes d'ouverture / clôture, ou au solde courant ligne à ligne ; un écart est signalé avant l'import et doit être reconnu pour importer.
- **Aucune dépense sans opération bancaire** : les créateurs automatiques (abonnements, reprises, mensualités de prêts, revenus fixes) sont **supprimés du code**. Les mensualités de prêts et les anciens abonnements mensuels sont des **charges attendues** rapprochées des dépenses du mois (enveloppe). Une ancienne dépense automatique qui double un prélèvement importé (même montant, libellé proche, jusqu'à 40 jours d'écart) est proposée au remplacement (décochable).

## 6 unvicies. Calculs cohérents et graphiques de suivi

**Une définition par indicateur** (`functions/src/shared/indicators.ts`, partagée par l'app, les alertes, le rapport et l'IA) :
- *revenu* = ni versement au budget commun (transfert), ni remboursement ;
- *remboursement* = annule une dépense (dans la catégorie `refundCategoryId` quand on la connaît, sinon rendu à part, jamais réparti au hasard) ; jamais un revenu ;
- *dépenses nettes* = dépenses − remboursements du même espace (commun / personnel), jamais négatives ;
- *taux d'épargne* = (revenus − dépenses nettes) ÷ revenus, arrondi à 0,1 % : `savingsRate`, utilisé par l'accueil, l'analyse, l'export, les alertes et le contexte IA. « Épargne prévue » (plan) est un autre chiffre, nommé autrement.

**Mois comptable réglable** : `settings/monthStart { day: 1..28 }` (6 par défaut). `budgetMonthKey/budgetMonthBounds/expenseMonthKey` (`shared/budgetMonth.ts`) appliquent la MÊME règle aux dépenses, revenus, versements, graphiques, alertes et rapport mensuel (plus d'exception pour les récurrentes). L'app lit le jour avant d'afficher (`AppShell` + `useMonthStart`) et chaque écran mensuel affiche la période (`budgetPeriodCaption`). Le rapport mensuel IA tourne chaque jour à 6 h et ne génère que le jour de début du mois, pour le mois **clos** (`closedBudgetMonth`).

**IA** : contexte = agrégats du mois comptable ; nom des crédits et objectifs envoyé seulement si `settings/ai.shareNames` (désactivé par défaut) ; quota 20 questions/jour/personne (`users/{uid}/aiUsage/{jour}`) ; chaque montant affiché est vérifié contre le fait cité (`aiProvider.extractNumbers`) et les nombres inventés rejetés.

**Plans** : un plan négatif ou fractionnaire est refusé (`withPlanFrom`) ; un ancien membre n'entre ni dans le plan, ni dans le reste à verser, ni dans les alertes ; les remboursements communs réduisent la dépense de l'enveloppe.

**Patrimoine historisé** : `Debt.outstandingHistory` (capital restant dû daté, ajouté à chaque modification) ; `netWorthTrend` lit la valeur de chaque mois sans réécrire le passé (mois omis si une dette active n'a pas de valeur connue).

**Graphiques** (`utils/analytics.ts`, testé ; `hooks/useAnalytics`, `components/finance/AnalyticsCards`) : dépenses nettes sur 12 mois contre le budget commun (global inscrit, sinon versements prévus du mois via le plan historisé) ; catégories en barres avec variation contre la moyenne des 3 mois précédents (mois avant la première dépense ignorés) ; fixes / variables (règle affichée : récurrent ou catégorie de charge) ; postes en hausse classés en euros ; postes suivis séparément (Foncier, Prêts immobiliers, Assurances, Voiture, Courses, École — même sous « Logement »). Chaque graphique est expliqué en français.

## 6 duovicies. Thèmes : trois ambiances × jour / nuit / automatique

- Une **palette** (`cockpit` = « Cockpit Nuit », le thème d'origine inchangé ; `maison` = « Maison Chaleureuse » crème / terracotta / olive ; `clarte` = « Clarté Bancaire » blanc / bleu / ardoise) × un **mode** (`light` = Jour, `dark` = Nuit, `system` = Automatique, qui suit le téléphone). `utils/themes.ts` en est la source ; `ThemeContext` pose `data-palette` et `data-theme` sur `<html>` (script d'`index.html` avant le premier rendu, sans flash) et règle la couleur `theme-color` du navigateur sur `--bg`.
- **Toutes les couleurs sont des variables CSS** de `styles/tokens.css` : un bloc `[data-palette][data-theme]` par combinaison, applicable aussi à un simple élément (les aperçus des Paramètres s'y colorent eux-mêmes). Écrans et graphiques n'utilisent que `var(--…)` (`toneSolid`) et suivent donc le thème.
- **Mémoire** : par appareil (`localStorage` : `foyer.theme`, `foyer.palette`, `foyer.themeSync`). **Synchronisation facultative** : `members/{uid}/privateSettings/theme { palette, mode }`, lisible par son seul propriétaire (règles testées) ; écrite quand on choisit un thème, appliquée par `ThemeSync`.
- **Contraste** : `styles/themeContrast.test.ts` lit `tokens.css` et vérifie, pour les 6 combinaisons, texte ≥ 7:1, texte secondaire ≥ 4,5:1, texte discret et couleurs de chiffres/graphiques ≥ 3:1, texte des boutons ≥ 4,5:1, variables toutes définies.
- Où choisir : Paramètres → Apparence.
