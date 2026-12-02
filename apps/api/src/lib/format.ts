import type { Currency } from '../types/database.js';

/** « 24,00 CHF », « 8,90 € » : montant lisible par un client francophone. */
export function formatMoney(cents: number, currency: Currency): string {
  return new Intl.NumberFormat('fr-FR', { style: 'currency', currency }).format(cents / 100);
}

/** Heure locale « 18:42 » dans le fuseau du commerçant. */
export function formatLocalTime(date: Date | string, timeZone: string): string {
  return new Intl.DateTimeFormat('fr-FR', { timeZone, hour: '2-digit', minute: '2-digit' }).format(
    new Date(date),
  );
}

/** « lundi 2 décembre 2026, 18:42 » dans le fuseau du commerçant. */
export function formatLocalDateTime(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('fr-FR', {
    timeZone,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

const E164 = /^\+[1-9]\d{6,14}$/;

/** Normalise un numéro en E.164 (« 0041 79… », « +41 79 … ») ; null s'il est inexploitable. */
export function normalizePhone(value: string | null | undefined): string | null {
  if (!value) return null;
  let digits = value.replace(/[\s().-]/g, '');
  if (digits.startsWith('00')) digits = `+${digits.slice(2)}`;
  if (!digits.startsWith('+')) digits = `+${digits}`;
  return E164.test(digits) ? digits : null;
}
