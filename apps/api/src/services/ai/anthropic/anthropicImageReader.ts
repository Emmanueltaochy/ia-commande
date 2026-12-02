import type Anthropic from '@anthropic-ai/sdk';
import { IMAGE_READER_INSTRUCTIONS } from '../imageReaderInstructions.js';
import type { ImageReader } from '../ports.js';

type ImageMediaType = 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp';
const SUPPORTED: readonly string[] = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];

/** Lecture des photos envoyées par les clients, sur Claude. */
export class AnthropicImageReader implements ImageReader {
  constructor(
    private readonly client: Anthropic,
    private readonly model: string,
  ) {}

  async describe(
    image: { data: Buffer; mimeType: string },
    caption?: string | null,
  ): Promise<string> {
    const mimeType = image.mimeType.split(';')[0]!.trim().toLowerCase();
    if (!SUPPORTED.includes(mimeType)) return 'Photo dans un format non pris en charge.';

    const response = await this.client.messages.create({
      model: this.model,
      max_tokens: 16000,
      output_config: { effort: 'low' },
      system: IMAGE_READER_INSTRUCTIONS,
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'image',
              source: {
                type: 'base64',
                media_type: mimeType as ImageMediaType,
                data: image.data.toString('base64'),
              },
            },
            {
              type: 'text',
              text: caption ? `Légende du client : ${caption}` : 'Photo envoyée sans légende.',
            },
          ],
        },
      ],
    });

    if (response.stop_reason === 'refusal') return 'Photo illisible.';
    const text = response.content
      .flatMap((block) => (block.type === 'text' ? [block.text] : []))
      .join('\n')
      .trim();
    return text || 'Photo illisible.';
  }
}
