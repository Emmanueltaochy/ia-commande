import type { MerchantRow } from '../types/database.js';

const DAY_KEYS: Record<string, string> = {
  Mon: 'mon',
  Tue: 'tue',
  Wed: 'wed',
  Thu: 'thu',
  Fri: 'fri',
  Sat: 'sat',
  Sun: 'sun',
};

/**
 * La boutique est-elle ouverte à cet instant, dans son fuseau ?
 * Des horaires non renseignés valent « toujours ouverte » : on ne bloque pas les ventes
 * d'un commerçant qui n'a pas encore rempli ce réglage.
 */
export function isShopOpen(
  merchant: Pick<MerchantRow, 'opening_hours' | 'timezone'>,
  at: Date,
): boolean {
  const hours = merchant.opening_hours;
  if (!hours || Object.keys(hours).length === 0) return true;

  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: merchant.timezone,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at);
  const part = (type: string) => parts.find((candidate) => candidate.type === type)?.value ?? '';
  const day = DAY_KEYS[part('weekday')];
  const time = `${part('hour')}:${part('minute')}`;

  const slots = (day && hours[day]) || [];
  return slots.some(([open, close]) => time >= open && time < close);
}
