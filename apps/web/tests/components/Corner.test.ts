import type { People } from '@treblewise/core';
import { fireEvent, screen } from '@testing-library/vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { deleteProfile, listProfiles, saveSetting } from '@/storage/db.js';
import { useAccountStore, useOnlineStore, usePlayersStore, usePresenceStore } from '@/store/stores.js';
import { renderAt } from '../support/renderAt.js';

const press = async (name: RegExp) => fireEvent.click(await screen.findByRole('button', { name }));
const PEOPLE: People = {
  contacts: [
    { id: 'nico', name: 'Nico', colour: 3, rule: 'asked', pending: false, playerId: null },
    { id: 'luca', name: 'Luca', colour: 2, rule: 'ask', pending: false, playerId: 'p-luca' },
  ],
  waiting: [{ id: 'luca', name: 'Luca', colour: 2, matches: 3 }],
};
const profile = (id: string, name: string) => ({ id, name, createdAt: 1, lastPlayedAt: null });
/** What the server was told. */
let told: { path: string; method: string; body: Record<string, unknown> }[];

beforeEach(async () => {
  // jsdom has no modal dialogs.
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  for (const { id } of await listProfiles()) await deleteProfile(id);
  told = [];
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    if (init?.method && init.method !== 'GET') told.push({ path, method: init.method, body: JSON.parse((init.body as string) ?? '{}') });
    if (path === '/api/account') return Response.json({ id: 'me', email: 'e', name: 'Marco', playerId: 'p-me', colour: 0 });
    if (path === '/api/people') return Response.json(PEOPLE);
    if (path.startsWith('/api/sync')) return Response.json({ seq: 1, more: false, players: [], matches: [] });
    return Response.json({ seq: 2 });
  });
});
afterEach(() => vi.unstubAllGlobals());

async function signedIn(path = '/settings') {
  const account = { id: 'me', email: 'e', name: 'Marco', playerId: 'p-me', since: 1, matches: {}, players: {}, gone: { matches: [], players: [] }, people: PEOPLE };
  await saveSetting('account', account);
  return renderAt(path, () => {
    useAccountStore().account = account;
    usePlayersStore().profiles = [profile('p-me', 'Marco'), profile('p-luca', 'Luca'), profile('p-sofia', 'Sofia')];
  });
}

describe('the top right', () => {
  it('counts what waits, and shows each person once', async () => {
    await signedIn();
    await press(/friends: 2 waiting/i);
    const rows = (region: string) => [...screen.getByRole('region', { name: region }).querySelectorAll('b')].map((name) => name.textContent);
    expect(rows('Waiting for you')).toEqual(['Nico', 'Luca']);
    expect(rows('Friends')).toEqual(['Luca']);
    expect(rows('Guests')).toEqual(['Sofia']);
  });

  it('adds a friend’s matches, always when ticked', async () => {
    await signedIn();
    await press(/friends/i);
    await fireEvent.click(screen.getByRole('checkbox', { name: /always add matches from luca/i }));
    await press(/add to mine/i);
    await vi.waitFor(() => expect(told).toContainEqual({ path: '/api/people/luca', method: 'PUT', body: { rule: 'always' } }));
  });

  it('asks whether a new friend is one of the guests', async () => {
    await signedIn();
    await press(/friends/i);
    await press(/^accept$/i);
    expect(screen.getByRole('heading', { name: /is nico one of your guests/i })).toBeDefined();
    await press(/sofia/i);
    await vi.waitFor(() => expect(told).toContainEqual({ path: '/api/people/nico', method: 'PUT', body: { rule: 'ask', playerId: 'p-sofia' } }));
  });

  it('opens a friend’s link with its code typed in, and does nothing by itself', async () => {
    await signedIn('/account#K7M4QX');
    expect((await screen.findByDisplayValue('K7M-4QX')).tagName).toBe('INPUT');
    expect(told).toEqual([]);
  });

  it('offers a game only to a friend who can play now', async () => {
    const { router } = await signedIn();
    const presence = usePresenceStore();
    presence.$patch({ here: { luca: 'match' } });
    await press(/friends/i);
    expect(screen.queryByRole('button', { name: 'Play with Luca' })).toBeNull();
    presence.$patch({ here: { luca: 'online' } });
    await press(/play with luca/i);
    await vi.waitFor(() => expect(router.currentRoute.value.fullPath).toBe('/setup?with=luca'));
    await screen.findByRole('button', { name: 'Ask Luca' });
  });

  it('shows who wants to play, and joins their room on accept', async () => {
    const { router } = await signedIn();
    const join = vi.spyOn(useOnlineStore(), 'join').mockImplementation(() => undefined as never);
    usePresenceStore().$patch({ invites: [{ from: 'stranger', code: 'BBBBBB', game: 'x' }, { from: 'luca', code: 'AAAAAA', game: '501' }] });
    const card = await screen.findByRole('alertdialog', { name: 'Luca wants to play' });
    await fireEvent.click(card.querySelector('.btn-primary')!);
    expect(join).toHaveBeenCalledWith('AAAAAA', { id: 'p-me', name: 'Marco' });
    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/online'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('opens a small account menu, which leads to the page with all of it', async () => {
    await signedIn();
    await press(/account of marco/i);
    expect(screen.getByRole('dialog', { name: 'Account' }).textContent).toContain('all matches synced');
    await press(/account details/i);
    await screen.findByRole('button', { name: /sync now/i });
    expect(screen.queryByRole('dialog')).toBeNull();
    for (const name of [/sync now/i, /sign out/i, /delete the account/i, /colour 2/i]) expect(screen.getByRole('button', { name })).toBeDefined();
    await fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Marco G.' } });
    await vi.waitFor(() => expect(usePlayersStore().profiles[0]!.name).toBe('Marco G.'));
    expect(told).toContainEqual({ path: '/api/account', method: 'PUT', body: { name: 'Marco G.', playerId: 'p-me' } });
  });

  it('keeps the guests without an account, and stays out of a match and of the first page', async () => {
    const { router } = await renderAt('/settings', () => (usePlayersStore().profiles = [profile('sofia', 'Sofia')]));
    await press(/^friends$/i);
    await press(/sofia/i);
    await press(/colour 3/i);
    expect(usePlayersStore().profiles[0]!.colour).toBe(2);
    await press(/^remove$/i);
    expect(usePlayersStore().profiles).toHaveLength(1); // asked first
    await fireEvent.click(screen.getByRole('alertdialog').querySelector('.btn-danger-solid')!);
    await vi.waitFor(() => expect(usePlayersStore().profiles).toEqual([]));
    await router.push('/');
    await vi.waitFor(() => expect(screen.queryByRole('button', { name: /sign in/i })).toBeNull());
  });
});
