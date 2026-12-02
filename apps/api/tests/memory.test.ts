import { describe, expect, it } from 'vitest';
import { toAnthropicRequest } from '../src/services/ai/anthropic/anthropicChatModel.js';
import { toAgentHistory } from '../src/services/ai/conversationMemory.js';
import type { AgentMessage } from '../src/services/ai/ports.js';
import { buildSystemPrompt } from '../src/services/ai/prompts.js';
import type { MessageRow } from '../src/types/database.js';
import { customer, merchant } from './fakes.js';

function row(partial: Partial<MessageRow>): MessageRow {
  return {
    id: 'x', conversation_id: 'conv1', merchant_id: 'm1', role: 'customer', content_type: 'text',
    content: null, media_id: null, media_mime_type: null, tool_calls: null, tool_call_id: null,
    external_message_id: null, created_at: '2026-12-02T17:00:00Z', ...partial,
  };
}
const call = (id: string) => ({ id, name: 'search_catalog', arguments: '{"query":"vin","category":null}' });

describe('toAgentHistory', () => {
  it('convertit un fil complet', () => {
    expect(
      toAgentHistory([
        row({ role: 'customer', content: 'Du vin ?' }),
        row({ role: 'assistant', content: null, tool_calls: [call('c1')] }),
        row({ role: 'tool', tool_call_id: 'c1', content: '{"products":[]}' }),
        row({ role: 'assistant', content: 'Non, désolé.' }),
        row({ role: 'merchant', content: 'On en reçoit demain !' }),
      ]),
    ).toEqual([
      { role: 'user', content: 'Du vin ?' },
      { role: 'assistant', content: null, toolCalls: [call('c1')] },
      { role: 'tool', toolCallId: 'c1', content: '{"products":[]}' },
      { role: 'assistant', content: 'Non, désolé.' },
      { role: 'assistant', content: 'On en reçoit demain !' },
    ]);
  });

  it('écarte ce qui précède le premier message du client (fenêtre tronquée)', () => {
    const history = toAgentHistory([
      row({ role: 'tool', tool_call_id: 'c0', content: '{}' }),
      row({ role: 'assistant', content: 'Réponse sans question' }),
      row({ role: 'customer', content: 'Bonjour' }),
    ]);
    expect(history).toEqual([{ role: 'user', content: 'Bonjour' }]);
  });

  it('retire un appel d’outil resté sans toutes ses réponses (plantage en cours de tour)', () => {
    const history = toAgentHistory([
      row({ role: 'customer', content: 'Du vin et du fromage ?' }),
      row({ role: 'assistant', content: null, tool_calls: [call('c1'), call('c2')] }),
      row({ role: 'tool', tool_call_id: 'c1', content: '{}' }),
      row({ role: 'customer', content: 'Allô ?' }),
    ]);
    expect(history).toEqual([
      { role: 'user', content: 'Du vin et du fromage ?' },
      { role: 'user', content: 'Allô ?' },
    ]);
  });
});

describe('toAnthropicRequest', () => {
  const history: AgentMessage[] = [
    { role: 'system', content: 'Consignes' },
    { role: 'user', content: 'Du vin et du fromage ?' },
    { role: 'assistant', content: 'Je regarde.', toolCalls: [call('c1'), call('c2')] },
    { role: 'tool', toolCallId: 'c1', content: '{"a":1}' },
    { role: 'tool', toolCallId: 'c2', content: '{"b":2}' },
  ];

  it('sort les consignes et regroupe les résultats d’outils en un seul message', () => {
    const { system, messages } = toAnthropicRequest(history);
    expect(system).toBe('Consignes');
    expect(messages).toEqual([
      { role: 'user', content: 'Du vin et du fromage ?' },
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'Je regarde.' },
          { type: 'tool_use', id: 'c1', name: 'search_catalog', input: { query: 'vin', category: null } },
          { type: 'tool_use', id: 'c2', name: 'search_catalog', input: { query: 'vin', category: null } },
        ],
      },
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'c1', content: '{"a":1}' },
          { type: 'tool_result', tool_use_id: 'c2', content: '{"b":2}' },
        ],
      },
    ]);
  });

  it('renvoie telle quelle la réponse brute du tour en cours (blocs de réflexion compris)', () => {
    const raw = [
      { type: 'thinking', thinking: '', signature: 'sig' },
      { type: 'tool_use', id: 'c1', name: 'search_catalog', input: { query: 'vin', category: null } },
    ];
    const { messages } = toAnthropicRequest([
      { role: 'user', content: 'Du vin ?' },
      {
        role: 'assistant',
        content: null,
        toolCalls: [call('c1')],
        providerState: { provider: 'anthropic', content: raw },
      },
      { role: 'tool', toolCallId: 'c1', content: '{}' },
    ]);
    expect(messages[1]).toEqual({ role: 'assistant', content: raw });
  });

  it('ignore l’état brut d’un autre fournisseur', () => {
    const { messages } = toAnthropicRequest([
      { role: 'user', content: 'x' },
      { role: 'assistant', content: 'y', providerState: { provider: 'autre' } },
    ]);
    expect(messages[1]).toEqual({ role: 'assistant', content: [{ type: 'text', text: 'y' }] });
  });
});

describe('buildSystemPrompt', () => {
  it('intègre boutique, heure locale, horaires, fiche client et consignes maison', () => {
    const prompt = buildSystemPrompt({
      merchant: merchant({
        opening_hours: { mon: [['09:00', '12:00'], ['14:00', '19:00']] },
        ai_instructions: 'Toujours proposer un emballage cadeau.',
      }),
      customer: customer({ default_address: 'Rue X 1, Genève', orders_count: 3 }),
      channel: 'whatsapp',
      now: new Date('2026-12-02T17:00:00Z'),
    });
    expect(prompt).toContain('« Cave du Lac », cave à vins');
    expect(prompt).toContain('mercredi 2 décembre 2026');
    expect(prompt).toContain('18:00'); // Zurich = UTC+1 en hiver
    expect(prompt).toContain('- lundi : 09:00–12:00, 14:00–19:00');
    expect(prompt).toContain('- mardi : fermé');
    expect(prompt).toContain('Dernière adresse de livraison : Rue X 1, Genève');
    expect(prompt).toContain('3 commande(s)');
    expect(prompt).toContain('Toujours proposer un emballage cadeau.');
  });

  it('demande le téléphone quand il est inconnu', () => {
    const prompt = buildSystemPrompt({
      merchant: merchant(),
      customer: customer({ phone: null }),
      channel: 'instagram',
      now: new Date(),
    });
    expect(prompt).toContain('Téléphone : inconnu');
    expect(prompt).toContain('sur Instagram');
  });
});
