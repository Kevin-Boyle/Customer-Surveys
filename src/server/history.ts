import type { Tx } from './db.ts';
import { now } from './clock.ts';

export type Actor = { kind: 'staff'; id: string } | { kind: 'respondent'; id: string } | { kind: 'system' };
export const SYSTEM: Actor = { kind: 'system' };
/** Adds one history row. Give record IDs, codes and numbers. The database refuses names, addresses and free text. */
export async function record(tx: Tx, actor: Actor, action: string, entityId: string | null, detail: Record<string, string | number | boolean | null | undefined> = {}) {
  await tx.rows('insert into history(at, actor_kind, actor_id, action, entity_id, detail) values ($1,$2,$3,$4,$5,$6)',
    [now(), actor.kind, actor.kind === 'system' ? null : actor.id, action, entityId, JSON.stringify(detail)]);
}
