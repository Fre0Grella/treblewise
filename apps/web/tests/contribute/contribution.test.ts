import { Blob as NodeBlob } from 'node:buffer';

import { applyHomography, invertHomography, scoreAt, type Matrix3 } from '@treblewise/core';
import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it, vi } from 'vitest';

import {
  contributionCrop,
  contributionParts,
  croppedFrame,
  sendParts,
  type Part,
} from '../../src/contribute/contribution.js';
import type { CapturedFrame } from '../../src/storage/frames.js';

// jsdom's Blob has no arrayBuffer(), which the export and these checks read with.
vi.stubGlobal('Blob', NodeBlob);

// Board millimetres → pixels of a 1920×1080 photograph: 2 px a millimetre, bull in the middle.
const toImage: Matrix3 = [2, 0, 960, 0, -2, 540, 0, 0, 1];
const toBoard = invertHomography(toImage)!;

function frame(id: string, ts: number, labelled = true): CapturedFrame {
  const darts = [{ x: 0, y: 103 }, { x: -60, y: -20 }].map((board) => ({
    img: applyHomography(toImage, board),
    board,
    hit: scoreAt(board),
  }));
  return {
    id,
    ts,
    source: 'lab',
    width: 1920,
    height: 1080,
    jpeg: new Blob(['photo']),
    calibration: {
      imagePoints: [{ x: 960, y: 200 }, { x: 1300, y: 540 }, { x: 960, y: 880 }, { x: 620, y: 540 }],
      toImage,
      toBoard,
      error: 1,
      width: 1920,
      height: 1080,
    },
    darts,
    labelled,
    rejected: [{ img: applyHomography(toImage, { x: 10, y: 10 }), board: { x: 10, y: 10 } }],
    note: 'my kitchen',
  };
}

const close = (a: { x: number; y: number }, b: { x: number; y: number }) => {
  expect(a.x).toBeCloseTo(b.x, 6);
  expect(a.y).toBeCloseTo(b.y, 6);
};

describe('the crop', () => {
  it('keeps the whole of what the trainer warps, scaled to at most 1024 px', () => {
    // ±230 mm square, corners at 325 mm: 650 px of radius, cut by the photo's own 1080 px.
    expect(contributionCrop(frame('a', 0))).toEqual({ x: 420, y: 0, side: 1080, out: 1024 });
  });

  it('moves the marks and the homography with it, so they still agree', () => {
    const original = frame('a', 5000);
    const crop = contributionCrop(original)!;
    const sent = croppedFrame(original, crop, new Blob(['crop']), 1000);

    expect(sent).toMatchObject({ width: 1024, height: 1024, ts: 4000 });
    expect(sent).not.toHaveProperty('note');
    for (const dart of [...sent.darts, ...sent.rejected!]) {
      close(applyHomography(sent.calibration.toBoard, dart.img), dart.board);
      close(applyHomography(sent.calibration.toImage, dart.board), dart.img);
    }
    // The bull was in the middle of the photo, and is in the middle of the crop.
    close(applyHomography(sent.calibration.toImage, { x: 0, y: 0 }), { x: 512, y: 512 });
  });
});

describe('parts', () => {
  const consent = { agreedAt: '2026-12-09T18:00:00Z' };

  it('splits under the size limit, labelled photographs only, each part with its own consent', async () => {
    const frames = [frame('c', 3), frame('a', 1), frame('skip', 2, false), frame('b', 2)];
    // 10 MB each: two fit in a part, the third starts the next.
    const encode = async () => new Blob([new Uint8Array(10_000_000)]);

    const parts: Part[] = [];
    for await (const part of contributionParts(frames, encode, consent)) parts.push(part);

    expect(parts.map((part) => part.frames.map((f) => f.id))).toEqual([['a', 'b'], ['c']]);
    for (const part of parts) {
      const files = unzipSync(new Uint8Array(await part.zip.arrayBuffer()));
      expect(JSON.parse(strFromU8(files['consent.json']!))).toEqual({
        id: part.id,
        terms: 'contrib-terms-v1',
        adult: true,
        agreedAt: consent.agreedAt,
      });
      const labels = JSON.parse(strFromU8(files['labels.json']!));
      expect(labels.frames).toHaveLength(part.frames.length);
      expect(JSON.stringify(labels)).not.toContain('kitchen');
    }
    expect(parts[0]!.id).not.toBe(parts[1]!.id);
  });
});

describe('sending', () => {
  const part = (id: string): Part => ({ id, zip: new Blob(), frames: [] });
  async function* three() {
    yield part('one');
    yield part('two');
    yield part('three');
  }

  it('lets go of a part only once it has arrived, and stops at the first that does not', async () => {
    const arrived = vi.fn(async (_part: Part) => {});
    const statuses = [201, 503, 201];
    const result = await sendParts(three(), {
      token: async () => 'token',
      post: async () => statuses.shift()!,
      arrived,
    });
    expect(result).toEqual({ sent: ['one'], stoppedBy: 503 });
    expect(arrived.mock.calls.map(([p]) => p.id)).toEqual(['one']);
  });

  it('counts a missing Turnstile token as no answer', async () => {
    const result = await sendParts(three(), {
      token: async () => Promise.reject(new Error('blocked')),
      post: async () => 201,
      arrived: async () => {},
    });
    expect(result).toEqual({ sent: [], stoppedBy: 0 });
  });
});
