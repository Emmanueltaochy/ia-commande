import type { Logger } from '../../config/logger.js';
import type { MessagesRepository } from '../../repositories/messages.repository.js';
import type { ConversationMemory } from './conversationMemory.js';
import type { AgentMessage, ChatModel } from './ports.js';
import { buildSystemPrompt } from './prompts.js';
import type { AgentTool, ToolContext, ToolResult } from './tools/types.js';

export interface AgentServiceDeps {
  model: ChatModel;
  tools: AgentTool[];
  memory: Pick<ConversationMemory, 'load'>;
  messages: Pick<MessagesRepository, 'insert'>;
  logger: Logger;
  /** Garde-fou : nombre maximal d'allers-retours modèle ↔ outils par message client. */
  maxToolIterations: number;
  now?: () => Date;
}

/**
 * Boucle d'agent : le modèle répond, ou demande des outils que l'on exécute avant de
 * le relancer, jusqu'à obtenir un message pour le client.
 *
 * Le message du client doit déjà être enregistré : l'agent relit le fil en base, puis
 * y ajoute chaque étape (appels d'outils, résultats, réponse finale).
 */
export class AgentService {
  private readonly toolsByName: Map<string, AgentTool>;

  constructor(private readonly deps: AgentServiceDeps) {
    this.toolsByName = new Map(deps.tools.map((tool) => [tool.definition.name, tool]));
  }

  /** Renvoie le texte à envoyer au client, ou null si le modèle n'a rien produit. */
  async reply(context: ToolContext): Promise<string | null> {
    const { merchant, customer, conversation } = context;
    const { logger } = this.deps;
    const definitions = this.deps.tools.map((tool) => tool.definition);

    const messages: AgentMessage[] = [
      {
        role: 'system',
        content: buildSystemPrompt({
          merchant,
          customer,
          channel: conversation.channel,
          now: this.deps.now?.() ?? new Date(),
        }),
      },
      ...(await this.deps.memory.load(conversation.id)),
    ];

    for (let iteration = 0; iteration <= this.deps.maxToolIterations; iteration += 1) {
      // Dernier tour autorisé : sans outils, le modèle est obligé de conclure par un message.
      const lastChance = iteration === this.deps.maxToolIterations;
      const completion = await this.deps.model.complete({
        messages,
        tools: lastChance ? [] : definitions,
      });

      if (completion.toolCalls.length === 0) {
        const text = completion.content?.trim() || null;
        if (text) {
          await this.deps.messages.insert({
            conversationId: conversation.id,
            merchantId: merchant.id,
            role: 'assistant',
            content: text,
          });
        }
        return text;
      }

      messages.push({
        role: 'assistant',
        content: completion.content,
        toolCalls: completion.toolCalls,
        providerState: completion.providerState,
      });
      await this.deps.messages.insert({
        conversationId: conversation.id,
        merchantId: merchant.id,
        role: 'assistant',
        contentType: 'tool_call',
        content: completion.content,
        toolCalls: completion.toolCalls,
      });

      // Les outils demandés ensemble sont indépendants : on les exécute en parallèle,
      // puis on enregistre les résultats dans l'ordre des appels.
      const results = await Promise.all(
        completion.toolCalls.map((call) => this.executeTool(call.name, call.arguments, context)),
      );
      for (const [position, call] of completion.toolCalls.entries()) {
        const content = JSON.stringify(results[position]);
        messages.push({ role: 'tool', toolCallId: call.id, content });
        await this.deps.messages.insert({
          conversationId: conversation.id,
          merchantId: merchant.id,
          role: 'tool',
          contentType: 'tool_result',
          content,
          toolCallId: call.id,
        });
      }
    }

    logger.warn({ conversationId: conversation.id }, "Agent : aucune réponse à l'issue de la boucle");
    return null;
  }

  private async executeTool(
    name: string,
    rawArguments: string,
    context: ToolContext,
  ): Promise<ToolResult> {
    const { logger } = this.deps;
    const tool = this.toolsByName.get(name);
    if (!tool) {
      logger.warn({ tool: name }, 'Agent : outil inconnu demandé par le modèle');
      return { error: 'unknown_tool' };
    }

    let args: unknown;
    try {
      args = JSON.parse(rawArguments || '{}');
    } catch {
      return { error: 'invalid_arguments', message: 'Arguments JSON illisibles.' };
    }

    const startedAt = Date.now();
    try {
      const result = await tool.execute(args, context);
      logger.info(
        {
          tool: name,
          conversationId: context.conversation.id,
          durationMs: Date.now() - startedAt,
          error: typeof result.error === 'string' ? result.error : undefined,
        },
        'Agent : outil exécuté',
      );
      return result;
    } catch (error) {
      // Une panne d'outil ne doit pas interrompre la conversation : le modèle en est
      // informé et s'excuse auprès du client, sans détail technique.
      logger.error({ err: error, tool: name }, "Agent : échec inattendu d'un outil");
      return {
        error: 'internal_error',
        message: 'Problème technique momentané. Excuse-toi et propose de réessayer dans un instant.',
      };
    }
  }
}
