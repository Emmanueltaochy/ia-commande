'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import type { AdminOverview } from '@/lib/adminTypes';
import { getSupabase } from '@/lib/supabase';

interface AdminState {
  overview: AdminOverview;
  refresh: () => Promise<void>;
}
const AdminContext = createContext<AdminState | null>(null);

export function useAdmin(): AdminState {
  const value = useContext(AdminContext);
  if (!value) throw new Error('useAdmin doit être utilisé sous <AdminProvider>');
  return value;
}

const NAV = [
  { href: '/admin', label: 'Vue d’ensemble' },
  { href: '/admin/merchants', label: 'Boutiques' },
  { href: '/admin/exports', label: 'Exports' },
];

/** Espace admin : vérifie l'accès en chargeant les indicateurs, puis les partage aux pages. */
export function AdminProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'forbidden' | 'error'>('loading');

  const load = useCallback(async () => {
    try {
      setOverview(await api<AdminOverview>('/admin/overview'));
      setState('ready');
    } catch (cause) {
      setState(cause instanceof ApiError && (cause.status === 404 || cause.status === 403) ? 'forbidden' : 'error');
    }
  }, []);

  useEffect(() => {
    void getSupabase()
      .auth.getSession()
      .then(({ data }) => (data.session ? void load() : router.replace('/login')));
  }, [load, router]);

  if (state !== 'ready' || !overview) {
    return (
      <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center px-6">
        {state === 'loading' && <p className="text-bottle-soft">Chargement des indicateurs…</p>}
        {state === 'forbidden' && (
          <>
            <h1 className="font-display text-3xl font-semibold">Cet espace est réservé à l’équipe Click-to-Deliver</h1>
            <p className="mt-3 text-bottle-soft">Votre compte n’y a pas accès.</p>
            <Link href="/" className="mt-6 font-medium underline underline-offset-4">
              Retour à mon comptoir
            </Link>
          </>
        )}
        {state === 'error' && (
          <>
            <h1 className="font-display text-3xl font-semibold">Impossible de charger les indicateurs</h1>
            <button onClick={() => { setState('loading'); void load(); }} className="mt-6 self-start rounded-full bg-bottle px-5 py-2.5 font-medium text-white">
              Réessayer
            </button>
          </>
        )}
      </main>
    );
  }

  return (
    <AdminContext.Provider value={{ overview, refresh: load }}>
      <div className="min-h-dvh">
        <header className="bg-bottle text-white">
          <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-8 gap-y-3 px-4 py-3 sm:px-6">
            <p className="font-display text-xl font-semibold tracking-tight">Click-to-Deliver, pilotage</p>
            <nav aria-label="Espace admin" className="flex gap-1">
              {NAV.map((item) => {
                const current = item.href === '/admin' ? pathname === '/admin' : pathname.startsWith(item.href);
                return (
                  <Link key={item.href} href={item.href} aria-current={current ? 'page' : undefined} className={`rounded-full px-3.5 py-1.5 text-sm font-medium ${current ? 'bg-white text-bottle' : 'text-white/80 hover:bg-white/10 hover:text-white'}`}>
                    {item.label}
                  </Link>
                );
              })}
            </nav>
            <Link href="/" className="ml-auto text-sm text-white/70 underline-offset-4 hover:text-white hover:underline">
              Mon comptoir
            </Link>
          </div>
        </header>
        <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6 sm:py-8">{children}</main>
      </div>
    </AdminContext.Provider>
  );
}
