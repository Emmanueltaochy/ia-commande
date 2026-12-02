import type { Metadata } from 'next';
import { CustomerPage } from '@/components/CustomerPage';

export const metadata: Metadata = { title: 'Paiement non finalisé' };

export default function PaymentCancelPage() {
  return (
    <CustomerPage title="Le paiement n’a pas été finalisé.">
      <p>Rien n’a été débité. Votre commande reste en attente.</p>
      <p>Pour la reprendre, rouvrez le lien de paiement reçu dans votre conversation, ou écrivez-nous.</p>
    </CustomerPage>
  );
}
