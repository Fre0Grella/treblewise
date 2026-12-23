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
export const STATE = `CASE contact.rule WHEN 'always' THEN 'accepted' WHEN 'ask' THEN 'waiting' WHEN 'asked' THEN 'waiting' ELSE 'refused' END`;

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
        `SELECT other_id AS id, COALESCE(accounts.name, '?') AS name, colour, rule, players.id AS playerId,
                EXISTS (SELECT 1 FROM contacts AS back WHERE back.account_id = contacts.other_id AND back.other_id = ?1 AND back.rule = 'asked') AS pending
         FROM contacts JOIN accounts ON accounts.id = other_id
         LEFT JOIN players ON players.account_id = ?1 AND linked = other_id AND players.deleted = 0
         WHERE contacts.account_id = ?1 ORDER BY 2`,
      )
      .bind(me),
    // Not from someone whose request is still to be answered: one question at a time.
    db
      .prepare(
        `SELECT scored_by AS id, COALESCE(accounts.name, '?') AS name, colour, COUNT(*) AS matches
         FROM seats JOIN matches ON matches.id = match_id JOIN accounts ON accounts.id = scored_by
         JOIN contacts ON contacts.account_id = ?1 AND other_id = scored_by
         WHERE seats.account_id = ?1 AND state = 'waiting' AND rule <> 'asked' GROUP BY scored_by ORDER BY 2`,
      )
      .bind(me),
  ]);
  return {
    contacts: (contacts!.results as unknown as (Omit<People['contacts'][number], 'pending'> & { pending: number })[]).map((one) => ({ ...one, pending: one.pending === 1 })),
    waiting: waiting!.results as unknown as People['waiting'],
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

/** Whether `player` of the owner's list can be that person: nobody's yet, not the owner, and the person not in the list already. */
const canBe = (db: Db, owner: string, player: string, person: string) =>
  db
    .prepare(
      `SELECT 1 FROM players JOIN accounts ON accounts.id = account_id
       WHERE account_id = ?1 AND players.id = ?2 AND deleted = 0 AND linked IS NULL AND player_id IS NOT ?2
         AND NOT EXISTS (SELECT 1 FROM players AS other WHERE other.account_id = ?1 AND other.linked = ?3 AND other.deleted = 0)`,
    )
    .bind(owner, player, person)
    .first();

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
  if (!(await canBe(db, owner, player, person))) return null;
  // Once: of two people with the same code, one finds it gone.
  if (!(await db.prepare('DELETE FROM codes WHERE code = ?1 RETURNING code').bind(found.code).first())) return null;

  // Read inside the batch: the owner's phone may be sending one right now.
  const past = 'SELECT match_id FROM history JOIN seats USING (match_id) WHERE history.account_id = ?2 AND history.deleted = 0 AND seats.id = ?1';
  const rule = 'INSERT INTO contacts (account_id, other_id, rule) VALUES (?1, ?2, ?3) ON CONFLICT DO ';
  await db.batch([
    db.prepare('UPDATE players SET linked = ?3 WHERE account_id = ?1 AND id = ?2').bind(owner, player, person),
    // Claimed matches come by themselves from now on; a friend is asked first.
    db.prepare(`${rule}${claim ? "UPDATE SET rule = 'always'" : 'NOTHING'}`).bind(person, owner, claim ? 'always' : 'asked'),
    db.prepare(`${rule}NOTHING`).bind(owner, person, 'ask'),
    ...(claim
      ? [db.prepare(`UPDATE seats SET account_id = ?3, state = 'accepted' WHERE id = ?1 AND match_id IN (${past})`).bind(player, owner, person), ...spread(db, player, owner, past)]
      : []),
  ]);
  return { kind: claim ? 'claim' : 'friend', name, linked: true };
}

/**
 * What I say to someone: the rule for the matches they score with me, and,
 * with `say`, what becomes of those waiting now ("always" and "blocked" say it
 * themselves). It also accepts a friend. `playerId`: who they are in my list.
 */
export async function setRule(db: Db, me: string, other: string, { rule, say, playerId }: { rule?: unknown; say?: unknown; playerId?: unknown }): Promise<boolean> {
  if (!RULES.includes(rule as Rule)) return false;
  if (!(await db.prepare('SELECT 1 FROM contacts WHERE account_id = ?1 AND other_id = ?2').bind(me, other).first())) return false;
  if (playerId !== undefined && !(typeof playerId === 'string' && (await canBe(db, me, playerId, other)))) return false;
  const state = rule === 'always' || (rule === 'ask' && say === 'accept') ? 'accepted' : rule === 'blocked' || say === 'refuse' ? 'refused' : null;
  const waiting = await db
    .prepare("SELECT match_id AS id FROM seats JOIN matches ON matches.id = match_id WHERE account_id = ?1 AND state = 'waiting' AND scored_by = ?2")
    .bind(me, other)
    .all<{ id: string }>();
  const list = JSON.stringify(waiting.results.map(({ id }) => id));
  await db.batch([
    db.prepare('UPDATE contacts SET rule = ?3 WHERE account_id = ?1 AND other_id = ?2').bind(me, other, rule),
    ...(playerId === undefined ? [] : [db.prepare('UPDATE players SET linked = ?3 WHERE account_id = ?1 AND id = ?2').bind(me, playerId, other)]),
    ...(state ? [db.prepare('UPDATE seats SET state = ?3 WHERE account_id = ?2 AND match_id IN (SELECT value FROM json_each(?1))').bind(list, me, state)] : []),
    ...(state === 'accepted' ? spread(db, list, '') : []),
  ]);
  return true;
}

/** Not friends, or not any more. What each accepted stays theirs; what waits is refused. */
export async function part(db: Db, me: string, other: string): Promise<void> {
  const both = 'IN (VALUES (?1, ?2), (?2, ?1))';
  await db.batch([
    db.prepare(`DELETE FROM contacts WHERE (account_id, other_id) ${both}`).bind(me, other),
    db.prepare(`UPDATE players SET linked = NULL WHERE (account_id, linked) ${both}`).bind(me, other),
    db
      .prepare(`UPDATE seats SET state = 'refused' WHERE state = 'waiting' AND account_id IN (?1, ?2) AND (account_id, (SELECT scored_by FROM matches WHERE id = match_id)) ${both}`)
      .bind(me, other),
  ]);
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
