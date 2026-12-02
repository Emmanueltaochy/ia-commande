'use client';

import { useEffect, useState } from 'react';
import { useApp } from '@/components/AppProvider';
import { api, ApiError } from '@/lib/api';

interface PaymentStatus {
  connected: boolean;
  chargesEnabled: boolean;
  payoutsEnabled: boolean;
}

export default function PaymentsPage() {
  const { refreshMerchant } = useApp();
  const [status, setStatus] = useState<PaymentStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);

  useEffect(() => {
    api<PaymentStatus>('/payments/status')
      .then((result) => {
        setStatus(result);
        void refreshMerchant();
      })
      .catch((cause: unknown) =>
        setError(cause instanceof ApiError ? cause.message : 'Impossible de lire l’état de vos paiements.'),
      );
    // Lecture unique à l'ouverture de la page (y compris au retour du formulaire Stripe).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openStripe = async () => {
    setOpening(true);
    setError(null);
    try {
      const { url } = await api<{ url: string }>('/payments/onboarding', { method: 'POST' });
      window.location.assign(url);
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : 'Impossible d’ouvrir Stripe. Réessayez.');
      setOpening(false);
    }
  };

  const ready = status?.chargesEnabled && status.payoutsEnabled;
  const title = !status
    ? 'Paiements'
    : ready
      ? 'Vos paiements sont actifs.'
      : status.connected
        ? 'Il reste des informations à fournir à Stripe.'
        : 'Activez l’encaissement de vos commandes.';

  return (
    <div className="max-w-2xl">
      <h1 className="font-display text-4xl leading-tight font-semibold tracking-tight">{title}</h1>

      {!status && !error && <p className="mt-4 text-bottle-soft">Lecture de votre compte Stripe…</p>}

      {status && (
        <>
          <p className="mt-3 text-lg text-bottle-soft">
            {ready
              ? 'Vos clients paient par carte dans la conversation. Le montant du panier et de la livraison vous est reversé par Stripe, moins la commission Click-to-Deliver.'
              : status.connected
                ? 'Tant que votre dossier n’est pas complet, l’IA ne peut pas envoyer de lien de paiement à vos clients.'
                : 'Stripe vérifie votre identité et vos coordonnées bancaires, puis vous reverse chaque commande. Comptez une dizaine de minutes.'}
          </p>

          <ul className="mt-6 divide-y divide-rule rounded-xl bg-ticket">
            {[
              { label: 'Compte Stripe créé', done: status.connected },
              { label: 'Paiements par carte acceptés', done: status.chargesEnabled },
              { label: 'Virements vers votre banque', done: status.payoutsEnabled },
            ].map((row) => (
              <li key={row.label} className="flex items-center justify-between gap-4 px-4 py-3">
                <span className="font-medium">{row.label}</span>
                <span
                  className={`rounded-full px-3 py-1 text-sm font-medium ${
                    row.done ? 'bg-leaf-tint text-bottle' : 'bg-amber-tint text-bottle'
                  }`}
                >
                  {row.done ? 'Actif' : 'À faire'}
                </span>
              </li>
            ))}
          </ul>

          {!ready && (
            <button
              type="button"
              onClick={() => void openStripe()}
              disabled={opening}
              className="mt-6 rounded-full bg-bottle px-5 py-3 font-medium text-white disabled:opacity-60"
            >
              {opening
                ? 'Ouverture de Stripe…'
                : status.connected
                  ? 'Compléter mon dossier Stripe'
                  : 'Créer mon compte Stripe'}
            </button>
          )}
        </>
      )}

      {error && (
        <p role="alert" className="mt-4 rounded-lg bg-tomato-tint px-3.5 py-2.5 text-tomato">
          {error}
        </p>
      )}
    </div>
  );
}
