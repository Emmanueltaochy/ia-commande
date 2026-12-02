/** Petits éléments de formulaire partagés par les écrans de réglages. */

export const inputClass =
  'mt-1.5 w-full rounded-lg border border-rule bg-white px-3.5 py-2.5 text-bottle placeholder:text-bottle-soft/60';

export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <label className="block text-sm font-medium">
      {label}
      {children}
      {hint && <span className="mt-1 block font-normal text-bottle-soft">{hint}</span>}
    </label>
  );
}

export function Notice({ tone, children }: { tone: 'error' | 'success' | 'warning'; children: React.ReactNode }) {
  const tones = {
    error: 'bg-tomato-tint text-tomato',
    success: 'bg-leaf-tint text-bottle',
    warning: 'bg-amber-tint text-bottle',
  };
  return (
    <p role={tone === 'error' ? 'alert' : 'status'} className={`rounded-lg px-3.5 py-2.5 text-sm ${tones[tone]}`}>
      {children}
    </p>
  );
}

export function PrimaryButton({ busy, busyLabel, children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { busy?: boolean; busyLabel?: string }) {
  return (
    <button
      {...props}
      disabled={busy || props.disabled}
      className="rounded-full bg-bottle px-5 py-2.5 font-medium text-white transition-opacity disabled:opacity-55"
    >
      {busy ? (busyLabel ?? 'Enregistrement…') : children}
    </button>
  );
}

export function StatusPill({ done, yes = 'Connecté', no = 'À faire' }: { done: boolean; yes?: string; no?: string }) {
  return (
    <span className={`rounded-full px-3 py-1 text-sm font-medium ${done ? 'bg-leaf-tint' : 'bg-amber-tint'}`}>
      {done ? yes : no}
    </span>
  );
}
