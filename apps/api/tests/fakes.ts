/** Faux dépôts en mémoire et données de test partagées par les tests de l'agent. */
import type { NewMessage } from '../src/repositories/messages.repository.js';
import type { NewOrder } from '../src/repositories/orders.repository.js';
import type { AgentMessage, ChatCompletion, ChatModel, ToolDefinition } from '../src/services/ai/ports.js';
import type {
  ConversationRow,
  CustomerRow,
  MerchantRow,
  MessageRow,
  OrderRow,
  ProductRow,
} from '../src/types/database.js';

export const PRODUCT_WINE = '11111111-1111-4111-8111-111111111111';
export const PRODUCT_CHEESE = '22222222-2222-4222-8222-222222222222';

export function merchant(overrides: Partial<MerchantRow> = {}): MerchantRow {
  return {
    id: 'm1',
    name: 'Cave du Lac',
    slug: 'cave-du-lac',
    vertical: 'caviste',
    contact_email: 'contact@cavedulac.test',
    country: 'CH',
    currency: 'CHF',
    locale: 'fr',
    timezone: 'Europe/Zurich',
    pickup_address: 'Rue du Rhône 1, 1204 Genève',
    pickup_latitude: 46.2,
    pickup_longitude: 6.14,
    pickup_phone: '+41220000000',
    pickup_instructions: null,
    prep_time_minutes: 10,
    opening_hours: {},
    ai_paused: false,
    ai_instructions: null,
    whatsapp_phone_number_id: 'pn_1',
    whatsapp_display_number: '+41 22 000 00 00',
    instagram_account_id: null,
    plan: 'pro',
    subscription_status: 'active',
    stripe_customer_id: null,
    stripe_subscription_id: null,
    included_orders: 300,
    overage_fee_cents: 110,
    transaction_fee_bps: 100,
    stripe_account_id: 'acct_1',
    stripe_charges_enabled: true,
    stripe_payouts_enabled: true,
    ...overrides,
  };
}

export function customer(overrides: Partial<CustomerRow> = {}): CustomerRow {
  return {
    id: 'c1',
    merchant_id: 'm1',
    channel: 'whatsapp',
    channel_user_id: '41790000000',
    display_name: 'Léa',
    phone: '+41790000000',
    default_address: null,
    default_dropoff_notes: null,
    orders_count: 0,
    ...overrides,
  };
}

export function conversation(overrides: Partial<ConversationRow> = {}): ConversationRow {
  return {
    id: 'conv1',
    merchant_id: 'm1',
    customer_id: 'c1',
    channel: 'whatsapp',
    status: 'active',
    ai_paused: false,
    context: {},
    last_inbound_at: null,
    last_message_at: null,
    ...overrides,
  };
}

export function products(): ProductRow[] {
  return [
    {
      id: PRODUCT_WINE,
      merchant_id: 'm1',
      name: 'Chasselas de Lavaux 2023',
      description: 'Blanc sec et minéral',
      category: 'Vins blancs',
      price_cents: 2400,
      currency: 'CHF',
      stock_quantity: 5,
      is_available: true,
      requires_age_check: true,
    },
    {
      id: PRODUCT_CHEESE,
      merchant_id: 'm1',
      name: 'Gruyère AOP 18 mois',
      description: null,
      category: 'Fromages',
      price_cents: 1450,
      currency: 'CHF',
      stock_quantity: null,
      is_available: true,
      requires_age_check: false,
    },
  ];
}

/** Fil de messages en mémoire, avec l'unicité de l'identifiant externe comme en base. */
export class FakeMessages {
  rows: MessageRow[] = [];

  async existsByExternalId(_merchantId: string, externalId: string): Promise<boolean> {
    return this.rows.some((row) => row.external_message_id === externalId);
  }

  async insert(message: NewMessage): Promise<boolean> {
    if (
      message.externalMessageId &&
      this.rows.some((row) => row.external_message_id === message.externalMessageId)
    ) {
      return false;
    }
    this.rows.push({
      id: `msg_${this.rows.length + 1}`,
      conversation_id: message.conversationId,
      merchant_id: message.merchantId,
      role: message.role,
      content_type: message.contentType ?? 'text',
      content: message.content ?? null,
      media_id: message.mediaId ?? null,
      media_mime_type: message.mediaMimeType ?? null,
      tool_calls: message.toolCalls ?? null,
      tool_call_id: message.toolCallId ?? null,
      external_message_id: message.externalMessageId ?? null,
      created_at: new Date(1_800_000_000_000 + this.rows.length).toISOString(),
    });
    return true;
  }

  async listRecent(conversationId: string, limit: number): Promise<MessageRow[]> {
    return this.rows.filter((row) => row.conversation_id === conversationId).slice(-limit);
  }
}

export class FakeOrders {
  rows: OrderRow[] = [];
  canceled: Array<{ id: string; reason: string }> = [];

  async create(order: NewOrder): Promise<OrderRow> {
    const row: OrderRow = {
      ...order,
      id: `order_${this.rows.length + 1}`,
      order_number: this.rows.length + 1,
      status: 'awaiting_payment',
      stripe_checkout_session_id: null,
      stripe_payment_intent_id: null,
      checkout_url: null,
      checkout_expires_at: null,
    };
    this.rows.push(row);
    return row;
  }

  async findById(id: string): Promise<OrderRow | null> {
    return this.rows.find((row) => row.id === id) ?? null;
  }

  async attachCheckout(
    id: string,
    checkout: { sessionId: string; url: string; expiresAt: string | null },
  ): Promise<void> {
    const row = this.rows.find((candidate) => candidate.id === id)!;
    row.stripe_checkout_session_id = checkout.sessionId;
    row.checkout_url = checkout.url;
    row.checkout_expires_at = checkout.expiresAt;
  }

  async cancelUnpaid(id: string, reason: string): Promise<void> {
    this.canceled.push({ id, reason });
    this.rows.find((candidate) => candidate.id === id)!.status = 'canceled';
  }
}

export type ScriptedTurn =
  | { say: string }
  | { call: Array<{ name: string; args: unknown }> };

/** Modèle scripté : rejoue des tours prévus d'avance et garde trace de ce qu'il a reçu. */
export class ScriptedChatModel implements ChatModel {
  requests: Array<{ messages: AgentMessage[]; tools: ToolDefinition[] }> = [];
  private callCount = 0;

  constructor(private readonly script: ScriptedTurn[]) {}

  async complete(request: {
    messages: AgentMessage[];
    tools: ToolDefinition[];
  }): Promise<ChatCompletion> {
    this.requests.push({ messages: structuredClone(request.messages), tools: request.tools });
    const turn = this.script.shift();
    if (!turn) throw new Error('ScriptedChatModel : plus de tour prévu');
    if ('say' in turn) return { content: turn.say, toolCalls: [] };
    return {
      content: null,
      toolCalls: turn.call.map((call) => ({
        id: `call_${(this.callCount += 1)}`,
        name: call.name,
        arguments: JSON.stringify(call.args),
      })),
    };
  }

  /** Résultats d'outils que le modèle a reçus lors de sa dernière sollicitation. */
  lastToolResults(): Array<Record<string, any>> {
    const messages = this.requests.at(-1)?.messages ?? [];
    return messages.flatMap((message) =>
      message.role === 'tool' ? [JSON.parse(message.content) as Record<string, any>] : [],
    );
  }
}
