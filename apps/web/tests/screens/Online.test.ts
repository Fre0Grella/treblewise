import { hit, type GameConfig } from '@treblewise/core';
import { fireEvent, screen } from '@testing-library/vue';
import { describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';

import { OFF } from '@/online/session.js';
import type { OnlineMatch } from '@/online/copy.js';
import { useMatchesStore, useOnlineStore, useSettingsStore, useVideoStore } from '@/store/stores.js';
import { renderAt } from '../support/renderAt.js';

const config: GameConfig = {
  startScore: 501, inRule: 'straight', outRule: 'double', legsPerSet: 1, setsToWin: 1,
  players: [{ id: 'ann', name: 'Ann' }, { id: 'online:bob', name: 'Bob', temporary: true }],
};
const dart = (id: string) => ({ type: 'dart.thrown', id, ts: 1, hit: hit(20, 'treble'), source: 'manual' }) as const;

/** Ann's side of a match with Bob, after these darts. */
function playing(ids: string[]) {
  const online = useOnlineStore();
  const match: OnlineMatch = { id: 'm', createdAt: 1, updatedAt: 1, config, events: ids.map(dart), finished: false, online: { me: 'ann', friend: 'online:bob', seat: 'host', n: 1 + ids.length } };
  useSettingsStore().settings = { ...useSettingsStore().settings, entryMode: 'keypad' };
  online.$patch({ ...OFF, room: { code: 'K7M4QX', token: 't', seat: 'host', me: { id: 'ann', name: 'Ann' }, matchId: 'm' }, connected: true, ready: true, friend: { name: 'Bob', here: true }, match } as never);
  useMatchesStore().show(match);
}
const disabled = (name: string | RegExp) => (screen.getByRole('button', { name }) as HTMLButtonElement).disabled;

const BULL_OFF = { id: 'b', rounds: [[]] };
const thrown = (id: 'host' | 'guest', y: number) => ({ id, hit: hit(20, 'single'), pos: { x: 0, y } });
async function bullRounds(...rounds: ReturnType<typeof thrown>[][]) {
  useOnlineStore().bull = { id: 'b', rounds };
  await nextTick();
}

describe('playing online', () => {
  it('takes the code from an invite, and says when it is none', async () => {
    const { container } = await renderAt('/online#K7M-4QX');
    const code = container.querySelector<HTMLInputElement>('form input')!;
    expect(code.value).toBe('K7M-4QX');
    await fireEvent.update(screen.getByLabelText('Your name'), 'Ann');
    await fireEvent.update(code, 'hello');
    await fireEvent.click(screen.getByRole('button', { name: 'Join' }));
    expect(screen.getByRole('alert').textContent).toMatch(/not a code/);
  });

  it('says that an invite is for another match than the one still open', async () => {
    await renderAt('/online#DB4-A7V', () => playing([]));
    expect(screen.getByText(/invite is for another match/i)).toBeDefined();
  });

  it('lets me throw and undo in my turn, and only wait in the friend’s', async () => {
    await renderAt('/game', () => playing(['a']));
    expect(screen.getByText('Playing with Bob')).toBeDefined();
    expect(disabled('Undo')).toBe(false);
    expect(disabled('19')).toBe(false);
    useMatchesStore().show({ ...useOnlineStore().match!, events: ['a', 'b', 'c', 'd'].map(dart) });
    useOnlineStore().match = useMatchesStore().match as OnlineMatch;
    await nextTick();
    expect(disabled('Undo')).toBe(true);
    expect(disabled('19')).toBe(true);
  });

  it('waits when the friend is away', async () => {
    await renderAt('/game', () => playing(['a']));
    useOnlineStore().$patch({ ready: false, friend: { name: 'Bob', here: false } } as never);
    await nextTick();
    expect(screen.getByText('Bob is away. The match waits.')).toBeDefined();
    expect(disabled('Undo')).toBe(true);
    expect(disabled('19')).toBe(true);
  });

  it('asks about the friend’s dart instead of correcting it', async () => {
    const { container } = await renderAt('/game', () => playing(['a', 'b', 'c', 'd']));
    const ask = vi.spyOn(useOnlineStore(), 'askCorrection');
    await fireEvent.click(container.querySelector('.dart-slots button')!);
    expect(ask).toHaveBeenCalledWith('d');
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  });

  it('offers the friend, and only them, in the setup', async () => {
    await renderAt('/setup', () => {
      playing([]);
      useOnlineStore().match = null;
    });
    expect(screen.getByText('Bob')).toBeDefined();
    expect(screen.queryByRole('button', { name: /new player|guest/i })).toBeNull();
  });

  it('does not leave from a tab whose match is open in another', async () => {
    await renderAt('/online', () => playing(['a']));
    expect(screen.queryByRole('button', { name: /leave/i })).not.toBeNull();
    useOnlineStore().$patch({ refused: 'elsewhere', friend: null } as never);
    await nextTick();
    expect(screen.queryByRole('button', { name: /leave|cancel/i })).toBeNull();
    expect(screen.getByRole('button', { name: /here/i })).toBeDefined();
  });

  it('hides the camera on a screen without its button', async () => {
    const { router } = await renderAt('/online', () => playing([]));
    const hide = vi.spyOn(useVideoStore(), 'hide');
    await router.push('/game');
    expect(hide).not.toHaveBeenCalled();
    await router.push('/lobby');
    expect(hide).toHaveBeenCalled();
  });

  it('has the host throw for the bull, and start the match with the closest first', async () => {
    const { container } = await renderAt('/setup', () => {
      playing([]);
      useOnlineStore().match = null;
    });
    const online = useOnlineStore();
    const start = vi.spyOn(online, 'start').mockImplementation(() => undefined);
    await fireEvent.click(screen.getByRole('button', { name: 'Start match' }));
    await fireEvent.click(screen.getByRole('button', { name: /throw for it/i }));
    expect(online.bull).not.toBeNull();
    expect(screen.getByText(/^ann, throw at the bull/i)).toBeDefined();

    // Bob's dart is not shown before Ann's.
    await bullRounds([thrown('guest', 20)]);
    expect(screen.getByText('Has thrown')).toBeDefined();
    expect(container.textContent).not.toContain(' mm');
    expect(disabled('Start match')).toBe(true);

    await bullRounds([thrown('guest', 20), thrown('host', 30)]);
    expect(screen.getByText(/bob is closest/i)).toBeDefined();
    expect(container.textContent).toContain(' mm');
    await fireEvent.click(screen.getByRole('button', { name: 'Start match' }));
    await vi.waitFor(() => expect(start).toHaveBeenCalled());
    expect(start.mock.calls[0]![0].players.map(({ id }) => id)).toEqual(['online:bob', 'ann']);
  });

  it('calls the bull-off off when the host decides another way', async () => {
    await renderAt('/setup', () => {
      playing([]);
      useOnlineStore().match = null;
    });
    await fireEvent.click(screen.getByRole('button', { name: 'Start match' }));
    await fireEvent.click(screen.getByRole('button', { name: /throw for it/i }));
    await fireEvent.click(screen.getByRole('button', { name: /another way/i }));
    expect(useOnlineStore().bull).toBeNull();
  });

  it('brings the guest from the last match to the bull-off, and waits for the host', async () => {
    const { router } = await renderAt('/game', () => {
      playing(['a']);
      const online = useOnlineStore();
      online.$patch({ room: { ...online.room!, seat: 'guest' }, match: { ...online.match!, finished: true } } as never);
    });
    useOnlineStore().bull = BULL_OFF;
    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/online'));
    await vi.waitFor(() => expect(screen.getByText(/^ann, throw at the bull/i)).toBeDefined());
    await bullRounds([thrown('guest', 20)]);
    expect(screen.getByText(/waiting for bob’s dart/i)).toBeDefined();
    await bullRounds([thrown('guest', 20), thrown('host', 30)]);
    expect(screen.getByText(/ann is closest/i)).toBeDefined();
    expect(screen.getByText(/waiting for bob to start/i)).toBeDefined();
    useOnlineStore().$patch({ ready: false, bull: null } as never);
    await nextTick();
    expect(screen.queryByText(/ann is closest/i)).toBeNull();
  });
});
