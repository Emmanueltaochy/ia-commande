'use client';

import { useState } from 'react';
import { Notice } from '@/components/ui';
import { apiDownload } from '@/lib/api';

const EXPORTS = [
  {
    path: '/admin/export/merchants.csv',
    name: 'boutiques.csv',
    title: 'Boutiques',
    detail: 'Une ligne par boutique : offre, dates d’abonnement et de résiliation, configuration, commandes, volume encaissé et commissions (total et 30 jours).',
  },
  {
    path: '/admin/export/orders.csv',
    name: 'commandes.csv',
    title: 'Commandes',
    detail: 'Les 20 000 dernières commandes : boutique, statut, canal, montants, commission et dates. Aucune donnée personnelle des clients finaux (ni nom, ni adresse, ni téléphone).',
  },
];

export default function AdminExportsPage() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const download = async (path: string, name: string) => {
    setBusy(path);
    setError(null);
    try {
      await apiDownload(path, name);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Le téléchargement a échoué.');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="max-w-2xl">
      <h1 className="font-display text-4xl font-semibold tracking-tight">Exports</h1>
      <p className="mt-2 text-bottle-soft">
        Fichiers CSV, lisibles dans Excel ou Google Sheets, pour votre comptabilité ou pour le dossier chiffré d’un
        investisseur ou d’un acquéreur.
      </p>
      <ul className="mt-6 space-y-4">
        {EXPORTS.map((item) => (
          <li key={item.path} className="rounded-xl bg-ticket p-5">
            <h2 className="font-display text-xl font-semibold">{item.title}</h2>
            <p className="mt-1 text-bottle-soft">{item.detail}</p>
            <button type="button" disabled={busy !== null} onClick={() => void download(item.path, item.name)} className="mt-4 rounded-full bg-bottle px-5 py-2.5 font-medium text-white disabled:opacity-55">
              {busy === item.path ? 'Préparation du fichier…' : `Télécharger ${item.name}`}
            </button>
          </li>
        ))}
      </ul>
      {error && <div className="mt-4"><Notice tone="error">{error}</Notice></div>}
    </div>
  );
}
