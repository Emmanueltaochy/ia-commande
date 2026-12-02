/** Charges utiles du webhook Instagram Messaging (champs utilisés uniquement). */

export interface InstagramMessagingEvent {
  sender?: { id: string };
  recipient?: { id: string };
  timestamp?: number;
  message?: {
    mid: string;
    text?: string;
    is_echo?: boolean;
    quick_reply?: { payload: string };
    attachments?: Array<{ type: string; payload?: { url?: string } }>;
  };
}

export interface InstagramWebhookPayload {
  object: string;
  entry?: Array<{
    /** Identifiant du compte Instagram professionnel qui reçoit le message. */
    id: string;
    time?: number;
    messaging?: InstagramMessagingEvent[];
  }>;
}
