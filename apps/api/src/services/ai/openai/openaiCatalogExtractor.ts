import type OpenAI from 'openai';
import type { ChatCompletionContentPart } from 'openai/resources/chat/completions';
import {
  catalogExtractionInstructions,
  EXTRACTED_CATALOG_JSON_SCHEMA,
  extractedCatalogSchema,
  type CatalogExtraction,
  type CatalogExtractor,
  type CatalogHints,
  type CatalogSource,
} from '../../catalog/catalogExtraction.js';

function toContent(source: CatalogSource): ChatCompletionContentPart[] {
  switch (source.kind) {
    case 'text':
      return [{ type: 'text', text: source.text }];
    case 'image':
      return [
        {
          type: 'image_url',
          image_url: {
            url: `data:${source.mimeType};base64,${source.data.toString('base64')}`,
            detail: 'high',
          },
        },
      ];
    case 'pdf':
      return [
        {
          type: 'file',
          file: {
            filename: source.filename,
            file_data: `data:application/pdf;base64,${source.data.toString('base64')}`,
          },
        },
      ];
  }
}

export class OpenAICatalogExtractor implements CatalogExtractor {
  constructor(
    private readonly client: OpenAI,
    private readonly model: string,
  ) {}

  async extract(source: CatalogSource, hints: CatalogHints): Promise<CatalogExtraction> {
    const completion = await this.client.chat.completions.create({
      model: this.model,
      temperature: 0,
      max_tokens: 16000,
      response_format: {
        type: 'json_schema',
        json_schema: { name: 'catalog', strict: true, schema: EXTRACTED_CATALOG_JSON_SCHEMA },
      },
      messages: [
        { role: 'system', content: catalogExtractionInstructions(hints) },
        { role: 'user', content: toContent(source) },
      ],
    });

    const choice = completion.choices[0];
    const truncated = choice?.finish_reason === 'length';
    if (truncated || !choice?.message.content) {
      // Un JSON coupé est inexploitable : on signale la troncature sans produits partiels.
      return { products: [], truncated };
    }
    const parsed = extractedCatalogSchema.safeParse(JSON.parse(choice.message.content));
    return { products: parsed.success ? parsed.data.products : [], truncated: false };
  }
}
