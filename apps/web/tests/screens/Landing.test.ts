import { fireEvent, screen, within } from '@testing-library/vue';
import { describe, expect, it, vi } from 'vitest';

import { useLobbyStore, useMatchesStore } from '@/store/stores.js';
import { renderAt } from '../support/renderAt.js';

describe('the landing page', () => {
  it('is titled with the wordmark, which still reads as the name', async () => {
    await renderAt('/');
    const title = screen.getByRole('heading', { level: 1, name: 'treblewise' });
    expect(title.querySelector('svg.wordmark')).not.toBeNull();
  });

  it('gives every point a title and a line under it', async () => {
    const { container } = await renderAt('/');
    const points = container.querySelectorAll('.landing-points li');
    expect(points.length).toBe(4);
    for (const point of points) {
      expect(point.querySelector('b')!.textContent).not.toBe('');
      expect(point.querySelector('span')!.textContent).not.toBe('');
    }
  });

  it('ends with what comes next, in order, starting from what works now', async () => {
    await renderAt('/');
    const roadmap = screen.getByRole('heading', { name: /what comes next/i }).closest('section')!;
    const steps = within(roadmap).getAllByRole('listitem');
    expect(roadmap.querySelector('ol')).not.toBeNull();
    expect(steps).toHaveLength(6);
    // The new interface has shipped: it is part of what works now.
    expect(steps[0].textContent).toMatch(/new interface/i);
    // Automatic board calibration (#24) has shipped too: it keeps its place, marked done.
    expect(steps[1].textContent).toMatch(/board calibration/i);
    // And the other games (#22).
    expect(steps[2].textContent).toMatch(/more games/i);
    // And playing online (#64).
    expect(steps[3].textContent).toMatch(/playing online/i);
    // And accounts (#63).
    expect(steps[4].textContent).toMatch(/every device/i);
    expect(steps.map((step) => step.className.includes('is-now'))).toEqual([true, true, true, true, true, false]);
    // The first step not done is the next one.
    expect(steps[5].textContent).toMatch(/autoscorer accuracy/i);
    expect(steps[5].className).toContain('is-next');
  });

  it('puts the board behind the page as decoration, not as something to use', async () => {
    const { container } = await renderAt('/');
    const backdrop = container.querySelector('.landing-backdrop')!;
    expect(backdrop.getAttribute('aria-hidden')).toBe('true');

    const board = backdrop.querySelector('svg')!;
    expect(board.getAttribute('aria-hidden')).toBe('true');
    // Not the board you score on: no button role, no label to announce.
    expect(board.getAttribute('role')).toBeNull();
    expect(screen.queryByRole('button', { name: /dartboard/i })).toBeNull();
    expect(screen.queryByRole('img', { name: /dartboard/i })).toBeNull();
    // It turns, so it carries no numbers: they would go round upside down.
    expect(board.querySelectorAll('text')).toHaveLength(0);
  });

  it('gives the action that starts play the board button, and goes to the start', async () => {
    const { router } = await renderAt('/');
    const play = screen.getByRole('button', { name: /play darts/i });
    expect(play.className).toContain('btn-primary');
    expect(screen.getByRole('button', { name: /statistics/i }).className).not.toContain('btn-primary');
    await fireEvent.click(play);
    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/start'));
  });

  it('offers no way back into a match: the device setup comes first', async () => {
    await renderAt('/', () => {
      useMatchesStore().match = {
        id: 'm',
        config: {
          startScore: 501,
          inRule: 'straight',
          outRule: 'double',
          legsPerSet: 1,
          setsToWin: 1,
          players: [{ id: 'ann', name: 'Ann' }],
        },
        events: [{ type: 'dart.thrown', id: 'd', ts: 1, hit: { sector: 20, ring: 'treble', value: 60 }, source: 'manual' }],
        createdAt: 1,
        updatedAt: 1,
        finished: false,
      };
    });
    expect(screen.queryByRole('button', { name: /carry on|resume/i })).toBeNull();
    expect(screen.getByRole('button', { name: /play darts/i }).className).toContain('btn-primary');
  });

  it('moves the board button to the lobby when there is a session', async () => {
    await renderAt('/', () => useLobbyStore().enter('solo'));
    expect(screen.getByRole('button', { name: /back to the lobby/i }).className).toContain('btn-primary');
    expect(screen.getByRole('button', { name: /play darts/i }).className).not.toContain('btn-primary');
  });

  it('ends with the footer: the source one click away, and the donation link', async () => {
    await renderAt('/');
    const footer = screen.getByRole('contentinfo');
    const source = within(footer).getByRole('link', { name: /source code/i });
    expect(source.getAttribute('href')).toBe('https://github.com/Fre0Grella/treblewise');
    expect(within(footer).getByRole('link', { name: /donate/i }).getAttribute('href')).toBe('https://ko-fi.com/freogrella');
    expect(footer.textContent).toContain(`© ${new Date().getFullYear()} treblewise`);
    // The voice's credit stays on the page (docs/licensing-and-data.md).
    expect(screen.getByText(/chatterbox by resemble ai/i)).toBeDefined();
  });
});

describe('the start', () => {
  it('goes straight into the lobby with one device, and to the pairing with two', async () => {
    const { router } = await renderAt('/start');
    expect(screen.getByLabelText(/one phone, watching the board/i)).toBeDefined();
    expect(screen.getByLabelText(/phone as the camera/i)).toBeDefined();

    await fireEvent.click(screen.getByRole('button', { name: /use one device/i }));
    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/lobby'));
    expect(useLobbyStore().session).toBe('solo');

    await router.push('/start');
    await fireEvent.click(await screen.findByRole('button', { name: /pair two devices/i }));
    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/pair'));
    expect(useLobbyStore().mode).toBe('paired');
  });

  it('has Back at the top, leading home', async () => {
    const { router } = await renderAt('/start');
    const back = screen.getByRole('button', { name: /back/i });
    expect(back.closest('header')).not.toBeNull();
    await fireEvent.click(back);
    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/'));
  });
});
