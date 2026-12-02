'use client';

import { useRouter } from 'next/navigation';
import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { getSupabase } from '@/lib/supabase';
import type { Merchant } from '@/lib/types';

interface AppState {
  merchant: Merchant;
  /** Met la réponse automatique en pause ou la réactive, pour toute la boutique. */
  setAiPaused: (paused: boolean) => Promise<void>;
  refreshMerchant: () => Promise<void>;
  signOut: () => Promise<void>;
}

const AppContext = createContext<AppState | null>(null);

export function useApp(): AppState {
  const value = useContext(AppContext);
  if (!value) throw new Error('useApp doit être utilisé sous <AppProvider>');
  return value;
}

type Status = 'loading' | 'ready' | 'no-merchant' | 'error';

const MERCHANT_COLUMNS =
  'id, name, currency, timezone, ai_paused, plan, stripe_account_id, stripe_charges_enabled';

/** Vérifie la session, charge la boutique du commerçant et la met à disposition des pages. */
export function AppProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const [status, setStatus] = useState<Status>('loading');
  const [merchant, setMerchant] = useState<Merchant | null>(null);

  const loadMerchant = useCallback(async () => {
    const { data, error } = await getSupabase()
      .from('merchants')
      .select(MERCHANT_COLUMNS)
      .limit(1)
      .maybeSingle();
    if (error) {
      setStatus('error');
      return;
    }
    if (!data) {
      setStatus('no-merchant');
      return;
    }
    setMerchant(data as Merchant);
    setStatus('ready');
  }, []);

  useEffect(() => {
    const supabase = getSupabase();
    let active = true;

    void supabase.auth.getSession().then(({ data }) => {
      if (!active) return;
      if (!data.session) router.replace('/login');
      else void loadMerchant();
    });
    const { data: listener } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_OUT') router.replace('/login');
    });
    return () => {
      active = false;
      listener.subscription.unsubscribe();
    };
  }, [router, loadMerchant]);

  const setAiPaused = useCallback(
    async (paused: boolean) => {
      if (!merchant) return;
      const previous = merchant;
      setMerchant({ ...merchant, ai_paused: paused }); // effet immédiat, annulé si l'écriture échoue
      const { error } = await getSupabase()
        .from('merchants')
        .update({ ai_paused: paused })
        .eq('id', merchant.id);
      if (error) {
        setMerchant(previous);
        throw new Error("Le changement n'a pas été enregistré. Réessayez.");
      }
    },
    [merchant],
  );

  const signOut = useCallback(async () => {
    await getSupabase().auth.signOut();
    router.replace('/login');
  }, [router]);

  if (status === 'ready' && merchant) {
    return (
      <AppContext.Provider value={{ merchant, setAiPaused, refreshMerchant: loadMerchant, signOut }}>
        {children}
      </AppContext.Provider>
    );
  }

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center px-6">
      {status === 'loading' && <p className="text-bottle-soft">Ouverture du comptoir…</p>}
      {status === 'no-merchant' && (
        <>
          <h1 className="font-display text-3xl font-semibold">Votre boutique n’est pas encore configurée</h1>
          <p className="mt-3 text-bottle-soft">
            Votre compte existe, mais aucune boutique ne lui est rattachée. Contactez l’équipe
            Click-to-Deliver pour terminer l’installation.
          </p>
          <button onClick={() => void signOut()} className="mt-6 self-start font-medium underline underline-offset-4">
            Se déconnecter
          </button>
        </>
      )}
      {status === 'error' && (
        <>
          <h1 className="font-display text-3xl font-semibold">Impossible de charger votre boutique</h1>
          <p className="mt-3 text-bottle-soft">Vérifiez votre connexion, puis rechargez la page.</p>
          <button
            onClick={() => {
              setStatus('loading');
              void loadMerchant();
            }}
            className="mt-6 self-start rounded-full bg-bottle px-5 py-2.5 font-medium text-white"
          >
            Recharger
          </button>
        </>
      )}
    </main>
  );
}
