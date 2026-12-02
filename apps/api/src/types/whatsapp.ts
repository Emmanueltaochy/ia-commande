/** Charges utiles du webhook WhatsApp Cloud API (champs utilisés uniquement). */

export interface WhatsAppMedia {
  id: string;
  mime_type?: string;
  caption?: string;
  voice?: boolean;
}

export interface WhatsAppInboundMessage {
  id: string;
  from: string;
  timestamp: string;
  type:
    | 'text'
    | 'audio'
    | 'image'
    | 'location'
    | 'interactive'
    | 'button'
    | 'document'
    | 'video'
    | 'sticker'
    | 'reaction'
    | 'contacts'
    | 'order'
    | 'system'
    | 'unsupported'
    | string;
  text?: { body: string };
  audio?: WhatsAppMedia;
  image?: WhatsAppMedia;
  location?: { latitude: number; longitude: number; name?: string; address?: string };
  interactive?: {
    type: string;
    button_reply?: { id: string; title: string };
    list_reply?: { id: string; title: string; description?: string };
  };
  button?: { text: string; payload?: string };
}

export interface WhatsAppChangeValue {
  messaging_product: 'whatsapp';
  metadata: { display_phone_number: string; phone_number_id: string };
  contacts?: Array<{ wa_id: string; profile?: { name?: string } }>;
  messages?: WhatsAppInboundMessage[];
  statuses?: unknown[];
}

export interface WhatsAppWebhookPayload {
  object: string;
  entry?: Array<{
    id: string;
    changes?: Array<{ field: string; value: WhatsAppChangeValue }>;
  }>;
}

/** Message entrant aplati, prêt à être traité. */
export interface InboundWhatsAppEvent {
  phoneNumberId: string;
  contactName: string | null;
  message: WhatsAppInboundMessage;
}
