import type OpenAI from 'openai';
import { IMAGE_READER_INSTRUCTIONS } from '../imageReaderInstructions.js';
import type { ImageReader } from '../ports.js';

/** Lecture des photos envoyées par les clients (liste de courses, bouteille, ordonnance…). */
export class OpenAIImageReader implements ImageReader {
  constructor(
    private readonly client: OpenAI,
    private readonly model: string,
  ) {}

  async describe(
    image: { data: Buffer; mimeType: string },
    caption?: string | null,
  ): Promise<string> {
    const mimeType = image.mimeType.split(';')[0]!.trim();
    const completion = await this.client.chat.completions.create({
      model: this.model,
      temperature: 0,
      max_tokens: 500,
      messages: [
        { role: 'system', content: IMAGE_READER_INSTRUCTIONS },
        {
          role: 'user',
          content: [
            ...(caption ? [{ type: 'text' as const, text: `Légende du client : ${caption}` }] : []),
            {
              type: 'image_url' as const,
              image_url: { url: `data:${mimeType};base64,${image.data.toString('base64')}` },
            },
          ],
        },
      ],
    });
    return completion.choices[0]?.message?.content?.trim() || 'Photo illisible.';
  }
}
