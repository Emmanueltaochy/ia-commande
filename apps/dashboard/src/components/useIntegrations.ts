'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import type { Integrations } from '@/lib/types';

/** État des connexions (WhatsApp, Instagram, Uber) et action d'enregistrement commune. */
export function useIntegrations() {
  const [data, setData] = useState<Integrations | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api<Integrations>('/integrations'));
      setLoadError(null);
    } catch (cause) {
      setLoadError(cause instanceof ApiError ? cause.message : 'Impossible de lire vos connexions.');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /** Enregistre des identifiants ; renvoie un message d'erreur à afficher, ou null si c'est bon. */
  const connect = useCallback(
    async (target: 'whatsapp' | 'instagram' | 'uber', body: Record<string, string | null>): Promise<string | null> => {
      try {
        await api(`/integrations/${target}`, { method: 'PUT', json: body });
        await load();
        return null;
      } catch (cause) {
        if (cause instanceof ApiError && cause.code === 'invalid_input') {
          return 'Vérifiez le format des identifiants saisis.';
        }
        return cause instanceof ApiError ? cause.message : 'La connexion a échoué. Réessayez.';
      }
    },
    [load],
  );

  return { data, loadError, connect };
}
