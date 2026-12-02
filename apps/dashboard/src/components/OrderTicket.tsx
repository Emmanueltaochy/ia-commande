'use client';

import { useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { ago, money, time } from '@/lib/format';
import type { Delivery, DeliveryStatus, Merchant, Order } from '@/lib/types';

/** Les quatre arrêts du trajet d'une course, dans l'ordre. */
const STOPS: Array<{ label: string; reachedFrom: DeliveryStatus[] }> = [
  { label: 'Coursier demandé', reachedFrom: ['pending', 'pickup', 'pickup_complete', 'dropoff', 'delivered'] },
  { label: 'En route vers vous', reachedFrom: ['pickup', 'pickup_complete', 'dropoff', 'delivered'] },
  { label: 'Colis récupéré', reachedFrom: ['pickup_complete', 'dropoff', 'delivered'] },
  { label: 'Livré', reachedFrom: ['delivered'] },
];

export function latestDelivery(order: Order): Delivery | null {
  return (
    [...order.deliveries].sort((a, b) => b.created_at.localeCompare(a.created_at))[0] ?? null
  );
}

function Route({ delivery }: { delivery: Delivery }) {
  const reached = STOPS.map((stop) => stop.reachedFrom.includes(delivery.status));
  const current = reached.lastIndexOf(true);
  return (
    <ol className="grid grid-cols-4" aria-label="Avancement de la livraison">
      {STOPS.map((stop, index) => (
        <li key={stop.label} className="relative pt-5 text-center">
          {index > 0 && (
            <span
              aria-hidden
              className={`absolute top-[5px] right-1/2 h-0.5 w-full ${reached[index] ? 'bg-leaf' : 'bg-rule'}`}
            />
          )}
          <span
            aria-hidden
            className={`absolute top-0 left-1/2 z-10 h-3 w-3 -translate-x-1/2 rounded-full ring-4 ring-ticket ${
              reached[index] ? 'bg-leaf' : 'bg-rule'
            } ${index === current && delivery.status !== 'delivered' ? 'outline-2 outline-offset-2 outline-leaf' : ''}`}
          />
          <span
            className={`block text-xs leading-tight ${
              index === current ? 'font-semibold text-bottle' : reached[index] ? 'text-bottle-soft' : 'text-bottle-soft/60'
            }`}
            aria-current={index === current ? 'step' : undefined}
          >
            {stop.label}
          </span>
        </li>
      ))}
    </ol>
  );
}

export function OrderTicket({
  order,
  merchant,
  now,
  isNew,
  onChanged,
}: {
  order: Order;
  merchant: Merchant;
  now: Date;
  isNew: boolean;
  onChanged: () => void;
}) {
  const delivery = latestDelivery(order);
  const failed = order.status === 'delivery_failed';
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);

  const retry = async () => {
    setRetrying(true);
    setRetryError(null);
    try {
      await api(`/orders/${order.id}/delivery`, { method: 'POST' });
      onChanged();
    } catch (cause) {
      setRetryError(cause instanceof ApiError ? cause.message : 'La relance a échoué. Réessayez.');
    } finally {
      setRetrying(false);
    }
  };

  const eta = delivery?.dropoff_eta ?? order.estimated_dropoff_at;
  const pickupEta = delivery?.pickup_eta;
  const waitingCourier = delivery?.status === 'pending' || delivery?.status === 'pickup';

  return (
    <article
      className={`overflow-hidden rounded-t-xl shadow-[0_1px_0_rgba(18,51,43,0.08),0_8px_20px_-12px_rgba(18,51,43,0.35)] ${
        isNew ? 'ticket-new' : ''
      }`}
      aria-label={`Commande numéro ${order.order_number}`}
    >
      <div className="bg-ticket px-4 pt-4 pb-3">
        <header className="flex items-baseline justify-between gap-3">
          <h3 className="font-display text-3xl leading-none font-semibold tracking-tight">
            n°{order.order_number}
          </h3>
          <p className="text-sm text-bottle-soft">
            {order.paid_at ? `Payée ${ago(order.paid_at, now)}` : ago(order.created_at, now)}
          </p>
        </header>

        <ul className="mt-3 space-y-1">
          {order.items.map((item) => (
            <li key={item.product_id} className="flex gap-2.5 leading-snug">
              <span className="w-7 shrink-0 font-display text-lg leading-snug font-semibold">
                {item.quantity}×
              </span>
              <span className="font-medium">{item.name}</span>
            </li>
          ))}
        </ul>

        {order.requires_age_check && (
          <p className="mt-3 inline-block rounded-md bg-amber-tint px-2 py-1 text-sm font-medium">
            Alcool : pièce d’identité contrôlée à la remise
          </p>
        )}

        <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-sm">
          <dt className="text-bottle-soft">Pour</dt>
          <dd className="font-medium">{order.dropoff_name ?? 'Client'}</dd>
          <dt className="text-bottle-soft">Adresse</dt>
          <dd>
            {order.dropoff_address}
            {order.dropoff_notes ? ` (${order.dropoff_notes})` : ''}
          </dd>
          <dt className="text-bottle-soft">Total</dt>
          <dd>
            {money(order.total_cents, order.currency)}, dont {money(order.delivery_fee_cents, order.currency)} de
            livraison
          </dd>
        </dl>
      </div>

      <div className="ticket-perforation" aria-hidden />

      <div className={`px-4 pt-1 pb-4 ${failed ? 'bg-tomato-tint' : 'bg-ticket'}`}>
        {failed ? (
          <>
            <p className="pt-2 font-semibold text-tomato">Aucun coursier n’a pu être réservé</p>
            <p className="mt-1 text-sm">
              Le client a payé et a été prévenu. Relancez la course, ou contactez-le.
            </p>
            <button
              type="button"
              onClick={() => void retry()}
              disabled={retrying}
              className="mt-3 rounded-full bg-tomato px-4 py-2 text-sm font-medium text-white disabled:opacity-60"
            >
              {retrying ? 'Relance en cours…' : 'Relancer la course'}
            </button>
            {retryError && (
              <p role="alert" className="mt-2 text-sm text-tomato">
                {retryError}
              </p>
            )}
          </>
        ) : delivery ? (
          <>
            <Route delivery={delivery} />
            <p className="mt-3 text-sm">
              {delivery.status === 'delivered' && order.delivered_at
                ? `Livrée à ${time(order.delivered_at, merchant.timezone)}`
                : waitingCourier && pickupEta
                  ? `${delivery.courier_name ?? 'Le coursier'} arrive à la boutique vers ${time(pickupEta, merchant.timezone)}`
                  : eta
                    ? `Chez le client vers ${time(eta, merchant.timezone)}`
                    : 'Recherche d’un coursier en cours'}
              {delivery.courier_name && !(waitingCourier && pickupEta) && delivery.status !== 'delivered'
                ? `, avec ${delivery.courier_name}`
                : ''}
            </p>
            {delivery.tracking_url && delivery.status !== 'delivered' && (
              <a
                href={delivery.tracking_url}
                target="_blank"
                rel="noreferrer"
                className="mt-1 inline-block text-sm font-medium underline underline-offset-4"
              >
                Suivre le coursier
              </a>
            )}
          </>
        ) : (
          <p className="pt-2 text-sm text-bottle-soft">Paiement reçu, réservation du coursier en cours.</p>
        )}
      </div>
    </article>
  );
}
