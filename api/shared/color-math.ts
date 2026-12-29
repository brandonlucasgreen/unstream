// Color arithmetic: contrast, compositing and fitting a text color to what is behind it. No theme
// or brand knowledge here; those are in apps/web/src/utils/colors.ts (platform badges) and
// page-style.ts (an artist's own colors), which both build on it.

interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

/** Expand #abc → #aabbcc so 3-digit registry colors compose safely. */
export function normalizeHexColor(hex: string): string {
  if (/^#[0-9a-fA-F]{3}$/.test(hex)) {
    return '#' + hex.slice(1).split('').map(c => c + c).join('');
  }
  return hex;
}

/** Append an alpha channel to a brand color: withAlpha('#629aa9', '30') → '#629aa930'. */
export function withAlpha(hex: string, alphaHex: string): string {
  return `${normalizeHexColor(hex)}${alphaHex}`;
}

function parseHex(hex: string): Rgba {
  const digits = normalizeHexColor(hex).slice(1);
  return {
    r: parseInt(digits.slice(0, 2), 16) / 255,
    g: parseInt(digits.slice(2, 4), 16) / 255,
    b: parseInt(digits.slice(4, 6), 16) / 255,
    a: digits.length >= 8 ? parseInt(digits.slice(6, 8), 16) / 255 : 1,
  };
}

function toHex({ r, g, b }: { r: number; g: number; b: number }): string {
  return '#' + [r, g, b]
    .map(c => Math.round(c * 255).toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Alpha-composite a (possibly translucent) color over an opaque one — sRGB
 * channel blending, exactly how the browser renders `${hex}${alpha}` over a
 * card. Compose innermost-first for stacked translucent layers.
 */
export function compositeOver(top: string, bottom: string): string {
  const t = parseHex(top);
  const b = parseHex(bottom);
  return toHex({
    r: t.r * t.a + b.r * (1 - t.a),
    g: t.g * t.a + b.g * (1 - t.a),
    b: t.b * t.a + b.b * (1 - t.a),
  });
}

/**
 * Calculate relative luminance of a hex color per WCAG 2.0
 */
export function relativeLuminance(hex: string): number {
  const { r, g, b } = parseHex(hex);
  const [rs, gs, bs] = [r, g, b].map(c =>
    c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
  );
  return 0.2126 * rs + 0.7152 * gs + 0.0722 * bs;
}

/** WCAG contrast ratio between two opaque colors. */
export function contrastRatio(fg: string, bg: string): number {
  const a = relativeLuminance(fg);
  const b = relativeLuminance(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** Mix a color toward another by the given amount (0 = unchanged, 1 = target). */
export function mixToward(hex: string, target: string, amount: number): string {
  const c = parseHex(hex);
  const t = parseHex(target);
  return toHex({
    r: c.r + (t.r - c.r) * amount,
    g: c.g + (t.g - c.g) * amount,
    b: c.b + (t.b - c.b) * amount,
  });
}

/**
 * Nudge a text color away from its backdrop until it meets `target` contrast.
 * The backdrop is the color the browser will actually paint behind the text
 * (a composited tint), not the raw brand color. The direction is whichever
 * side of the backdrop's luminance the text starts on — unless that side can't
 * reach the target at all (black text on a near-black backdrop, say), in which
 * case it crosses over to the other extreme.
 */
export function fitTextColor(text: string, backdrop: string, target = 4.5): string {
  const textLum = relativeLuminance(text);
  const bgLum = relativeLuminance(backdrop);
  const startsLight = textLum >= bgLum;
  const lighten = startsLight
    ? (bgLum + 0.05) * target - 0.05 <= 1 // the light side can reach the target
    : (bgLum + 0.05) / target - 0.05 < 0; // the dark side can't, so cross over
  const original = normalizeHexColor(text);
  for (let step = 0; step <= 20; step++) {
    const candidate = step === 0
      ? original
      : mixToward(original, lighten ? '#ffffff' : '#000000', step / 20);
    if (contrastRatio(candidate, backdrop) >= target) return candidate;
  }
  return lighten ? '#ffffff' : '#000000';
}
