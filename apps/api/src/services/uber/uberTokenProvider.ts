import type { Logger } from '../../config/logger.js';
import { UberDirectError } from '../../lib/errors.js';
import type { UberCredentials, UberTokenResponse } from '../../types/uber.js';

interface CachedToken {
  accessToken: string;
  /** Horodatage (ms) à partir duquel on considère le jeton comme périmé. */
  refreshAt: number;
}

export interface UberTokenProviderOptions {
  authUrl: string;
  scope: string;
  logger: Logger;
  fetchFn?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
}

/** Marge de sécurité : on renouvelle le jeton 5 minutes avant son expiration réelle. */
const REFRESH_MARGIN_MS = 5 * 60 * 1000;

/**
 * Jetons OAuth 2.0 `client_credentials` d'Uber Direct, mis en cache en mémoire.
 *
 * Le cache est indispensable : Uber limite l'émission à 100 jetons par heure, alors
 * qu'un jeton est valable 30 jours. Une entrée par `client_id` (un compte Uber par
 * commerçant), et les demandes concurrentes partagent un seul appel réseau.
 */
export class UberTokenProvider {
  private readonly cache = new Map<string, CachedToken>();
  private readonly inFlight = new Map<string, Promise<string>>();
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private readonly timeoutMs: number;

  constructor(private readonly options: UberTokenProviderOptions) {
    this.fetchFn = options.fetchFn ?? fetch;
    this.now = options.now ?? Date.now;
    this.timeoutMs = options.timeoutMs ?? 10_000;
  }

  async getAccessToken(credentials: UberCredentials): Promise<string> {
    const cached = this.cache.get(credentials.clientId);
    if (cached && cached.refreshAt > this.now()) {
      return cached.accessToken;
    }

    const pending = this.inFlight.get(credentials.clientId);
    if (pending) {
      return pending;
    }

    const request = this.requestToken(credentials).finally(() => {
      this.inFlight.delete(credentials.clientId);
    });
    this.inFlight.set(credentials.clientId, request);
    return request;
  }

  /** À appeler quand Uber répond 401 : le jeton en cache a été révoqué. */
  invalidate(clientId: string): void {
    this.cache.delete(clientId);
  }

  private async requestToken(credentials: UberCredentials): Promise<string> {
    const body = new URLSearchParams({
      client_id: credentials.clientId,
      client_secret: credentials.clientSecret,
      grant_type: 'client_credentials',
      scope: this.options.scope,
    });

    let response: Response;
    try {
      response = await this.fetchFn(this.options.authUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (cause) {
      throw new UberDirectError(
        "Impossible de joindre le serveur d'authentification Uber",
        null,
        'auth_network_error',
        undefined,
        { cause },
      );
    }

    const payload = (await response.json().catch(() => null)) as
      | (Partial<UberTokenResponse> & { error?: string; error_description?: string })
      | null;

    if (!response.ok || !payload?.access_token || !payload.expires_in) {
      const code = payload?.error ?? 'auth_failed';
      this.options.logger.error(
        { status: response.status, code, clientId: credentials.clientId },
        'Uber Direct : échec de la demande de jeton',
      );
      throw new UberDirectError(
        `Authentification Uber Direct refusée (${code})`,
        response.status,
        code,
        payload?.error_description,
      );
    }

    const lifetimeMs = payload.expires_in * 1000;
    this.cache.set(credentials.clientId, {
      accessToken: payload.access_token,
      refreshAt: this.now() + Math.max(lifetimeMs - REFRESH_MARGIN_MS, lifetimeMs / 2),
    });
    this.options.logger.info(
      { clientId: credentials.clientId, expiresInSeconds: payload.expires_in },
      'Uber Direct : nouveau jeton obtenu',
    );
    return payload.access_token;
  }
}
