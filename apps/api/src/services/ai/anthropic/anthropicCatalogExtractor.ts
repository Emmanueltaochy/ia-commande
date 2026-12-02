import type Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import {
  catalogExtractionInstructions,
  extractedCatalogSchema,
  type CatalogExtraction,
  type CatalogExtractor,
  type CatalogHints,
  type CatalogSource,
} from '../../catalog/catalogExtraction.js';

type ImageMediaType = 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp';

function toContent(source: CatalogSource): Anthropic.ContentBlockParam[] {
  switch (source.kind) {
    case 'text':
      return [{ type: 'text', text: source.text }];
    case 'image':
      return [
        {
          type: 'image',
          source: {
            type: 'base64',
            media_type: source.mimeType as ImageMediaType,
            data: source.data.toString('base64'),
          },
        },
        { type: 'text', text: 'Extrais le catalogue de cette photo.' },
      ];
    case 'pdf':
      return [
        {
          type: 'document',
          source: {
            type: 'base64',
            media_type: 'application/pdf',
            data: source.data.toString('base64'),
          },
        },
        { type: 'text', text: 'Extrais le catalogue de ce document.' },
      ];
  }
}

export class AnthropicCatalogExtractor implements CatalogExtractor {
  constructor(
    private readonly client: Anthropic,
    private readonly model: string,
  ) {}

  async extract(source: CatalogSource, hints: CatalogHints): Promise<CatalogExtraction> {
    const response = await this.client.messages.parse({
      model: this.model,
      max_tokens: 16000,
      system: catalogExtractionInstructions(hints),
      messages: [{ role: 'user', content: toContent(source) }],
      output_config: {
        effort: 'low',
        format: zodOutputFormat(extractedCatalogSchema),
      },
    });

    if (response.stop_reason === 'max_tokens') return { products: [], truncated: true };
    return { products: response.parsed_output?.products ?? [], truncated: false };
  }
}
