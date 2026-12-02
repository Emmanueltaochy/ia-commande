import type { Logger } from '../../config/logger.js';
import { UberDirectError } from '../../lib/errors.js';
import type { UberCredentials, UberErrorBody } from '../../types/uber.js';
import type { UberTokenProvider } from './uberTokenProvider.js';

export interface UberClientOptions {
  apiBaseUrl: string;
  tokenProvider: UberTokenProvider;
  logger: Logger;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  /** Nombre de nouveaux essais sur erreur transitoire (réseau, 429, 5xx). */
  maxRetries?: number;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Client HTTP bas niveau d'Uber Direct : authentification, délais, nouveaux essais et
 * traduction des erreurs. Toutes les routes sont relatives à `/customers/{customer_id}`.
 */
export class UberClient {
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly options: UberClientOptions) {
    this.fetchFn = options.fetchFn ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.maxRetries = options.maxRetries ?? 2;
    this.sleep = options.sleep ?? defaultSleep;
  }

  async post<TResponse>(
    credentials: UberCredentials,
    path: string,
    body: unknown,
  ): Promise<TResponse> {
    const url = `${this.options.apiBaseUrl.replace(/\/$/, '')}/customers/${encodeURIComponent(
      credentials.customerId,
    )}${path}`;

    let tokenRefreshed = false;
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await this.send<TResponse>(credentials, url, body);
      } catch (error) {
        if (!(error instanceof UberDirectError)) throw error;

        // Jeton révoqué avant son expiration : on en redemande un, une seule fois.
        if (error.httpStatus === 401 && !tokenRefreshed) {
          tokenRefreshed = true;
          this.options.tokenProvider.invalidate(credentials.clientId);
          continue;
        }
        if (!error.retryable || attempt >= this.maxRetries) throw error;

        const delayMs = 300 * 2 ** attempt;
        this.options.logger.warn(
          { path, attempt: attempt + 1, status: error.httpStatus, code: error.uberCode, delayMs },
          'Uber Direct : erreur transitoire, nouvel essai',
        );
        await this.sleep(delayMs);
      }
    }
  }

  private async send<TResponse>(
    credentials: UberCredentials,
    url: string,
    body: unknown,
  ): Promise<TResponse> {
    const accessToken = await this.options.tokenProvider.getAccessToken(credentials);

    let response: Response;
    try {
      response = await this.fetchFn(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (cause) {
      throw new UberDirectError('Uber Direct injoignable', null, 'network_error', undefined, {
        cause,
      });
    }

    const text = await response.text();
    const payload = parseJson(text);

    if (!response.ok) {
      const errorBody = (payload ?? {}) as UberErrorBody;
      throw new UberDirectError(
        errorBody.message ?? `Uber Direct a répondu ${response.status}`,
        response.status,
        errorBody.code ?? 'unknown_error',
        errorBody.metadata,
      );
    }
    if (payload === null) {
      throw new UberDirectError(
        'Réponse Uber Direct illisible',
        response.status,
        'invalid_response',
      );
    }
    return payload as TResponse;
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
