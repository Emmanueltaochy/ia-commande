'use client';

import { useRef, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import type { Currency, ImportedProduct } from '@/lib/types';

interface Draft extends ImportedProduct {
  key: number;
  /** Prix tel que saisi (« 24,50 ») : converti en centimes à l'enregistrement. */
  priceInput: string;
}

const toDraft = (product: ImportedProduct, key: number): Draft => ({
  ...product,
  key,
  priceInput: (product.price_cents / 100).toFixed(2).replace('.', ','),
});

const parsePrice = (input: string): number | null => {
  const value = Number(input.replace(/\s/g, '').replace(',', '.'));
  return Number.isFinite(value) && value >= 0 ? Math.round(value * 100) : null;
};

type Step =
  | { name: 'idle' }
  | { name: 'reading'; label: string }
  | { name: 'review'; drafts: Draft[]; warnings: string[] }
  | { name: 'saving'; drafts: Draft[]; warnings: string[] }
  | { name: 'saved'; created: number; updated: number };

const cell = 'w-full rounded-md border border-rule bg-white px-2 py-1.5 text-sm';

/** Import de catalogue : l'IA lit le document, le commerçant relit, puis on enregistre. */
export function CatalogImport({ currency, onImported }: { currency: Currency; onImported: () => void }) {
  const [step, setStep] = useState<Step>({ name: 'idle' });
  const [error, setError] = useState<string | null>(null);
  const [pasted, setPasted] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);

  const read = async (label: string, request: { form?: FormData; json?: unknown }) => {
    setError(null);
    setStep({ name: 'reading', label });
    try {
      const preview = await api<{ products: ImportedProduct[]; warnings: string[] }>(
        '/catalog/import/preview',
        request,
      );
      setStep({ name: 'review', drafts: preview.products.map(toDraft), warnings: preview.warnings });
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : 'La lecture a échoué. Réessayez.');
      setStep({ name: 'idle' });
    }
  };

  const readFile = (file: File | undefined) => {
    if (!file) return;
    const form = new FormData();
    form.append('file', file);
    void read(file.name, { form });
  };

  const update = (key: number, changes: Partial<Draft>) => {
    if (step.name !== 'review') return;
    setStep({
      ...step,
      drafts: step.drafts.map((draft) => (draft.key === key ? { ...draft, ...changes } : draft)),
    });
  };

  const save = async () => {
    if (step.name !== 'review') return;
    const invalid = step.drafts.find((draft) => !draft.name.trim() || parsePrice(draft.priceInput) === null);
    if (invalid) {
      setError(`Vérifiez le nom et le prix de « ${invalid.name || 'produit sans nom'} ».`);
      return;
    }
    setError(null);
    setStep({ ...step, name: 'saving' });
    try {
      const result = await api<{ created: number; updated: number }>('/catalog/import/commit', {
        json: {
          products: step.drafts.map(({ key: _key, priceInput, ...product }) => ({
            ...product,
            name: product.name.trim(),
            category: product.category?.trim() || null,
            price_cents: parsePrice(priceInput),
          })),
        },
      });
      setStep({ name: 'saved', ...result });
      setPasted('');
      onImported();
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : "L'enregistrement a échoué. Réessayez.");
      setStep({ ...step, name: 'review' });
    }
  };

  const reviewing = step.name === 'review' || step.name === 'saving';

  return (
    <section aria-labelledby="import-title" className="rounded-xl bg-ticket p-5 sm:p-6">
      <h2 id="import-title" className="font-display text-2xl font-semibold">
        Importer un catalogue
      </h2>

      {!reviewing && (
        <>
          <p className="mt-1.5 max-w-2xl text-bottle-soft">
            Envoyez votre carte, votre liste de prix ou une photo de votre ardoise. L’IA en extrait les
            produits ; vous relisez avant d’enregistrer.
          </p>

          <div className="mt-5 grid gap-5 md:grid-cols-2">
            <div
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => {
                event.preventDefault();
                readFile(event.dataTransfer.files[0]);
              }}
              className="flex flex-col items-start justify-center rounded-lg border-2 border-dashed border-rule p-5"
            >
              <p className="font-medium">Déposez un fichier ici</p>
              <p className="mt-1 text-sm text-bottle-soft">PDF, photo (JPEG, PNG, WebP) ou CSV, 15 Mo maximum.</p>
              <input
                ref={fileInput}
                type="file"
                accept=".pdf,.csv,.tsv,.txt,image/jpeg,image/png,image/webp"
                className="sr-only"
                onChange={(event) => {
                  readFile(event.target.files?.[0]);
                  event.target.value = '';
                }}
              />
              <button
                type="button"
                disabled={step.name === 'reading'}
                onClick={() => fileInput.current?.click()}
                className="mt-4 rounded-full bg-bottle px-4 py-2 text-sm font-medium text-white disabled:opacity-60"
              >
                Choisir un fichier
              </button>
            </div>

            <form
              onSubmit={(event) => {
                event.preventDefault();
                if (pasted.trim()) void read('texte collé', { json: { text: pasted } });
              }}
            >
              <label htmlFor="pasted" className="font-medium">
                Ou collez votre liste
              </label>
              <textarea
                id="pasted"
                rows={4}
                value={pasted}
                onChange={(event) => setPasted(event.target.value)}
                placeholder={'Chasselas de Lavaux 2023 — 24,00\nGruyère AOP 18 mois — 14,50'}
                className="mt-1.5 w-full rounded-lg border border-rule bg-white px-3 py-2 text-sm placeholder:text-bottle-soft/60"
              />
              <button
                type="submit"
                disabled={!pasted.trim() || step.name === 'reading'}
                className="mt-2 rounded-full px-4 py-2 text-sm font-medium ring-1 ring-bottle disabled:opacity-40"
              >
                Lire cette liste
              </button>
            </form>
          </div>

          {step.name === 'reading' && (
            <p role="status" className="mt-4 font-medium">
              Lecture de {step.label} en cours. Cela peut prendre jusqu’à une minute.
            </p>
          )}
          {step.name === 'saved' && (
            <p role="status" className="mt-4 rounded-lg bg-leaf-tint px-3.5 py-2.5 font-medium">
              Catalogue enregistré : {step.created} produit(s) ajouté(s), {step.updated} mis à jour.
            </p>
          )}
        </>
      )}

      {reviewing && (
        <>
          <p className="mt-1.5 text-bottle-soft">
            {step.drafts.length} produit(s) trouvé(s). Corrigez ce qui doit l’être : rien n’est enregistré tant que
            vous n’avez pas validé.
          </p>
          {step.warnings.length > 0 && (
            <ul className="mt-3 space-y-1 rounded-lg bg-amber-tint px-3.5 py-2.5 text-sm">
              {step.warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          )}

          {step.drafts.length > 0 && (
            <div className="mt-4 overflow-x-auto">
              <table className="w-full min-w-[640px] border-separate border-spacing-y-1.5 text-left text-sm">
                <thead className="text-bottle-soft">
                  <tr>
                    <th className="pr-2 font-medium">Produit</th>
                    <th className="pr-2 font-medium">Catégorie</th>
                    <th className="w-28 pr-2 font-medium">Prix ({currency})</th>
                    <th className="w-24 pr-2 font-medium">Stock</th>
                    <th className="w-24 pr-2 font-medium">Alcool</th>
                    <th className="w-10" />
                  </tr>
                </thead>
                <tbody>
                  {step.drafts.map((draft) => (
                    <tr key={draft.key}>
                      <td className="pr-2">
                        <input
                          aria-label="Nom du produit"
                          value={draft.name}
                          onChange={(event) => update(draft.key, { name: event.target.value })}
                          className={cell}
                        />
                      </td>
                      <td className="pr-2">
                        <input
                          aria-label={`Catégorie de ${draft.name}`}
                          value={draft.category ?? ''}
                          onChange={(event) => update(draft.key, { category: event.target.value || null })}
                          className={cell}
                        />
                      </td>
                      <td className="pr-2">
                        <input
                          aria-label={`Prix de ${draft.name}`}
                          inputMode="decimal"
                          value={draft.priceInput}
                          onChange={(event) => update(draft.key, { priceInput: event.target.value })}
                          className={`${cell} ${parsePrice(draft.priceInput) === null ? 'border-tomato' : ''}`}
                        />
                      </td>
                      <td className="pr-2">
                        <input
                          aria-label={`Stock de ${draft.name}`}
                          inputMode="numeric"
                          placeholder="non suivi"
                          value={draft.stock_quantity ?? ''}
                          onChange={(event) => {
                            const digits = event.target.value.replace(/\D/g, '');
                            update(draft.key, { stock_quantity: digits === '' ? null : Number(digits) });
                          }}
                          className={`${cell}`}
                        />
                      </td>
                      <td className="pr-2">
                        <input
                          type="checkbox"
                          aria-label={`${draft.name} contient de l'alcool`}
                          checked={draft.requires_age_check}
                          onChange={(event) => update(draft.key, { requires_age_check: event.target.checked })}
                          className="h-5 w-5 accent-leaf"
                        />
                      </td>
                      <td>
                        <button
                          type="button"
                          aria-label={`Retirer ${draft.name}`}
                          onClick={() =>
                            step.name === 'review' &&
                            setStep({ ...step, drafts: step.drafts.filter((other) => other.key !== draft.key) })
                          }
                          className="rounded-md px-2 py-1 text-bottle-soft hover:bg-tomato-tint hover:text-tomato"
                        >
                          ✕
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="mt-5 flex flex-wrap gap-3">
            <button
              type="button"
              disabled={step.name === 'saving' || step.drafts.length === 0}
              onClick={() => void save()}
              className="rounded-full bg-bottle px-5 py-2.5 font-medium text-white disabled:opacity-50"
            >
              {step.name === 'saving' ? 'Enregistrement…' : `Enregistrer ${step.drafts.length} produit(s)`}
            </button>
            <button
              type="button"
              disabled={step.name === 'saving'}
              onClick={() => {
                setError(null);
                setStep({ name: 'idle' });
              }}
              className="rounded-full px-5 py-2.5 font-medium ring-1 ring-bottle"
            >
              Abandonner l’import
            </button>
          </div>
        </>
      )}

      {error && (
        <p role="alert" className="mt-4 rounded-lg bg-tomato-tint px-3.5 py-2.5 text-sm text-tomato">
          {error}
        </p>
      )}
    </section>
  );
}
