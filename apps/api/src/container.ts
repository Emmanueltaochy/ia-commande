import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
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
import { AgentService } from './services/ai/agent.service.js';
import { AnthropicChatModel } from './services/ai/anthropic/anthropicChatModel.js';
import { AnthropicImageReader } from './services/ai/anthropic/anthropicImageReader.js';
import { ConversationMemory } from './services/ai/conversationMemory.js';
import { OpenAIChatModel } from './services/ai/openai/openaiChatModel.js';
import { OpenAIImageReader } from './services/ai/openai/openaiImageReader.js';
import { OpenAITranscriber } from './services/ai/openai/openaiTranscriber.js';
import type { ChatModel, ImageReader } from './services/ai/ports.js';
import { createCreatePaymentLinkTool } from './services/ai/tools/createPaymentLink.tool.js';
import { createGetDeliveryQuoteTool } from './services/ai/tools/getDeliveryQuote.tool.js';
import { createSearchCatalogTool } from './services/ai/tools/searchCatalog.tool.js';
import { InboundMessageService } from './services/messaging/inboundMessage.service.js';
import { WhatsAppAccountResolver } from './services/messaging/whatsappAccountResolver.js';
import { WhatsAppClient } from './services/messaging/whatsappClient.js';
import { WhatsAppDeliveryNotifier } from './services/messaging/whatsappDeliveryNotifier.js';
import {
  CheckoutService,
  UnavailableCheckoutProvider,
  type CheckoutProvider,
} from './services/orders/checkout.service.js';
import { DeliveryQuoteService } from './services/orders/deliveryQuote.service.js';
import { DeliveriesRepository } from './repositories/deliveries.repository.js';
import { MerchantIntegrationsRepository } from './repositories/merchantIntegrations.repository.js';
import { OrdersRepository } from './repositories/orders.repository.js';
import { WebhookEventsRepository } from './repositories/webhookEvents.repository.js';
import { DeliveryTrackingService } from './services/orders/deliveryTracking.service.js';
import { UberClient } from './services/uber/uberClient.js';
import { UberCredentialsResolver } from './services/uber/uberCredentialsResolver.js';
import { UberDirectService } from './services/uber/uberDirect.service.js';
import { UberTokenProvider } from './services/uber/uberTokenProvider.js';
import { createUberWebhookHandler } from './webhooks/uber.webhook.js';
import {
  createWhatsAppVerifyHandler,
  createWhatsAppWebhookHandler,
} from './webhooks/whatsapp.webhook.js';

/** Modèle conversationnel et lecteur de photos selon AI_PROVIDER. */
function buildAiProvider(env: Env, logger: Logger): { chatModel: ChatModel; imageReader: ImageReader } {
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
    };
  }
  const openai = new OpenAI({ apiKey: env.OPENAI_API_KEY });
  return {
    chatModel: new OpenAIChatModel(openai, env.OPENAI_CHAT_MODEL),
    imageReader: new OpenAIImageReader(openai, env.OPENAI_CHAT_MODEL),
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
    // Le fournisseur Stripe Connect est branché à l'étape 4.
    provider: overrides.checkoutProvider ?? new UnavailableCheckoutProvider(),
    logger,
  });

  // --- Agent IA ------------------------------------------------------------------
  const { chatModel, imageReader } = buildAiProvider(env, logger);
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
    merchants: repositories.merchants,
    customers: repositories.customers,
    conversations: repositories.conversations,
    messages: repositories.messages,
    whatsapp,
    accounts: whatsappAccounts,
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
      customers: repositories.customers,
      merchants: repositories.merchants,
      messages: repositories.messages,
      accounts: whatsappAccounts,
      whatsapp,
      logger,
    }),
    logger,
  });

  const webhooks = {
    uber: createUberWebhookHandler({
      resolveSigningKey: (customerId) => uberCredentials.webhookSigningKey(customerId),
      webhookEvents: repositories.webhookEvents,
      tracking: deliveryTracking,
      logger,
    }),
    whatsappVerify: createWhatsAppVerifyHandler({ verifyToken: env.META_WEBHOOK_VERIFY_TOKEN }),
    whatsapp: createWhatsAppWebhookHandler({
      appSecret: env.META_APP_SECRET,
      verifyToken: env.META_WEBHOOK_VERIFY_TOKEN,
      dispatch: (event) => inboundMessages.enqueue(event),
      logger,
    }),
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
    webhooks,
  };
}

export type Container = ReturnType<typeof buildContainer>;
