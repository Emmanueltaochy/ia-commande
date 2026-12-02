-- =============================================================================
-- Click-to-Deliver — schéma initial (Supabase / PostgreSQL 15+)
--
-- Modèle d'accès :
--   * Le backend (apps/api) utilise la clé service_role -> contourne RLS.
--   * Le dashboard utilise la clé anon + JWT du commerçant -> soumis à RLS.
--   * Un commerçant ne voit que les lignes rattachées à SON merchant
--     (merchants.owner_user_id = auth.uid()).
--   * Les colonnes sensibles (plan, commission, statut Stripe...) ne sont pas
--     modifiables depuis le dashboard : droits UPDATE accordés colonne par colonne.
--
-- Conventions : montants en centimes (integer), devise ISO 4217, dates en timestamptz.
-- =============================================================================

create extension if not exists pg_trgm with schema extensions;

-- -----------------------------------------------------------------------------
-- Types énumérés
-- -----------------------------------------------------------------------------
create type public.merchant_vertical as enum (
  'caviste', 'fleuriste', 'epicerie_fine', 'fromager', 'chocolatier', 'pharmacie', 'autre'
);
create type public.merchant_plan as enum ('starter', 'pro', 'multi');
create type public.subscription_status as enum ('trialing', 'active', 'past_due', 'canceled');
create type public.channel as enum ('whatsapp', 'instagram');
create type public.conversation_status as enum ('active', 'awaiting_payment', 'human_handoff', 'closed');
create type public.message_role as enum ('customer', 'assistant', 'merchant', 'tool', 'system');
create type public.message_content_type as enum ('text', 'audio', 'image', 'interactive', 'tool_call', 'tool_result');
create type public.order_status as enum (
  'awaiting_payment',   -- lien Stripe envoyé
  'paid',               -- checkout.session.completed reçu
  'delivery_requested', -- course Uber créée
  'in_delivery',        -- colis récupéré par le coursier
  'delivered',
  'canceled',           -- annulée / lien expiré avant paiement
  'delivery_failed',    -- payée mais course impossible ou retournée -> action manuelle
  'refunded'
);
-- Statuts Uber Direct (repris tels quels de l'API)
create type public.delivery_status as enum (
  'pending', 'pickup', 'pickup_complete', 'dropoff', 'delivered', 'canceled', 'returned'
);
create type public.webhook_provider as enum ('meta', 'stripe', 'uber');

-- -----------------------------------------------------------------------------
-- Fonctions utilitaires
-- -----------------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- =============================================================================
-- 1. MERCHANTS
-- =============================================================================
create table public.merchants (
  id                     uuid primary key default gen_random_uuid(),
  owner_user_id          uuid not null references auth.users (id) on delete restrict,

  -- Identité
  name                   text not null,
  slug                   text not null unique,
  vertical               public.merchant_vertical not null default 'autre',
  contact_email          text,
  country                char(2) not null check (country in ('FR', 'BE', 'CH')),
  currency               char(3) not null check (currency in ('EUR', 'CHF')),
  locale                 text not null default 'fr',
  timezone               text not null default 'Europe/Paris',

  -- Point de retrait (pickup Uber Direct)
  pickup_address         text,
  pickup_latitude        double precision,
  pickup_longitude       double precision,
  pickup_phone           text,           -- E.164
  pickup_instructions    text,
  prep_time_minutes      integer not null default 10 check (prep_time_minutes between 0 and 240),
  -- {"mon":[["09:00","19:00"]], "tue":[...], ...} dans le fuseau du commerçant
  opening_hours          jsonb not null default '{}'::jsonb,

  -- Agent IA
  ai_paused              boolean not null default false,
  ai_instructions        text,           -- consignes libres du commerçant (ton, règles maison)

  -- Canaux de messagerie (identifiants publics ; les tokens sont dans merchant_integrations)
  whatsapp_phone_number_id      text unique,
  whatsapp_business_account_id  text,
  whatsapp_display_number       text,
  instagram_account_id          text unique,

  -- Abonnement SaaS (géré par le backend uniquement)
  plan                   public.merchant_plan not null default 'starter',
  subscription_status    public.subscription_status not null default 'trialing',
  stripe_customer_id     text unique,     -- client Stripe pour la facturation de l'abonnement
  stripe_subscription_id text unique,
  included_orders        integer not null default 100 check (included_orders >= 0),
  overage_fee_cents      integer not null default 120 check (overage_fee_cents >= 0),
  -- Commission SaaS sur le panier, en points de base (150 = 1,5 %)
  transaction_fee_bps    integer not null default 150 check (transaction_fee_bps between 0 and 10000),

  -- Stripe Connect Express (encaissement des clients finaux)
  stripe_account_id        text unique,
  stripe_charges_enabled   boolean not null default false,
  stripe_payouts_enabled   boolean not null default false,

  -- Compteur pour la numérotation des commandes (voir trigger assign_order_number)
  order_seq              integer not null default 0,

  onboarded_at           timestamptz,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),

  constraint merchants_slug_format check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$')
);

create index merchants_owner_user_id_idx on public.merchants (owner_user_id);

create trigger merchants_set_updated_at
  before update on public.merchants
  for each row execute function public.set_updated_at();

-- -----------------------------------------------------------------------------
-- 1 bis. MERCHANT_INTEGRATIONS — secrets par commerçant (service_role uniquement)
-- RLS ne filtre pas par colonne : les secrets vivent donc dans une table à part,
-- sans aucune politique, chiffrés côté application (AES-256-GCM, ENCRYPTION_KEY).
-- -----------------------------------------------------------------------------
create table public.merchant_integrations (
  merchant_id                     uuid primary key references public.merchants (id) on delete cascade,
  whatsapp_access_token_enc       text,
  instagram_access_token_enc      text,
  uber_customer_id                text,
  uber_client_id                  text,
  uber_client_secret_enc          text,
  uber_webhook_signing_key_enc    text,
  created_at                      timestamptz not null default now(),
  updated_at                      timestamptz not null default now()
);

create index merchant_integrations_uber_customer_id_idx
  on public.merchant_integrations (uber_customer_id);

create trigger merchant_integrations_set_updated_at
  before update on public.merchant_integrations
  for each row execute function public.set_updated_at();

-- =============================================================================
-- 2. PRODUCTS
-- =============================================================================
create table public.products (
  id                  uuid primary key default gen_random_uuid(),
  merchant_id         uuid not null references public.merchants (id) on delete cascade,
  sku                 text,
  name                text not null,
  description         text,
  category            text,
  tags                text[] not null default '{}',
  price_cents         integer not null check (price_cents >= 0),
  currency            char(3) not null check (currency in ('EUR', 'CHF')),
  vat_rate            numeric(5, 2) check (vat_rate between 0 and 100),
  -- NULL = stock non suivi (toujours disponible tant que is_available)
  stock_quantity      integer check (stock_quantity >= 0),
  is_available        boolean not null default true,
  -- Alcool : vérification d'identité à la livraison (option Uber Direct)
  requires_age_check  boolean not null default false,
  image_url           text,
  attributes          jsonb not null default '{}'::jsonb,   -- millésime, poids, allergènes...
  -- 'manual' | 'ai_import' : traçabilité des imports catalogue par IA
  source              text not null default 'manual' check (source in ('manual', 'ai_import')),
  -- Recherche plein texte (français) utilisée par le tool `search_catalog`
  search_vector       tsvector generated always as (
    setweight(to_tsvector('french'::regconfig, coalesce(name, '')), 'A') ||
    setweight(to_tsvector('french'::regconfig, coalesce(category, '')), 'B') ||
    setweight(to_tsvector('french'::regconfig, coalesce(description, '')), 'C')
  ) stored,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),

  constraint products_merchant_sku_key unique (merchant_id, sku)
);

create index products_merchant_available_idx on public.products (merchant_id, is_available);
create index products_merchant_category_idx on public.products (merchant_id, category);
create index products_search_vector_idx on public.products using gin (search_vector);
-- Tolérance aux fautes de frappe / transcriptions vocales approximatives
create index products_name_trgm_idx on public.products using gin (name extensions.gin_trgm_ops);

create trigger products_set_updated_at
  before update on public.products
  for each row execute function public.set_updated_at();

-- =============================================================================
-- 3. CUSTOMERS (clients finaux, propres à chaque commerçant)
-- =============================================================================
create table public.customers (
  id                   uuid primary key default gen_random_uuid(),
  merchant_id          uuid not null references public.merchants (id) on delete cascade,
  channel              public.channel not null,
  -- wa_id (WhatsApp) ou IGSID (Instagram)
  channel_user_id      text not null,
  display_name         text,
  phone                text,            -- E.164 ; requis par Uber Direct pour le dropoff
  locale               text,
  -- Dernière adresse de livraison validée (pré-remplie à la commande suivante)
  default_address      text,
  default_latitude     double precision,
  default_longitude    double precision,
  default_dropoff_notes text,           -- digicode, étage...
  marketing_opt_in     boolean not null default false,
  orders_count         integer not null default 0,
  last_order_at        timestamptz,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),

  constraint customers_merchant_channel_user_key unique (merchant_id, channel, channel_user_id)
);

create trigger customers_set_updated_at
  before update on public.customers
  for each row execute function public.set_updated_at();

-- =============================================================================
-- 4. CONVERSATIONS (un fil par client et par canal)
-- =============================================================================
create table public.conversations (
  id                 uuid primary key default gen_random_uuid(),
  merchant_id        uuid not null references public.merchants (id) on delete cascade,
  customer_id        uuid not null references public.customers (id) on delete cascade,
  channel            public.channel not null,
  status             public.conversation_status not null default 'active',
  -- Pause IA sur CE fil (le commerçant reprend la main) ; la pause globale est sur merchants
  ai_paused          boolean not null default false,
  -- État de travail de l'agent : panier en cours, adresse en cours de validation, dernier devis Uber
  cart               jsonb not null default '[]'::jsonb,
  context            jsonb not null default '{}'::jsonb,
  -- Fenêtre de service WhatsApp/Instagram : réponse libre possible 24 h après le dernier message entrant
  last_inbound_at    timestamptz,
  last_message_at    timestamptz,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),

  constraint conversations_merchant_customer_channel_key unique (merchant_id, customer_id, channel),
  constraint conversations_cart_is_array check (jsonb_typeof(cart) = 'array')
);

create index conversations_merchant_last_message_idx
  on public.conversations (merchant_id, last_message_at desc nulls last);
create index conversations_customer_id_idx on public.conversations (customer_id);
-- Relance des paniers abandonnés (offre Pro)
create index conversations_awaiting_payment_idx
  on public.conversations (last_message_at)
  where status = 'awaiting_payment';

create trigger conversations_set_updated_at
  before update on public.conversations
  for each row execute function public.set_updated_at();

-- -----------------------------------------------------------------------------
-- 4 bis. MESSAGES — mémoire de conversation + idempotence des webhooks Meta
-- (Meta rejoue ses webhooks : external_message_id unique évite les doubles réponses)
-- -----------------------------------------------------------------------------
create table public.messages (
  id                   uuid primary key default gen_random_uuid(),
  conversation_id      uuid not null references public.conversations (id) on delete cascade,
  merchant_id          uuid not null references public.merchants (id) on delete cascade,
  role                 public.message_role not null,
  content_type         public.message_content_type not null default 'text',
  -- Texte, transcription Whisper d'un audio, ou description d'une image
  content              text,
  media_id             text,            -- identifiant média Meta (audio / image)
  media_mime_type      text,
  -- Format OpenAI, pour rejouer fidèlement l'historique tool-calling
  tool_calls           jsonb,
  tool_call_id         text,
  -- wamid (WhatsApp) / mid (Instagram)
  external_message_id  text,
  created_at           timestamptz not null default now()
);

create index messages_conversation_created_idx on public.messages (conversation_id, created_at desc);
create index messages_merchant_id_idx on public.messages (merchant_id);
create unique index messages_external_message_id_key
  on public.messages (merchant_id, external_message_id)
  where external_message_id is not null;

-- =============================================================================
-- 5. ORDERS
-- =============================================================================
create table public.orders (
  id                          uuid primary key default gen_random_uuid(),
  merchant_id                 uuid not null references public.merchants (id) on delete restrict,
  customer_id                 uuid not null references public.customers (id) on delete restrict,
  conversation_id             uuid references public.conversations (id) on delete set null,
  -- Numéro lisible, séquentiel par commerçant (attribué par trigger)
  order_number                integer not null,
  channel                     public.channel not null,
  status                      public.order_status not null default 'awaiting_payment',

  -- Instantané des lignes au moment de la commande (les prix catalogue peuvent changer ensuite) :
  -- [{"product_id": "...", "name": "...", "quantity": 2, "unit_price_cents": 1890, "total_cents": 3780}]
  items                       jsonb not null,
  currency                    char(3) not null check (currency in ('EUR', 'CHF')),
  subtotal_cents              integer not null check (subtotal_cents >= 0),
  delivery_fee_cents          integer not null default 0 check (delivery_fee_cents >= 0),
  total_cents                 integer not null check (total_cents >= 0),
  -- Commission SaaS prélevée via application_fee_amount
  application_fee_cents       integer not null default 0 check (application_fee_cents >= 0),

  -- Livraison (dropoff)
  dropoff_name                text,
  dropoff_phone               text,
  dropoff_address             text not null,
  dropoff_latitude            double precision,
  dropoff_longitude           double precision,
  dropoff_notes               text,
  requires_age_check          boolean not null default false,

  -- Devis Uber Direct retenu (valable ~15 min : à re-devis si expiré au paiement)
  uber_quote_id               text,
  uber_quote_expires_at       timestamptz,
  estimated_dropoff_at        timestamptz,

  -- Stripe
  stripe_checkout_session_id  text unique,
  stripe_payment_intent_id    text unique,
  checkout_url                text,
  checkout_expires_at         timestamptz,

  paid_at                     timestamptz,
  delivered_at                timestamptz,
  canceled_at                 timestamptz,
  cancel_reason               text,
  created_at                  timestamptz not null default now(),
  updated_at                  timestamptz not null default now(),

  constraint orders_merchant_order_number_key unique (merchant_id, order_number),
  constraint orders_items_is_array check (jsonb_typeof(items) = 'array' and jsonb_array_length(items) > 0),
  constraint orders_total_consistent check (total_cents = subtotal_cents + delivery_fee_cents),
  constraint orders_fee_lte_total check (application_fee_cents <= total_cents)
);

create index orders_merchant_created_idx on public.orders (merchant_id, created_at desc);
create index orders_merchant_status_idx on public.orders (merchant_id, status);
create index orders_customer_id_idx on public.orders (customer_id);
create index orders_conversation_id_idx on public.orders (conversation_id);
-- Facturation : comptage des commandes payées par période
create index orders_merchant_paid_at_idx on public.orders (merchant_id, paid_at) where paid_at is not null;

create trigger orders_set_updated_at
  before update on public.orders
  for each row execute function public.set_updated_at();

-- Numérotation séquentielle par commerçant. L'UPDATE verrouille la ligne merchant,
-- donc deux commandes simultanées ne peuvent pas obtenir le même numéro.
create or replace function public.assign_order_number()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  update public.merchants
     set order_seq = order_seq + 1
   where id = new.merchant_id
  returning order_seq into new.order_number;
  return new;
end;
$$;

create trigger orders_assign_order_number
  before insert on public.orders
  for each row execute function public.assign_order_number();

-- =============================================================================
-- 6. DELIVERIES (courses Uber Direct ; plusieurs tentatives possibles par commande)
-- =============================================================================
create table public.deliveries (
  id                      uuid primary key default gen_random_uuid(),
  order_id                uuid not null references public.orders (id) on delete cascade,
  merchant_id             uuid not null references public.merchants (id) on delete restrict,
  uber_delivery_id        text not null unique,
  uber_quote_id           text,
  status                  public.delivery_status not null default 'pending',
  fee_cents               integer check (fee_cents >= 0),
  currency                char(3) check (currency in ('EUR', 'CHF')),
  tracking_url            text,
  courier_name            text,
  courier_phone           text,
  courier_vehicle_type    text,
  pickup_eta              timestamptz,
  dropoff_eta             timestamptz,
  picked_up_at            timestamptz,
  delivered_at            timestamptz,
  canceled_at             timestamptz,
  cancel_reason           text,
  -- Dernier statut notifié au client : évite les doublons WhatsApp si Uber rejoue un webhook
  last_notified_status    public.delivery_status,
  -- Dernière charge utile Uber reçue (debug / support)
  raw                     jsonb,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now()
);

create index deliveries_order_id_idx on public.deliveries (order_id);
create index deliveries_merchant_status_idx on public.deliveries (merchant_id, status);

create trigger deliveries_set_updated_at
  before update on public.deliveries
  for each row execute function public.set_updated_at();

-- -----------------------------------------------------------------------------
-- WEBHOOK_EVENTS — idempotence et audit des webhooks Stripe / Uber / Meta
-- (service_role uniquement). INSERT ... ON CONFLICT DO NOTHING avant traitement.
-- -----------------------------------------------------------------------------
create table public.webhook_events (
  id            uuid primary key default gen_random_uuid(),
  provider      public.webhook_provider not null,
  event_id      text not null,
  event_type    text,
  merchant_id   uuid references public.merchants (id) on delete set null,
  payload       jsonb not null,
  processed_at  timestamptz,
  error         text,
  received_at   timestamptz not null default now(),

  constraint webhook_events_provider_event_key unique (provider, event_id)
);

create index webhook_events_unprocessed_idx
  on public.webhook_events (received_at)
  where processed_at is null;

-- =============================================================================
-- ROW LEVEL SECURITY
-- =============================================================================
alter table public.merchants             enable row level security;
alter table public.merchant_integrations enable row level security;
alter table public.products              enable row level security;
alter table public.customers             enable row level security;
alter table public.conversations         enable row level security;
alter table public.messages              enable row level security;
alter table public.orders                enable row level security;
alter table public.deliveries            enable row level security;
alter table public.webhook_events        enable row level security;

-- Supabase accorde par défaut tous les droits aux rôles anon/authenticated sur le
-- schéma public. On repart de zéro et on n'accorde que le strict nécessaire.
revoke all on table
  public.merchants, public.merchant_integrations, public.products, public.customers,
  public.conversations, public.messages, public.orders, public.deliveries,
  public.webhook_events
from anon, authenticated;

-- ---- merchants : lecture de sa boutique, mise à jour des seuls réglages -------
grant select on public.merchants to authenticated;
grant update (
  name, contact_email, locale, timezone,
  pickup_address, pickup_latitude, pickup_longitude, pickup_phone, pickup_instructions,
  prep_time_minutes, opening_hours, ai_paused, ai_instructions
) on public.merchants to authenticated;

create policy merchants_select_own on public.merchants
  for select to authenticated
  using (owner_user_id = (select auth.uid()));

create policy merchants_update_own on public.merchants
  for update to authenticated
  using (owner_user_id = (select auth.uid()))
  with check (owner_user_id = (select auth.uid()));
-- Pas de politique INSERT/DELETE : création et suppression passent par le backend.

-- ---- products : CRUD complet sur son catalogue --------------------------------
grant select, insert, update, delete on public.products to authenticated;

create policy products_select_own on public.products
  for select to authenticated
  using (merchant_id in (select id from public.merchants where owner_user_id = (select auth.uid())));

create policy products_insert_own on public.products
  for insert to authenticated
  with check (merchant_id in (select id from public.merchants where owner_user_id = (select auth.uid())));

create policy products_update_own on public.products
  for update to authenticated
  using (merchant_id in (select id from public.merchants where owner_user_id = (select auth.uid())))
  with check (merchant_id in (select id from public.merchants where owner_user_id = (select auth.uid())));

create policy products_delete_own on public.products
  for delete to authenticated
  using (merchant_id in (select id from public.merchants where owner_user_id = (select auth.uid())));

-- ---- customers : lecture seule -----------------------------------------------
grant select on public.customers to authenticated;

create policy customers_select_own on public.customers
  for select to authenticated
  using (merchant_id in (select id from public.merchants where owner_user_id = (select auth.uid())));

-- ---- conversations : lecture + pause IA / reprise en main par fil -------------
grant select on public.conversations to authenticated;
grant update (ai_paused, status) on public.conversations to authenticated;

create policy conversations_select_own on public.conversations
  for select to authenticated
  using (merchant_id in (select id from public.merchants where owner_user_id = (select auth.uid())));

create policy conversations_update_own on public.conversations
  for update to authenticated
  using (merchant_id in (select id from public.merchants where owner_user_id = (select auth.uid())))
  with check (merchant_id in (select id from public.merchants where owner_user_id = (select auth.uid())));

-- ---- messages / orders / deliveries : lecture seule ---------------------------
-- (toute écriture passe par le backend : paiement, course, statuts)
grant select on public.messages, public.orders, public.deliveries to authenticated;

create policy messages_select_own on public.messages
  for select to authenticated
  using (merchant_id in (select id from public.merchants where owner_user_id = (select auth.uid())));

create policy orders_select_own on public.orders
  for select to authenticated
  using (merchant_id in (select id from public.merchants where owner_user_id = (select auth.uid())));

create policy deliveries_select_own on public.deliveries
  for select to authenticated
  using (merchant_id in (select id from public.merchants where owner_user_id = (select auth.uid())));

-- ---- merchant_integrations / webhook_events ----------------------------------
-- RLS activé, aucune politique, aucun droit : inaccessibles hors service_role.

-- =============================================================================
-- REALTIME — vue « Live » du dashboard (commandes, coursier, fils de discussion)
-- Les abonnements Realtime respectent les politiques RLS ci-dessus.
-- =============================================================================
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime
      add table public.orders, public.deliveries, public.conversations;
  end if;
end;
$$;
