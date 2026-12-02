import type { Env } from './config/env.js';
import type { Logger } from './config/logger.js';
import { SecretBox } from './lib/crypto.js';
import { createServiceClient } from './lib/supabase.js';
import { DeliveriesRepository } from './repositories/deliveries.repository.js';
import { MerchantIntegrationsRepository } from './repositories/merchantIntegrations.repository.js';
import { OrdersRepository } from './repositories/orders.repository.js';
import { WebhookEventsRepository } from './repositories/webhookEvents.repository.js';
import { LoggingDeliveryNotifier } from './services/orders/deliveryNotifier.js';
import { DeliveryTrackingService } from './services/orders/deliveryTracking.service.js';
import { UberClient } from './services/uber/uberClient.js';
import { UberCredentialsResolver } from './services/uber/uberCredentialsResolver.js';
import { UberDirectService } from './services/uber/uberDirect.service.js';
import { UberTokenProvider } from './services/uber/uberTokenProvider.js';
import { createUberWebhookHandler } from './webhooks/uber.webhook.js';

/** Assemble les dépendances de l'application (injection manuelle, sans framework). */
export function buildContainer(env: Env, logger: Logger) {
  const db = createServiceClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
  const secretBox = new SecretBox(env.ENCRYPTION_KEY);

  const repositories = {
    merchantIntegrations: new MerchantIntegrationsRepository(db),
    deliveries: new DeliveriesRepository(db),
    orders: new OrdersRepository(db),
    webhookEvents: new WebhookEventsRepository(db),
  };

  const fallbackCredentials =
    env.UBER_DIRECT_CUSTOMER_ID && env.UBER_DIRECT_CLIENT_ID && env.UBER_DIRECT_CLIENT_SECRET
      ? {
          customerId: env.UBER_DIRECT_CUSTOMER_ID,
          clientId: env.UBER_DIRECT_CLIENT_ID,
          clientSecret: env.UBER_DIRECT_CLIENT_SECRET,
        }
      : undefined;

  const uberCredentials = new UberCredentialsResolver(repositories.merchantIntegrations, secretBox, {
    credentials: fallbackCredentials,
    webhookSigningKey: env.UBER_DIRECT_WEBHOOK_SIGNING_KEY,
  });
  const uberTokenProvider = new UberTokenProvider({
    authUrl: env.UBER_DIRECT_AUTH_URL,
    scope: env.UBER_DIRECT_SCOPE,
    logger,
  });
  const uberClient = new UberClient({
    apiBaseUrl: env.UBER_DIRECT_API_BASE_URL,
    tokenProvider: uberTokenProvider,
    logger,
  });
  const uberDirect = new UberDirectService({
    client: uberClient,
    credentials: uberCredentials,
    logger,
    roboCourier: env.UBER_DIRECT_ROBO_COURIER,
  });

  const deliveryTracking = new DeliveryTrackingService({
    deliveries: repositories.deliveries,
    orders: repositories.orders,
    notifier: new LoggingDeliveryNotifier(logger),
    logger,
  });

  const webhooks = {
    uber: createUberWebhookHandler({
      resolveSigningKey: (customerId) => uberCredentials.webhookSigningKey(customerId),
      webhookEvents: repositories.webhookEvents,
      tracking: deliveryTracking,
      logger,
    }),
  };

  return { repositories, secretBox, uberDirect, deliveryTracking, webhooks };
}

export type Container = ReturnType<typeof buildContainer>;
