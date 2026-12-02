'use client';

import { useEffect, useState } from 'react';
import { useApp } from '@/components/AppProvider';
import { Notice } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import type { Currency } from '@/lib/types';

type PlanKey = 'starter' | 'pro';

/** Grille tarifaire affichée. Les montants facturés sont ceux configurés dans Stripe. */
const PLANS: Record<PlanKey, { name: string; price: Record<Currency, string>; included: number; overage: Record<Currency, string>; fee: string; features: string[] }> = {
  starter: {
    name: 'Starter',
    price: { EUR: '129 € HT', CHF: '179 CHF HT' },
    included: 100,
    overage: { EUR: '1,20 €', CHF: '1,50 CHF' },
    fee: '1,5 %',
    features: ['IA sur WhatsApp et Instagram, texte et notes vocales', 'Import du catalogue par IA'],
  },
  pro: {
    name: 'Pro',
    price: { EUR: '229 € HT', CHF: '299 CHF HT' },
    included: 300,
    overage: { EUR: '0,90 €', CHF: '1,10 CHF' },
    fee: '1,0 %',
    features: ['Tout Starter', 'Lecture des photos et des listes', 'Vente additionnelle', 'Relance des paniers abandonnés'],
  },
};

const STATUS_LABEL = {
  trialing: 'Période d’essai',
  active: 'Abonnement actif',
  past_due: 'Paiement en retard',
  canceled: 'Abonnement résilié',
} as const;

export default function BillingPage() {
  const { merchant, refreshMerchant } = useApp();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const subscribed = merchant.subscription_status === 'active' || merchant.subscription_status === 'past_due';

  useEffect(() => {
    // Au retour de Stripe, l'abonnement est confirmé par webhook : on relit la boutique.
    void refreshMerchant();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const go = async (key: string, path: string, body?: object) => {
    setBusy(key);
    setError(null);
    try {
      const { url } = await api<{ url: string }>(path, { method: 'POST', json: body });
      window.location.assign(url);
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : 'Impossible d’ouvrir Stripe. Réessayez.');
      setBusy(null);
    }
  };

  return (
    <div className="max-w-3xl">
      <h1 className="font-display text-4xl font-semibold tracking-tight">Abonnement</h1>
      <p className="mt-2 text-lg">
        <span className="font-semibold">{STATUS_LABEL[merchant.subscription_status]}</span>
        {subscribed && merchant.plan !== 'multi' && `, offre ${PLANS[merchant.plan].name}`}
        {merchant.plan === 'multi' && ', offre Multi-boutiques'}.
      </p>

      {merchant.subscription_status === 'past_due' && (
        <div className="mt-4">
          <Notice tone="warning">Votre dernier paiement a échoué. Mettez à jour votre carte pour éviter l’interruption du service.</Notice>
        </div>
      )}
      {merchant.subscription_status === 'canceled' && (
        <div className="mt-4">
          <Notice tone="error">Sans abonnement, l’IA ne répond plus à vos clients. Choisissez une offre pour la réactiver.</Notice>
        </div>
      )}

      <div className="mt-8 grid gap-5 sm:grid-cols-2">
        {(Object.keys(PLANS) as PlanKey[]).map((key) => {
          const plan = PLANS[key];
          const current = subscribed && merchant.plan === key;
          return (
            <section key={key} aria-labelledby={`plan-${key}`} className={`rounded-xl bg-ticket p-5 ${current ? 'ring-2 ring-leaf' : ''}`}>
              <h2 id={`plan-${key}`} className="font-display text-2xl font-semibold">{plan.name}</h2>
              <p className="mt-1 font-display text-3xl font-semibold">
                {plan.price[merchant.currency]} <span className="text-base font-normal text-bottle-soft">par mois</span>
              </p>
              <ul className="mt-4 space-y-1.5 text-sm">
                {plan.features.map((feature) => (
                  <li key={feature}>{feature}</li>
                ))}
                <li>{plan.included} commandes incluses, puis {plan.overage[merchant.currency]} par commande</li>
                <li>{plan.fee} du panier encaissé</li>
              </ul>
              {current ? (
                <p className="mt-5 font-medium">Votre offre actuelle</p>
              ) : (
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void go(key, '/billing/checkout', { plan: key })}
                  className="mt-5 rounded-full bg-bottle px-5 py-2.5 font-medium text-white disabled:opacity-55"
                >
                  {busy === key ? 'Ouverture de Stripe…' : subscribed ? `Passer à ${plan.name}` : `Choisir ${plan.name}`}
                </button>
              )}
            </section>
          );
        })}
      </div>

      <p className="mt-6 text-bottle-soft">
        Plusieurs boutiques ou une franchise ? L’offre Multi-boutiques se met en place avec nous, sur devis.
      </p>

      {subscribed && (
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => void go('portal', '/billing/portal')}
          className="mt-6 rounded-full px-5 py-2.5 font-medium ring-1 ring-bottle disabled:opacity-55"
        >
          {busy === 'portal' ? 'Ouverture de Stripe…' : 'Gérer ma carte, mes factures ou résilier'}
        </button>
      )}
      {error && (
        <div className="mt-4">
          <Notice tone="error">{error}</Notice>
        </div>
      )}
    </div>
  );
}
