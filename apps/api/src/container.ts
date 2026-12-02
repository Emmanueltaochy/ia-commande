import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import Stripe from 'stripe';
import type { Env } from './config/env.js';
import type { Logger } from './config/logger.js';
import { SecretBox } from './lib/crypto.js';
import { KeyedQueue } from './lib/keyedQueue.js';
import { createServiceClient } from './lib/supabase.js';
import { ConversationsRepository } from './repositories/conversations.repository.js';
import { CustomersRepository } from './repositories/customers.repository.js';
import { MerchantsRepository } from './repositories/merchants.repository.js';
import { MessagesRepository } from './repositories/messages.repository.js';
import { ProductsRepository } from './repositories/products.repository.js';
import { createAdminController } from './controllers/admin.controller.js';
import { createBillingController } from './controllers/billing.controller.js';
import { createCatalogController } from './controllers/catalog.controller.js';
import { createOrdersController } from './controllers/orders.controller.js';
import { createConversationsController } from './controllers/conversations.controller.js';
import { createPaymentsController } from './controllers/payments.controller.js';
import { createSetupController } from './controllers/setup.controller.js';
import {
  createRequireAdmin,
  createRequireMerchant,
  createRequireUser,
  type AuthDeps,
} from './middlewares/auth.js';
import { AgentService } from './services/ai/agent.service.js';
import { AnthropicCatalogExtractor } from './services/ai/anthropic/anthropicCatalogExtractor.js';
import { AnthropicChatModel } from './services/ai/anthropic/anthropicChatModel.js';
import { AnthropicImageReader } from './services/ai/anthropic/anthropicImageReader.js';
import { ConversationMemory } from './services/ai/conversationMemory.js';
import { OpenAICatalogExtractor } from './services/ai/openai/openaiCatalogExtractor.js';
import { OpenAIChatModel } from './services/ai/openai/openaiChatModel.js';
import { OpenAIImageReader } from './services/ai/openai/openaiImageReader.js';
import { OpenAITranscriber } from './services/ai/openai/openaiTranscriber.js';
import type { ChatModel, ImageReader } from './services/ai/ports.js';
import { createCreatePaymentLinkTool } from './services/ai/tools/createPaymentLink.tool.js';
import { createGetDeliveryQuoteTool } from './services/ai/tools/getDeliveryQuote.tool.js';
import { createSearchCatalogTool } from './services/ai/tools/searchCatalog.tool.js';
import { AdminService } from './services/admin/admin.service.js';
import { BillingService } from './services/billing/billing.service.js';
import type { CatalogExtractor } from './services/catalog/catalogExtraction.js';
import { CatalogImportService } from './services/catalog/catalogImport.service.js';
import { CustomerMessenger } from './services/messaging/customerMessenger.js';
import { InstagramGateway, WhatsAppGateway } from './services/messaging/gateways.js';
import { InstagramClient } from './services/messaging/instagramClient.js';
import { InboxService } from './services/messaging/inbox.service.js';
import { InboundMessageService } from './services/messaging/inboundMessage.service.js';
import { WhatsAppAccountResolver } from './services/messaging/whatsappAccountResolver.js';
import { WhatsAppClient } from './services/messaging/whatsappClient.js';
import { WhatsAppDeliveryNotifier } from './services/messaging/whatsappDeliveryNotifier.js';
import { CheckoutService, type CheckoutProvider } from './services/orders/checkout.service.js';
import { DeliveryQuoteService } from './services/orders/deliveryQuote.service.js';
import { DeliveriesRepository } from './repositories/deliveries.repository.js';
import { MerchantIntegrationsRepository } from './repositories/merchantIntegrations.repository.js';
import { OrdersRepository } from './repositories/orders.repository.js';
import { WebhookEventsRepository } from './repositories/webhookEvents.repository.js';
import { MerchantSetupService } from './services/onboarding/merchantSetup.service.js';
import { PaymentReminderService } from './services/orders/paymentReminder.service.js';
import { OrderFulfillmentService } from './services/orders/orderFulfillment.service.js';
import { StripeCheckoutProvider } from './services/stripe/stripeCheckoutProvider.js';
import { StripeConnectService } from './services/stripe/stripeConnect.service.js';
import { DeliveryTrackingService } from './services/orders/deliveryTracking.service.js';
import { UberClient } from './services/uber/uberClient.js';
import { UberCredentialsResolver } from './services/uber/uberCredentialsResolver.js';
import { UberDirectService } from './services/uber/uberDirect.service.js';
import { UberTokenProvider } from './services/uber/uberTokenProvider.js';
import { createInstagramWebhookHandler } from './webhooks/instagram.webhook.js';
import {
  createConnectEventHandlers,
  createPlatformEventHandlers,
  createStripeWebhookHandler,
} from './webhooks/stripe.webhook.js';
import { createUberWebhookHandler } from './webhooks/uber.webhook.js';
import {
  createWhatsAppVerifyHandler,
  createWhatsAppWebhookHandler,
} from './webhooks/whatsapp.webhook.js';

/** Modèle conversationnel, lecteur de photos et extracteur de catalogue selon AI_PROVIDER. */
function buildAiProvider(
  env: Env,
  logger: Logger,
): { chatModel: ChatModel; imageReader: ImageReader; catalogExtractor: CatalogExtractor } {
  if (env.AI_PROVIDER === 'anthropic') {
    const anthropic = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
    return {
      chatModel: new AnthropicChatModel({
        client: anthropic,
        model: env.ANTHROPIC_CHAT_MODEL,
        effort: env.ANTHROPIC_EFFORT,
        logger,
      }),
      imageReader: new AnthropicImageReader(anthropic, env.ANTHROPIC_CHAT_MODEL),
      catalogExtractor: new AnthropicCatalogExtractor(anthropic, env.ANTHROPIC_CHAT_MODEL),
    };
  }
  const openai = new OpenAI({ apiKey: env.OPENAI_API_KEY });
  return {
    chatModel: new OpenAIChatModel(openai, env.OPENAI_CHAT_MODEL),
    imageReader: new OpenAIImageReader(openai, env.OPENAI_CHAT_MODEL),
    catalogExtractor: new OpenAICatalogExtractor(openai, env.OPENAI_CHAT_MODEL),
  };
}

/** Assemble les dépendances de l'application (injection manuelle, sans framework). */
export function buildContainer(
  env: Env,
  logger: Logger,
  overrides: { checkoutProvider?: CheckoutProvider } = {},
) {
  const db = createServiceClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
  const secretBox = new SecretBox(env.ENCRYPTION_KEY);

  const repositories = {
    merchants: new MerchantsRepository(db),
    merchantIntegrations: new MerchantIntegrationsRepository(db),
    customers: new CustomersRepository(db),
    conversations: new ConversationsRepository(db),
    messages: new MessagesRepository(db),
    products: new ProductsRepository(db),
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

  // --- Messagerie WhatsApp ---------------------------------------------------
  const whatsapp = new WhatsAppClient({ graphApiVersion: env.META_GRAPH_API_VERSION, logger });
  const whatsappAccounts = new WhatsAppAccountResolver(
    repositories.merchantIntegrations,
    secretBox,
    env.WHATSAPP_DEMO_PHONE_NUMBER_ID && env.WHATSAPP_DEMO_ACCESS_TOKEN
      ? {
          phoneNumberId: env.WHATSAPP_DEMO_PHONE_NUMBER_ID,
          accessToken: env.WHATSAPP_DEMO_ACCESS_TOKEN,
        }
      : undefined,
  );

  const instagram = new InstagramClient({ graphApiVersion: env.META_GRAPH_API_VERSION, logger });
  const gateways = {
    whatsapp: new WhatsAppGateway(repositories.merchants, whatsappAccounts, whatsapp),
    instagram: new InstagramGateway(
      repositories.merchants,
      repositories.merchantIntegrations,
      secretBox,
      instagram,
    ),
  };
  const messenger = new CustomerMessenger({
    customers: repositories.customers,
    messages: repositories.messages,
    gateways,
    logger,
  });

  // --- Paiement (Stripe Connect) --------------------------------------------------
  const stripe = new Stripe(env.STRIPE_SECRET_KEY);
  const stripeConnect = new StripeConnectService({
    stripe,
    merchants: repositories.merchants,
    dashboardBaseUrl: env.DASHBOARD_BASE_URL,
    logger,
  });

  // --- Commandes ---------------------------------------------------------------
  const deliveryQuotes = new DeliveryQuoteService({
    uber: uberDirect,
    conversations: repositories.conversations,
  });
  const checkout = new CheckoutService({
    products: repositories.products,
    orders: repositories.orders,
    customers: repositories.customers,
    conversations: repositories.conversations,
    quotes: deliveryQuotes,
    provider:
      overrides.checkoutProvider ??
      new StripeCheckoutProvider({
        stripe,
        successUrl: env.STRIPE_CHECKOUT_SUCCESS_URL,
        cancelUrl: env.STRIPE_CHECKOUT_CANCEL_URL,
        expiresInMinutes: env.STRIPE_CHECKOUT_EXPIRES_MINUTES,
      }),
    logger,
  });

  // --- Agent IA ------------------------------------------------------------------
  const { chatModel, imageReader, catalogExtractor } = buildAiProvider(env, logger);
  const transcriber = new OpenAITranscriber(
    new OpenAI({ apiKey: env.OPENAI_API_KEY }),
    env.OPENAI_TRANSCRIPTION_MODEL,
  );
  const agent = new AgentService({
    model: chatModel,
    tools: [
      createSearchCatalogTool(repositories.products),
      createGetDeliveryQuoteTool(deliveryQuotes, logger),
      createCreatePaymentLinkTool(checkout, logger),
    ],
    memory: new ConversationMemory(repositories.messages, env.AGENT_MEMORY_MAX_MESSAGES),
    messages: repositories.messages,
    logger,
    maxToolIterations: env.AGENT_MAX_TOOL_ITERATIONS,
  });
  const inboundMessages = new InboundMessageService({
    gateways,
    customers: repositories.customers,
    conversations: repositories.conversations,
    messages: repositories.messages,
    transcriber,
    imageReader,
    agent,
    queue: new KeyedQueue(),
    logger,
  });

  // --- Suivi de livraison ----------------------------------------------------------
  const deliveryTracking = new DeliveryTrackingService({
    deliveries: repositories.deliveries,
    orders: repositories.orders,
    notifier: new WhatsAppDeliveryNotifier({
      orders: repositories.orders,
      merchants: repositories.merchants,
      messenger,
    }),
    logger,
  });
  const billing = new BillingService({
    stripe,
    merchants: repositories.merchants,
    dashboardBaseUrl: env.DASHBOARD_BASE_URL,
    logger,
  });
  const fulfillment = new OrderFulfillmentService({
    orders: repositories.orders,
    merchants: repositories.merchants,
    deliveries: repositories.deliveries,
    uber: uberDirect,
    messenger,
    onOrderPaid: async (order) => {
      const merchant = await repositories.merchants.findById(order.merchant_id);
      if (merchant) await billing.reportPaidOrder(merchant, order.id);
    },
    logger,
  });

  // --- Catalogue -------------------------------------------------------------------
  const catalogImport = new CatalogImportService({
    extractor: catalogExtractor,
    products: repositories.products,
    logger,
  });

  const constructStripeEvent = (rawBody: Buffer, signature: string, secret: string) =>
    stripe.webhooks.constructEvent(rawBody, signature, secret);

  const webhooks = {
    uber: createUberWebhookHandler({
      resolveSigningKey: (customerId) => uberCredentials.webhookSigningKey(customerId),
      webhookEvents: repositories.webhookEvents,
      tracking: deliveryTracking,
      logger,
    }),
    stripe: createStripeWebhookHandler({
      constructEvent: constructStripeEvent,
      secret: env.STRIPE_WEBHOOK_SECRET,
      handlers: createPlatformEventHandlers(fulfillment, repositories.orders, billing),
      webhookEvents: repositories.webhookEvents,
      logger,
    }),
    stripeConnect: createStripeWebhookHandler({
      constructEvent: constructStripeEvent,
      secret: env.STRIPE_CONNECT_WEBHOOK_SECRET,
      handlers: createConnectEventHandlers(repositories.merchants),
      webhookEvents: repositories.webhookEvents,
      logger,
    }),
    whatsappVerify: createWhatsAppVerifyHandler({ verifyToken: env.META_WEBHOOK_VERIFY_TOKEN }),
    whatsapp: createWhatsAppWebhookHandler({
      appSecret: env.META_APP_SECRET,
      verifyToken: env.META_WEBHOOK_VERIFY_TOKEN,
      dispatch: (event) => inboundMessages.enqueue(event),
      logger,
    }),
    instagram: createInstagramWebhookHandler({
      appSecret: env.INSTAGRAM_APP_SECRET ?? env.META_APP_SECRET,
      dispatch: (event) => inboundMessages.enqueue(event),
      logger,
    }),
  };

  const paymentReminders = new PaymentReminderService({
    orders: repositories.orders,
    merchants: repositories.merchants,
    messenger,
    logger,
    delayMinutes: env.PAYMENT_REMINDER_DELAY_MINUTES,
  });
  const inbox = new InboxService({
    conversations: repositories.conversations,
    customers: repositories.customers,
    messages: repositories.messages,
    messenger,
    logger,
  });
  const merchantSetup = new MerchantSetupService({
    merchants: repositories.merchants,
    integrations: repositories.merchantIntegrations,
    products: repositories.products,
    whatsapp,
    instagram,
    uberTokens: uberTokenProvider,
    secretBox,
    apiBaseUrl: env.API_BASE_URL,
    hasPlatformUberAccount: Boolean(fallbackCredentials),
    logger,
  });

  const auth: AuthDeps = {
    verifyAccessToken: async (token) => {
      const { data, error } = await db.auth.getUser(token);
      return error || !data.user ? null : { id: data.user.id, email: data.user.email ?? null };
    },
    merchants: repositories.merchants,
  };
  const adminService = new AdminService(db);
  const api = {
    requireAdmin: createRequireAdmin({
      verifyAccessToken: auth.verifyAccessToken,
      isAdmin: (userId) => adminService.isAdmin(userId),
    }),
    admin: createAdminController(adminService),
    requireUser: createRequireUser(auth),
    requireMerchant: createRequireMerchant(auth),
    setup: createSetupController(merchantSetup),
    conversations: createConversationsController(inbox),
    billing: createBillingController(billing),
    catalog: createCatalogController(catalogImport),
    payments: createPaymentsController(stripeConnect),
    orders: createOrdersController({ orders: repositories.orders, fulfillment }),
  };

  return {
    repositories,
    secretBox,
    uberDirect,
    deliveryQuotes,
    checkout,
    agent,
    inboundMessages,
    deliveryTracking,
    fulfillment,
    catalogImport,
    stripeConnect,
    paymentReminders,
    adminService,
    billing,
    inbox,
    merchantSetup,
    webhooks,
    api,
  };
}

export type Container = ReturnType<typeof buildContainer>;
