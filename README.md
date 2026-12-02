# Click-to-Deliver

Agent IA conversationnel (WhatsApp Business & Instagram DM) pour commerces locaux :
prise de commande par texte, note vocale ou photo, encaissement Stripe Connect et
déclenchement automatique d'un coursier Uber Direct.

## Avancement

| Étape | Contenu | État |
|---|---|---|
| 1 | Architecture, `.env.example`, schéma Supabase (tables, index, RLS) | ✅ |
| 2 | Intégration Uber Direct (OAuth, devis, course, webhook de statut) | ✅ |
| 3 | Moteur IA & WhatsApp (webhook, Whisper, boucle d'agent, mémoire) | ✅ |
| 4 | Stripe Connect (Checkout, webhook → course Uber) + import catalogue IA | ✅ |
| 5 | Dashboard commerçant (Next.js + Tailwind) | ✅ |
| 6 | Inscription en libre-service, réglages, connexion des canaux et d'Uber | ✅ |
| 7 | Instagram, boîte de réception, relance des paniers, vente additionnelle | ✅ |
| 8 | Abonnement SaaS (Stripe Billing), remboursements, déploiement, CI | ✅ |
| 9 | Espace admin : indicateurs, boutiques, exports | ✅ |

Non couvert : l'offre Multi-boutiques (plusieurs points de vente, routage vers la boutique
la plus proche), vendue sur devis.

## Architecture

```
ia-commande/
├── .env.example                  # Toutes les variables (API + dashboard)
├── apps/
│   ├── api/                      # Backend Node.js + Express (TypeScript)
│   │   ├── src/
│   │   │   ├── config/           # Chargement/validation de l'env, logger
│   │   │   ├── routes/           # Déclaration des routes HTTP
│   │   │   ├── controllers/      # Endpoints du dashboard (catalogue, paiement, commandes)
│   │   │   ├── webhooks/         # Entrées externes : Meta, Stripe, Uber (signature + idempotence)
│   │   │   ├── services/
│   │   │   │   ├── ai/           # Boucle d'agent, tools, prompt, mémoire ; adaptateurs openai/ et anthropic/
│   │   │   │   ├── messaging/    # Clients WhatsApp Cloud API / Instagram Messaging
│   │   │   │   ├── uber/         # Token OAuth, devis, création de course
│   │   │   │   ├── stripe/       # Connect Express, Checkout, commission
│   │   │   │   ├── catalog/      # Import de catalogue par IA
│   │   │   │   └── orders/       # Cycle de vie commande : paiement → course → suivi
│   │   │   ├── repositories/     # Accès Supabase (une classe par table)
│   │   │   ├── middlewares/      # Auth JWT Supabase, raw body, gestion d'erreurs
│   │   │   ├── lib/              # Client Supabase, chiffrement, erreurs typées
│   │   │   └── types/            # Types du domaine et des API externes
│   │   └── tests/
│   └── dashboard/                # Dashboard commerçant (Next.js + Tailwind)
└── supabase/
    └── migrations/               # Scripts SQL versionnés
```

Règle de dépendance : `webhooks`/`controllers` → `services` → `repositories` → Supabase.
Les services ne connaissent pas Express ; les webhooks ne contiennent pas de logique métier.

## Démarrage de l'API

```bash
cp .env.example .env        # puis renseigner les valeurs
cd apps/api
npm install
npm run dev                 # serveur en rechargement à chaud
npm test                    # tests unitaires et d'intégration (sans réseau)
npm run typecheck
```

## Uber Direct

| Élément | Fichier |
|---|---|
| Jeton OAuth 2.0 avec cache mémoire | `apps/api/src/services/uber/uberTokenProvider.ts` |
| Client HTTP (délais, nouveaux essais, erreurs) | `apps/api/src/services/uber/uberClient.ts` |
| `createDeliveryQuote`, `createDelivery` | `apps/api/src/services/uber/uberDirect.service.ts` |
| Webhook de statut (`POST /webhooks/uber`) | `apps/api/src/webhooks/uber.webhook.ts` |
| Mise à jour course + commande, notification client | `apps/api/src/services/orders/deliveryTracking.service.ts` |

Dans le tableau de bord Uber Direct, déclarer le webhook `{API_BASE_URL}/webhooks/uber`
pour l'événement `event.delivery_status` et reporter sa clé de signature.

## Agent IA et WhatsApp

Parcours d'un message : `POST /webhooks/whatsapp` (signature vérifiée, réponse 200
immédiate) → transcription de la note vocale ou lecture de la photo → enregistrement
→ boucle d'agent → réponse WhatsApp.

| Élément | Fichier |
|---|---|
| Webhook WhatsApp (vérification + messages) | `apps/api/src/webhooks/whatsapp.webhook.ts` |
| Traitement d'un message entrant | `apps/api/src/services/messaging/inboundMessage.service.ts` |
| Client WhatsApp Cloud API | `apps/api/src/services/messaging/whatsappClient.ts` |
| Boucle d'agent | `apps/api/src/services/ai/agent.service.ts` |
| Consignes de l'agent | `apps/api/src/services/ai/prompts.ts` |
| Mémoire de conversation | `apps/api/src/services/ai/conversationMemory.ts` |
| Tools `search_catalog`, `get_delivery_quote`, `create_payment_link` | `apps/api/src/services/ai/tools/` |
| Création de la commande | `apps/api/src/services/orders/checkout.service.ts` |
| Notifications de livraison au client | `apps/api/src/services/messaging/whatsappDeliveryNotifier.ts` |

**Choix du modèle.** `AI_PROVIDER=openai` (GPT-4o) ou `AI_PROVIDER=anthropic` (Claude) :
l'agent et la lecture de photos basculent d'un fournisseur à l'autre sans autre
changement, y compris en cours de conversation. Les notes vocales sont toujours
transcrites par Whisper (OpenAI).

**Configuration Meta.** Dans l'app Meta, déclarer le webhook
`{API_BASE_URL}/webhooks/whatsapp` avec le jeton `META_WEBHOOK_VERIFY_TOKEN`, et
s'abonner au champ `messages`.

## Paiement (Stripe Connect)

Le client paie sur Stripe Checkout ; le montant (panier + livraison) est reversé au
compte Express du commerçant, moins la commission SaaS (`application_fee_amount`).
À réception de `checkout.session.completed`, la commande passe à « payée », la course
Uber est créée et le client reçoit la confirmation sur WhatsApp.

| Élément | Fichier |
|---|---|
| Session Checkout (produits, livraison, commission) | `apps/api/src/services/stripe/stripeCheckoutProvider.ts` |
| Inscription du commerçant à Stripe Express | `apps/api/src/services/stripe/stripeConnect.service.ts` |
| Paiement reçu → course Uber → message client | `apps/api/src/services/orders/orderFulfillment.service.ts` |
| Webhooks Stripe | `apps/api/src/webhooks/stripe.webhook.ts` |

Deux points d'entrée à déclarer dans Stripe, chacun avec son secret de signature :

| URL | Portée | Événements | Variable |
|---|---|---|---|
| `{API_BASE_URL}/webhooks/stripe` | Compte plateforme | `checkout.session.completed`, `checkout.session.expired`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed` | `STRIPE_WEBHOOK_SECRET` |
| `{API_BASE_URL}/webhooks/stripe/connect` | Comptes connectés | `account.updated` | `STRIPE_CONNECT_WEBHOOK_SECRET` |

## Canaux de messagerie

WhatsApp et Instagram partagent le même traitement : chaque canal fournit une
« passerelle » (`apps/api/src/services/messaging/gateways.ts`) et le reste du produit
(agent, boîte de réception, notifications de livraison, relances) ne connaît que cette
interface.

| Canal | Webhook | Particularité |
|---|---|---|
| WhatsApp | `{API_BASE_URL}/webhooks/whatsapp` | Le numéro du client est connu d'office |
| Instagram | `{API_BASE_URL}/webhooks/instagram` | L'IA demande son téléphone au client avant la livraison |

Le commerçant relie ses comptes depuis Réglages → Messagerie. Les identifiants sont
vérifiés auprès de Meta avant d'être chiffrés (AES-256-GCM) et enregistrés.

## Mise en service d'une boutique

Tout se fait depuis le dashboard, sans intervention de la plateforme :

1. Création du compte (`/signup`), puis de la boutique (`/onboarding`).
2. Import du catalogue par IA.
3. Connexion de WhatsApp ou d'Instagram, puis du compte Uber Direct.
4. Inscription à Stripe pour encaisser.

La page d'accueil affiche les étapes restantes tant que la configuration est incomplète.

## Offres et abonnement

L'abonnement du commerçant passe par Stripe Billing (`apps/api/src/services/billing/`).
Les tarifs vivent dans Stripe et sont retrouvés par leur *lookup key*, ce qui permet de
changer un prix sans redéployer. À créer dans Stripe, pour chaque devise (`eur`, `chf`) :

| Lookup key | Type de prix |
|---|---|
| `ctd_starter_base_<devise>`, `ctd_pro_base_<devise>` | Récurrent mensuel |
| `ctd_starter_orders_<devise>`, `ctd_pro_orders_<devise>` | À l'usage, par paliers (forfait inclus à 0, puis prix unitaire), relié au compteur ci-dessous |
| `ctd_setup_<devise>` | Ponctuel (frais d'installation) ; facultatif |

Créer aussi un compteur d'usage (*Billing Meter*) dont le nom d'événement est
`ctd_paid_order` : l'API lui envoie un événement par commande payée.

Les événements `customer.subscription.created`, `.updated` et `.deleted` sont à ajouter
au webhook plateforme (`/webhooks/stripe`), ainsi que `charge.refunded` pour le suivi
des remboursements. À la souscription, les conditions de l'offre (commandes incluses,
prix au-delà, commission) sont recopiées sur la boutique.

| Fonction | Starter | Pro |
|---|---|---|
| Agent IA, texte et notes vocales | oui | oui |
| Import du catalogue par IA | oui | oui |
| Lecture des photos | non | oui |
| Vente additionnelle | non | oui |
| Relance des paniers abandonnés | non | oui |

## Espace admin (pilotage de la plateforme)

Accessible sur `/admin`, réservé aux comptes inscrits dans la table `platform_admins`.
Pour vous y ajouter, une fois votre compte créé dans le dashboard :

```sql
insert into public.platform_admins (user_id)
select id from auth.users where email = 'vous@exemple.com';
```

| Écran | Contenu |
|---|---|
| Vue d'ensemble | Boutiques abonnées et à l'essai, revenu récurrent estimé, commissions, volume encaissé, panier moyen, entonnoir message → livraison, attrition, réachat, répartition par offre, pays et métier, alertes d'exploitation |
| Boutiques | Une ligne par boutique : offre, configuration manquante, commandes, volume et commissions sur 30 jours |
| Exports | Fichiers CSV des boutiques et des commandes, sans donnée personnelle des clients finaux |

Les agrégats sont calculés en base (`admin_overview`, `admin_merchants`). Une photographie
quotidienne (`platform_daily_snapshots`) construit l'historique des courbes : elle démarre
le jour du premier déploiement et ne peut pas être reconstituée après coup.

Deux limites à connaître avant de présenter ces chiffres à un tiers : le revenu récurrent
est estimé au prix catalogue (les montants facturés font foi dans Stripe), et les devises
ne sont jamais converties entre elles.

## Déploiement

- **Serveur partagé (VPS)** : `deploy/docker-compose.yml` lance l'API et le dashboard,
  en écoute sur `127.0.0.1` uniquement (ports 4311 et 4310), avec mémoire et journaux
  plafonnés. Le reverse proxy du serveur les expose en HTTPS.
- **Sauvegardes** : le même fichier lance un service qui archive la base chaque jour dans
  `deploy/backups/` (14 jours conservés), dès que `SUPABASE_DB_URL` est renseignée. Indispensable
  sur l'offre gratuite de Supabase, qui n'en fait aucune. Copier régulièrement ce dossier
  hors du serveur.
- **API** : `apps/api/Dockerfile` (Node 22). Sur Railway ou Render, pointer le service sur
  le dossier `apps/api` et renseigner les variables de `.env.example`. L'API écoute sur `PORT`.
- **Dashboard** : `apps/dashboard`, déployable tel quel sur Vercel ou tout hébergeur Node
  (`npm run build`, `npm start`). Les trois variables `NEXT_PUBLIC_*` sont lues au build.
- **Base** : appliquer les migrations de `supabase/migrations/` dans l'ordre (`supabase db push`).
- **Intégration continue** : `.github/workflows/ci.yml` vérifie les types, lance les tests,
  construit les deux applications et applique les migrations sur un PostgreSQL vierge.

L'API peut tourner en plusieurs instances, à une réserve près : l'ordre de traitement des
messages d'un même client est garanti en mémoire, donc par instance.

## API du dashboard

Toutes les routes exigent `Authorization: Bearer <jeton Supabase du commerçant>`.

| Route | Rôle |
|---|---|
| `POST /api/catalog/import/preview` | Fait lire un catalogue par l'IA (fichier `file` : PDF, photo, CSV, texte — ou JSON `{ "text" }`). N'enregistre rien. |
| `POST /api/catalog/import/commit` | Enregistre les produits validés (`{ "products": [...] }`). Met à jour ceux qui existent déjà. |
| `POST /api/payments/onboarding` | Renvoie le lien d'inscription Stripe Express. |
| `GET /api/payments/status` | État du compte Stripe du commerçant. |
| `POST /api/orders/:orderId/delivery` | Relance la course Uber d'une commande payée dont la livraison a échoué. |
| `POST /api/onboarding` | Crée la boutique du compte connecté (seule route ouverte sans boutique). |
| `GET /api/setup` | Étapes de configuration restantes. |
| `GET /api/integrations` | État des connexions WhatsApp, Instagram et Uber, sans aucun secret. |
| `PUT /api/integrations/whatsapp`, `/instagram`, `/uber` | Vérifie puis enregistre des identifiants. |
| `POST /api/conversations/:id/messages` | Réponse manuelle à un client ; met l'IA en pause sur ce fil. |
| `POST /api/billing/checkout`, `/billing/portal` | Souscription à une offre et gestion de l'abonnement. |

## Dashboard commerçant

```bash
cd apps/dashboard
cp .env.example .env.local   # URL et clé publique Supabase, URL de l'API
npm install
npm run dev                  # http://localhost:3000
```

| Page | Contenu |
|---|---|
| `/signup`, `/login` | Création de compte et connexion (Supabase Auth) |
| `/onboarding` | Création de la boutique |
| `/conversations` | Boîte de réception : lecture des échanges, réponse manuelle, pause de l'IA par client |
| `/settings/shop` | Adresse de retrait, temps de préparation, horaires d'ouverture, consignes pour l'IA |
| `/settings/channels`, `/settings/delivery` | Connexion de WhatsApp, d'Instagram et d'Uber Direct |
| `/settings/billing` | Offre en cours, souscription, gestion de l'abonnement |
| `/` | Commandes en direct : à préparer, en route, livrées aujourd'hui ; avancement du coursier ; chiffre du jour ; relance d'une course en échec |
| `/catalog` | Catalogue, masquage d'un produit, import par IA avec relecture avant enregistrement |
| `/settings/payments` | État du compte Stripe et lien d'inscription |
| `/pay/success`, `/pay/cancel` | Pages vues par le client final après le paiement |

L'interrupteur « Pause IA » est dans l'en-tête de toutes les pages. Le dashboard lit
Supabase directement avec la clé publique (les règles RLS limitent chaque commerçant à
sa boutique) et se met à jour en temps réel ; les actions sensibles passent par l'API.

## Base de données

Scripts : [`supabase/migrations/`](supabase/migrations/) (schéma initial, puis fonction de
recherche catalogue `search_products`, passage atomique à « payée » `mark_order_paid`,
puis boîte de réception et relance des paniers).

Application : `supabase db push`, ou coller le fichier dans l'éditeur SQL de Supabase.

| Table | Rôle | Accès dashboard (RLS) |
|---|---|---|
| `merchants` | Boutique, point de retrait, plan, Stripe Connect, pause IA | Lecture ; écriture des seuls réglages |
| `merchant_integrations` | Tokens Meta et identifiants Uber, chiffrés | Aucun |
| `products` | Catalogue, stock, recherche plein texte + trigrammes | CRUD complet |
| `customers` | Clients finaux par commerçant et par canal | Lecture |
| `conversations` | Un fil par client/canal : panier, contexte, pause IA | Lecture ; pause IA et statut |
| `messages` | Mémoire de l'agent, idempotence des messages Meta | Lecture |
| `orders` | Commande, montants, devis Uber, session Stripe | Lecture |
| `deliveries` | Course Uber Direct, coursier, suivi | Lecture |
| `webhook_events` | Idempotence et audit des webhooks | Aucun |

Le backend utilise la clé `service_role` (contourne RLS). Le dashboard utilise la clé
`anon` avec le JWT du commerçant : il ne voit que les lignes de sa boutique.
