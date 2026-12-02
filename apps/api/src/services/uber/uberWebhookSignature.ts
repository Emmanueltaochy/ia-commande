import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Vérifie la signature d'un webhook Uber Direct : HMAC SHA-256 (hexadécimal) du corps
 * BRUT de la requête, calculé avec la clé de signature du webhook.
 */
export function verifyUberSignature(
  rawBody: Buffer,
  signature: string | undefined,
  signingKey: string,
): boolean {
  if (!signature) return false;
  const expected = createHmac('sha256', signingKey).update(rawBody).digest();
  const received = Buffer.from(signature.trim(), 'hex');
  return received.length === expected.length && timingSafeEqual(received, expected);
}

export function signUberPayload(rawBody: Buffer | string, signingKey: string): string {
  return createHmac('sha256', signingKey).update(rawBody).digest('hex');
}
