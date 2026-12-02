'use client';

import { useEffect, useState } from 'react';
import { useAdmin } from '@/components/AdminProvider';
import { ColumnChart, FunnelChart, LineChart, type Point } from '@/components/charts';
import { api } from '@/lib/api';
import type { AdminHistoryDay, AdminOverview } from '@/lib/adminTypes';
import { money, plural } from '@/lib/format';
import type { Currency } from '@/lib/types';

const shortDay = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const longDay = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const monthLabel = new Intl.DateTimeFormat('fr-FR', { month: 'short', year: '2-digit', timeZone: 'UTC' });
const count = (value: number) => Math.round(value).toLocaleString('fr-FR');
const percent = (value: number) => `${(value * 100).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} %`;

function trend(current: number, previous: number): string | null {
  if (previous <= 0) return null;
  const change = (current - previous) / previous;
  return `${change >= 0 ? '+' : '−'}${Math.abs(change * 100).toLocaleString('fr-FR', { maximumFractionDigits: 0 })} % par rapport aux 30 jours précédents`;
}

function dailyPoints(overview: AdminOverview, currency: Currency, field: 'gmv' | 'orders'): Point[] {
  const rows = overview.daily.filter((row) => row.currency === currency);
  return rows.map((row, index) => {
    const date = new Date(`${row.day}T00:00:00Z`);
    return { label: longDay.format(date), tick: index % 15 === 0 ? shortDay.format(date) : undefined, value: row[field] };
  });
}

function Fact({ label, value, note }: { label: string; value: string; note?: string | null }) {
  return (
    <div className="border-t border-rule py-3">
      <dt className="text-sm text-bottle-soft">{label}</dt>
      <dd className="font-display text-2xl font-semibold">{value}</dd>
      {note && <p className="text-sm text-bottle-soft">{note}</p>}
    </div>
  );
}

export default function AdminOverviewPage() {
  const { overview } = useAdmin();
  const [history, setHistory] = useState<AdminHistoryDay[] | null>(null);

  useEffect(() => {
    api<{ days: AdminHistoryDay[] }>('/admin/history')
      .then((result) => setHistory(result.days))
      .catch(() => setHistory([]));
  }, []);

  const { merchants, funnel_30d: funnel, operations } = overview;
  const subscribers = merchants.active + merchants.past_due;
  const currencies = [...new Set([...overview.revenue.map((item) => item.currency), ...overview.by_currency.map((item) => item.currency)])].sort();
  const alerts = [
    operations.orders_awaiting_courier > 0 && `${plural(operations.orders_awaiting_courier, 'commande payée attend', 'commandes payées attendent')} un coursier`,
    operations.subscriptions_past_due > 0 && `${plural(operations.subscriptions_past_due, 'abonnement est', 'abonnements sont')} en retard de paiement`,
    operations.webhooks_failed_7d > 0 && `${plural(operations.webhooks_failed_7d, 'notification externe a échoué', 'notifications externes ont échoué')} cette semaine`,
  ].filter(Boolean) as string[];

  return (
    <div className="space-y-10">
      <section>
        <h1 className="max-w-4xl font-display text-4xl leading-[1.05] font-semibold tracking-tight sm:text-5xl">
          {plural(subscribers, 'boutique abonnée', 'boutiques abonnées')}, {plural(merchants.trialing, 'à l’essai', 'à l’essai')}.
        </h1>
        <p className="mt-3 max-w-3xl text-lg text-bottle-soft">
          {plural(merchants.total, 'boutique inscrite', 'boutiques inscrites')} au total, dont {merchants.new_30d} ces 30 derniers jours.{' '}
          {plural(merchants.active_30d, 'a encaissé', 'ont encaissé')} au moins une commande sur la période.
        </p>
        {alerts.length > 0 && (
          <ul role="alert" className="mt-4 inline-block space-y-1 rounded-lg bg-tomato-tint px-3.5 py-2.5 font-medium text-tomato">
            {alerts.map((alert) => (
              <li key={alert}>{alert}</li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="revenue-title">
        <h2 id="revenue-title" className="border-b-2 border-bottle pb-2 font-display text-2xl font-semibold">Revenu de la plateforme</h2>
        <p className="mt-2 max-w-3xl text-sm text-bottle-soft">
          Les abonnements sont estimés au prix catalogue : les montants réellement facturés (remises, codes promo) sont dans
          Stripe. Chaque devise est suivie séparément, sans conversion.
          {overview.customPlanSubscribers > 0 && ` ${plural(overview.customPlanSubscribers, 'abonnement sur devis n’est', 'abonnements sur devis ne sont')} pas dans ces montants.`}
        </p>
        {currencies.length === 0 && <p className="mt-4 text-bottle-soft">Aucun revenu pour l’instant : pas encore d’abonné ni de commande encaissée.</p>}
        <div className="mt-4 grid gap-8 md:grid-cols-2">
          {currencies.map((currency) => {
            const revenue = overview.revenue.find((item) => item.currency === currency);
            const volume = overview.by_currency.find((item) => item.currency === currency);
            const mrr = revenue?.mrrSubscriptions ?? 0;
            return (
              <div key={currency}>
                <h3 className="font-display text-xl font-semibold">{currency === 'EUR' ? 'France et Belgique, en euros' : 'Suisse, en francs'}</h3>
                <dl className="mt-2 grid grid-cols-2 gap-x-6">
                  <Fact label="Revenu récurrent mensuel" value={money(mrr, currency)} note={`${plural(revenue?.subscribers ?? 0, 'abonné', 'abonnés')}, soit ${money(mrr * 12, currency)} par an`} />
                  <Fact label="Commissions, 30 jours" value={money(revenue?.transactionFees30d ?? 0, currency)} note="Pourcentage des paniers encaissés" />
                  <Fact label="Volume encaissé, 30 jours" value={money(volume?.gmv_30d ?? 0, currency)} note={volume ? trend(volume.gmv_30d, volume.gmv_prev_30d) : null} />
                  <Fact label="Commandes au-delà du forfait" value={money(revenue?.overageMonth ?? 0, currency)} note="Mois en cours" />
                  <Fact label="Commandes payées, 30 jours" value={count(volume?.orders_30d ?? 0)} note={volume ? trend(volume.orders_30d, volume.orders_prev_30d) : null} />
                  <Fact label="Panier moyen, 30 jours" value={volume && volume.orders_30d > 0 ? money(Math.round(volume.gmv_30d / volume.orders_30d), currency) : 'Aucune commande'} note={volume ? `${money(volume.gmv_total, currency)} encaissés depuis l’origine` : null} />
                </dl>
              </div>
            );
          })}
        </div>
      </section>

      <section aria-labelledby="activity-title">
        <h2 id="activity-title" className="border-b-2 border-bottle pb-2 font-display text-2xl font-semibold">Activité des 90 derniers jours</h2>
        <div className="mt-4 grid gap-5 lg:grid-cols-2">
          {(currencies.length ? currencies : (['EUR'] as Currency[])).map((currency) => (
            <ColumnChart key={currency} title={`Volume encaissé par jour, en ${currency === 'EUR' ? 'euros' : 'francs suisses'}`} subtitle="Paniers et frais de livraison payés par les clients" points={dailyPoints(overview, currency, 'gmv')} format={(value) => money(value, currency)} unit={`Volume (${currency})`} />
          ))}
          <ColumnChart
            title="Commandes payées par jour"
            subtitle="Toutes boutiques et devises confondues"
            points={dailyPoints(overview, 'EUR', 'orders').map((point, index) => ({ ...point, value: point.value + (dailyPoints(overview, 'CHF', 'orders')[index]?.value ?? 0) }))}
            format={count}
            unit="Commandes"
          />
          <FunnelChart
            title="Du message à la livraison, 30 jours"
            subtitle={funnel.avg_delivery_minutes ? `Livraison en ${funnel.avg_delivery_minutes} minutes en moyenne après le paiement` : undefined}
            steps={[
              { label: 'Conversations', value: funnel.conversations },
              { label: 'Liens de paiement envoyés', value: funnel.checkouts },
              { label: 'Commandes payées', value: funnel.paid },
              { label: 'Commandes livrées', value: funnel.delivered },
            ]}
          />
        </div>
      </section>

      <section aria-labelledby="growth-title">
        <h2 id="growth-title" className="border-b-2 border-bottle pb-2 font-display text-2xl font-semibold">Croissance et fidélité</h2>
        <div className="mt-4 grid gap-5 lg:grid-cols-2">
          <LineChart
            title="Boutiques abonnées"
            subtitle="Relevé chaque jour"
            points={(history ?? []).map((day, index, all) => {
              const date = new Date(`${day.day}T00:00:00Z`);
              return { label: longDay.format(date), tick: index === 0 || index === all.length - 1 ? shortDay.format(date) : undefined, value: day.subscribers };
            })}
            format={count}
            unit="Abonnées"
          />
          <ColumnChart
            title="Nouvelles boutiques par mois"
            subtitle="Inscriptions sur 12 mois"
            points={overview.monthly.map((row) => {
              const label = monthLabel.format(new Date(`${row.month}-01T00:00:00Z`));
              return { label, tick: label, value: row.new_merchants };
            })}
            format={count}
            unit="Boutiques"
          />
        </div>
        <dl className="mt-2 grid gap-x-8 sm:grid-cols-2 lg:grid-cols-4">
          <Fact label="Attrition sur 30 jours" value={overview.churn_rate_30d === null ? 'Pas encore mesurable' : percent(overview.churn_rate_30d)} note={`${plural(merchants.churned_30d, 'résiliation', 'résiliations')} sur ${merchants.subscribers_30d_ago} abonnés il y a 30 jours`} />
          <Fact label="Boutiques ayant déjà vendu" value={count(merchants.activated)} note={merchants.total > 0 ? `${percent(merchants.activated / merchants.total)} des inscrites` : null} />
          <Fact label="Clients finaux" value={count(overview.customers.total)} note={`${count(overview.customers.buyers)} ont commandé`} />
          <Fact label="Clients qui recommandent" value={overview.customers.buyers > 0 ? percent(overview.customers.repeat_buyers / overview.customers.buyers) : 'Aucun acheteur'} note={`${count(overview.customers.repeat_buyers)} avec 2 commandes ou plus`} />
        </dl>
      </section>

      <section aria-labelledby="base-title">
        <h2 id="base-title" className="border-b-2 border-bottle pb-2 font-display text-2xl font-semibold">Parc de boutiques</h2>
        <div className="mt-4 grid gap-8 md:grid-cols-3">
          {[
            { title: 'Configuration', rows: [['WhatsApp relié', merchants.with_whatsapp], ['Instagram relié', merchants.with_instagram], ['Uber Direct relié', merchants.with_delivery], ['Paiements actifs', merchants.with_payments], ['Catalogue importé', merchants.with_catalog], ['IA en pause', merchants.ai_paused]] as Array<[string, number]> },
            { title: 'Offres', rows: [['Starter', merchants.by_plan.starter ?? 0], ['Pro', merchants.by_plan.pro ?? 0], ['Multi-boutiques', merchants.by_plan.multi ?? 0], ['À l’essai', merchants.trialing], ['Résiliées', merchants.canceled]] as Array<[string, number]> },
            { title: 'Pays et métiers', rows: [...Object.entries(merchants.by_country), ...Object.entries(merchants.by_vertical)].map(([key, value]) => [({ FR: 'France', BE: 'Belgique', CH: 'Suisse', caviste: 'Caves à vins', fleuriste: 'Fleuristes', epicerie_fine: 'Épiceries fines', fromager: 'Fromageries', chocolatier: 'Chocolateries', pharmacie: 'Pharmacies', autre: 'Autres commerces' } as Record<string, string>)[key] ?? key, value]) as Array<[string, number]> },
          ].map((block) => (
            <div key={block.title}>
              <h3 className="font-display text-lg font-semibold">{block.title}</h3>
              <table className="mt-1 w-full text-left">
                <tbody>
                  {block.rows.map(([label, value]) => (
                    <tr key={label} className="border-t border-rule">
                      <th scope="row" className="py-1.5 pr-4 font-normal">{label}</th>
                      <td className="py-1.5 text-right font-semibold">{count(value)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
        </div>
        <p className="mt-6 text-sm text-bottle-soft">Chiffres relevés le {longDay.format(new Date(overview.generated_at))}.</p>
      </section>
    </div>
  );
}
