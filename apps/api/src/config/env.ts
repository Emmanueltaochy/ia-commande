import { z } from 'zod';

/** Une variable laissée vide dans le .env est traitée comme absente. */
const optionalString = z.preprocess(
  (value) => (value === '' ? undefined : value),
  z.string().min(1).optional(),
);

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3001),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),

  SUPABASE_URL: z.string().url(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),

  ENCRYPTION_KEY: z
    .string()
    .refine((value) => Buffer.from(value, 'base64').length === 32, {
      message: 'doit être une clé de 32 octets encodée en base64 (openssl rand -base64 32)',
    }),

  UBER_DIRECT_AUTH_URL: z.string().url().default('https://auth.uber.com/oauth/v2/token'),
  UBER_DIRECT_API_BASE_URL: z.string().url().default('https://api.uber.com/v1'),
  UBER_DIRECT_SCOPE: z.string().min(1).default('eats.deliveries'),
  // Identifiants de repli (sandbox / compte plateforme) quand le commerçant n'a pas les siens.
  UBER_DIRECT_CUSTOMER_ID: optionalString,
  UBER_DIRECT_CLIENT_ID: optionalString,
  UBER_DIRECT_CLIENT_SECRET: optionalString,
  UBER_DIRECT_WEBHOOK_SIGNING_KEY: optionalString,
  // Sandbox uniquement : coursier simulé qui fait défiler les statuts.
  UBER_DIRECT_ROBO_COURIER: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
});

export type Env = z.infer<typeof envSchema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    throw new Error(`Configuration invalide (variables d'environnement) :\n${details}`);
  }
  return parsed.data;
}
