'use client';

import { useState } from 'react';
import { CopyField } from '@/components/CopyField';
import { Field, inputClass, Notice, PrimaryButton, StatusPill } from '@/components/ui';
import { useIntegrations } from '@/components/useIntegrations';

export default function ChannelsPage() {
  const { data, loadError, connect } = useIntegrations();
  const [whatsapp, setWhatsapp] = useState({ phoneNumberId: '', accessToken: '' });
  const [instagramToken, setInstagramToken] = useState('');
  const [busy, setBusy] = useState<'whatsapp' | 'instagram' | null>(null);
  const [errors, setErrors] = useState<{ whatsapp?: string; instagram?: string }>({});

  const submit = async (target: 'whatsapp' | 'instagram', body: Record<string, string>) => {
    setBusy(target);
    const error = await connect(target, body);
    setErrors((current) => ({ ...current, [target]: error ?? undefined }));
    setBusy(null);
    if (!error) {
      if (target === 'whatsapp') setWhatsapp({ phoneNumberId: '', accessToken: '' });
      else setInstagramToken('');
    }
  };

  return (
    <div className="max-w-2xl space-y-10">
      <div>
        <h1 className="font-display text-4xl font-semibold tracking-tight">Messagerie</h1>
        <p className="mt-2 text-bottle-soft">
          Reliez le numéro WhatsApp ou le compte Instagram sur lequel vos clients vous écrivent. Un seul suffit pour
          commencer.
        </p>
      </div>
      {loadError && <Notice tone="error">{loadError}</Notice>}

      <section aria-labelledby="wa-title" className="rounded-xl bg-ticket p-5 sm:p-6">
        <div className="flex items-center justify-between gap-4">
          <h2 id="wa-title" className="font-display text-2xl font-semibold">WhatsApp Business</h2>
          {data && <StatusPill done={data.whatsapp.connected} />}
        </div>
        {data?.whatsapp.connected && (
          <p className="mt-2">
            Numéro relié : <span className="font-medium">{data.whatsapp.displayNumber ?? data.whatsapp.phoneNumberId}</span>
          </p>
        )}
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void submit('whatsapp', whatsapp);
          }}
          className="mt-4 space-y-4"
        >
          <Field label="Identifiant du numéro de téléphone" hint="Dans Meta for Developers : WhatsApp, Configuration de l’API. Une suite de chiffres, pas le numéro lui-même.">
            <input required inputMode="numeric" value={whatsapp.phoneNumberId} onChange={(event) => setWhatsapp({ ...whatsapp, phoneNumberId: event.target.value.trim() })} className={inputClass} />
          </Field>
          <Field label="Jeton d’accès permanent" hint="Jeton d’un utilisateur système, avec les droits de messagerie WhatsApp. Il est chiffré dès l’enregistrement.">
            <input required type="password" autoComplete="off" value={whatsapp.accessToken} onChange={(event) => setWhatsapp({ ...whatsapp, accessToken: event.target.value.trim() })} className={inputClass} />
          </Field>
          {errors.whatsapp && <Notice tone="error">{errors.whatsapp}</Notice>}
          <PrimaryButton type="submit" busy={busy === 'whatsapp'} busyLabel="Vérification auprès de Meta…">
            {data?.whatsapp.connected ? 'Remplacer les identifiants' : 'Relier WhatsApp'}
          </PrimaryButton>
        </form>
        {data && (
          <div className="mt-6 border-t border-rule pt-5">
            <CopyField label="Adresse à déclarer comme webhook dans votre app Meta (champ « messages »)" value={data.webhooks.whatsapp} />
          </div>
        )}
      </section>

      <section aria-labelledby="ig-title" className="rounded-xl bg-ticket p-5 sm:p-6">
        <div className="flex items-center justify-between gap-4">
          <h2 id="ig-title" className="font-display text-2xl font-semibold">Instagram</h2>
          {data && <StatusPill done={data.instagram.connected} />}
        </div>
        <p className="mt-2 text-bottle-soft">
          Pour un compte Instagram professionnel. Sur Instagram, l’IA demande son téléphone au client avant la livraison.
        </p>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void submit('instagram', { accessToken: instagramToken });
          }}
          className="mt-4 space-y-4"
        >
          <Field label="Jeton d’accès Instagram" hint="Généré dans votre app Meta, produit Instagram, avec le droit de gérer les messages.">
            <input required type="password" autoComplete="off" value={instagramToken} onChange={(event) => setInstagramToken(event.target.value.trim())} className={inputClass} />
          </Field>
          {errors.instagram && <Notice tone="error">{errors.instagram}</Notice>}
          <PrimaryButton type="submit" busy={busy === 'instagram'} busyLabel="Vérification auprès d’Instagram…">
            {data?.instagram.connected ? 'Remplacer le jeton' : 'Relier Instagram'}
          </PrimaryButton>
        </form>
        {data && (
          <div className="mt-6 border-t border-rule pt-5">
            <CopyField label="Adresse à déclarer comme webhook Instagram (champ « messages »)" value={data.webhooks.instagram} />
          </div>
        )}
      </section>
    </div>
  );
}
