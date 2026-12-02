/**
 * Types de l'API Uber Direct (DaaS) — https://developer.uber.com/docs/deliveries
 * Seuls les champs que nous utilisons sont typés ; Uber en renvoie davantage.
 */
import type { Currency, DeliveryStatus } from './database.js';

// ----------------------------------------------------------------------------
// Authentification
// ----------------------------------------------------------------------------
export interface UberCredentials {
  customerId: string;
  clientId: string;
  clientSecret: string;
}

export interface UberTokenResponse {
  access_token: string;
  /** Durée de vie en secondes (30 jours à ce jour). */
  expires_in: number;
  token_type: string;
  scope: string;
}

// ----------------------------------------------------------------------------
// Charges utiles brutes de l'API
// ----------------------------------------------------------------------------
/** Adresse structurée ; Uber l'attend sérialisée en chaîne JSON. */
export interface UberStructuredAddress {
  street_address: string[];
  city: string;
  state?: string;
  zip_code: string;
  country: string;
}

export interface UberQuoteRequest {
  pickup_address: string;
  dropoff_address: string;
  pickup_latitude?: number;
  pickup_longitude?: number;
  dropoff_latitude?: number;
  dropoff_longitude?: number;
  pickup_phone_number?: string;
  dropoff_phone_number?: string;
  pickup_ready_dt?: string;
  manifest_total_value?: number;
  external_store_id?: string;
}

export interface UberQuoteResponse {
  kind: 'delivery_quote';
  id: string;
  created: string;
  expires: string;
  /** Montant en centimes. */
  fee: number;
  currency: string;
  currency_type?: string;
  dropoff_eta: string;
  /** Durée totale estimée, en minutes. */
  duration: number;
  /** Délai estimé avant la récupération, en minutes. */
  pickup_duration: number;
  dropoff_deadline?: string;
}

export type UberItemSize = 'small' | 'medium' | 'large' | 'xlarge';

export interface UberManifestItem {
  name: string;
  quantity: number;
  size?: UberItemSize;
  /** Prix unitaire en centimes. */
  price?: number;
}

export interface UberVerificationRequirement {
  signature?: boolean;
  picture?: boolean;
  pincode?: { enabled: boolean };
  identification?: { min_age: number };
}

export interface UberDeliveryRequest {
  quote_id?: string;
  pickup_name: string;
  pickup_address: string;
  pickup_phone_number: string;
  pickup_latitude?: number;
  pickup_longitude?: number;
  pickup_notes?: string;
  dropoff_name: string;
  dropoff_address: string;
  dropoff_phone_number: string;
  dropoff_latitude?: number;
  dropoff_longitude?: number;
  dropoff_notes?: string;
  manifest_items: UberManifestItem[];
  manifest_total_value?: number;
  manifest_reference?: string;
  dropoff_verification?: UberVerificationRequirement;
  undeliverable_action?: 'return' | 'leave_at_door' | 'discard';
  external_id?: string;
  idempotency_key?: string;
  test_specifications?: {
    robo_courier_specification: { mode: 'auto' | 'custom' };
  };
}

export interface UberCourier {
  name?: string;
  phone_number?: string;
  vehicle_type?: string;
  img_href?: string;
  location?: { lat: number; lng: number };
}

export interface UberDeliveryResponse {
  id: string;
  quote_id?: string;
  external_id?: string;
  status: DeliveryStatus | string;
  complete?: boolean;
  fee?: number;
  currency?: string;
  tracking_url?: string;
  courier?: UberCourier | null;
  courier_imminent?: boolean;
  pickup_eta?: string | null;
  dropoff_eta?: string | null;
  undeliverable_reason?: string | null;
  live_mode?: boolean;
}

export interface UberErrorBody {
  kind?: 'error';
  code?: string;
  message?: string;
  metadata?: unknown;
}

// ----------------------------------------------------------------------------
// Webhooks
// ----------------------------------------------------------------------------
export interface UberWebhookEvent {
  /** Identifiant unique de l'événement (clé d'idempotence). */
  id: string;
  kind: 'event.delivery_status' | 'event.courier_update' | 'event.refund_request' | string;
  created?: string;
  customer_id?: string;
  delivery_id?: string;
  status?: string;
  live_mode?: boolean;
  data?: UberDeliveryResponse;
}

// ----------------------------------------------------------------------------
// Modèle normalisé exposé au reste de l'application
// ----------------------------------------------------------------------------
export interface DeliveryLocation {
  /** Adresse postale en clair, ou adresse structurée si on l'a. */
  address: string | UberStructuredAddress;
  latitude?: number | null;
  longitude?: number | null;
}

export interface CreateDeliveryQuoteInput {
  pickup: DeliveryLocation;
  dropoff: DeliveryLocation;
  /** Heure à laquelle le colis sera prêt (défaut : maintenant). */
  pickupReadyAt?: Date;
  /** Valeur du panier en centimes. */
  manifestTotalValueCents?: number;
}

export interface DeliveryQuote {
  quoteId: string;
  feeCents: number;
  currency: Currency;
  expiresAt: string;
  dropoffEta: string;
  durationMinutes: number;
  pickupDurationMinutes: number;
}

export interface DeliveryContact extends DeliveryLocation {
  name: string;
  /** Format E.164. */
  phone: string;
  notes?: string | null;
}

export interface CreateDeliveryInput {
  /** Identifiant de notre commande : sert de `external_id` et de clé d'idempotence. */
  orderId: string;
  /** Référence lisible affichée au coursier (ex. « Commande n°42 »). */
  reference?: string;
  quoteId?: string | null;
  pickup: DeliveryContact;
  dropoff: DeliveryContact;
  items: Array<{ name: string; quantity: number; unitPriceCents?: number; size?: UberItemSize }>;
  manifestTotalValueCents?: number;
  /** Alcool : âge minimum vérifié sur pièce d'identité à la remise. */
  minAge?: number;
}

export interface Delivery {
  uberDeliveryId: string;
  quoteId: string | null;
  status: DeliveryStatus;
  feeCents: number | null;
  currency: Currency | null;
  trackingUrl: string | null;
  courierName: string | null;
  courierPhone: string | null;
  courierVehicleType: string | null;
  pickupEta: string | null;
  dropoffEta: string | null;
  raw: UberDeliveryResponse;
}
