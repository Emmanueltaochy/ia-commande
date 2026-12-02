import { getSupabase } from './supabase';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message);
  }
}

const FALLBACK_MESSAGES: Record<string, string> = {
  delivery_failed: 'Uber ne trouve pas de coursier pour le moment. Réessayez dans quelques minutes.',
  not_applicable: 'Cette commande ne peut pas être relancée.',
  file_too_large: 'Fichier trop volumineux (15 Mo maximum).',
  unauthenticated: 'Votre session a expiré. Reconnectez-vous.',
};

/** Appelle l'API du backend avec le jeton du commerçant connecté. */
export async function api<T>(path: string, init: { method?: string; json?: unknown; form?: FormData } = {}): Promise<T> {
  const { data } = await getSupabase().auth.getSession();
  const token = data.session?.access_token;
  const base = (process.env.NEXT_PUBLIC_API_BASE_URL ?? '').replace(/\/$/, '');

  let response: Response;
  try {
    response = await fetch(`${base}/api${path}`, {
      method: init.method ?? (init.json || init.form ? 'POST' : 'GET'),
      headers: {
        ...(token && { Authorization: `Bearer ${token}` }),
        ...(init.json !== undefined && { 'Content-Type': 'application/json' }),
      },
      body: init.form ?? (init.json !== undefined ? JSON.stringify(init.json) : undefined),
    });
  } catch {
    throw new ApiError('Le serveur ne répond pas. Vérifiez votre connexion.', 0, 'network_error');
  }

  const payload = (await response.json().catch(() => null)) as
    | (T & { error?: string; message?: string })
    | null;
  if (!response.ok) {
    const code = payload?.error ?? 'unknown_error';
    throw new ApiError(
      payload?.message ?? FALLBACK_MESSAGES[code] ?? 'Une erreur est survenue. Réessayez.',
      response.status,
      code,
    );
  }
  return payload as T;
}

/** Télécharge un fichier protégé (export CSV) en passant le jeton, puis le remet au navigateur. */
export async function apiDownload(path: string, fallbackName: string): Promise<void> {
  const { data } = await getSupabase().auth.getSession();
  const token = data.session?.access_token;
  const base = (process.env.NEXT_PUBLIC_API_BASE_URL ?? '').replace(/\/$/, '');
  let response: Response;
  try {
    response = await fetch(`${base}/api${path}`, { headers: { ...(token && { Authorization: `Bearer ${token}` }) } });
  } catch {
    throw new ApiError('Le serveur ne répond pas. Vérifiez votre connexion.', 0, 'network_error');
  }
  if (!response.ok) throw new ApiError('Le téléchargement a échoué. Réessayez.', response.status, 'download_failed');
  const name = /filename="([^"]+)"/.exec(response.headers.get('content-disposition') ?? '')?.[1] ?? fallbackName;
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
