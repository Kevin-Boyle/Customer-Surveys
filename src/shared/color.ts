const channel = (c: number) => { const s = c / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
export const isHex = (s: string) => /^#[0-9a-f]{6}$/i.test(s);
export function luminance(hex: string) {
  const n = parseInt(hex.slice(1), 16);
  return 0.2126 * channel(n >> 16) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
}
export function contrast(a: string, b: string) {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}
/** WCAG 2.2 AA asks for 4.5 to 1 for normal text. */
export function brandProblems(b: { primary: string; onPrimary: string; background: string; text: string }) {
  const out: string[] = [];
  for (const [k, v] of Object.entries(b)) if (!isHex(v)) return [`The ${k} colour must look like #1a2b3c.`];
  if (contrast(b.primary, b.onPrimary) < 4.5) out.push('Button text is hard to read on the button colour.');
  if (contrast(b.text, b.background) < 4.5) out.push('Body text is hard to read on the background.');
  if (contrast(b.primary, b.background) < 4.5) out.push('Links and headings in the main colour are hard to read on the background.');
  return out;
}
