import { Blob as NodeBlob } from 'node:buffer';

import { fireEvent, screen } from '@testing-library/vue';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { CapturedFrame } from '@/storage/frames.js';
import { renderAt } from '../support/renderAt.js';

/** An in-memory stand-in for the photograph store. */
const store = vi.hoisted(() => ({ frames: [] as CapturedFrame[] }));

vi.mock('@/storage/frames.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/storage/frames.js')>()),
  listFrames: async () => [...store.frames],
  deleteFrame: async (id: string) => {
    store.frames = store.frames.filter((f) => f.id !== id);
  },
}));
// jsdom has no canvas to draw the crop with, and no Turnstile to load.
vi.mock('@/contribute/contribution.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/contribute/contribution.js')>()),
  encodeWithCanvas: async () => new Blob(['crop']),
}));
vi.mock('@/contribute/turnstile.js', () => ({
  mountTurnstile: async () => ({ token: async () => 'token', remove: () => {} }),
}));

function frame(id: string, labelled = true): CapturedFrame {
  return {
    id,
    ts: 1,
    source: 'lab',
    width: 640,
    height: 480,
    jpeg: new Blob(['x'], { type: 'image/jpeg' }),
    calibration: {
      imagePoints: [],
      toImage: [1, 0, 320, 0, -1, 240, 0, 0, 1],
      toBoard: [1, 0, -320, 0, -1, 240, 0, 0, 1],
      error: 0,
      width: 640,
      height: 480,
    },
    darts: [],
    labelled,
  };
}

let uploads: Request[];
let status: number;

beforeEach(() => {
  // jsdom's Blob has no arrayBuffer(), which the zip is built with.
  vi.stubGlobal('Blob', NodeBlob);
  URL.createObjectURL = () => 'blob:test';
  URL.revokeObjectURL = () => {};
  store.frames = [frame('a'), frame('b'), frame('not-yet', false)];
  uploads = [];
  status = 201;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (!String(url).endsWith('/contributions')) return new Response(null, { status: 404 });
    uploads.push(new Request(url, init));
    return new Response(null, { status });
  });
});

async function agreeAndSend() {
  await fireEvent.click(await screen.findByRole('checkbox', { name: /i agree/i }));
  await fireEvent.click(screen.getByRole('checkbox', { name: /18 or older/i }));
  await fireEvent.click(screen.getByRole('button', { name: /^send$/i }));
}

describe('contributing photos', () => {
  it('shows the terms and the labelled photographs, and sends nothing until both boxes are ticked', async () => {
    await renderAt('/contribute');
    expect(await screen.findByText(/2 labelled photographs are ready/i)).toBeDefined();
    expect(screen.getByText(/never published/i)).toBeDefined();
    const send = screen.getByRole('button', { name: /^send$/i }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);

    await fireEvent.click(screen.getByRole('checkbox', { name: /i agree/i }));
    expect(send.disabled).toBe(true);
    await fireEvent.click(screen.getByRole('checkbox', { name: /18 or older/i }));
    expect(send.disabled).toBe(false);
  });

  it('removes the photographs once they arrive, and keeps the ID to quote', async () => {
    await renderAt('/contribute');
    await agreeAndSend();

    expect(await screen.findByText(/your photographs arrived/i)).toBeDefined();
    expect(uploads).toHaveLength(1);
    const id = uploads[0]!.headers.get('x-contribution-id')!;
    expect(uploads[0]!.headers.get('x-turnstile-token')).toBe('token');
    expect(store.frames.map((f) => f.id)).toEqual(['not-yet']);
    expect(screen.getByText(new RegExp(`${id} · .* · 2 photographs`))).toBeDefined();
  });

  it('keeps everything when the inbox is full, and offers the zip', async () => {
    status = 503;
    await renderAt('/contribute');
    await agreeAndSend();

    expect(await screen.findByText(/inbox is full for today/i)).toBeDefined();
    expect(store.frames).toHaveLength(3);
    expect(screen.getByRole('button', { name: /save them as a zip/i })).toBeDefined();
  });
});
