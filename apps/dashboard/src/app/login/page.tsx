'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { getSupabase } from '@/lib/supabase';

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const { error: signInError } = await getSupabase().auth.signInWithPassword({ email, password });
    setBusy(false);
    if (signInError) {
      setError('E-mail ou mot de passe incorrect.');
      return;
    }
    router.replace('/');
  };

  const field =
    'mt-1.5 w-full rounded-lg border border-rule bg-white px-3.5 py-2.5 text-bottle placeholder:text-bottle-soft/60';

  return (
    <main className="grid min-h-dvh lg:grid-cols-[minmax(0,5fr)_minmax(0,4fr)]">
      <section className="flex flex-col justify-between bg-bottle px-6 py-10 text-white sm:px-12 lg:py-14">
        <p className="font-display text-lg font-semibold">Click-to-Deliver</p>
        <h1 className="my-12 max-w-[14ch] font-display text-5xl leading-[1.02] font-semibold tracking-tight sm:text-6xl">
          Un message WhatsApp. Une commande payée. Un coursier en route.
        </h1>
        <p className="max-w-md text-white/75">
          Votre comptoir : les commandes à préparer, le coursier attendu, et la main sur l’IA quand
          vous voulez répondre vous-même.
        </p>
      </section>

      <section className="flex items-center px-6 py-12 sm:px-12">
        <form onSubmit={(event) => void submit(event)} className="w-full max-w-sm">
          <h2 className="font-display text-2xl font-semibold">Ouvrir mon comptoir</h2>
          <label className="mt-6 block text-sm font-medium">
            E-mail
            <input
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              className={field}
            />
          </label>
          <label className="mt-4 block text-sm font-medium">
            Mot de passe
            <input
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              className={field}
            />
          </label>
          {error && (
            <p role="alert" className="mt-4 rounded-lg bg-tomato-tint px-3.5 py-2.5 text-sm text-tomato">
              {error}
            </p>
          )}
          <button
            type="submit"
            disabled={busy}
            className="mt-6 w-full rounded-full bg-bottle px-5 py-3 font-medium text-white transition-opacity disabled:opacity-60"
          >
            {busy ? 'Connexion…' : 'Se connecter'}
          </button>
          <p className="mt-5 text-sm text-bottle-soft">
            Pas encore de compte ?{' '}
            <Link href="/signup" className="font-medium text-bottle underline underline-offset-4">
              Créer ma boutique
            </Link>
          </p>
        </form>
      </section>
    </main>
  );
}
