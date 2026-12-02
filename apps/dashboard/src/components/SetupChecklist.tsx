'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import type { SetupStatus } from '@/lib/types';

const STEPS: Array<{ key: keyof SetupStatus; label: string; detail: string; href: string }> = [
  { key: 'catalog', label: 'Importer votre catalogue', detail: 'L’IA ne vend que ce qui y figure.', href: '/catalog' },
  { key: 'whatsapp', label: 'Relier WhatsApp ou Instagram', detail: 'Pour recevoir les messages de vos clients.', href: '/settings/channels' },
  { key: 'delivery', label: 'Relier Uber Direct', detail: 'Pour envoyer un coursier après chaque paiement.', href: '/settings/delivery' },
  { key: 'payments', label: 'Activer les paiements', detail: 'Pour encaisser par carte dans la conversation.', href: '/settings/payments' },
  { key: 'shop', label: 'Compléter l’adresse de retrait', detail: 'Le coursier en a besoin.', href: '/settings/shop' },
];

/** Étapes restantes avant la première commande. Disparaît une fois tout configuré. */
export function SetupChecklist() {
  const [status, setStatus] = useState<SetupStatus | null>(null);

  useEffect(() => {
    api<SetupStatus>('/setup')
      .then(setStatus)
      .catch(() => undefined); // facultatif : le comptoir reste utilisable sans cette aide
  }, []);

  if (!status) return null;
  const remaining = STEPS.filter((step) => !status[step.key]);
  if (remaining.length === 0) return null;
  const done = STEPS.length - remaining.length;

  return (
    <section aria-labelledby="setup-title" className="mb-10 rounded-xl bg-ticket p-5 sm:p-6">
      <h2 id="setup-title" className="font-display text-2xl font-semibold">
        Encore {remaining.length} {remaining.length > 1 ? 'étapes' : 'étape'} avant votre première commande
      </h2>
      <p className="mt-1 text-bottle-soft">
        {done} sur {STEPS.length} terminées. Tant qu’il en reste, l’IA ne peut pas mener une commande jusqu’au bout.
      </p>
      <ol className="mt-4 divide-y divide-rule">
        {STEPS.map((step) => {
          const complete = status[step.key];
          return (
            <li key={step.key} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-3">
              <div className={complete ? 'text-bottle-soft' : ''}>
                <p className={`font-medium ${complete ? 'line-through' : ''}`}>{step.label}</p>
                {!complete && <p className="text-sm text-bottle-soft">{step.detail}</p>}
              </div>
              {complete ? (
                <span className="rounded-full bg-leaf-tint px-3 py-1 text-sm font-medium">Fait</span>
              ) : (
                <Link href={step.href} className="rounded-full bg-bottle px-4 py-1.5 text-sm font-medium text-white">
                  Configurer
                </Link>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
