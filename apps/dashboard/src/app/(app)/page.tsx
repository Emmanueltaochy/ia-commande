'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '@/components/AppProvider';
import { OrderTicket } from '@/components/OrderTicket';
import { SetupChecklist } from '@/components/SetupChecklist';
import { isToday, money, plural } from '@/lib/format';
import { getSupabase } from '@/lib/supabase';
import type { Order } from '@/lib/types';

const REFRESH_MS = 30_000;

interface Column {
  key: string;
  title: string;
  empty: string;
  orders: Order[];
}

export default function LiveOrdersPage() {
  const { merchant } = useApp();
  const [orders, setOrders] = useState<Order[] | null>(null);
  const [error, setError] = useState(false);
  const [now, setNow] = useState(() => new Date());
  const known = useRef<Set<string> | null>(null);
  const [fresh, setFresh] = useState<Set<string>>(new Set());

  const load = useCallback(async () => {
    const since = new Date(Date.now() - 36 * 3600 * 1000).toISOString();
    const { data, error: queryError } = await getSupabase()
      .from('orders')
      .select('*, deliveries(*)')
      .eq('merchant_id', merchant.id)
      .gte('created_at', since)
      .order('created_at', { ascending: false })
      .limit(200);
    if (queryError) {
      setError(true);
      return;
    }
    const list = (data ?? []) as Order[];
    // Repère les tickets apparus depuis le dernier chargement pour les faire « tomber » sur le comptoir.
    const visible = list.filter((order) => order.status !== 'awaiting_payment').map((order) => order.id);
    if (known.current) {
      const arrived = visible.filter((id) => !known.current!.has(id));
      if (arrived.length) setFresh(new Set(arrived));
    }
    known.current = new Set(visible);
    setError(false);
    setOrders(list);
    setNow(new Date());
  }, [merchant.id]);

  useEffect(() => {
    void load();
    const supabase = getSupabase();
    // Temps réel : une commande payée ou un coursier qui avance rafraîchit le comptoir aussitôt.
    const channel = supabase
      .channel(`comptoir-${merchant.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'orders', filter: `merchant_id=eq.${merchant.id}` }, () => void load())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'deliveries', filter: `merchant_id=eq.${merchant.id}` }, () => void load())
      .subscribe();
    // Filet de sécurité si la connexion temps réel tombe.
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => {
      clearInterval(timer);
      void supabase.removeChannel(channel);
    };
  }, [load, merchant.id]);

  const view = useMemo(() => {
    const list = orders ?? [];
    const toPrepare = list
      .filter((order) => ['paid', 'delivery_requested', 'delivery_failed'].includes(order.status))
      .sort((a, b) => (a.paid_at ?? a.created_at).localeCompare(b.paid_at ?? b.created_at)); // la plus ancienne d'abord
    const onTheWay = list.filter((order) => order.status === 'in_delivery');
    const delivered = list.filter(
      (order) => order.status === 'delivered' && isToday(order.delivered_at ?? order.created_at, merchant.timezone, now),
    );
    const awaitingPayment = list.filter((order) => order.status === 'awaiting_payment').length;
    const paidToday = list.filter(
      (order) =>
        order.paid_at &&
        isToday(order.paid_at, merchant.timezone, now) &&
        !['canceled', 'refunded'].includes(order.status),
    );
    const failed = toPrepare.filter((order) => order.status === 'delivery_failed').length;
    return {
      columns: [
        { key: 'prepare', title: 'À préparer', empty: 'Rien à préparer pour l’instant.', orders: toPrepare },
        { key: 'way', title: 'En route', empty: 'Aucun coursier en chemin.', orders: onTheWay },
        { key: 'done', title: 'Livrées aujourd’hui', empty: 'Pas encore de livraison aujourd’hui.', orders: delivered },
      ] satisfies Column[],
      awaitingPayment,
      failed,
      revenueCents: paidToday.reduce((sum, order) => sum + order.total_cents, 0),
      paidCount: paidToday.length,
    };
  }, [orders, merchant.timezone, now]);

  if (orders === null) {
    return error ? (
      <p role="alert" className="text-tomato">
        Impossible de charger les commandes. Vérifiez votre connexion : nouvel essai automatique dans 30 secondes.
      </p>
    ) : (
      <p className="text-bottle-soft">Chargement des commandes…</p>
    );
  }

  const [prepare] = view.columns;
  const headline =
    prepare!.orders.length === 0
      ? 'Le comptoir est à jour.'
      : `${plural(prepare!.orders.length, 'commande', 'commandes')} à préparer.`;

  return (
    <>
      <SetupChecklist />
      <section aria-live="polite">
        <h1 className="max-w-3xl font-display text-4xl leading-[1.05] font-semibold tracking-tight sm:text-5xl">
          {headline}
        </h1>
        <p className="mt-3 max-w-2xl text-lg text-bottle-soft">
          Aujourd’hui : {plural(view.paidCount, 'commande payée', 'commandes payées')},{' '}
          <span className="font-semibold text-bottle">{money(view.revenueCents, merchant.currency)}</span>{' '}
          encaissés.
          {view.awaitingPayment > 0 &&
            ` ${plural(view.awaitingPayment, 'client a reçu son lien de paiement et n’a pas encore payé', 'clients ont reçu leur lien de paiement et n’ont pas encore payé')}.`}
        </p>
        {view.failed > 0 && (
          <p role="alert" className="mt-3 inline-block rounded-lg bg-tomato-tint px-3.5 py-2 font-medium text-tomato">
            {plural(view.failed, 'commande payée attend', 'commandes payées attendent')} un coursier : relancez la course
            ci-dessous.
          </p>
        )}
        {error && (
          <p role="status" className="mt-3 text-sm text-tomato">
            Connexion instable : les commandes affichées peuvent dater de quelques instants.
          </p>
        )}
      </section>

      <div className="mt-8 grid gap-x-6 gap-y-10 lg:grid-cols-3">
        {view.columns.map((column) => (
          <section key={column.key} aria-labelledby={`col-${column.key}`}>
            <h2
              id={`col-${column.key}`}
              className="flex items-baseline gap-2 border-b-2 border-bottle pb-2 font-display text-xl font-semibold"
            >
              {column.title}
              <span className="text-base font-normal text-bottle-soft">{column.orders.length}</span>
            </h2>
            {column.orders.length === 0 ? (
              <p className="mt-4 text-bottle-soft">{column.empty}</p>
            ) : (
              <div className="mt-4 space-y-5">
                {column.orders.map((order) => (
                  <OrderTicket
                    key={order.id}
                    order={order}
                    merchant={merchant}
                    now={now}
                    isNew={fresh.has(order.id)}
                    onChanged={() => void load()}
                  />
                ))}
              </div>
            )}
          </section>
        ))}
      </div>
    </>
  );
}
