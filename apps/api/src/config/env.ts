import { z } from 'zod';

/** Une variable laissée vide dans le .env est traitée comme absente. */
const optionalString = z.preprocess(
  (value) => (value === '' ? undefined : value),
  z.string().min(1).optional(),
);

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(3001),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
    // URL publique de l'API : affichée au commerçant pour déclarer ses webhooks.
    API_BASE_URL: z.string().url().default('http://localhost:3001'),
    DASHBOARD_BASE_URL: z.string().url().default('http://localhost:3000'),
    CORS_ALLOWED_ORIGINS: z
      .string()
      .default('http://localhost:3000')
      .transform((value) =>
        value
          .split(',')
          .map((origin) => origin.trim())
          .filter(Boolean),
      ),

    SUPABASE_URL: z.string().url(),
    SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),

    ENCRYPTION_KEY: z
      .string()
      .refine((value) => Buffer.from(value, 'base64').length === 32, {
        message: 'doit être une clé de 32 octets encodée en base64 (openssl rand -base64 32)',
      }),

    // Fournisseur du modèle conversationnel (agent + lecture de photos).
    // La transcription des notes vocales passe toujours par OpenAI (Whisper).
    AI_PROVIDER: z.enum(['openai', 'anthropic']).default('openai'),
    OPENAI_API_KEY: z.string().min(1),
    OPENAI_CHAT_MODEL: z.string().min(1).default('gpt-4o'),
    OPENAI_TRANSCRIPTION_MODEL: z.string().min(1).default('whisper-1'),
    ANTHROPIC_API_KEY: optionalString,
    ANTHROPIC_CHAT_MODEL: z.string().min(1).default('claude-opus-5-5'),
    ANTHROPIC_EFFORT: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).default('low'),
    AGENT_MEMORY_MAX_MESSAGES: z.coerce.number().int().min(4).max(200).default(30),
    AGENT_MAX_TOOL_ITERATIONS: z.coerce.number().int().min(1).max(20).default(6),

    META_APP_SECRET: z.string().min(1),
    META_WEBHOOK_VERIFY_TOKEN: z.string().min(1),
    META_GRAPH_API_VERSION: z.string().regex(/^v\d+\.\d+$/).default('v21.0'),
    // Secret de l'app Instagram s'il diffère de celui de l'app WhatsApp (sinon META_APP_SECRET).
    INSTAGRAM_APP_SECRET: optionalString,
    WHATSAPP_DEMO_PHONE_NUMBER_ID: optionalString,
    WHATSAPP_DEMO_ACCESS_TOKEN: optionalString,

    STRIPE_SECRET_KEY: z.string().min(1),
    // Secret du point d'entrée « compte plateforme » (paiements des clients).
    STRIPE_WEBHOOK_SECRET: z.string().min(1),
    // Secret du point d'entrée « comptes connectés » (activation des commerçants).
    STRIPE_CONNECT_WEBHOOK_SECRET: optionalString,
    STRIPE_CHECKOUT_SUCCESS_URL: z.string().url(),
    STRIPE_CHECKOUT_CANCEL_URL: z.string().url(),
    STRIPE_CHECKOUT_EXPIRES_MINUTES: z.coerce.number().int().min(30).max(1440).default(30),

    // Relance des paniers abandonnés (offres Pro et Multi) : délai sans paiement, en minutes.
    // 0 désactive la relance.
    PAYMENT_REMINDER_DELAY_MINUTES: z.coerce.number().int().min(0).max(1440).default(15),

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
  })
  .superRefine((env, context) => {
    if (env.AI_PROVIDER === 'anthropic' && !env.ANTHROPIC_API_KEY) {
      context.addIssue({
        code: 'custom',
        path: ['ANTHROPIC_API_KEY'],
        message: 'requis quand AI_PROVIDER=anthropic',
      });
    }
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
