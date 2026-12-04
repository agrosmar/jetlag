// Diff colors taken from IntelliJ's bundled color schemes (tag idea/261.25134.95):
//   light: DefaultColorSchemesManager.xml "Default" + themes/expUI/expUI_lightScheme.xml (DIFF_MODIFIED override)
//   dark:  DefaultColorSchemesManager.xml "Darcula" (inherited by the new UI "Dark" scheme)
// BACKGROUND is the highlight color, ERROR_STRIPE_COLOR the scrollbar mark, DIFF_SEPARATOR_WAVE the fold line.

export type DiffType = 'modified' | 'inserted' | 'deleted';

export interface Palette {
  color: Record<DiffType, string>;
  stripe: Record<DiffType, string>;
  wave: string;
  arrow: string;
}

export const LIGHT: Palette = {
  color: { modified: '#c2d8f2', inserted: '#bee6be', deleted: '#d6d6d6' },
  stripe: { modified: '#b6d2f2', inserted: '#aadeaa', deleted: '#c8c8c8' },
  wave: '#d0d0d0',
  arrow: '#6c707e',
};

export const DARK: Palette = {
  color: { modified: '#385570', inserted: '#294436', deleted: '#484a4a' },
  stripe: { modified: '#43698d', inserted: '#447152', deleted: '#656e76' },
  wave: '#555555',
  arrow: '#ced0d6',
};

/** TextDiffTypeFactory.MIDDLE_COLOR_FACTOR: the "ignored" (pale) line color is mix(color, editorBackground, 0.6). */
export const MIDDLE_COLOR_FACTOR = 0.6;

function parseHex(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  return [parseInt(h.substring(0, 2), 16), parseInt(h.substring(2, 4), 16), parseInt(h.substring(4, 6), 16)];
}

function toHex(rgb: number[]): string {
  return '#' + rgb.map(v => Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0')).join('');
}

/** ColorUtil.mix: linear interpolation, balance 0 = c1, 1 = c2. */
export function mix(c1: string, c2: string, balance: number): string {
  if (balance <= 0) return c1;
  if (balance >= 1) return c2;
  const a = parseHex(c1);
  const b = parseHex(c2);
  return toHex(a.map((v, i) => Math.floor(v + (b[i] - v) * balance + 0.5)));
}

/** Resolves any CSS color (variable values may be rgb()/rgba()) to #rrggbb, composited over `over` when translucent. */
export function cssToHex(value: string, over = '#ffffff'): string {
  const probe = document.createElement('span');
  probe.style.color = value;
  document.body.appendChild(probe);
  const computed = getComputedStyle(probe).color;
  probe.remove();
  const m = computed.match(/rgba?\(([^)]+)\)/);
  if (!m) return over;
  const parts = m[1].split(/[,\s/]+/).filter(Boolean).map(Number);
  const alpha = parts.length > 3 ? parts[3] : 1;
  const bg = parseHex(over);
  return toHex([0, 1, 2].map(i => Math.round(parts[i] * alpha + bg[i] * (1 - alpha))));
}

export function cssVar(name: string): string {
  return getComputedStyle(document.body).getPropertyValue(name).trim();
}
