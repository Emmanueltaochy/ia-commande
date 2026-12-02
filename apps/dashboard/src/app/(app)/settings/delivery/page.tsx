'use client';

import { useState } from 'react';
import { CopyField } from '@/components/CopyField';
import { Field, inputClass, Notice, PrimaryButton, StatusPill } from '@/components/ui';
import { useIntegrations } from '@/components/useIntegrations';

const EMPTY = { customerId: '', clientId: '', clientSecret: '', webhookSigningKey: '' };

export default function DeliveryPage() {
  const { data, loadError, connect } = useIntegrations();
  const [form, setForm] = useState(EMPTY);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const set = (key: keyof typeof EMPTY) => (event: React.ChangeEvent<HTMLInputElement>) => {
    setForm({ ...form, [key]: event.target.value.trim() });
    setSaved(false);
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    const failure = await connect('uber', { ...form, webhookSigningKey: form.webhookSigningKey || null });
    setError(failure);
    setBusy(false);
    if (!failure) {
      setForm(EMPTY);
      setSaved(true);
    }
  };

  return (
    <div className="max-w-2xl space-y-8">
      <div>
        <h1 className="font-display text-4xl font-semibold tracking-tight">Livraison</h1>
        <p className="mt-2 text-bottle-soft">
          Les courses sont commandées sur votre compte Uber Direct et facturées par Uber sur votre carte. Les frais de
          livraison payés par le client vous sont reversés avec la commande.
        </p>
      </div>
      {loadError && <Notice tone="error">{loadError}</Notice>}

      <section aria-labelledby="uber-title" className="rounded-xl bg-ticket p-5 sm:p-6">
        <div className="flex items-center justify-between gap-4">
          <h2 id="uber-title" className="font-display text-2xl font-semibold">Uber Direct</h2>
          {data && <StatusPill done={data.uber.connected} />}
        </div>
        {data?.uber.usesPlatformAccount && (
          <p className="mt-2 text-sm">
            Vous utilisez pour l’instant le compte de démonstration. Reliez le vôtre avant vos premières vraies
            commandes.
          </p>
        )}
        {data?.uber.customerId && <p className="mt-2 text-sm">Compte relié : {data.uber.customerId}</p>}

        <form onSubmit={(event) => void submit(event)} className="mt-4 space-y-4">
          <p className="text-sm text-bottle-soft">
            Ces trois valeurs se trouvent dans votre tableau de bord Uber Direct, rubrique Développeur.
          </p>
          <Field label="Customer ID">
            <input required value={form.customerId} onChange={set('customerId')} className={inputClass} />
          </Field>
          <Field label="Client ID">
            <input required value={form.clientId} onChange={set('clientId')} className={inputClass} />
          </Field>
          <Field label="Client Secret" hint="Chiffré dès l’enregistrement, jamais réaffiché.">
            <input required type="password" autoComplete="off" value={form.clientSecret} onChange={set('clientSecret')} className={inputClass} />
          </Field>
          <Field label="Clé de signature du webhook" hint="Fournie par Uber quand vous déclarez l’adresse ci-dessous. Vous pouvez l’ajouter plus tard.">
            <input type="password" autoComplete="off" value={form.webhookSigningKey} onChange={set('webhookSigningKey')} className={inputClass} />
          </Field>
          {error && <Notice tone="error">{error}</Notice>}
          {saved && <Notice tone="success">Compte Uber Direct relié.</Notice>}
          <PrimaryButton type="submit" busy={busy} busyLabel="Vérification auprès d’Uber…">
            {data?.uber.customerId ? 'Remplacer les identifiants' : 'Relier Uber Direct'}
          </PrimaryButton>
        </form>

        {data && (
          <div className="mt-6 border-t border-rule pt-5">
            <CopyField label="Adresse à déclarer comme webhook chez Uber (événement « delivery status »)" value={data.webhooks.uber} />
          </div>
        )}
      </section>
    </div>
  );
}
