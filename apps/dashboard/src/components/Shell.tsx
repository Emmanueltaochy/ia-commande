'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useState } from 'react';
import { useApp } from './AppProvider';

const NAV: Array<{ href: string; label: string; match?: string }> = [
  { href: '/', label: 'Commandes' },
  { href: '/conversations', label: 'Messages' },
  { href: '/catalog', label: 'Catalogue' },
  { href: '/settings/shop', label: 'Réglages', match: '/settings' },
];

function AiSwitch() {
  const { merchant, setAiPaused } = useApp();
  const [error, setError] = useState<string | null>(null);
  const active = !merchant.ai_paused;

  const toggle = async () => {
    setError(null);
    try {
      await setAiPaused(active);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Réessayez.');
    }
  };

  return (
    <div className="flex items-center gap-3">
      {error && (
        <span role="alert" className="hidden text-sm text-tomato sm:inline">
          {error}
        </span>
      )}
      <button
        type="button"
        role="switch"
        aria-checked={active}
        onClick={() => void toggle()}
        className="group flex items-center gap-2.5 rounded-full py-1 pr-1 pl-3.5 text-sm font-medium ring-1 ring-white/25 transition-colors hover:ring-white/60"
      >
        <span>{active ? 'L’IA répond à vos clients' : 'IA en pause'}</span>
        <span
          aria-hidden
          className={`relative h-7 w-12 rounded-full transition-colors ${active ? 'bg-leaf' : 'bg-amber-signal'}`}
        >
          <span
            className={`absolute top-1 h-5 w-5 rounded-full bg-white transition-[left] ${active ? 'left-6' : 'left-1'}`}
          />
        </span>
      </button>
    </div>
  );
}

export function Shell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { merchant, setAiPaused, signOut } = useApp();

  return (
    <div className="min-h-dvh">
      <header className="bg-bottle text-white">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-8 gap-y-3 px-4 py-3 sm:px-6">
          <p className="font-display text-xl font-semibold tracking-tight">{merchant.name}</p>
          <nav aria-label="Navigation principale" className="order-3 flex w-full gap-1 sm:order-none sm:w-auto">
            {NAV.map((item) => {
              const current = item.href === '/' ? pathname === '/' : pathname.startsWith(item.match ?? item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={current ? 'page' : undefined}
                  className={`rounded-full px-3.5 py-1.5 text-sm font-medium transition-colors ${
                    current ? 'bg-white text-bottle' : 'text-white/80 hover:bg-white/10 hover:text-white'
                  }`}
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>
          <div className="ml-auto flex items-center gap-4">
            <AiSwitch />
            <button
              type="button"
              onClick={() => void signOut()}
              className="text-sm text-white/70 underline-offset-4 hover:text-white hover:underline"
            >
              Déconnexion
            </button>
          </div>
        </div>
      </header>

      {merchant.ai_paused && (
        <div role="status" className="bg-amber-signal text-bottle">
          <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5 sm:px-6">
            <p className="font-medium">
              L’IA est en pause : vos clients ne reçoivent plus de réponse automatique sur WhatsApp.
            </p>
            <button
              type="button"
              onClick={() => void setAiPaused(false).catch(() => undefined)}
              className="rounded-full bg-bottle px-4 py-1.5 text-sm font-medium text-white"
            >
              Réactiver l’IA
            </button>
          </div>
        </div>
      )}

      <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6 sm:py-8">{children}</main>
    </div>
  );
}
