import type { Tx } from '../db.ts';
import { isDemo } from '../config.ts';
import { readSecret, setting } from '../settings.ts';

export type Order = { orderKey: string; choice: 'accept' | 'donate'; name: string; email: string; amountCents: number; currency: string };
export type OrderState = { id: string; state: 'sent' | 'delivered' | 'failed' };
export interface GiftProvider { name: string; order(o: Order): Promise<OrderState>; check(id: string): Promise<OrderState> }

const pretend: GiftProvider = {
  name: 'demo',
  order: async (o) => ({ id: 'demo-' + o.orderKey, state: 'sent' }),
  check: async (id) => ({ id, state: 'delivered' }),
};

export async function giftProvider(tx: Tx): Promise<GiftProvider | null> {
  if (isDemo) return pretend;
  const s = await setting(tx, 'gifts');
  const key = await readSecret(tx, 'tremendous_api_key');
  if (s.provider !== 'tremendous' || !key) return null;
  return tremendous(key, s.sandbox ? 'https://testflight.tremendous.com/api/v2' : 'https://www.tremendous.com/api/v2', s);
}

export function tremendous(key: string, base: string, s: { fundingSourceId: string; campaignId: string; charityProductId: string }): GiftProvider {
  const call = async (path: string, body?: object) => {
    const r = await fetch(base + path, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
    if (!r.ok) throw new Error(`provider_${r.status}`);
    return stateOf(await r.json());
  };
  return {
    name: 'tremendous',
    // The same external_id returns the first order. This makes a retry safe.
    order: (o) => call('/orders', {
      external_id: o.orderKey, payment: { funding_source_id: s.fundingSourceId },
      reward: {
        ...(o.choice === 'donate' ? { products: [s.charityProductId] } : { campaign_id: s.campaignId }),
        value: { denomination: o.amountCents / 100, currency_code: o.currency },
        recipient: { name: o.name, email: o.email }, delivery: { method: 'EMAIL' },
      },
    }),
    check: (id) => call(`/orders/${encodeURIComponent(id)}`),
  };
}
function stateOf(json: any): OrderState {
  const o = json?.order;
  if (!o?.id) throw new Error('provider_unreadable');
  const delivery = o.rewards?.[0]?.delivery?.status ?? o.reward?.delivery?.status;
  return { id: o.id, state: delivery === 'SUCCEEDED' ? 'delivered' : delivery === 'FAILED' || ['CANCELED', 'FAILED'].includes(o.status) ? 'failed' : 'sent' };
}
