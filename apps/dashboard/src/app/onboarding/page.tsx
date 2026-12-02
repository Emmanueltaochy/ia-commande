'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Field, inputClass, Notice, PrimaryButton } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { getSupabase } from '@/lib/supabase';

const VERTICALS = [
  ['caviste', 'Cave à vins'],
  ['fleuriste', 'Fleuriste'],
  ['epicerie_fine', 'Épicerie fine'],
  ['fromager', 'Fromagerie'],
  ['chocolatier', 'Chocolaterie'],
  ['pharmacie', 'Pharmacie'],
  ['autre', 'Autre commerce'],
] as const;

const COUNTRIES = [
  ['FR', 'France', '+33 1 23 45 67 89'],
  ['BE', 'Belgique', '+32 2 123 45 67'],
  ['CH', 'Suisse', '+41 22 123 45 67'],
] as const;

export default function OnboardingPage() {
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [form, setForm] = useState({ name: '', vertical: 'caviste', country: 'FR', pickupAddress: '', pickupPhone: '' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void getSupabase()
      .auth.getSession()
      .then(({ data }) => (data.session ? setReady(true) : router.replace('/login')));
  }, [router]);

  const set = (key: keyof typeof form) => (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm({ ...form, [key]: event.target.value });

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('/onboarding', { json: form });
      router.replace('/');
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === 'shop_exists') {
        router.replace('/');
        return;
      }
      setError(
        cause instanceof ApiError && cause.code !== 'invalid_input'
          ? cause.message
          : 'Vérifiez les informations saisies : nom, adresse complète et téléphone au format international.',
      );
      setBusy(false);
    }
  };

  if (!ready) return <main className="p-6 text-bottle-soft">Chargement…</main>;
  const phoneExample = COUNTRIES.find(([code]) => code === form.country)?.[2];

  return (
    <main className="mx-auto max-w-xl px-6 py-12">
      <p className="font-display text-lg font-semibold">Click-to-Deliver</p>
      <h1 className="mt-6 font-display text-4xl leading-[1.05] font-semibold tracking-tight">Votre boutique</h1>
      <p className="mt-3 text-bottle-soft">
        L’adresse et le téléphone servent au coursier qui vient chercher les commandes. Tout reste modifiable ensuite.
      </p>

      <form onSubmit={(event) => void submit(event)} className="mt-8 space-y-5">
        <Field label="Nom de la boutique">
          <input required minLength={2} maxLength={80} value={form.name} onChange={set('name')} className={inputClass} />
        </Field>
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Type de commerce">
            <select value={form.vertical} onChange={set('vertical')} className={inputClass}>
              {VERTICALS.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Pays" hint="Détermine la devise : euro ou franc suisse.">
            <select value={form.country} onChange={set('country')} className={inputClass}>
              {COUNTRIES.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <Field label="Adresse de la boutique" hint="Numéro, rue, code postal et ville.">
          <input required minLength={8} value={form.pickupAddress} onChange={set('pickupAddress')} autoComplete="street-address" className={inputClass} />
        </Field>
        <Field label="Téléphone de la boutique" hint="Le coursier l’appelle s’il ne trouve pas l’entrée.">
          <input required type="tel" value={form.pickupPhone} onChange={set('pickupPhone')} placeholder={phoneExample} autoComplete="tel" className={inputClass} />
        </Field>
        {error && <Notice tone="error">{error}</Notice>}
        <PrimaryButton type="submit" busy={busy} busyLabel="Création de la boutique…">
          Créer ma boutique
        </PrimaryButton>
      </form>
    </main>
  );
}
