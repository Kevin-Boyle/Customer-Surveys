import type { Settings } from '../settings.ts';

export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
export const MERGE_FIELDS = ['first_name', 'company', 'sender'] as const;
export function fill(template: string, values: Record<string, string>) {
  return template.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k) => values[k] ?? '');
}
export function unknownFields(template: string) {
  return [...template.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]).filter((k) => !(MERGE_FIELDS as readonly string[]).includes(k));
}

export function layout(o: { brand: Settings['brand']; body: string; button?: { label: string; url: string }; footer?: string[] }) {
  const { brand } = o;
  const paragraphs = o.body.trim().split(/\n\s*\n/);
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escapeHtml(brand.companyName)}</title></head>
<body style="margin:0;background:${brand.background};color:${brand.text};font:16px/1.5 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif">
<div style="max-width:560px;margin:0 auto;padding:32px 20px">
<p style="font-weight:600;font-size:18px;margin:0 0 24px">${escapeHtml(brand.companyName)}</p>
${paragraphs.map((p) => `<p style="margin:0 0 16px">${escapeHtml(p).replace(/\n/g, '<br>')}</p>`).join('\n')}
${o.button ? `<p style="margin:24px 0"><a href="${escapeHtml(o.button.url)}" style="display:inline-block;background:${brand.primary};color:${brand.onPrimary};padding:12px 24px;border-radius:6px;text-decoration:none;font-weight:600">${escapeHtml(o.button.label)}</a></p>` : ''}
${o.footer?.length ? `<div style="margin-top:32px;padding-top:16px;border-top:1px solid #8884;font-size:13px">${o.footer.map((f) => `<p style="margin:0 0 8px">${f}</p>`).join('')}</div>` : ''}
</div></body></html>`;
  const text = [o.body.trim(), o.button && `${o.button.label}: ${o.button.url}`, ...(o.footer ?? []).map((f) => f.replace(/<a href="([^"]+)"[^>]*>([^<]*)<\/a>/g, '$2: $1').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>'))].filter(Boolean).join('\n\n');
  return { html, text };
}
