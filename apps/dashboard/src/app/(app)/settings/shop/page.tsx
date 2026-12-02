'use client';

import { useEffect, useState } from 'react';
import { useApp } from '@/components/AppProvider';
import { Field, inputClass, Notice, PrimaryButton } from '@/components/ui';
import { getSupabase } from '@/lib/supabase';
import type { ShopSettings } from '@/lib/types';

const DAYS: Array<[string, string]> = [
  ['mon', 'Lundi'], ['tue', 'Mardi'], ['wed', 'Mercredi'], ['thu', 'Jeudi'],
  ['fri', 'Vendredi'], ['sat', 'Samedi'], ['sun', 'Dimanche'],
];
const COLUMNS =
  'name, contact_email, pickup_address, pickup_phone, pickup_instructions, prep_time_minutes, opening_hours, ai_instructions';

type Slot = [string, string];
const timeClass = 'rounded-md border border-rule bg-white px-2 py-1.5 text-sm';

export default function ShopSettingsPage() {
  const { merchant, refreshMerchant } = useApp();
  const [shop, setShop] = useState<ShopSettings | null>(null);
  const [state, setState] = useState<{ busy: boolean; error: string | null; saved: boolean }>({ busy: false, error: null, saved: false });

  useEffect(() => {
    void getSupabase()
      .from('merchants')
      .select(COLUMNS)
      .eq('id', merchant.id)
      .single()
      .then(({ data, error }) => {
        if (error) setState((current) => ({ ...current, error: 'Impossible de charger vos réglages. Rechargez la page.' }));
        else setShop(data as unknown as ShopSettings);
      });
  }, [merchant.id]);

  if (!shop) return state.error ? <Notice tone="error">{state.error}</Notice> : <p className="text-bottle-soft">Chargement…</p>;

  const change = (changes: Partial<ShopSettings>) => {
    setShop({ ...shop, ...changes });
    setState({ busy: false, error: null, saved: false });
  };
  const setDay = (day: string, slots: Slot[]) => {
    const hours = { ...shop.opening_hours };
    if (slots.length) hours[day] = slots;
    else delete hours[day];
    change({ opening_hours: hours });
  };

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    const badSlot = Object.values(shop.opening_hours).flat().some(([open, close]) => !open || !close || open >= close);
    if (badSlot) {
      setState({ busy: false, saved: false, error: 'Chaque plage horaire doit avoir une ouverture avant sa fermeture.' });
      return;
    }
    setState({ busy: true, error: null, saved: false });
    const { error } = await getSupabase()
      .from('merchants')
      .update({
        name: shop.name.trim(),
        pickup_address: shop.pickup_address?.trim() || null,
        pickup_phone: shop.pickup_phone?.replace(/[\s().-]/g, '') || null,
        pickup_instructions: shop.pickup_instructions?.trim() || null,
        prep_time_minutes: shop.prep_time_minutes,
        opening_hours: shop.opening_hours,
        ai_instructions: shop.ai_instructions?.trim() || null,
      })
      .eq('id', merchant.id);
    if (error) {
      setState({ busy: false, saved: false, error: 'Les réglages n’ont pas été enregistrés. Réessayez.' });
      return;
    }
    await refreshMerchant();
    setState({ busy: false, error: null, saved: true });
  };

  const noHours = Object.keys(shop.opening_hours).length === 0;

  return (
    <form onSubmit={(event) => void save(event)} className="max-w-2xl space-y-8">
      <h1 className="font-display text-4xl font-semibold tracking-tight">Boutique</h1>

      <section className="space-y-5">
        <Field label="Nom de la boutique" hint="C’est le nom que l’IA donne à vos clients.">
          <input required minLength={2} value={shop.name} onChange={(event) => change({ name: event.target.value })} className={inputClass} />
        </Field>
        <Field label="Adresse de retrait" hint="Où le coursier vient chercher les commandes.">
          <input value={shop.pickup_address ?? ''} onChange={(event) => change({ pickup_address: event.target.value })} className={inputClass} />
        </Field>
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Téléphone de la boutique" hint="Format international, par exemple +33 1 23 45 67 89.">
            <input type="tel" value={shop.pickup_phone ?? ''} onChange={(event) => change({ pickup_phone: event.target.value })} className={inputClass} />
          </Field>
          <Field label="Temps de préparation (minutes)" hint="Le coursier n’arrive pas avant ce délai.">
            <input
              type="number" min={0} max={240} required value={shop.prep_time_minutes}
              onChange={(event) => change({ prep_time_minutes: Math.min(240, Math.max(0, Number(event.target.value) || 0)) })}
              className={inputClass}
            />
          </Field>
        </div>
        <Field label="Consignes pour le coursier" hint="Par exemple : entrée par la cour, sonner au comptoir.">
          <input value={shop.pickup_instructions ?? ''} onChange={(event) => change({ pickup_instructions: event.target.value })} className={inputClass} />
        </Field>
      </section>

      <section aria-labelledby="hours-title">
        <h2 id="hours-title" className="font-display text-2xl font-semibold">Horaires d’ouverture</h2>
        <p className="mt-1 text-bottle-soft">
          En dehors de ces horaires, l’IA répond toujours mais ne crée pas de lien de paiement.
          {noHours && ' Aucun horaire renseigné : la boutique est considérée comme toujours ouverte.'}
        </p>
        <div className="mt-4 divide-y divide-rule rounded-xl bg-ticket">
          {DAYS.map(([key, label]) => {
            const slots = (shop.opening_hours[key] ?? []) as Slot[];
            return (
              <div key={key} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
                <p className="w-24 font-medium">{label}</p>
                {slots.length === 0 && <p className="text-sm text-bottle-soft">Fermé</p>}
                {slots.map(([open, close], index) => (
                  <span key={index} className="flex items-center gap-1.5 text-sm">
                    <input type="time" aria-label={`${label}, ouverture ${index + 1}`} value={open} onChange={(event) => setDay(key, slots.map((slot, i) => (i === index ? [event.target.value, slot[1]] : slot)))} className={timeClass} />
                    à
                    <input type="time" aria-label={`${label}, fermeture ${index + 1}`} value={close} onChange={(event) => setDay(key, slots.map((slot, i) => (i === index ? [slot[0], event.target.value] : slot)))} className={timeClass} />
                    <button type="button" aria-label={`Retirer la plage ${index + 1} du ${label.toLowerCase()}`} onClick={() => setDay(key, slots.filter((_, i) => i !== index))} className="rounded-md px-1.5 py-1 text-bottle-soft hover:bg-tomato-tint hover:text-tomato">
                      ✕
                    </button>
                  </span>
                ))}
                {slots.length < 2 && (
                  <button type="button" onClick={() => setDay(key, [...slots, slots.length ? ['14:00', '19:00'] : ['09:00', '19:00']])} className="text-sm font-medium underline underline-offset-4">
                    {slots.length ? 'Ajouter une plage' : 'Ouvrir ce jour'}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </section>

      <section aria-labelledby="ai-title">
        <h2 id="ai-title" className="font-display text-2xl font-semibold">Consignes pour l’IA</h2>
        <Field label="Vos règles maison" hint="Ton à adopter, produits à mettre en avant, ce qu’il ne faut jamais promettre.">
          <textarea rows={5} maxLength={4000} value={shop.ai_instructions ?? ''} onChange={(event) => change({ ai_instructions: event.target.value })} placeholder="Tutoyer les clients. Toujours proposer l’emballage cadeau. Ne jamais garantir un millésime sans vérifier le catalogue." className={inputClass} />
        </Field>
      </section>

      <div className="flex flex-wrap items-center gap-4">
        <PrimaryButton type="submit" busy={state.busy}>Enregistrer les réglages</PrimaryButton>
        {state.saved && <Notice tone="success">Réglages enregistrés.</Notice>}
        {state.error && <Notice tone="error">{state.error}</Notice>}
      </div>
    </form>
  );
}
