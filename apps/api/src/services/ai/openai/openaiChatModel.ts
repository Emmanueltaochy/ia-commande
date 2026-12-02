import type OpenAI from 'openai';
import type {
  ChatCompletionMessageParam,
  ChatCompletionTool,
} from 'openai/resources/chat/completions';
import type { AgentMessage, ChatCompletion, ChatModel, ToolDefinition } from '../ports.js';

function toOpenAIMessage(message: AgentMessage): ChatCompletionMessageParam {
  switch (message.role) {
    case 'system':
    case 'user':
      return { role: message.role, content: message.content };
    case 'tool':
      return { role: 'tool', tool_call_id: message.toolCallId, content: message.content };
    case 'assistant':
      return {
        role: 'assistant',
        content: message.content,
        ...(message.toolCalls?.length && {
          tool_calls: message.toolCalls.map((call) => ({
            id: call.id,
            type: 'function' as const,
            function: { name: call.name, arguments: call.arguments },
          })),
        }),
      };
  }
}

function toOpenAITool(tool: ToolDefinition): ChatCompletionTool {
  return {
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
      // Sorties structurées : les arguments respectent toujours le schéma.
      strict: true,
    },
  };
}

export class OpenAIChatModel implements ChatModel {
  constructor(
    private readonly client: OpenAI,
    private readonly model: string,
  ) {}

  async complete(request: {
    messages: AgentMessage[];
    tools: ToolDefinition[];
  }): Promise<ChatCompletion> {
    const completion = await this.client.chat.completions.create({
      model: this.model,
      messages: request.messages.map(toOpenAIMessage),
      tools: request.tools.map(toOpenAITool),
      tool_choice: 'auto',
      temperature: 0.3,
    });

    const message = completion.choices[0]?.message;
    return {
      content: message?.content ?? null,
      toolCalls: (message?.tool_calls ?? []).flatMap((call) =>
        call.type === 'function'
          ? [{ id: call.id, name: call.function.name, arguments: call.function.arguments }]
          : [],
      ),
    };
  }
}
