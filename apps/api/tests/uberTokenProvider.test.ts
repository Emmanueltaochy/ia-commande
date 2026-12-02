import { describe, expect, it, vi } from 'vitest';
import { UberDirectError } from '../src/lib/errors.js';
import { UberTokenProvider } from '../src/services/uber/uberTokenProvider.js';
import { credentials, jsonResponse, silentLogger } from './helpers.js';

function setup(responses: Array<() => Response>) {
  let now = 1_000_000;
  const fetchFn = vi.fn(async () => {
    const next = responses.shift();
    if (!next) throw new Error('appel fetch inattendu');
    return next();
  });
  const provider = new UberTokenProvider({
    authUrl: 'https://auth.test/token',
    scope: 'eats.deliveries',
    logger: silentLogger,
    fetchFn: fetchFn as unknown as typeof fetch,
    now: () => now,
  });
  return { provider, fetchFn, advance: (ms: number) => (now += ms) };
}

const token = (value: string, expiresIn = 3600) => () =>
  jsonResponse({ access_token: value, expires_in: expiresIn, token_type: 'Bearer', scope: 's' });

describe('UberTokenProvider', () => {
  it('envoie une demande client_credentials conforme', async () => {
    const { provider, fetchFn } = setup([token('t1')]);
    await provider.getAccessToken(credentials);

    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://auth.test/token');
    expect(init.method).toBe('POST');
    expect(Object.fromEntries(init.body as URLSearchParams)).toEqual({
      client_id: 'client_1',
      client_secret: 'secret_1',
      grant_type: 'client_credentials',
      scope: 'eats.deliveries',
    });
  });

  it('réutilise le jeton en cache', async () => {
    const { provider, fetchFn } = setup([token('t1')]);
    expect(await provider.getAccessToken(credentials)).toBe('t1');
    expect(await provider.getAccessToken(credentials)).toBe('t1');
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('mutualise les demandes concurrentes en un seul appel', async () => {
    const { provider, fetchFn } = setup([token('t1')]);
    const tokens = await Promise.all([
      provider.getAccessToken(credentials),
      provider.getAccessToken(credentials),
      provider.getAccessToken(credentials),
    ]);
    expect(tokens).toEqual(['t1', 't1', 't1']);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('renouvelle le jeton avant son expiration', async () => {
    const { provider, fetchFn, advance } = setup([token('t1', 3600), token('t2', 3600)]);
    await provider.getAccessToken(credentials);
    advance(3600 * 1000 - 4 * 60 * 1000); // dans la marge des 5 dernières minutes
    expect(await provider.getAccessToken(credentials)).toBe('t2');
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('garde un cache distinct par client_id', async () => {
    const { provider } = setup([token('a'), token('b')]);
    expect(await provider.getAccessToken(credentials)).toBe('a');
    expect(await provider.getAccessToken({ ...credentials, clientId: 'client_2' })).toBe('b');
    expect(await provider.getAccessToken(credentials)).toBe('a');
  });

  it('redemande un jeton après invalidation', async () => {
    const { provider } = setup([token('t1'), token('t2')]);
    await provider.getAccessToken(credentials);
    provider.invalidate(credentials.clientId);
    expect(await provider.getAccessToken(credentials)).toBe('t2');
  });

  it("remonte l'erreur d'Uber et ne met rien en cache", async () => {
    const { provider } = setup([() => jsonResponse({ error: 'invalid_client' }, 401), token('t1')]);
    await expect(provider.getAccessToken(credentials)).rejects.toMatchObject({
      uberCode: 'invalid_client',
      httpStatus: 401,
    });
    expect(await provider.getAccessToken(credentials)).toBe('t1');
  });

  it('signale une panne réseau comme erreur transitoire', async () => {
    const { provider } = setup([
      () => {
        throw new TypeError('fetch failed');
      },
    ]);
    const error = await provider.getAccessToken(credentials).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UberDirectError);
    expect((error as UberDirectError).retryable).toBe(true);
  });
});
