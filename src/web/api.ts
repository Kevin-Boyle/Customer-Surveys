export class ApiError extends Error { status: number; data: any; constructor(status: number, data: any) { super(data?.error ?? 'The server did not answer. Try again.'); this.status = status; this.data = data; } }
export async function api<T = any>(path: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
  let r: Response;
  try {
    r = await fetch(path, { method: options.method ?? (options.body === undefined ? 'GET' : 'POST'), headers: { 'x-customer-surveys': '1', ...(options.body === undefined ? {} : { 'content-type': 'application/json' }) }, body: options.body === undefined ? undefined : JSON.stringify(options.body) });
  } catch { throw new ApiError(0, null); }
  const data = await r.json().catch(() => null);
  if (!r.ok) throw new ApiError(r.status, data);
  return data;
}
