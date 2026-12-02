'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Field, inputClass, Notice, PrimaryButton } from '@/components/ui';
import { getSupabase } from '@/lib/supabase';

export default function SignupPage() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [confirmSent, setConfirmSent] = useState(false);
  const [busy, setBusy] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const { data, error: signUpError } = await getSupabase().auth.signUp({ email, password });
    setBusy(false);
    if (signUpError) {
      setError(
        /registered|exists/i.test(signUpError.message)
          ? 'Un compte existe déjà avec cet e-mail. Connectez-vous.'
          : 'La création du compte a échoué. Vérifiez l’e-mail et choisissez un mot de passe d’au moins 8 caractères.',
      );
      return;
    }
    // Selon le réglage Supabase, le compte est utilisable tout de suite ou après confirmation par e-mail.
    if (data.session) router.replace('/onboarding');
    else setConfirmSent(true);
  };

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center px-6 py-12">
      <p className="font-display text-lg font-semibold">Click-to-Deliver</p>
      <h1 className="mt-6 font-display text-4xl leading-[1.05] font-semibold tracking-tight">Créer mon compte</h1>
      <p className="mt-3 text-bottle-soft">Deux minutes, puis vous configurez votre boutique.</p>

      {confirmSent ? (
        <div className="mt-6">
          <Notice tone="success">
            Un e-mail de confirmation vient de partir à {email}. Cliquez sur le lien qu’il contient, puis connectez-vous.
          </Notice>
          <Link href="/login" className="mt-4 inline-block font-medium underline underline-offset-4">
            Aller à la connexion
          </Link>
        </div>
      ) : (
        <form onSubmit={(event) => void submit(event)} className="mt-6 space-y-4">
          <Field label="E-mail">
            <input type="email" required autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} className={inputClass} />
          </Field>
          <Field label="Mot de passe" hint="8 caractères au minimum.">
            <input type="password" required minLength={8} autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} className={inputClass} />
          </Field>
          {error && <Notice tone="error">{error}</Notice>}
          <PrimaryButton type="submit" busy={busy} busyLabel="Création…">
            Créer mon compte
          </PrimaryButton>
          <p className="text-sm text-bottle-soft">
            Déjà inscrit ?{' '}
            <Link href="/login" className="font-medium text-bottle underline underline-offset-4">
              Se connecter
            </Link>
          </p>
        </form>
      )}
    </main>
  );
}
