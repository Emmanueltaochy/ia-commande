import type { Logger } from '../../config/logger.js';
import { AppError } from '../../lib/errors.js';
import type { DownloadedMedia } from './channelGateway.js';

export type { DownloadedMedia };

export class WhatsAppApiError extends AppError {
  constructor(
    message: string,
    readonly httpStatus: number | null,
    readonly metaCode?: number,
    options?: ErrorOptions,
  ) {
    super(message, 502, 'whatsapp_api_error', options);
  }
}

export interface WhatsAppClientOptions {
  graphApiVersion: string;
  logger: Logger;
  fetchFn?: typeof fetch;
  graphBaseUrl?: string;
  timeoutMs?: number;
}

export interface WhatsAppAccount {
  phoneNumberId: string;
  accessToken: string;
}

/** Limite WhatsApp d'un message texte. */
const MAX_TEXT_LENGTH = 4096;
/** Taille maximale acceptée pour un média entrant (audio 16 Mo côté WhatsApp). */
const MAX_MEDIA_BYTES = 16 * 1024 * 1024;

/** Client de la WhatsApp Cloud API (Graph API de Meta). */
export class WhatsAppClient {
  private readonly fetchFn: typeof fetch;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;

  constructor(private readonly options: WhatsAppClientOptions) {
    this.fetchFn = options.fetchFn ?? fetch;
    this.baseUrl = `${options.graphBaseUrl ?? 'https://graph.facebook.com'}/${options.graphApiVersion}`;
    this.timeoutMs = options.timeoutMs ?? 15_000;
  }

  /** Envoie un message texte ; renvoie l'identifiant WhatsApp du message (wamid). */
  async sendText(account: WhatsAppAccount, to: string, body: string): Promise<string | null> {
    const text = body.length > MAX_TEXT_LENGTH ? `${body.slice(0, MAX_TEXT_LENGTH - 1)}…` : body;
    const response = await this.graph<{ messages?: Array<{ id: string }> }>(
      account,
      `/${account.phoneNumberId}/messages`,
      {
        method: 'POST',
        body: {
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to,
          type: 'text',
          text: { body: text, preview_url: true },
        },
      },
    );
    return response.messages?.[0]?.id ?? null;
  }

  /** Lit la fiche du numéro : sert à vérifier un couple numéro / jeton au moment où on l'enregistre. */
  async getPhoneNumber(
    account: WhatsAppAccount,
  ): Promise<{ displayPhoneNumber: string | null; verifiedName: string | null }> {
    const data = await this.graph<{ display_phone_number?: string; verified_name?: string }>(
      account,
      `/${encodeURIComponent(account.phoneNumberId)}?fields=display_phone_number,verified_name`,
      { method: 'GET' },
    );
    return {
      displayPhoneNumber: data.display_phone_number ?? null,
      verifiedName: data.verified_name ?? null,
    };
  }

  /**
   * Marque le message comme lu et affiche « en train d'écrire » pendant que l'agent
   * réfléchit. Purement cosmétique : un échec est journalisé sans interrompre le flux.
   */
  async markAsReadAndTyping(account: WhatsAppAccount, messageId: string): Promise<void> {
    try {
      await this.graph(account, `/${account.phoneNumberId}/messages`, {
        method: 'POST',
        body: {
          messaging_product: 'whatsapp',
          status: 'read',
          message_id: messageId,
          typing_indicator: { type: 'text' },
        },
      });
    } catch (error) {
      this.options.logger.debug({ err: error }, 'WhatsApp : accusé de lecture non envoyé');
    }
  }

  /** Télécharge un média entrant (note vocale, photo) : résolution de l'URL puis contenu. */
  async downloadMedia(account: WhatsAppAccount, mediaId: string): Promise<DownloadedMedia> {
    const meta = await this.graph<{ url?: string; mime_type?: string; file_size?: number }>(
      account,
      `/${encodeURIComponent(mediaId)}`,
      { method: 'GET' },
    );
    if (!meta.url) {
      throw new WhatsAppApiError('Média WhatsApp sans URL de téléchargement', 200);
    }
    if (meta.file_size && meta.file_size > MAX_MEDIA_BYTES) {
      throw new WhatsAppApiError('Média WhatsApp trop volumineux', 200);
    }

    let response: Response;
    try {
      response = await this.fetchFn(meta.url, {
        headers: { Authorization: `Bearer ${account.accessToken}` },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (cause) {
      throw new WhatsAppApiError('Téléchargement du média impossible', null, undefined, { cause });
    }
    if (!response.ok) {
      throw new WhatsAppApiError(
        `Téléchargement du média refusé (${response.status})`,
        response.status,
      );
    }
    const data = Buffer.from(await response.arrayBuffer());
    if (data.length > MAX_MEDIA_BYTES) {
      throw new WhatsAppApiError('Média WhatsApp trop volumineux', 200);
    }
    return {
      data,
      mimeType: meta.mime_type ?? response.headers.get('content-type') ?? 'application/octet-stream',
    };
  }

  private async graph<T>(
    account: WhatsAppAccount,
    path: string,
    init: { method: 'GET' | 'POST'; body?: unknown },
  ): Promise<T> {
    let response: Response;
    try {
      response = await this.fetchFn(`${this.baseUrl}${path}`, {
        method: init.method,
        headers: {
          Authorization: `Bearer ${account.accessToken}`,
          ...(init.body !== undefined && { 'Content-Type': 'application/json' }),
        },
        ...(init.body !== undefined && { body: JSON.stringify(init.body) }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (cause) {
      throw new WhatsAppApiError('WhatsApp Cloud API injoignable', null, undefined, { cause });
    }

    const payload = (await response.json().catch(() => null)) as
      | (T & { error?: { message?: string; code?: number } })
      | null;
    if (!response.ok || payload === null) {
      throw new WhatsAppApiError(
        payload?.error?.message ?? `WhatsApp Cloud API a répondu ${response.status}`,
        response.status,
        payload?.error?.code,
      );
    }
    return payload;
  }
}
