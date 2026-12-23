import { hit, type MatchEvent } from '@treblewise/core';
import { beforeEach, describe, expect, it } from 'vitest';

import { loadBackup, makeBackup } from '@/storage/backup.js';
import { deleteMatch, deleteProfile, getMatch, listMatches, listProfiles, loadSettings, putMatch, putProfile, saveSetting, type StoredMatch } from '@/storage/db.js';

const dart: MatchEvent = { type: 'dart.thrown', id: 'd', ts: 5, hit: hit(20, 'treble'), source: 'manual', pos: { x: 0, y: 103 } };
const match = (id: string, updatedAt: number, events: MatchEvent[] = [dart]): StoredMatch => ({
  id,
  createdAt: 1,
  updatedAt,
  finished: true,
  events,
  config: { startScore: 501, inRule: 'straight', outRule: 'double', legsPerSet: 1, setsToWin: 1, players: [{ id: 'ann', name: 'Ann' }] },
});

async function clear() {
  for (const { id } of await listMatches()) await deleteMatch(id);
  for (const { id } of await listProfiles()) await deleteProfile(id);
  await saveSetting('contributions', []);
}

describe('the backup file', () => {
  beforeEach(clear);

  it('brings everything back on an empty device', async () => {
    await putMatch(match('a', 10));
    await putMatch(match('b', 20));
    await putProfile({ id: 'ann', name: 'Ann', createdAt: 1, lastPlayedAt: 20 });
    await saveSetting('entryMode', 'keypad');
    await saveSetting('contributions', [{ id: 'c_1', at: 'then', photos: 3 }]);
    const before = [await listMatches(), await listProfiles()];
    const text = JSON.stringify(await makeBackup());

    await clear();
    await saveSetting('entryMode', 'board');
    expect(await loadBackup(text)).toEqual({ matches: 2, players: 1, known: 0, broken: 0 });
    expect([await listMatches(), await listProfiles()]).toEqual(before);
    const settings = await loadSettings();
    expect(settings.entryMode).toBe('keypad');
    expect(settings.contributions).toEqual([{ id: 'c_1', at: 'then', photos: 3 }]);
  });

  it('deletes nothing, and the newest copy of a match wins', async () => {
    await putMatch(match('a', 10));
    await putMatch(match('b', 10));
    const text = JSON.stringify(await makeBackup());
    await putMatch(match('a', 30, []));
    await putMatch(match('b', 5, []));
    await putMatch(match('mine', 1));
    await putProfile({ id: 'ann', name: 'Annie', createdAt: 1, lastPlayedAt: null });

    expect(await loadBackup(text)).toEqual({ matches: 1, players: 0, known: 1, broken: 0 });
    expect((await getMatch('a'))!.updatedAt).toBe(30);
    expect((await getMatch('b'))!.events).toHaveLength(1);
    expect(await getMatch('mine')).toBeDefined();
    expect((await listProfiles())[0]!.name).toBe('Annie');
  });

  it('leaves out what is broken and keeps the rest', async () => {
    const good = match('good', 10);
    const file = { app: 'treblewise', version: 1, matches: [good, { ...good, id: 'bad', events: [{}] }, 3], profiles: [{ id: 1 }], settings: { entryMode: 'x', callNames: 'yes' } };
    expect(await loadBackup(JSON.stringify(file))).toEqual({ matches: 1, players: 0, known: 0, broken: 2 });
    expect(['board', 'keypad']).toContain((await loadSettings()).entryMode);
  });

  it('refuses another file', async () => {
    for (const text of ['', 'null', '[]', '{"app":"other","version":1}', '{"app":"treblewise","version":2}']) expect(await loadBackup(text)).toBeNull();
  });
});
