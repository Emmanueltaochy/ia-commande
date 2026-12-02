import type { Metadata } from 'next';
import { CustomerPage } from '@/components/CustomerPage';

export const metadata: Metadata = { title: 'Paiement reçu' };

export default function PaymentSuccessPage() {
  return (
    <CustomerPage title="Paiement reçu, merci.">
      <p>Votre commande part en préparation et un coursier vient la chercher.</p>
      <p>Vous pouvez fermer cette page : le lien de suivi arrive dans votre conversation.</p>
    </CustomerPage>
  );
}
