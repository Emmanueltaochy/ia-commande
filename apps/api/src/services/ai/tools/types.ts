import type { ConversationRow, CustomerRow, MerchantRow } from '../../../types/database.js';
import type { ToolDefinition } from '../ports.js';

/** Contexte d'exécution d'un outil : toujours celui du fil en cours, jamais fourni par le modèle. */
export interface ToolContext {
  merchant: MerchantRow;
  customer: CustomerRow;
  conversation: ConversationRow;
}

/** Résultat renvoyé au modèle. Une erreur métier est un résultat comme un autre, pas une exception. */
export type ToolResult = Record<string, unknown>;

export interface AgentTool {
  definition: ToolDefinition;
  /** `args` a déjà été analysé en JSON, mais reste à valider par l'outil. */
  execute(args: unknown, context: ToolContext): Promise<ToolResult>;
}
