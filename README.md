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

## API du dashboard

Toutes les routes exigent `Authorization: Bearer <jeton Supabase du commerçant>`.

| Route | Rôle |
|---|---|
| `POST /api/catalog/import/preview` | Fait lire un catalogue par l'IA (fichier `file` : PDF, photo, CSV, texte — ou JSON `{ "text" }`). N'enregistre rien. |
| `POST /api/catalog/import/commit` | Enregistre les produits validés (`{ "products": [...] }`). Met à jour ceux qui existent déjà. |
| `POST /api/payments/onboarding` | Renvoie le lien d'inscription Stripe Express. |
| `GET /api/payments/status` | État du compte Stripe du commerçant. |
| `POST /api/orders/:orderId/delivery` | Relance la course Uber d'une commande payée dont la livraison a échoué. |

## Dashboard commerçant

```bash
cd apps/dashboard
cp .env.example .env.local   # URL et clé publique Supabase, URL de l'API
npm install
npm run dev                  # http://localhost:3000
```

| Page | Contenu |
|---|---|
| `/login` | Connexion (e-mail et mot de passe Supabase Auth) |
| `/` | Commandes en direct : à préparer, en route, livrées aujourd'hui ; avancement du coursier ; chiffre du jour ; relance d'une course en échec |
| `/catalog` | Catalogue, masquage d'un produit, import par IA avec relecture avant enregistrement |
| `/settings/payments` | État du compte Stripe et lien d'inscription |
| `/pay/success`, `/pay/cancel` | Pages vues par le client final après le paiement |

L'interrupteur « Pause IA » est dans l'en-tête de toutes les pages. Le dashboard lit
Supabase directement avec la clé publique (les règles RLS limitent chaque commerçant à
sa boutique) et se met à jour en temps réel ; les actions sensibles passent par l'API.

La création d'une boutique (ligne `merchants` rattachée à un utilisateur Supabase) se
fait côté plateforme : il n'y a pas d'inscription en libre-service.

## Base de données

Scripts : [`supabase/migrations/`](supabase/migrations/) (schéma initial, puis fonction de
recherche catalogue `search_products`, puis passage atomique à « payée » `mark_order_paid`).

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
