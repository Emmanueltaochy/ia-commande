import { pino } from 'pino';

export const silentLogger = pino({ level: 'silent' });

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

export const credentials = { customerId: 'cus_1', clientId: 'client_1', clientSecret: 'secret_1' };
