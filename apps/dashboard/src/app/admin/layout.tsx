import type { Metadata } from 'next';
import { AdminProvider } from '@/components/AdminProvider';

export const metadata: Metadata = { title: 'Click-to-Deliver — Pilotage', robots: { index: false } };

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return <AdminProvider>{children}</AdminProvider>;
}
