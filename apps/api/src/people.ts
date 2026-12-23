/**
 * Linking a player to someone's own account, and the matches that reach them
 * that way (docs/design/accounts-and-sync.md, "Who is who"). Whether a match
 * reaches an account is read from that account's own rule, never taken from
 * the phone that sends it.
 */

import { newRoomCode, readRoomCode, type CodeUsed, type People, type Rule } from '@treblewise/core';

import type { Db, Statement } from './budget.js';

const CODE_MS = 7 * 86_400_000;
/** Codes one account can have open. */
const CODES = 20;
const RULES: readonly Rule[] = ['ask', 'always', 'blocked'];

/** The state of the seat of `player.linked`, by their rule for the scorer. No rule, no way in. */
export const STATE = `CASE contact.rule WHEN 'always' THEN 'accepted' WHEN 'ask' THEN 'waiting' ELSE 'refused' END`;

/** Puts these matches (`which`, by default ?1 as a JSON list of ids) in the history of everyone who accepted them but `except`, as changed just now. */
export function spread(db: Db, matches: string, except: string, which = 'SELECT value FROM json_each(?1)'): Statement[] {
  return [
    // A number each: a page may end between any two.
    db
      .prepare(
        `INSERT INTO history (account_id, match_id, seq)
         SELECT seats.account_id, match_id, accounts.seq + ROW_NUMBER() OVER (PARTITION BY seats.account_id ORDER BY match_id)
         FROM seats JOIN accounts ON accounts.id = seats.account_id
         WHERE match_id IN (${which}) AND state = 'accepted' AND seats.account_id <> ?2
         ON CONFLICT DO UPDATE SET seq = excluded.seq`,
      )
      .bind(matches, except),
    db
      .prepare(
        `UPDATE accounts SET seq = MAX(seq, (SELECT COALESCE(MAX(seq), 0) FROM history WHERE account_id = accounts.id))
         WHERE id IN (SELECT account_id FROM seats WHERE match_id IN (${which}) AND state = 'accepted') AND id <> ?2`,
      )
      .bind(matches, except),
  ];
}

/** Everyone linked with this account, and the matches waiting for its answer. */
export async function people(db: Db, me: string): Promise<People> {
  const [contacts, waiting] = await db.batch<Record<string, unknown>>([
    db
      .prepare(
        `SELECT other_id AS id, COALESCE(accounts.name, '?') AS name, rule, players.id AS playerId
         FROM contacts JOIN accounts ON accounts.id = other_id
         LEFT JOIN players ON players.account_id = ?1 AND linked = other_id AND players.deleted = 0
         WHERE contacts.account_id = ?1 ORDER BY 2`,
      )
      .bind(me),
    db
      .prepare(
        `SELECT matches.id, updated_at AS at, COALESCE(accounts.name, '?') AS by,
                (SELECT json_group_array(name) FROM seats AS s WHERE s.match_id = matches.id) AS names
         FROM seats JOIN matches ON matches.id = match_id JOIN accounts ON accounts.id = scored_by
         WHERE seats.account_id = ?1 AND state = 'waiting' ORDER BY updated_at DESC LIMIT 50`,
      )
      .bind(me),
  ]);
  return {
    contacts: contacts!.results as unknown as People['contacts'],
    waiting: (waiting!.results as unknown as { id: string; at: number; by: string; names: string }[]).map((one) => ({ ...one, names: JSON.parse(one.names) as string[] })),
  };
}

/** A code to give someone: for the matches of one of my players, or, with none, to be linked in their list. */
export async function makeCode(db: Db, me: string, playerId: unknown): Promise<{ code: string } | null> {
  const player = typeof playerId === 'string' ? playerId : null;
  const now = Date.now();
  await db.prepare('DELETE FROM codes WHERE expires_at <= ?1 RETURNING code').bind(now).all();
  if (player) {
    const free = await db
      .prepare('SELECT 1 FROM players JOIN accounts ON accounts.id = account_id WHERE account_id = ?1 AND players.id = ?2 AND deleted = 0 AND linked IS NULL AND player_id IS NOT ?2')
      .bind(me, player)
      .first();
    if (!free) return null;
  }
  const code = newRoomCode(crypto.getRandomValues(new Uint8Array(6)));
  const made = await db
    .prepare('INSERT INTO codes (code, account_id, player_id, expires_at) SELECT ?1, ?2, ?3, ?4 WHERE (SELECT COUNT(*) FROM codes WHERE account_id = ?2) < ?5 ON CONFLICT DO NOTHING RETURNING code')
    .bind(code, me, player, now + CODE_MS, CODES)
    .first<{ code: string }>();
  return made;
}

/**
 * Uses a code. A claim: the player it is for, in their list, is me; their
 * matches come to me. A friend's: `playerId` of my list is them; without it,
 * the answer says who they are, and the code can still be used.
 */
export async function useCode(db: Db, me: string, typed: string, playerId: unknown): Promise<CodeUsed | null> {
  const code = readRoomCode(typed);
  const found =
    code &&
    (await db
      .prepare('SELECT code, account_id, codes.player_id, name FROM codes JOIN accounts ON accounts.id = account_id WHERE code = ?1 AND expires_at > ?2')
      .bind(code, Date.now())
      .first<{ code: string; account_id: string; player_id: string | null; name: string | null }>());
  if (!found || found.account_id === me) return null;
  const name = found.name ?? '?';
  const claim = found.player_id !== null;
  // Whose list the player is in, and whose account they are.
  const [owner, person] = claim ? [found.account_id, me] : [me, found.account_id];
  const player = found.player_id ?? playerId;
  if (typeof player !== 'string') return { kind: 'friend', name, linked: false };
  const free = await db
    .prepare(
      `SELECT 1 FROM players JOIN accounts ON accounts.id = account_id
       WHERE account_id = ?1 AND players.id = ?2 AND deleted = 0 AND linked IS NULL AND player_id IS NOT ?2
         AND NOT EXISTS (SELECT 1 FROM players AS other WHERE other.account_id = ?1 AND other.linked = ?3 AND other.deleted = 0)`,
    )
    .bind(owner, player, person)
    .first();
  if (!free) return null;
  // Once: of two people with the same code, one finds it gone.
  if (!(await db.prepare('DELETE FROM codes WHERE code = ?1 RETURNING code').bind(found.code).first())) return null;

  // Read inside the batch: the owner's phone may be sending one right now.
  const past = 'SELECT match_id FROM history JOIN seats USING (match_id) WHERE history.account_id = ?2 AND history.deleted = 0 AND seats.id = ?1';
  const rule = 'INSERT INTO contacts (account_id, other_id, rule) VALUES (?1, ?2, ?3) ON CONFLICT DO ';
  await db.batch([
    db.prepare('UPDATE players SET linked = ?3 WHERE account_id = ?1 AND id = ?2').bind(owner, player, person),
    // Claimed matches come by themselves from now on; a friend's are asked about.
    db.prepare(`${rule}${claim ? "UPDATE SET rule = 'always'" : 'NOTHING'}`).bind(person, owner, claim ? 'always' : 'ask'),
    db.prepare(`${rule}NOTHING`).bind(owner, person, 'ask'),
    ...(claim
      ? [db.prepare(`UPDATE seats SET account_id = ?3, state = 'accepted' WHERE id = ?1 AND match_id IN (${past})`).bind(player, owner, person), ...spread(db, player, owner, past)]
      : []),
  ]);
  return { kind: claim ? 'claim' : 'friend', name, linked: true };
}

/** Accept or refuse a match; "always" takes every waiting one of theirs, and those to come. */
export async function answer(db: Db, me: string, match: string, said: unknown): Promise<boolean> {
  if (said !== 'accept' && said !== 'always' && said !== 'refuse') return false;
  const waiting = await db
    .prepare("SELECT scored_by FROM seats JOIN matches ON matches.id = match_id WHERE match_id = ?1 AND account_id = ?2 AND state = 'waiting'")
    .bind(match, me)
    .first<{ scored_by: string | null }>();
  if (!waiting) return false;
  if (said === 'always' && waiting.scored_by) return setRule(db, me, waiting.scored_by, 'always');
  const list = JSON.stringify([match]);
  await db.batch([
    db.prepare('UPDATE seats SET state = ?3 WHERE match_id = ?1 AND account_id = ?2').bind(match, me, said === 'refuse' ? 'refused' : 'accepted'),
    ...(said === 'refuse' ? [] : spread(db, list, '')),
  ]);
  return true;
}

export async function setRule(db: Db, me: string, other: string, rule: unknown): Promise<boolean> {
  if (!RULES.includes(rule as Rule)) return false;
  if (!(await db.prepare('UPDATE contacts SET rule = ?3 WHERE account_id = ?1 AND other_id = ?2 RETURNING rule').bind(me, other, rule).first())) return false;
  if (rule === 'ask') return true;
  const waiting = await db
    .prepare("SELECT match_id AS id FROM seats JOIN matches ON matches.id = match_id WHERE account_id = ?1 AND state = 'waiting' AND scored_by = ?2")
    .bind(me, other)
    .all<{ id: string }>();
  const list = JSON.stringify(waiting.results.map(({ id }) => id));
  await db.batch([
    db.prepare('UPDATE seats SET state = ?3 WHERE account_id = ?2 AND match_id IN (SELECT value FROM json_each(?1))').bind(list, me, rule === 'always' ? 'accepted' : 'refused'),
    ...(rule === 'always' ? spread(db, list, '') : []),
  ]);
  return true;
}

/** What others keep of an account being deleted: their matches, without its name. */
export function leaveOthers(db: Db, me: string): Statement[] {
  return [
    db.prepare("UPDATE seats SET name = 'Deleted player', account_id = NULL, state = NULL WHERE account_id = ?1").bind(me),
    db
      .prepare("UPDATE seats SET name = 'Deleted player' WHERE id IN (SELECT player_id FROM accounts WHERE id = ?1 UNION SELECT value FROM accounts, json_each(was) WHERE accounts.id = ?1) AND match_id IN (SELECT id FROM matches WHERE scored_by = ?1)")
      .bind(me),
    db.prepare('UPDATE players SET linked = NULL WHERE linked = ?1').bind(me),
    db.prepare('DELETE FROM contacts WHERE account_id = ?1 OR other_id = ?1').bind(me),
    db.prepare('DELETE FROM codes WHERE account_id = ?1').bind(me),
    db.prepare("DELETE FROM spent WHERE what IN ('calls:' || ?1, 'codes:' || ?1)").bind(me),
  ];
}
