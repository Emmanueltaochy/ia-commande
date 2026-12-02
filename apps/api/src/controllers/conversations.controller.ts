import type { RequestHandler } from 'express';
import { z } from 'zod';
import { currentMerchant } from '../middlewares/auth.js';
import type { InboxService } from '../services/messaging/inbox.service.js';

const replySchema = z.object({ text: z.string().trim().min(1).max(4000) });

export function createConversationsController(inbox: Pick<InboxService, 'reply'>) {
  /**
   * POST /api/conversations/:conversationId/messages — réponse manuelle du commerçant.
   * Met l'IA en pause sur ce fil.
   */
  const reply: RequestHandler = async (req, res) => {
    const id = z.string().uuid().safeParse(req.params.conversationId);
    const body = replySchema.safeParse(req.body);
    if (!id.success) {
      res.status(404).json({ error: 'conversation_not_found' });
      return;
    }
    if (!body.success) {
      res.status(400).json({ error: 'invalid_input', message: 'Écrivez un message avant d’envoyer.' });
      return;
    }
    await inbox.reply(currentMerchant(res), id.data, body.data.text);
    res.status(201).json({ sent: true, aiPaused: true });
  };

  return { reply };
}
