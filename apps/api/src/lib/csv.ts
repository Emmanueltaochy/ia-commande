/**
 * Sérialise des lignes en CSV (séparateur point-virgule, lisible tel quel par Excel en
 * français). Une cellule commençant par = + - @ est neutralisée : un nom de boutique ou
 * de client ne doit pas pouvoir s'exécuter comme une formule à l'ouverture du fichier.
 */
export function toCsv(headers: string[], rows: Array<Array<string | number | boolean | null | undefined>>): string {
  const cell = (value: string | number | boolean | null | undefined): string => {
    if (value === null || value === undefined) return '';
    let text = typeof value === 'boolean' ? (value ? 'oui' : 'non') : String(value);
    if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
    return /[";\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const lines = [headers, ...rows].map((row) => row.map(cell).join(';'));
  // BOM : sans lui, Excel lit les accents de travers.
  return `﻿${lines.join('\r\n')}\r\n`;
}

/** Montant en centimes -> « 1234,56 » pour un tableur francophone. */
export function centsToDecimal(cents: number | null | undefined): string {
  return ((cents ?? 0) / 100).toFixed(2).replace('.', ',');
}
