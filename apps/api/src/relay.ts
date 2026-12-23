/**
 * The video relay, for the pairs with no direct path (docs/design/remote-matches.md,
 * "Relay guard"). Past 1,000 GB a month Cloudflare bills it, with no limit of
 * its own, so this is the limit: every hour of access is counted in full
 * before it is given, and the real usage is read back every minute.
 *
 * Counted over any 31 days, not by calendar month: a bill may start on any
 * day, and 31 days always hold a whole one.
 */

import type { Db } from './budget.js';

export const RELAY = {
  /** How long one access lasts. */
  seconds: 3600,
  /** A match's hour of video, both ways, as measured, rounded up. */
  hourBytes: 1_700_000_000,
  per31Days: 900_000_000_000,
  /** Sixty hours: what a day of abuse could spend at most. */
  perDay: 102_000_000_000,
  /** Twice what an hour of video needs: whoever passes this is not sending video. */
  perAccess: 3_400_000_000,
  /** With no word on the real usage for this long, no access is given. */
  blindMs: 30 * 60_000,
} as const;

export interface RelayEnv {
  DB: Db;
  TURN_KEY_ID: string;
  TURN_KEY_API_TOKEN: string;
  /** May only read the account's analytics. */
  CF_ANALYTICS_TOKEN: string;
  ACCOUNT_ID: string;
}

export interface RelayAccess {
  /** `RTCIceServer[]`, as the browser takes them. */
  iceServers: { urls: string | string[]; username?: string; credential?: string }[];
  until: number;
}

const dayOf = (time: number) => new Date(time).toISOString().slice(0, 10);
const DAY = 86_400_000;
const since = (now: number) => dayOf(now - 30 * DAY);

async function turn(env: RelayEnv, path: string, body?: object): Promise<Response> {
  return fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${env.TURN_KEY_ID}/credentials/${path}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${env.TURN_KEY_API_TOKEN}`, 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

/** An hour of access for one room, or null: the budget is spent, or cannot be checked. */
export async function giveRelay(env: RelayEnv, now = Date.now()): Promise<RelayAccess | null> {
  try {
    const checked = await env.DB.prepare(`SELECT used FROM spent WHERE day = 'last' AND what = 'relay-check'`).first<{ used: number }>();
    if (!checked || now - checked.used > RELAY.blindMs) return null;
    // One statement, so two rooms at once cannot both take the last hour.
    const counted = await env.DB.prepare(
      `INSERT INTO spent (day, what, used)
       SELECT ?1, 'relay', ?2 WHERE (SELECT COALESCE(SUM(used), 0) FROM spent WHERE what = 'relay' AND day >= ?3) + ?2 <= ?4
       ON CONFLICT (day, what) DO UPDATE SET used = used + ?2 WHERE used + ?2 <= ?5
       RETURNING used`,
    )
      .bind(dayOf(now), RELAY.hourBytes, since(now), RELAY.per31Days, RELAY.perDay)
      .first();
    if (!counted) return null;
    const response = await turn(env, 'generate-ice-servers', { ttl: RELAY.seconds });
    if (!response.ok) return null;
    const { iceServers } = (await response.json()) as Pick<RelayAccess, 'iceServers'>;
    const until = now + RELAY.seconds * 1000;
    const usernames = new Set(iceServers.flatMap(({ username }) => (username ? [username] : [])));
    // Written down before it is handed out: access that is not here cannot be taken back.
    for (const username of usernames) {
      await env.DB.prepare('INSERT OR REPLACE INTO relays (username, until) VALUES (?1, ?2) RETURNING until').bind(username, until).first();
    }
    return { iceServers, until };
  } catch {
    return null;
  }
}

interface Usage {
  days: { dimensions: { date: string }; sum: { egressBytes: number } }[];
  users: { dimensions: { username: string }; sum: { egressBytes: number } }[];
}

const USAGE = `query ($account: string!, $key: string!, $from: Date!, $lately: Time!) {
  viewer { accounts(filter: { accountTag: $account }) {
    days: callsTurnUsageAdaptiveGroups(limit: 40, filter: { date_geq: $from }) { dimensions { date } sum { egressBytes } }
    users: callsTurnUsageAdaptiveGroups(limit: 1000, filter: { datetime_geq: $lately, keyId: $key }, orderBy: [sum_egressBytes_DESC]) { dimensions { username } sum { egressBytes } }
  } }
}`;

/** Reads the real usage (a scheduled run): raises our count to it, and takes back access that is abused or past the cap. */
export async function checkRelay(env: RelayEnv, now = Date.now()): Promise<void> {
  const response = await fetch('https://api.cloudflare.com/client/v4/graphql', {
    method: 'POST',
    headers: { authorization: `Bearer ${env.CF_ANALYTICS_TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      query: USAGE,
      variables: { account: env.ACCOUNT_ID, key: env.TURN_KEY_ID, from: since(now), lately: new Date(now - 2 * RELAY.seconds * 1000).toISOString() },
    }),
  });
  const { data, errors } = (await response.json()) as { data?: { viewer: { accounts: Usage[] } } | null; errors?: { message: string }[] | null };
  const usage = data?.viewer.accounts[0];
  // Thrown, so the run is marked failed; giveRelay stops by itself once the last check is old.
  if (!usage || errors?.length) throw new Error(`relay usage unknown: ${errors?.[0]?.message ?? response.status}`);

  const total = usage.days.reduce((all, { sum }) => all + sum.egressBytes, 0);
  await env.DB.prepare(
    `INSERT INTO spent (day, what, used) SELECT value ->> 'day', 'relay', value ->> 'bytes' FROM json_each(?1) WHERE value ->> 'bytes' > 0
     ON CONFLICT (day, what) DO UPDATE SET used = excluded.used WHERE used < excluded.used RETURNING used`,
  )
    .bind(JSON.stringify(usage.days.map(({ dimensions, sum }) => ({ day: dimensions.date, bytes: sum.egressBytes }))))
    .all();

  const today = usage.days.find(({ dimensions }) => dimensions.date === dayOf(now))?.sum.egressBytes ?? 0;
  const everyone = total >= RELAY.per31Days || today >= RELAY.perDay;
  const greedy = new Set(usage.users.filter(({ sum }) => sum.egressBytes > RELAY.perAccess).map(({ dimensions }) => dimensions.username));
  const { results } = await env.DB.prepare('DELETE FROM relays WHERE until <= ?1 RETURNING until').bind(now).all().then(() =>
    env.DB.prepare('SELECT username FROM relays ORDER BY RANDOM()').all<{ username: string }>(),
  );
  // A run may make 50 requests: the others are for the next minute. One that fails must not keep the rest connected.
  const taken = results.filter(({ username }) => everyone || greedy.has(username)).slice(0, 40);
  const revoked = await Promise.all(taken.map(({ username }) => turn(env, `${encodeURIComponent(username)}/revoke`).then(({ ok }) => ok, () => false)));
  await env.DB.prepare('DELETE FROM relays WHERE username IN (SELECT value FROM json_each(?1)) RETURNING until')
    .bind(JSON.stringify(taken.filter((_, i) => revoked[i]).map(({ username }) => username)))
    .all();
  if (revoked.includes(false)) throw new Error('relay access not taken back');

  await env.DB.prepare(
    `INSERT INTO spent (day, what, used) VALUES ('last', 'relay-check', ?1)
     ON CONFLICT (day, what) DO UPDATE SET used = ?1 RETURNING used`,
  )
    .bind(now)
    .first();
}
