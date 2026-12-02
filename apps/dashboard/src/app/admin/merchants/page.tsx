'use client';

import { useEffect, useMemo, useState } from 'react';
import { Notice } from '@/components/ui';
import { api } from '@/lib/api';
import type { AdminMerchant } from '@/lib/adminTypes';
import { money } from '@/lib/format';

const STATUS: Record<string, string> = { trialing: 'Essai', active: 'Abonnée', past_due: 'Impayé', canceled: 'Résiliée' };
const day = (iso: string | null) => (iso ? new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(iso)) : 'Jamais');

type Filter = 'all' | 'active' | 'trialing' | 'canceled' | 'stuck';
const FILTERS: Array<[Filter, string]> = [['all', 'Toutes'], ['active', 'Abonnées'], ['trialing', 'À l’essai'], ['stuck', 'Configuration incomplète'], ['canceled', 'Résiliées']];

const isConfigured = (m: AdminMerchant) => (m.has_whatsapp || m.has_instagram) && m.has_delivery && m.has_payments && m.products > 0;

export default function AdminMerchantsPage() {
  const [merchants, setMerchants] = useState<AdminMerchant[] | null>(null);
  const [error, setError] = useState(false);
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');

  useEffect(() => {
    api<{ merchants: AdminMerchant[] }>('/admin/merchants')
      .then((result) => setMerchants(result.merchants))
      .catch(() => setError(true));
  }, []);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return (merchants ?? []).filter((m) => {
      if (needle && !`${m.name} ${m.contact_email ?? ''}`.toLowerCase().includes(needle)) return false;
      if (filter === 'active') return m.subscription_status === 'active' || m.subscription_status === 'past_due';
      if (filter === 'trialing') return m.subscription_status === 'trialing';
      if (filter === 'canceled') return m.subscription_status === 'canceled';
      if (filter === 'stuck') return m.subscription_status !== 'canceled' && !isConfigured(m);
      return true;
    });
  }, [merchants, filter, query]);

  return (
    <>
      <h1 className="font-display text-4xl font-semibold tracking-tight">Boutiques</h1>
      <p className="mt-2 max-w-2xl text-bottle-soft">Classées par volume encaissé sur 30 jours. Chaque montant est dans la devise de la boutique.</p>

      <div className="mt-5 flex flex-wrap items-center gap-3">
        <div role="group" aria-label="Filtrer les boutiques" className="flex flex-wrap gap-1">
          {FILTERS.map(([key, label]) => (
            <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)} className={`rounded-full px-3.5 py-1.5 text-sm font-medium ${filter === key ? 'bg-bottle text-white' : 'bg-ticket hover:ring-1 hover:ring-bottle'}`}>
              {label}
            </button>
          ))}
        </div>
        <label className="ml-auto text-sm">
          <span className="sr-only">Rechercher une boutique</span>
          <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Nom ou e-mail" className="rounded-lg border border-rule bg-white px-3 py-1.5" />
        </label>
      </div>

      {error && <div className="mt-4"><Notice tone="error">Impossible de charger les boutiques. Rechargez la page.</Notice></div>}
      {merchants === null && !error && <p className="mt-6 text-bottle-soft">Chargement…</p>}
      {merchants && visible.length === 0 && <p className="mt-6 text-bottle-soft">Aucune boutique ne correspond.</p>}

      {visible.length > 0 && (
        <div className="mt-4 overflow-x-auto rounded-xl bg-ticket">
          <table className="w-full min-w-[980px] text-left text-sm">
            <thead className="text-bottle-soft">
              <tr>
                <th className="px-4 py-3 font-medium">Boutique</th>
                <th className="px-3 py-3 font-medium">Offre</th>
                <th className="px-3 py-3 font-medium">Configuration</th>
                <th className="px-3 py-3 text-right font-medium">Commandes, 30 j</th>
                <th className="px-3 py-3 text-right font-medium">Volume, 30 j</th>
                <th className="px-3 py-3 text-right font-medium">Commissions, 30 j</th>
                <th className="px-3 py-3 text-right font-medium">Volume total</th>
                <th className="px-4 py-3 font-medium">Dernière commande</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((m) => {
                const missing = [!(m.has_whatsapp || m.has_instagram) && 'messagerie', !m.has_delivery && 'Uber', !m.has_payments && 'paiements', m.products === 0 && 'catalogue'].filter(Boolean);
                return (
                  <tr key={m.id} className="border-t border-rule align-top">
                    <td className="px-4 py-3">
                      <p className="font-medium">{m.name}</p>
                      <p className="text-bottle-soft">{m.country}, inscrite le {day(m.created_at)}</p>
                      {m.contact_email && <p className="text-bottle-soft">{m.contact_email}</p>}
                    </td>
                    <td className="px-3 py-3">
                      <p className="font-medium capitalize">{m.plan}</p>
                      <span className={`mt-1 inline-block rounded-full px-2 py-0.5 text-xs font-medium ${m.subscription_status === 'active' ? 'bg-leaf-tint' : m.subscription_status === 'trialing' ? 'bg-zinc-counter' : m.subscription_status === 'past_due' ? 'bg-amber-tint' : 'bg-tomato-tint text-tomato'}`}>
                        {STATUS[m.subscription_status] ?? m.subscription_status}
                      </span>
                    </td>
                    <td className="px-3 py-3">
                      {missing.length === 0 ? 'Complète' : <span>Manque : {missing.join(', ')}</span>}
                      {m.ai_paused && <p className="text-bottle-soft">IA en pause</p>}
                    </td>
                    <td className="px-3 py-3 text-right">{m.orders_30d.toLocaleString('fr-FR')}</td>
                    <td className="px-3 py-3 text-right font-medium">{money(m.gmv_30d, m.currency)}</td>
                    <td className="px-3 py-3 text-right">{money(m.fees_30d, m.currency)}</td>
                    <td className="px-3 py-3 text-right">{money(m.gmv_total, m.currency)}</td>
                    <td className="px-4 py-3">{day(m.last_order_at)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
