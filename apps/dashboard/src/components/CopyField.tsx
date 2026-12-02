'use client';

import { useState } from 'react';

/** Valeur à recopier ailleurs (adresse de webhook), avec un bouton pour la copier. */
export function CopyField({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Presse-papiers indisponible : la valeur reste sélectionnable à la main.
    }
  };
  return (
    <div>
      <p className="text-sm font-medium">{label}</p>
      <div className="mt-1.5 flex gap-2">
        <input readOnly value={value} aria-label={label} onFocus={(event) => event.target.select()} className="min-w-0 flex-1 rounded-lg border border-rule bg-zinc-counter px-3 py-2 text-sm" />
        <button type="button" onClick={() => void copy()} className="shrink-0 rounded-lg px-3 py-2 text-sm font-medium ring-1 ring-bottle">
          {copied ? 'Copié' : 'Copier'}
        </button>
      </div>
    </div>
  );
}
