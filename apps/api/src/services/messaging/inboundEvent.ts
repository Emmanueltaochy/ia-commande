import type { Channel } from '../../types/database.js';
import type { InstagramMessagingEvent } from '../../types/instagram.js';
import type { InboundWhatsAppEvent } from '../../types/whatsapp.js';
import type { MediaRef } from './channelGateway.js';

export type InboundContent =
  | { type: 'text'; text: string }
  | { type: 'audio'; media: MediaRef }
  | { type: 'image'; media: MediaRef; caption: string | null }
  | { type: 'location'; latitude: number; longitude: number; label: string | null }
  /** Réponse à un bouton ou à une liste. */
  | { type: 'choice'; text: string }
  /** Réaction, autocollant… : rien à répondre. */
  | { type: 'silent' }
  | { type: 'unsupported'; kind: string };

/** Message entrant, ramené à une forme commune à tous les canaux. */
export interface InboundEvent {
  channel: Channel;
  /** Compte de la boutique sur le canal : identifiant du numéro WhatsApp ou du compte Instagram. */
  accountId: string;
  /** Identifiant du client sur le canal (numéro WhatsApp, identifiant Instagram). */
  from: string;
  contactName: string | null;
  /** Identifiant unique du message chez Meta : sert à ignorer les rejeux. */
  messageId: string;
  content: InboundContent;
}

const SILENT_WHATSAPP_TYPES = new Set(['reaction', 'sticker', 'system', 'unsupported']);

export function fromWhatsApp(event: InboundWhatsAppEvent): InboundEvent {
  const { message } = event;
  let content: InboundContent = { type: 'unsupported', kind: message.type };

  if (SILENT_WHATSAPP_TYPES.has(message.type)) {
    content = { type: 'silent' };
  } else if (message.type === 'text') {
    content = { type: 'text', text: message.text?.body ?? '' };
  } else if (message.type === 'audio' && message.audio) {
    content = { type: 'audio', media: { id: message.audio.id, mimeType: message.audio.mime_type } };
  } else if (message.type === 'image' && message.image) {
    content = {
      type: 'image',
      media: { id: message.image.id, mimeType: message.image.mime_type },
      caption: message.image.caption?.trim() || null,
    };
  } else if (message.type === 'location' && message.location) {
    content = {
      type: 'location',
      latitude: message.location.latitude,
      longitude: message.location.longitude,
      label: [message.location.name, message.location.address].filter(Boolean).join(', ') || null,
    };
  } else if (message.type === 'interactive') {
    const reply = message.interactive?.button_reply ?? message.interactive?.list_reply;
    if (reply) content = { type: 'choice', text: reply.title };
  } else if (message.type === 'button' && message.button) {
    content = { type: 'choice', text: message.button.text };
  }

  return {
    channel: 'whatsapp',
    accountId: event.phoneNumberId,
    from: message.from,
    contactName: event.contactName,
    messageId: message.id,
    content,
  };
}

/** Renvoie null pour ce qui n'est pas un message d'un client (écho de nos envois, accusés…). */
export function fromInstagram(accountId: string, event: InstagramMessagingEvent): InboundEvent | null {
  const message = event.message;
  const from = event.sender?.id;
  if (!message?.mid || !from || message.is_echo || from === accountId) return null;

  let content: InboundContent;
  const attachment = message.attachments?.[0];
  if (message.quick_reply && message.text) {
    content = { type: 'choice', text: message.text };
  } else if (attachment?.type === 'audio' && attachment.payload?.url) {
    content = { type: 'audio', media: { url: attachment.payload.url } };
  } else if (attachment?.type === 'image' && attachment.payload?.url) {
    content = { type: 'image', media: { url: attachment.payload.url }, caption: message.text?.trim() || null };
  } else if (message.text) {
    content = { type: 'text', text: message.text };
  } else if (attachment?.type === 'like_heart' || attachment?.type === 'reel' || attachment?.type === 'story_mention') {
    content = { type: 'silent' };
  } else {
    content = { type: 'unsupported', kind: attachment?.type ?? 'inconnu' };
  }

  return { channel: 'instagram', accountId, from, contactName: null, messageId: message.mid, content };
}
