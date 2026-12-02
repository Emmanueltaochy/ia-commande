import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadEnv } from '../src/config/env.js';
import { SecretBox } from '../src/lib/crypto.js';
import { isStatusProgression } from '../src/services/uber/uberMappers.js';

const key = randomBytes(32).toString('base64');

describe('SecretBox', () => {
  it('chiffre puis déchiffre, avec un résultat différent à chaque fois', () => {
    const box = new SecretBox(key);
    const a = box.encrypt('secret-uber');
    expect(a).not.toContain('secret-uber');
    expect(a).not.toBe(box.encrypt('secret-uber'));
    expect(box.decrypt(a)).toBe('secret-uber');
  });

  it('refuse un contenu altéré ou une mauvaise clé', () => {
    const encrypted = new SecretBox(key).encrypt('secret');
    const parts = encrypted.split(':');
    parts[3] = Buffer.from('autre').toString('base64');
    expect(() => new SecretBox(key).decrypt(parts.join(':'))).toThrow();
    expect(() => new SecretBox(randomBytes(32).toString('base64')).decrypt(encrypted)).toThrow();
  });
});

describe('loadEnv', () => {
  const base = {
    SUPABASE_URL: 'https://x.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'k',
    ENCRYPTION_KEY: key,
    OPENAI_API_KEY: 'sk-test',
    META_APP_SECRET: 'secret',
    META_WEBHOOK_VERIFY_TOKEN: 'verify',
    STRIPE_SECRET_KEY: 'sk_test_x',
    STRIPE_WEBHOOK_SECRET: 'whsec_x',
    STRIPE_CHECKOUT_SUCCESS_URL: 'https://app.test/pay/success',
    STRIPE_CHECKOUT_CANCEL_URL: 'https://app.test/pay/cancel',
  };

  it('applique les valeurs par défaut et ignore les variables vides', () => {
    const env = loadEnv({ ...base, UBER_DIRECT_CLIENT_ID: '' });
    expect(env.UBER_DIRECT_API_BASE_URL).toBe('https://api.uber.com/v1');
    expect(env.UBER_DIRECT_CLIENT_ID).toBeUndefined();
    expect(env.UBER_DIRECT_ROBO_COURIER).toBe(false);
  });

  it('exige la clé Anthropic seulement si ce fournisseur est choisi', () => {
    expect(loadEnv(base).AI_PROVIDER).toBe('openai');
    expect(() => loadEnv({ ...base, AI_PROVIDER: 'anthropic' })).toThrow(/ANTHROPIC_API_KEY/);
    const env = loadEnv({ ...base, AI_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: 'sk-ant-test' });
    expect(env.ANTHROPIC_CHAT_MODEL).toBe('claude-opus-5-5');
    expect(env.ANTHROPIC_EFFORT).toBe('low');
  });

  it('liste les variables manquantes ou invalides', () => {
    expect(() => loadEnv({ ...base, SUPABASE_URL: undefined, ENCRYPTION_KEY: 'court' })).toThrow(
      /SUPABASE_URL[\s\S]*ENCRYPTION_KEY/,
    );
  });
});

describe('isStatusProgression', () => {
  it('n’autorise que les avancées', () => {
    expect(isStatusProgression('pending', 'pickup')).toBe(true);
    expect(isStatusProgression('pending', 'delivered')).toBe(true);
    expect(isStatusProgression('dropoff', 'canceled')).toBe(true);
    expect(isStatusProgression('pickup', 'pickup')).toBe(false);
    expect(isStatusProgression('dropoff', 'pickup')).toBe(false);
    expect(isStatusProgression('delivered', 'canceled')).toBe(false);
    expect(isStatusProgression('canceled', 'delivered')).toBe(false);
  });
});
