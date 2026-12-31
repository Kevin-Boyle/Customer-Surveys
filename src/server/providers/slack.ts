/** Slack treats &, < and > as control characters. A customer answer must not make a link or a mention. */
export const slackText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').slice(0, 2900);

async function call(token: string, method: string, body: Record<string, unknown>, base = 'https://slack.com/api') {
  const form = method === 'users.lookupByEmail';
  const r = await fetch(`${base}/${method}`, {
    method: 'POST', signal: AbortSignal.timeout(10_000),
    headers: { authorization: `Bearer ${token}`, 'content-type': form ? 'application/x-www-form-urlencoded' : 'application/json; charset=utf-8' },
    body: form ? new URLSearchParams(body as Record<string, string>) : JSON.stringify(body),
  });
  if (r.status === 429) throw new Error('slack_busy');
  const j: any = await r.json();
  if (!j.ok) throw new Error(`slack_${j.error}`);
  return j;
}
export async function slackUserId(token: string, email: string, base?: string): Promise<string | null> {
  try { return (await call(token, 'users.lookupByEmail', { email }, base)).user.id; } catch (e: any) { if (e.message === 'slack_users_not_found') return null; throw e; }
}
/** Sends a message with one link. Decisions happen in the tool after sign-in, so opening the link changes nothing. */
export async function slackMessage(token: string, user: string, m: { title: string; url: string }, base?: string) {
  await call(token, 'chat.postMessage', {
    channel: user, text: slackText(m.title), unfurl_links: false, unfurl_media: false,
    blocks: [
      { type: 'section', text: { type: 'mrkdwn', text: slackText(m.title) } },
      { type: 'actions', elements: [{ type: 'button', text: { type: 'plain_text', text: 'Open in Customer Surveys' }, url: m.url }] },
    ],
  }, base);
}
export const slackCheck = (token: string, base?: string) => call(token, 'auth.test', {}, base);
