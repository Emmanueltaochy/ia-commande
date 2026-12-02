import type { MessagesRepository } from '../../repositories/messages.repository.js';
import type { MessageRow } from '../../types/database.js';
import type { AgentMessage } from './ports.js';

/**
 * Reconstruit l'historique à envoyer au modèle à partir des messages stockés.
 *
 * La fenêtre est tronquée aux N derniers messages, ce qui peut couper un échange
 * d'outils en deux. Or un modèle rejette un historique où un appel d'outil n'a pas
 * toutes ses réponses (et inversement). On répare donc :
 *   - l'historique commence toujours par un message du client ;
 *   - un appel d'outil sans toutes ses réponses est retiré, réponses orphelines comprises.
 */
export function toAgentHistory(rows: MessageRow[]): AgentMessage[] {
  const history: AgentMessage[] = [];
  let index = rows.findIndex((row) => row.role === 'customer');
  if (index === -1) return history;

  while (index < rows.length) {
    const row = rows[index]!;

    if (row.role === 'customer') {
      if (row.content) history.push({ role: 'user', content: row.content });
      index += 1;
    } else if (row.role === 'assistant' && row.tool_calls?.length) {
      const expected = new Set(row.tool_calls.map((call) => call.id));
      const results: AgentMessage[] = [];
      let cursor = index + 1;
      while (cursor < rows.length && rows[cursor]!.role === 'tool') {
        const result = rows[cursor]!;
        if (result.tool_call_id && expected.delete(result.tool_call_id)) {
          results.push({
            role: 'tool',
            toolCallId: result.tool_call_id,
            content: result.content ?? '',
          });
        }
        cursor += 1;
      }
      if (expected.size === 0) {
        history.push({ role: 'assistant', content: row.content, toolCalls: row.tool_calls });
        history.push(...results);
      } else if (row.content) {
        history.push({ role: 'assistant', content: row.content });
      }
      index = cursor;
    } else if (row.role === 'assistant' || row.role === 'merchant') {
      // Une réponse écrite par le commerçant lui-même compte comme une réponse de la boutique.
      if (row.content) history.push({ role: 'assistant', content: row.content });
      index += 1;
    } else {
      // Résultat d'outil orphelin ou message système : ignoré.
      index += 1;
    }
  }
  return history;
}

export class ConversationMemory {
  constructor(
    private readonly messages: Pick<MessagesRepository, 'listRecent'>,
    private readonly maxMessages: number,
  ) {}

  async load(conversationId: string): Promise<AgentMessage[]> {
    return toAgentHistory(await this.messages.listRecent(conversationId, this.maxMessages));
  }
}
