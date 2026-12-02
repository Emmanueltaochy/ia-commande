import type { Logger } from '../../config/logger.js';
import { AppError } from '../../lib/errors.js';
import type { DownloadedMedia } from './channelGateway.js';

export class InstagramApiError extends AppError {
  constructor(
    message: string,
    readonly httpStatus: number | null,
    options?: ErrorOptions,
  ) {
    super(message, 502, 'instagram_api_error', options);
  }
}

export interface InstagramAccount {
  accountId: string;
  accessToken: string;
}

export interface InstagramClientOptions {
  graphApiVersion: string;
  logger: Logger;
  fetchFn?: typeof fetch;
  graphBaseUrl?: string;
  timeoutMs?: number;
}

/** Limite d'un message texte Instagram. */
const MAX_TEXT_LENGTH = 1000;
const MAX_MEDIA_BYTES = 16 * 1024 * 1024;

/** Découpe un texte trop long sur des fins de ligne ou d'espace, jamais au milieu d'un mot. */
export function splitMessage(text: string, limit = MAX_TEXT_LENGTH): string[] {
  const parts: string[] = [];
  let rest = text.trim();
  while (rest.length > limit) {
    const window = rest.slice(0, limit);
    const cut = Math.max(window.lastIndexOf('\n'), window.lastIndexOf(' '));
    const end = cut > limit / 2 ? cut : limit;
    parts.push(rest.slice(0, end).trimEnd());
    rest = rest.slice(end).trimStart();
  }
  if (rest) parts.push(rest);
  return parts;
}

/** Client de l'API Instagram Messaging (API Instagram avec connexion Instagram). */
export class InstagramClient {
  private readonly fetchFn: typeof fetch;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;

  constructor(private readonly options: InstagramClientOptions) {
    this.fetchFn = options.fetchFn ?? fetch;
    this.baseUrl = `${options.graphBaseUrl ?? 'https://graph.instagram.com'}/${options.graphApiVersion}`;
    this.timeoutMs = options.timeoutMs ?? 15_000;
  }

  /** Vérifie un jeton et renvoie le compte professionnel auquel il donne accès. */
  async getAccount(accessToken: string): Promise<{ accountId: string; username: string | null }> {
    const data = await this.graph<{ user_id?: string; id?: string; username?: string }>(
      accessToken,
      '/me?fields=user_id,username',
      { method: 'GET' },
    );
    const accountId = data.user_id ?? data.id;
    if (!accountId) throw new InstagramApiError('Compte Instagram introuvable pour ce jeton', 200);
    return { accountId: String(accountId), username: data.username ?? null };
  }

  async sendText(account: InstagramAccount, recipientId: string, text: string): Promise<void> {
    for (const part of splitMessage(text)) {
      await this.graph(account.accessToken, `/${encodeURIComponent(account.accountId)}/messages`, {
        method: 'POST',
        body: { recipient: { id: recipientId }, message: { text: part } },
      });
    }
  }

  /** Marque la conversation comme lue et affiche « en train d'écrire ». Cosmétique. */
  async markSeenAndTyping(account: InstagramAccount, recipientId: string): Promise<void> {
    try {
      for (const action of ['mark_seen', 'typing_on']) {
        await this.graph(account.accessToken, `/${encodeURIComponent(account.accountId)}/messages`, {
          method: 'POST',
          body: { recipient: { id: recipientId }, sender_action: action },
        });
      }
    } catch (error) {
      this.options.logger.debug({ err: error }, 'Instagram : accusé de lecture non envoyé');
    }
  }

  /** Télécharge une pièce jointe (note vocale, photo) depuis l'URL fournie par Meta. */
  async downloadAttachment(url: string): Promise<DownloadedMedia> {
    // L'URL vient du webhook signé par Meta ; on refuse quand même tout ce qui n'est pas HTTPS.
    if (!url.startsWith('https://')) {
      throw new InstagramApiError('Pièce jointe Instagram : URL refusée', null);
    }
    let response: Response;
    try {
      response = await this.fetchFn(url, { signal: AbortSignal.timeout(this.timeoutMs) });
    } catch (cause) {
      throw new InstagramApiError('Téléchargement de la pièce jointe impossible', null, { cause });
    }
    if (!response.ok) {
      throw new InstagramApiError(`Pièce jointe refusée (${response.status})`, response.status);
    }
    const data = Buffer.from(await response.arrayBuffer());
    if (data.length > MAX_MEDIA_BYTES) {
      throw new InstagramApiError('Pièce jointe Instagram trop volumineuse', 200);
    }
    return { data, mimeType: response.headers.get('content-type') ?? 'application/octet-stream' };
  }

  private async graph<T>(
    accessToken: string,
    path: string,
    init: { method: 'GET' | 'POST'; body?: unknown },
  ): Promise<T> {
    let response: Response;
    try {
      response = await this.fetchFn(`${this.baseUrl}${path}`, {
        method: init.method,
        headers: {
          Authorization: `Bearer ${accessToken}`,
          ...(init.body !== undefined && { 'Content-Type': 'application/json' }),
        },
        ...(init.body !== undefined && { body: JSON.stringify(init.body) }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (cause) {
      throw new InstagramApiError('API Instagram injoignable', null, { cause });
    }
    const payload = (await response.json().catch(() => null)) as
      | (T & { error?: { message?: string } })
      | null;
    if (!response.ok || payload === null) {
      throw new InstagramApiError(
        payload?.error?.message ?? `L'API Instagram a répondu ${response.status}`,
        response.status,
      );
    }
    return payload;
  }
}
