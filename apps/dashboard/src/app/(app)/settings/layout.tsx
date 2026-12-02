'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

const TABS = [
  { href: '/settings/shop', label: 'Boutique' },
  { href: '/settings/channels', label: 'Messagerie' },
  { href: '/settings/delivery', label: 'Livraison' },
  { href: '/settings/payments', label: 'Paiements' },
  { href: '/settings/billing', label: 'Abonnement' },
];

export default function SettingsLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  return (
    <div className="grid gap-8 lg:grid-cols-[12rem_minmax(0,1fr)]">
      <nav aria-label="Réglages" className="flex gap-1 overflow-x-auto lg:flex-col">
        {TABS.map((tab) => {
          const current = pathname.startsWith(tab.href);
          return (
            <Link
              key={tab.href}
              href={tab.href}
              aria-current={current ? 'page' : undefined}
              className={`rounded-lg px-3.5 py-2 font-medium whitespace-nowrap ${
                current ? 'bg-bottle text-white' : 'text-bottle-soft hover:bg-white hover:text-bottle'
              }`}
            >
              {tab.label}
            </Link>
          );
        })}
      </nav>
      <div className="min-w-0">{children}</div>
    </div>
  );
}
