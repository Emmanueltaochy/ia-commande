import OpenAI, { toFile } from 'openai';
import type { Transcriber } from '../ports.js';

const EXTENSION_BY_MIME: Record<string, string> = {
  'audio/ogg': 'ogg',
  'audio/opus': 'ogg',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/aac': 'm4a',
  'audio/amr': 'amr',
  'audio/wav': 'wav',
  'audio/webm': 'webm',
};

/** Transcription des notes vocales (WhatsApp envoie de l'OGG/Opus). */
export class OpenAITranscriber implements Transcriber {
  constructor(
    private readonly client: OpenAI,
    private readonly model: string,
  ) {}

  async transcribe(audio: { data: Buffer; mimeType: string }, language?: string): Promise<string> {
    // « audio/ogg; codecs=opus » -> « audio/ogg »
    const mimeType = audio.mimeType.split(';')[0]!.trim().toLowerCase();
    const extension = EXTENSION_BY_MIME[mimeType] ?? 'ogg';
    const file = await toFile(audio.data, `note-vocale.${extension}`, { type: mimeType });

    const result = await this.client.audio.transcriptions.create({
      file,
      model: this.model,
      ...(language && { language }),
    });
    return result.text.trim();
  }
}
