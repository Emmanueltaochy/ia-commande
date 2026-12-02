/**
 * Interfaces entre le moteur d'agent et le fournisseur de modèles. L'agent ne dépend
 * que de ces contrats : le SDK OpenAI reste confiné dans `services/ai/openai/`.
 */
import type { StoredToolCall } from '../../types/database.js';

export type AgentMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string }
  | {
      role: 'assistant';
      content: string | null;
      toolCalls?: StoredToolCall[];
      /**
       * Réponse brute du fournisseur, à lui renvoyer telle quelle tant que le tour est en
       * cours (Claude exige de retrouver ses blocs de réflexion intacts entre deux appels
       * d'outils). Jamais persistée : l'historique relu en base n'en contient pas.
       */
      providerState?: unknown;
    }
  | { role: 'tool'; toolCallId: string; content: string };

export interface ToolDefinition {
  name: string;
  description: string;
  /** JSON Schema strict : toutes les propriétés requises, aucune propriété additionnelle. */
  parameters: Record<string, unknown>;
}

export interface ChatCompletion {
  content: string | null;
  toolCalls: StoredToolCall[];
  providerState?: unknown;
}

export interface ChatModel {
  complete(request: { messages: AgentMessage[]; tools: ToolDefinition[] }): Promise<ChatCompletion>;
}

export interface Transcriber {
  /** Transcrit une note vocale. `language` : code ISO 639-1 indicatif (ex. `fr`). */
  transcribe(audio: { data: Buffer; mimeType: string }, language?: string): Promise<string>;
}

export interface ImageReader {
  /** Extrait d'une photo ce qui est utile à une commande (liste de courses, produit, étiquette). */
  describe(image: { data: Buffer; mimeType: string }, caption?: string | null): Promise<string>;
}
