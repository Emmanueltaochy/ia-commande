/** Page affichée au client final à la sortie du paiement Stripe (sans connexion). */
export function CustomerPage({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <main className="flex min-h-dvh items-center bg-bottle px-6 py-12 text-white">
      <div className="mx-auto max-w-md">
        <h1 className="font-display text-4xl leading-[1.05] font-semibold tracking-tight sm:text-5xl">{title}</h1>
        <div className="mt-5 space-y-3 text-lg text-white/80">{children}</div>
      </div>
    </main>
  );
}
