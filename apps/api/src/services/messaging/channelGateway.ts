import type { Channel, MerchantRow } from '../../types/database.js';

/** Référence d'un média reçu : identifiant à résoudre (WhatsApp) ou URL directe (Instagram). */
export interface MediaRef {
  id?: string;
  url?: string;
  mimeType?: string;
}

export interface DownloadedMedia {
  data: Buffer;
  mimeType: string;
}

/**
 * Ce que le reste de l'application attend d'un canal de messagerie. Chaque canal
 * (WhatsApp, Instagram) fournit sa passerelle ; le traitement des messages, la boîte
 * de réception et les notifications ne connaissent que cette interface.
 */
export interface ChannelGateway {
  /** Retrouve la boutique à partir de l'identifiant de son compte sur le canal. */
  findMerchant(accountId: string): Promise<MerchantRow | null>;
  sendText(merchant: MerchantRow, recipientId: string, text: string): Promise<void>;
  /** Accusé de lecture / « en train d'écrire ». Cosmétique : ne doit jamais lever d'erreur. */
  acknowledge(merchant: MerchantRow, recipientId: string, messageId: string): Promise<void>;
  downloadMedia(merchant: MerchantRow, media: MediaRef): Promise<DownloadedMedia>;
}

export type ChannelGateways = Partial<Record<Channel, ChannelGateway>>;
