import { fireEvent, screen } from '@testing-library/vue';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { deleteMatch, listMatches, putMatch, type StoredMatch } from '@/storage/db.js';
import { useMatchesStore } from '@/store/stores.js';
import { renderAt } from '../support/renderAt.js';

const match = (id: string, finished: boolean): StoredMatch => ({
  id,
  createdAt: 1000,
  updatedAt: 2000,
  finished,
  events: [{ type: 'dart.thrown', id: `${id}-d`, ts: 1, hit: { sector: 20, ring: 'treble', value: 60 }, source: 'manual' }],
  config: {
    startScore: 501,
    inRule: 'straight',
    outRule: 'double',
    legsPerSet: 1,
    setsToWin: 1,
    players: [
      { id: 'ann', name: 'Ann' },
      { id: 'bob', name: 'Bob' },
    ],
  },
});

describe('past matches', () => {
  beforeEach(async () => {
    for (const stored of await listMatches()) await deleteMatch(stored.id);
    await putMatch(match('old', true));
    await putMatch(match('open', false));
  });

  it('lists the matches kept on this device, each linked by its id', async () => {
    const { router } = await renderAt('/history');
    const links = await screen.findAllByRole('link', { name: /501 · ann v bob/i });
    expect(links).toHaveLength(2);
    await fireEvent.click(links[0]!);
    await vi.waitFor(() => expect(router.currentRoute.value.path).toMatch(/^\/history\/(old|open)$/));
  });

  it('opens one match at its own address, and resumes it from there', async () => {
    const { router } = await renderAt('/history/open');
    // The list stays beside the match it opened, which is marked as the page.
    const links = await screen.findAllByRole('link', { name: /ann v bob/i });
    expect(links.filter((link) => link.getAttribute('aria-current') === 'page')).toHaveLength(1);
    await fireEvent.click(screen.getByRole('button', { name: /resume/i }));
    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/game'));
    expect(useMatchesStore().match?.id).toBe('open');
  });

  it('reaches every match, fifty at a time, and tells the years apart', async () => {
    for (let i = 0; i < 60; i++) await putMatch({ ...match(`m${i}`, true), createdAt: Date.UTC(2019, 5, 15, 12) + i, updatedAt: 3000 + i });
    await renderAt('/history');
    const rows = () => screen.getAllByRole('link', { name: /501 · ann v bob/i });
    await vi.waitFor(() => expect(rows()).toHaveLength(50));
    expect(screen.getByText(/2019/)).toBeDefined();
    await fireEvent.click(screen.getByRole('button', { name: /older/i }));
    expect(rows()).toHaveLength(62);
    expect(screen.queryByRole('button', { name: /older/i })).toBeNull();
  });

  it('says so when the address names a match this device does not have', async () => {
    const { router } = await renderAt('/history/elsewhere');
    expect(await screen.findByText(/not on this device/i)).toBeDefined();
    await fireEvent.click(screen.getByRole('button', { name: /all matches/i }));
    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/history'));
  });
});
