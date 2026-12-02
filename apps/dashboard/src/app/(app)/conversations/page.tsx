'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useApp } from '@/components/AppProvider';
import { Notice } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { ago, time } from '@/lib/format';
import { getSupabase } from '@/lib/supabase';
import type { Conversation, Message } from '@/lib/types';

const WINDOW_MS = 24 * 3600 * 1000;
const CHANNEL_LABEL = { whatsapp: 'WhatsApp', instagram: 'Instagram' } as const;

const customerName = (conversation: Conversation) =>
  conversation.customers?.display_name ?? conversation.customers?.phone ?? 'Client';

/** Retire les marqueurs techniques ajoutés pour l'IA, sans intérêt pour le commerçant. */
const display = (message: Message) =>
  (message.content ?? '')
    .replace(/^\[Note vocale\]\s*/, 'Note vocale : ')
    .replace(/^\[Photo\]\s*/, 'Photo : ')
    .replace(/^\[Position partagée\]\s*/, 'Position partagée : ');

export default function ConversationsPage() {
  const { merchant } = useApp();
  const [conversations, setConversations] = useState<Conversation[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => new Date());
  const threadEnd = useRef<HTMLDivElement>(null);
  const selectedRef = useRef<string | null>(null);
  selectedRef.current = selectedId;

  const loadConversations = useCallback(async () => {
    const { data, error: queryError } = await getSupabase()
      .from('conversations')
      .select('id, channel, status, ai_paused, last_inbound_at, last_message_at, customers(display_name, phone, channel_user_id)')
      .eq('merchant_id', merchant.id)
      .order('last_message_at', { ascending: false, nullsFirst: false })
      .limit(100);
    if (queryError) {
      setError('Impossible de charger les conversations. Rechargez la page.');
      return;
    }
    setConversations((data ?? []) as unknown as Conversation[]);
    setNow(new Date());
  }, [merchant.id]);

  const loadMessages = useCallback(async (conversationId: string) => {
    const { data } = await getSupabase()
      .from('messages')
      .select('id, role, content_type, content, created_at')
      .eq('conversation_id', conversationId)
      .in('role', ['customer', 'assistant', 'merchant'])
      .not('content', 'is', null)
      .neq('content_type', 'tool_call')
      .order('created_at', { ascending: false })
      .limit(200);
    if (selectedRef.current === conversationId) setMessages(((data ?? []) as Message[]).reverse());
  }, []);

  useEffect(() => {
    void loadConversations();
    const supabase = getSupabase();
    const channel = supabase
      .channel(`messages-${merchant.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'conversations', filter: `merchant_id=eq.${merchant.id}` }, () => void loadConversations())
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages', filter: `merchant_id=eq.${merchant.id}` }, () => {
        if (selectedRef.current) void loadMessages(selectedRef.current);
      })
      .subscribe();
    const timer = setInterval(() => {
      void loadConversations();
      if (selectedRef.current) void loadMessages(selectedRef.current);
    }, 20_000);
    return () => {
      clearInterval(timer);
      void supabase.removeChannel(channel);
    };
  }, [loadConversations, loadMessages, merchant.id]);

  useEffect(() => {
    setMessages([]);
    setError(null);
    setDraft('');
    if (selectedId) void loadMessages(selectedId);
  }, [selectedId, loadMessages]);

  useEffect(() => {
    threadEnd.current?.scrollIntoView({ block: 'end' });
  }, [messages]);

  const selected = conversations?.find((conversation) => conversation.id === selectedId) ?? null;
  const canReply =
    selected?.last_inbound_at != null && now.getTime() - new Date(selected.last_inbound_at).getTime() < WINDOW_MS;
  const aiOnThread = selected ? !selected.ai_paused && selected.status !== 'human_handoff' : false;

  const send = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!selected || !draft.trim()) return;
    setSending(true);
    setError(null);
    try {
      await api(`/conversations/${selected.id}/messages`, { json: { text: draft.trim() } });
      setDraft('');
      await Promise.all([loadMessages(selected.id), loadConversations()]);
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : 'Le message n’est pas parti. Réessayez.');
    } finally {
      setSending(false);
    }
  };

  const setThreadAi = async (active: boolean) => {
    if (!selected) return;
    const { error: updateError } = await getSupabase()
      .from('conversations')
      .update({ ai_paused: !active, ...(active && selected.status === 'human_handoff' && { status: 'active' }) })
      .eq('id', selected.id);
    if (updateError) setError('Le changement n’a pas été enregistré. Réessayez.');
    await loadConversations();
  };

  return (
    <div className="grid gap-6 lg:grid-cols-[20rem_minmax(0,1fr)]">
      <section aria-labelledby="threads-title" className={selected ? 'hidden lg:block' : ''}>
        <h1 id="threads-title" className="font-display text-4xl font-semibold tracking-tight">Messages</h1>
        {conversations === null && !error && <p className="mt-4 text-bottle-soft">Chargement…</p>}
        {conversations?.length === 0 && (
          <p className="mt-4 text-bottle-soft">
            Aucune conversation pour l’instant. Elles apparaîtront ici dès qu’un client vous écrira.
          </p>
        )}
        <ul className="mt-4 space-y-1.5">
          {conversations?.map((conversation) => {
            const active = conversation.id === selectedId;
            const paused = conversation.ai_paused || conversation.status === 'human_handoff';
            return (
              <li key={conversation.id}>
                <button
                  type="button"
                  onClick={() => setSelectedId(conversation.id)}
                  aria-current={active ? 'true' : undefined}
                  className={`w-full rounded-lg px-3.5 py-2.5 text-left ${active ? 'bg-bottle text-white' : 'bg-ticket hover:ring-1 hover:ring-bottle'}`}
                >
                  <span className="flex items-baseline justify-between gap-3">
                    <span className="truncate font-medium">{customerName(conversation)}</span>
                    <span className={`shrink-0 text-xs ${active ? 'text-white/70' : 'text-bottle-soft'}`}>
                      {conversation.last_message_at ? ago(conversation.last_message_at, now) : ''}
                    </span>
                  </span>
                  <span className={`mt-0.5 block text-sm ${active ? 'text-white/75' : 'text-bottle-soft'}`}>
                    {CHANNEL_LABEL[conversation.channel]}
                    {conversation.status === 'awaiting_payment' && ', lien de paiement envoyé'}
                    {paused && ', vous répondez'}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </section>

      <section aria-label="Conversation" className={`min-w-0 ${selected ? '' : 'hidden lg:block'}`}>
        {!selected ? (
          <p className="pt-16 text-bottle-soft">Choisissez une conversation pour la lire ou y répondre.</p>
        ) : (
          <div className="flex h-[calc(100dvh-9rem)] min-h-96 flex-col overflow-hidden rounded-xl bg-ticket">
            <header className="flex flex-wrap items-center justify-between gap-3 border-b border-rule px-4 py-3">
              <div>
                <button type="button" onClick={() => setSelectedId(null)} className="mb-1 text-sm font-medium underline underline-offset-4 lg:hidden">
                  Toutes les conversations
                </button>
                <h2 className="font-display text-xl font-semibold">{customerName(selected)}</h2>
                <p className="text-sm text-bottle-soft">
                  {CHANNEL_LABEL[selected.channel]}
                  {selected.customers?.phone ? `, ${selected.customers.phone}` : ''}
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={aiOnThread}
                onClick={() => void setThreadAi(!aiOnThread)}
                className="flex items-center gap-2.5 rounded-full py-1 pr-1 pl-3.5 text-sm font-medium ring-1 ring-rule"
              >
                {aiOnThread ? 'L’IA répond à ce client' : 'Vous répondez à ce client'}
                <span aria-hidden className={`relative h-7 w-12 rounded-full transition-colors ${aiOnThread ? 'bg-leaf' : 'bg-amber-signal'}`}>
                  <span className={`absolute top-1 h-5 w-5 rounded-full bg-white transition-[left] ${aiOnThread ? 'left-6' : 'left-1'}`} />
                </span>
              </button>
            </header>

            <div className="flex-1 space-y-3 overflow-y-auto px-4 py-4" aria-live="polite">
              {messages.map((message) => {
                const mine = message.role !== 'customer';
                return (
                  <div key={message.id} className={`flex ${mine ? 'justify-end' : 'justify-start'}`}>
                    <div className={`max-w-[85%] rounded-2xl px-3.5 py-2 sm:max-w-[70%] ${mine ? (message.role === 'merchant' ? 'bg-bottle text-white' : 'bg-leaf-tint') : 'bg-zinc-counter'}`}>
                      <p className="break-words whitespace-pre-wrap">{display(message)}</p>
                      <p className={`mt-1 text-xs ${message.role === 'merchant' ? 'text-white/70' : 'text-bottle-soft'}`}>
                        {message.role === 'assistant' ? 'IA, ' : message.role === 'merchant' ? 'Vous, ' : ''}
                        {time(message.created_at, merchant.timezone)}
                      </p>
                    </div>
                  </div>
                );
              })}
              <div ref={threadEnd} />
            </div>

            <form onSubmit={(event) => void send(event)} className="border-t border-rule p-3">
              {error && (
                <div className="mb-2">
                  <Notice tone="error">{error}</Notice>
                </div>
              )}
              {canReply ? (
                <>
                  <div className="flex gap-2">
                    <label htmlFor="reply" className="sr-only">Votre réponse</label>
                    <textarea
                      id="reply"
                      rows={2}
                      maxLength={4000}
                      value={draft}
                      onChange={(event) => setDraft(event.target.value)}
                      placeholder="Écrire au client…"
                      className="min-w-0 flex-1 resize-none rounded-lg border border-rule bg-white px-3 py-2"
                    />
                    <button type="submit" disabled={sending || !draft.trim()} className="self-end rounded-full bg-bottle px-5 py-2.5 font-medium text-white disabled:opacity-50">
                      {sending ? 'Envoi…' : 'Envoyer'}
                    </button>
                  </div>
                  {aiOnThread && (
                    <p className="mt-2 text-sm text-bottle-soft">
                      En envoyant un message, vous reprenez la main : l’IA se met en pause pour ce client.
                    </p>
                  )}
                </>
              ) : (
                <p className="px-1 py-2 text-sm text-bottle-soft">
                  Ce client n’a pas écrit depuis plus de 24 heures. La messagerie n’autorise une réponse qu’après un
                  nouveau message de sa part.
                </p>
              )}
            </form>
          </div>
        )}
      </section>
    </div>
  );
}
