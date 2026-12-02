'use client';

import { useId, useState } from 'react';

/*
  Graphiques de l'espace admin. Une seule série par graphique (une couleur, pas de
  légende : le titre dit ce qui est tracé). Deux devises = deux graphiques côte à côte,
  jamais deux échelles sur un même axe.
*/
const SERIES = '#1f8a5b';
const GRID = '#dfe5e1';
const AXIS_TEXT = '#47635b';

export interface Point {
  /** Libellé complet, affiché au survol et dans le tableau. */
  label: string;
  /** Libellé court de l'axe, si ce point en porte un. */
  tick?: string;
  value: number;
}

function niceMax(value: number): number {
  if (value <= 0) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  const scaled = value / power;
  return (scaled <= 1 ? 1 : scaled <= 2 ? 2 : scaled <= 5 ? 5 : 10) * power;
}

function DataTable({ title, points, format, unit }: { title: string; points: Point[]; format: (value: number) => string; unit: string }) {
  return (
    <details className="mt-2 text-sm">
      <summary className="cursor-pointer text-bottle-soft underline-offset-4 hover:underline">Voir les données</summary>
      <div className="mt-2 max-h-56 overflow-y-auto">
        <table className="w-full text-left">
          <caption className="sr-only">{title}</caption>
          <thead className="text-bottle-soft">
            <tr>
              <th className="py-1 pr-4 font-medium">Période</th>
              <th className="py-1 text-right font-medium">{unit}</th>
            </tr>
          </thead>
          <tbody>
            {points.map((point) => (
              <tr key={point.label} className="border-t border-rule">
                <td className="py-1 pr-4">{point.label}</td>
                <td className="py-1 text-right">{format(point.value)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function Frame({ title, subtitle, children }: { title: string; subtitle?: string; children: React.ReactNode }) {
  return (
    <figure className="min-w-0 rounded-xl bg-ticket p-4 sm:p-5">
      <figcaption>
        <p className="font-display text-lg font-semibold">{title}</p>
        {subtitle && <p className="text-sm text-bottle-soft">{subtitle}</p>}
      </figcaption>
      {children}
    </figure>
  );
}

const W = 640;
const H = 220;
const PAD = { top: 12, right: 8, bottom: 26, left: 8 };

function Tooltip({ point, x, format }: { point: Point; x: number; format: (value: number) => string }) {
  // Positionné en pourcentage de la largeur : suit le graphique quelle que soit sa taille.
  const left = Math.min(Math.max((x / W) * 100, 12), 88);
  return (
    <div
      role="status"
      className="pointer-events-none absolute top-0 -translate-x-1/2 rounded-md bg-bottle px-2.5 py-1.5 text-xs whitespace-nowrap text-white shadow-lg"
      style={{ left: `${left}%` }}
    >
      <span className="font-semibold">{format(point.value)}</span>
      <span className="ml-1.5 text-white/75">{point.label}</span>
    </div>
  );
}

/** Colonnes dans le temps (une valeur par jour ou par mois). */
export function ColumnChart({ title, subtitle, points, format, unit }: { title: string; subtitle?: string; points: Point[]; format: (value: number) => string; unit: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = niceMax(Math.max(...points.map((point) => point.value), 0));
  const innerW = W - PAD.left - PAD.right;
  const innerH = H - PAD.top - PAD.bottom;
  const slot = innerW / Math.max(points.length, 1);
  const barW = Math.max(Math.min(slot - 2, 24), 1); // 2 px d'air entre deux colonnes, 24 px au plus
  const empty = points.every((point) => point.value === 0);

  return (
    <Frame title={title} subtitle={subtitle}>
      <div className="relative mt-3">
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${title}. ${empty ? 'Aucune donnée sur la période.' : `Maximum ${format(Math.max(...points.map((point) => point.value)))}.`}`} className="block h-auto w-full" onMouseLeave={() => setHover(null)}>
          {[0.5, 1].map((fraction) => (
            <g key={fraction}>
              <line x1={PAD.left} x2={W - PAD.right} y1={PAD.top + innerH * (1 - fraction)} y2={PAD.top + innerH * (1 - fraction)} stroke={GRID} strokeWidth={1} />
              <text x={PAD.left} y={PAD.top + innerH * (1 - fraction) - 4} fontSize={11} fill={AXIS_TEXT}>
                {format(max * fraction)}
              </text>
            </g>
          ))}
          <line x1={PAD.left} x2={W - PAD.right} y1={PAD.top + innerH} y2={PAD.top + innerH} stroke={AXIS_TEXT} strokeWidth={1} />
          {points.map((point, index) => {
            const height = (point.value / max) * innerH;
            const x = PAD.left + index * slot + (slot - barW) / 2;
            const y = PAD.top + innerH - height;
            const radius = Math.min(4, barW / 2, height);
            return (
              <g key={point.label}>
                {height > 0 && (
                  <path
                    d={`M${x},${y + height} V${y + radius} Q${x},${y} ${x + radius},${y} H${x + barW - radius} Q${x + barW},${y} ${x + barW},${y + radius} V${y + height} Z`}
                    fill={SERIES}
                    opacity={hover === null || hover === index ? 1 : 0.45}
                  />
                )}
                {point.tick && (
                  <text x={index === 0 ? x : x + barW / 2} y={H - 8} fontSize={11} textAnchor={index === 0 ? 'start' : 'middle'} fill={AXIS_TEXT}>
                    {point.tick}
                  </text>
                )}
                {/* Zone de survol sur toute la hauteur : bien plus large que la colonne. */}
                <rect x={PAD.left + index * slot} y={PAD.top} width={slot} height={innerH} fill="transparent" onMouseEnter={() => setHover(index)} />
              </g>
            );
          })}
        </svg>
        {hover !== null && points[hover] && <Tooltip point={points[hover]} x={PAD.left + hover * slot + slot / 2} format={format} />}
        {empty && <p className="absolute inset-x-0 top-1/3 text-center text-sm text-bottle-soft">Aucune donnée sur la période.</p>}
      </div>
      <DataTable title={title} points={points} format={format} unit={unit} />
    </Frame>
  );
}

/** Courbe d'évolution (historique quotidien), dernière valeur étiquetée. */
export function LineChart({ title, subtitle, points, format, unit }: { title: string; subtitle?: string; points: Point[]; format: (value: number) => string; unit: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const clip = useId();
  const max = niceMax(Math.max(...points.map((point) => point.value), 0));
  const innerW = W - PAD.left - PAD.right - 8;
  const innerH = H - PAD.top - PAD.bottom;
  const x = (index: number) => PAD.left + (points.length <= 1 ? innerW / 2 : (index / (points.length - 1)) * innerW);
  const y = (value: number) => PAD.top + innerH - (value / max) * innerH;
  const path = points.map((point, index) => `${index === 0 ? 'M' : 'L'}${x(index)},${y(point.value)}`).join(' ');
  const last = points.at(-1);
  const active = hover ?? points.length - 1;

  return (
    <Frame title={title} subtitle={subtitle}>
      <div className="relative mt-3">
        {points.length < 2 ? (
          <p className="py-12 text-center text-sm text-bottle-soft">
            {last ? `${format(last.value)} aujourd’hui. ` : ''}La courbe se construit jour après jour : revenez demain.
          </p>
        ) : (
          <svg
            viewBox={`0 0 ${W} ${H}`}
            role="img"
            aria-label={`${title}. Dernière valeur : ${last ? format(last.value) : 'aucune'}.`}
            className="block h-auto w-full"
            onMouseLeave={() => setHover(null)}
            onMouseMove={(event) => {
              const box = event.currentTarget.getBoundingClientRect();
              const position = ((event.clientX - box.left) / box.width) * W;
              const index = Math.round(((position - PAD.left) / innerW) * (points.length - 1));
              setHover(Math.min(Math.max(index, 0), points.length - 1));
            }}
          >
            <defs>
              <clipPath id={clip}>
                <rect x={0} y={0} width={W} height={H} />
              </clipPath>
            </defs>
            {[0.5, 1].map((fraction) => (
              <g key={fraction}>
                <line x1={PAD.left} x2={W - PAD.right} y1={y(max * fraction)} y2={y(max * fraction)} stroke={GRID} strokeWidth={1} />
                <text x={PAD.left} y={y(max * fraction) - 4} fontSize={11} fill={AXIS_TEXT}>
                  {format(max * fraction)}
                </text>
              </g>
            ))}
            <line x1={PAD.left} x2={W - PAD.right} y1={PAD.top + innerH} y2={PAD.top + innerH} stroke={AXIS_TEXT} strokeWidth={1} />
            <path d={`${path} L${x(points.length - 1)},${PAD.top + innerH} L${x(0)},${PAD.top + innerH} Z`} fill={SERIES} opacity={0.1} clipPath={`url(#${clip})`} />
            <path d={path} fill="none" stroke={SERIES} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
            {hover !== null && <line x1={x(active)} x2={x(active)} y1={PAD.top} y2={PAD.top + innerH} stroke={AXIS_TEXT} strokeWidth={1} />}
            <circle cx={x(active)} cy={y(points[active]!.value)} r={5} fill={SERIES} stroke="#ffffff" strokeWidth={2} />
            {points.map((point, index) =>
              point.tick ? (
                <text key={point.label} x={x(index)} y={H - 8} fontSize={11} textAnchor={index === 0 ? 'start' : index === points.length - 1 ? 'end' : 'middle'} fill={AXIS_TEXT}>
                  {point.tick}
                </text>
              ) : null,
            )}
          </svg>
        )}
        {points.length >= 2 && points[active] && hover !== null && <Tooltip point={points[active]} x={x(active)} format={format} />}
      </div>
      {points.length >= 2 && <DataTable title={title} points={points} format={format} unit={unit} />}
    </Frame>
  );
}

/** Étapes successives d'un parcours : barres horizontales, valeur et taux de passage en clair. */
export function FunnelChart({ title, subtitle, steps }: { title: string; subtitle?: string; steps: Array<{ label: string; value: number }> }) {
  const max = Math.max(...steps.map((step) => step.value), 1);
  return (
    <Frame title={title} subtitle={subtitle}>
      <ol className="mt-4 space-y-3">
        {steps.map((step, index) => {
          const previous = index > 0 ? steps[index - 1]!.value : null;
          const rate = previous ? Math.round((step.value / previous) * 100) : null;
          return (
            <li key={step.label}>
              <div className="flex items-baseline justify-between gap-3 text-sm">
                <span className="font-medium">{step.label}</span>
                <span>
                  <span className="font-semibold">{step.value.toLocaleString('fr-FR')}</span>
                  {rate !== null && <span className="ml-2 text-bottle-soft">{rate} % de l’étape précédente</span>}
                </span>
              </div>
              <div className="mt-1 h-3 rounded-r-[4px] bg-zinc-counter">
                <div className="h-3 rounded-r-[4px]" style={{ width: `${(step.value / max) * 100}%`, background: SERIES, minWidth: step.value > 0 ? 3 : 0 }} />
              </div>
            </li>
          );
        })}
      </ol>
    </Frame>
  );
}
