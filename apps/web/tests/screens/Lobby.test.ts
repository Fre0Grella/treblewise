import { hit } from '@treblewise/core';
import { fireEvent, screen } from '@testing-library/vue';
import { describe, expect, it, vi } from 'vitest';
import { createWebHistory } from 'vue-router';
import { nextTick } from 'vue';

import type { ControlMessage, PairState, PairingConnection } from '@/pairing/session.js';
import { useLobbyStore, useMatchesStore } from '@/store/stores.js';
import { renderAt } from '../support/renderAt.js';

/** Enough of a connection for the store: its state, its callbacks, and close(). */
function fakePhone() {
  return {
    state: 'connected' as PairState,
    onState: null as ((state: PairState) => void) | null,
    onMessage: null as ((message: ControlMessage) => void) | null,
    close: vi.fn(),
  };
}

function pairWith(phone: ReturnType<typeof fakePhone>) {
  const lobby = useLobbyStore();
  lobby.setPairing(phone as unknown as PairingConnection, {} as MediaStream);
  lobby.enter('paired');
}

describe('the lobby', () => {
  it('keeps the pairing when you go to camera setup and come back', async () => {
    const phone = fakePhone();
    const { router } = await renderAt('/lobby', () => pairWith(phone));

    // Camera setup and Back: the path that used to drop you on the landing page.
    await router.push('/stats');
    await fireEvent.click(await screen.findByRole('button', { name: /back/i }));
    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/lobby'));
    expect(useLobbyStore().pairing).toBe(phone);
    expect(phone.close).not.toHaveBeenCalled();
  });

  it("shows the phone's battery and resolution", async () => {
    const phone = fakePhone();
    await renderAt('/lobby', () => pairWith(phone));
    phone.onMessage?.({ type: 'status', battery: 64, charging: true, width: 1920, height: 1080 });
    await nextTick();
    expect(screen.getByText(/battery 64%, charging · 1920×1080/i)).toBeDefined();
  });

  it('asks before leaving with the phone paired, and only then ends the pairing', async () => {
    const phone = fakePhone();
    const { router } = await renderAt('/lobby', () => pairWith(phone));

    await fireEvent.click(screen.getByRole('button', { name: /change devices/i }));
    expect(screen.getByRole('alertdialog')).toBeDefined();
    expect(phone.close).not.toHaveBeenCalled();

    await fireEvent.click(screen.getByRole('button', { name: /keep the pairing/i }));
    expect(phone.close).not.toHaveBeenCalled();

    await fireEvent.click(screen.getByRole('button', { name: /change devices/i }));
    await fireEvent.click(screen.getByRole('button', { name: /end the pairing/i }));
    expect(phone.close).toHaveBeenCalledOnce();
    expect(useLobbyStore().session).toBeNull();
    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/start'));
  });

  it('leaves a solo lobby without asking', async () => {
    const { router } = await renderAt('/lobby', () => useLobbyStore().enter('solo'));
    await fireEvent.click(screen.getByRole('button', { name: /change devices/i }));
    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/start'));
  });

  it('says when the phone drops, and offers to pair again', async () => {
    const phone = fakePhone();
    const { router } = await renderAt('/lobby', () => pairWith(phone));

    phone.onState?.('failed');
    await nextTick();
    expect(screen.getByText(/the phone has disconnected/i)).toBeDefined();

    await fireEvent.click(screen.getByRole('button', { name: /pair the phone again/i }));
    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/pair/laptop'));
    expect(useLobbyStore().pairing).toBeNull();
    // Still in the session: once the new pairing connects, it is the lobby again.
    expect(useLobbyStore().session).toBe('paired');
  });

  it('names the selected entry, and follows the pointer and the keyboard', async () => {
    const { container } = await renderAt('/lobby', () => useLobbyStore().enter('solo'));
    const title = () => container.querySelector('.lobby-title')!.textContent;
    const art = () => container.querySelector('.lobby-art-frame')!.className;

    // The first entry leads: with no match in progress, a new game.
    expect(title()).toBe('New game');
    expect(screen.getByRole('button', { name: /new game/i }).getAttribute('aria-current')).toBe('true');
    expect(art()).toContain('lobby-art-newGame');

    await fireEvent.pointerMove(screen.getByRole('button', { name: /settings/i }));
    expect(title()).toBe('Settings');
    expect(art()).toContain('lobby-art-settings');
    expect(screen.getByRole('button', { name: /settings/i }).getAttribute('aria-describedby')).toBe('lobby-desc');

    // Arrow keys move the selection and the focus together, and wrap.
    const list = container.querySelector('.lobby-menu ul')!;
    await fireEvent.keyDown(list, { key: 'ArrowDown' });
    expect(title()).toBe('Change devices');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /change devices/i }));
    await fireEvent.keyDown(list, { key: 'ArrowDown' });
    expect(title()).toBe('New game');
    await fireEvent.keyDown(list, { key: 'End' });
    expect(title()).toBe('Change devices');
  });

  it('opens a menu in place of the first, and closes it back on the entry that opened it', async () => {
    const { container, router } = await renderAt('/lobby', () => useLobbyStore().enter('solo'));
    const title = () => container.querySelector('.lobby-title')!.textContent;

    await fireEvent.click(screen.getByRole('button', { name: /^camera$/i }));
    await vi.waitFor(() => expect(title()).toBe('Calibrate the camera'));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /calibrate the camera/i }));
    expect(screen.queryByRole('button', { name: /new game/i })).toBeNull();

    await fireEvent.keyDown(container.querySelector('.lobby-menu ul')!, { key: 'Escape' });
    await vi.waitFor(() => expect(title()).toBe('Camera'));

    await fireEvent.click(screen.getByRole('button', { name: /^camera$/i }));
    await fireEvent.click(await screen.findByRole('button', { name: /take photos/i }));
    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/photos'));
  });

  it('comes back from a page to the menu that led there', async () => {
    const { router } = await renderAt('/lobby', () => useLobbyStore().enter('solo'), { history: createWebHistory() });
    await fireEvent.click(screen.getByRole('button', { name: /^camera$/i }));
    await fireEvent.click(await screen.findByRole('button', { name: /review/i }));
    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/review'));
    await fireEvent.click(await screen.findByRole('button', { name: /^back/i }));
    await vi.waitFor(() => expect(router.currentRoute.value.fullPath).toBe('/lobby?menu=camera'));
  });

  it('says that the board is not found, until it is hidden', async () => {
    const { router } = await renderAt('/lobby', () => useLobbyStore().enter('solo'));
    await fireEvent.click(screen.getByRole('button', { name: 'Calibrate' }));
    await vi.waitFor(() => expect(router.currentRoute.value.fullPath).toBe('/camera?find=1'));

    await router.push('/lobby');
    await fireEvent.click(await screen.findByRole('button', { name: /hide until next time/i }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says why a phone alone cannot play online, and a computer can', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    const { router } = await renderAt('/lobby?menu=new', () => useLobbyStore().enter('solo'));
    expect(screen.getByRole('img', { name: /this phone only/i })).toBeDefined();
    await fireEvent.click(screen.getByRole('button', { name: /online/i }));
    expect(screen.getByRole('alertdialog', { name: /needs a computer/i })).toBeDefined();
    expect(router.currentRoute.value.path).toBe('/lobby');
    vi.unstubAllGlobals();
  });

  it('leads with resuming when a match is in progress', async () => {
    const { container } = await renderAt('/lobby', () => {
      useLobbyStore().enter('solo');
      useMatchesStore().match = { id: 'm', createdAt: 0, updatedAt: 0, finished: false, events: [{} as never], config: {} as never };
    });
    expect(container.querySelector('.lobby-title')!.textContent).toBe('Resume the match');
  });

  it('resumes a match left before its first dart, and an older one once another is over', async () => {
    const config = { startScore: 501, inRule: 'straight', outRule: 'double', legsPerSet: 1, setsToWin: 1, players: [{ id: 'a', name: 'Ann' }] } as const;
    const { router } = await renderAt('/lobby', () => {
      useLobbyStore().enter('solo');
      useMatchesStore().start({ ...config, players: [...config.players] });
    });
    const matches = useMatchesStore();
    expect(screen.getByRole('button', { name: 'Resume the match' })).toBeDefined();

    matches.throwDart(hit(20, 'single'));
    const left = matches.match!.id;
    matches.start({ ...config, players: [...config.players] });
    matches.throwDart(hit(20, 'single'));
    matches.endMatch();
    await router.push('/settings');
    await router.push('/lobby');
    await fireEvent.click(await screen.findByRole('button', { name: 'Resume the match' }));
    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/game'));
    expect(matches.match!.id).toBe(left);
    expect(matches.match!.events).toHaveLength(1);
  });

  it('asks for a mode first when there is no session behind the address', async () => {
    const { router } = await renderAt('/lobby');
    await fireEvent.click(screen.getByRole('button', { name: /choose how to play/i }));
    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/start'));
  });

  it('fills the screen, with the footer under it', async () => {
    const { container } = await renderAt('/lobby', () => useLobbyStore().enter('solo'));
    const footer = screen.getByRole('contentinfo');
    expect(footer.closest('.lobby')).toBeNull();
    expect(container.querySelector('.lobby')!.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole('link', { name: /source code/i }).getAttribute('href')).toBe('https://github.com/Fre0Grella/treblewise');
  });
});
