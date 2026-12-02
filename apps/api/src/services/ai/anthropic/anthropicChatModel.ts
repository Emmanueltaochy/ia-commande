import type Anthropic from '@anthropic-ai/sdk';
import type { Logger } from '../../../config/logger.js';
import type { AgentMessage, ChatCompletion, ChatModel, ToolDefinition } from '../ports.js';

type BetaMessageParam = Anthropic.Beta.BetaMessageParam;
type BetaContentBlockParam = Anthropic.Beta.BetaContentBlockParam;
type BetaToolResultBlockParam = Anthropic.Beta.BetaToolResultBlockParam;

/** Marque la réponse brute comme venant de cet adaptateur (et non d'un autre fournisseur). */
interface AnthropicProviderState {
  provider: 'anthropic';
  content: BetaContentBlockParam[];
}

function isAnthropicState(value: unknown): value is AnthropicProviderState {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { provider?: unknown }).provider === 'anthropic'
  );
}

function parseToolInput(rawArguments: string): unknown {
  try {
    const parsed: unknown = JSON.parse(rawArguments);
    return typeof parsed === 'object' && parsed !== null ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Convertit l'historique neutre au format Messages API.
 * - les consignes `system` passent dans le paramètre `system` ;
 * - les résultats d'outils consécutifs sont regroupés dans UN message utilisateur
 *   (les séparer apprend au modèle à ne plus faire d'appels parallèles) ;
 * - un tour assistant du tour en cours est renvoyé tel que reçu (blocs de réflexion compris).
 */
export function toAnthropicRequest(messages: AgentMessage[]): {
  system: string;
  messages: BetaMessageParam[];
} {
  const system: string[] = [];
  const result: BetaMessageParam[] = [];
  let pendingToolResults: BetaToolResultBlockParam[] | null = null;

  for (const message of messages) {
    if (message.role === 'tool') {
      if (!pendingToolResults) {
        pendingToolResults = [];
        result.push({ role: 'user', content: pendingToolResults });
      }
      pendingToolResults.push({
        type: 'tool_result',
        tool_use_id: message.toolCallId,
        content: message.content,
      });
      continue;
    }
    pendingToolResults = null;

    if (message.role === 'system') {
      system.push(message.content);
    } else if (message.role === 'user') {
      result.push({ role: 'user', content: message.content });
    } else if (isAnthropicState(message.providerState)) {
      result.push({ role: 'assistant', content: message.providerState.content });
    } else {
      const content: BetaContentBlockParam[] = [];
      if (message.content) content.push({ type: 'text', text: message.content });
      for (const call of message.toolCalls ?? []) {
        content.push({
          type: 'tool_use',
          id: call.id,
          name: call.name,
          input: parseToolInput(call.arguments),
        });
      }
      if (content.length > 0) result.push({ role: 'assistant', content });
    }
  }
  return { system: system.join('\n\n'), messages: result };
}

export interface AnthropicChatModelOptions {
  client: Anthropic;
  model: string;
  effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  logger: Logger;
}

/** Agent conversationnel sur Claude (Messages API, boucle d'outils pilotée par AgentService). */
export class AnthropicChatModel implements ChatModel {
  constructor(private readonly options: AnthropicChatModelOptions) {}

  async complete(request: {
    messages: AgentMessage[];
    tools: ToolDefinition[];
  }): Promise<ChatCompletion> {
    const { system, messages } = toAnthropicRequest(request.messages);

    const response = await this.options.client.beta.messages.create({
      model: this.options.model,
      max_tokens: 16000,
      // Si le modèle décline une demande pour raison de sécurité, l'API la rejoue
      // d'elle-même sur un modèle de repli au lieu de laisser le client sans réponse.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      // La réflexion est toujours active sur ce modèle ; l'effort en règle la profondeur.
      output_config: { effort: this.options.effort },
      system,
      tools: request.tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        input_schema: tool.parameters as Anthropic.Beta.BetaTool.InputSchema,
        // Les arguments respectent toujours le schéma.
        strict: true,
      })),
      messages,
    });

    if (response.stop_reason === 'refusal') {
      this.options.logger.warn(
        { category: response.stop_details?.category },
        'Claude a décliné la demande',
      );
      return { content: null, toolCalls: [] };
    }

    const text = response.content
      .flatMap((block) => (block.type === 'text' ? [block.text] : []))
      .join('\n')
      .trim();

    // Réponse tronquée : un appel d'outil incomplet ne doit pas être exécuté.
    const truncated = response.stop_reason === 'max_tokens';
    const toolCalls = truncated
      ? []
      : response.content.flatMap((block) =>
          block.type === 'tool_use'
            ? [{ id: block.id, name: block.name, arguments: JSON.stringify(block.input ?? {}) }]
            : [],
        );

    const providerState: AnthropicProviderState = {
      provider: 'anthropic',
      content: response.content as BetaContentBlockParam[],
    };
    return {
      content: text || null,
      toolCalls,
      ...(toolCalls.length > 0 && { providerState }),
    };
  }
}
