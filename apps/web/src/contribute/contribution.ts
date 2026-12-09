/**
 * Turning labelled photographs into contributions and sending them
 * (docs/design/photo-contributions.md).
 *
 * Each photograph is cut down to the board's square, so the room around the
 * board is never sent, with its marks and homography moved to match. A send is
 * split into parts under the Worker's size limit, each its own contribution,
 * and a part's photographs are deleted from the device only once the Worker has
 * said it has that part: a failure part-way loses nothing and sends nothing twice.
 */

import {
  BOARD,
  boardRegion,
  CONTRIBUTION_TERMS,
  MAX_CONTRIBUTION_BYTES,
  multiply3,
  newContributionId,
  type ContributionConsent,
  type Matrix3,
  type Point,
} from '@treblewise/core';

import { exportFrames, type CapturedFrame } from '../storage/frames.js';
import { squareAround } from '../vision/crop.js';

/**
 * The trainer warps ±230 mm of board into its square (ml board.py,
 * RECT_HALF_MM), so the crop keeps a circle through that square's corners.
 */
const KEEP_MARGIN_MM = 230 * Math.SQRT2 - BOARD.doubleEdgeRadius;
/** The trainer's square is 512 px; twice that loses nothing it uses. */
const MAX_SIDE = 1024;
/** Room in each part for labels.json and the zip's own headers. */
const PART_BYTES = MAX_CONTRIBUTION_BYTES - 1_000_000;

/** The square of the photograph that is sent, and its side once scaled. */
export interface Crop {
  x: number;
  y: number;
  side: number;
  out: number;
}

/** Null when the photograph's calibration can't place the board in it. */
export function contributionCrop(frame: CapturedFrame): Crop | null {
  const size = { width: frame.width, height: frame.height };
  const region = boardRegion(frame.calibration.toImage, size, KEEP_MARGIN_MM);
  if (!region) return null;
  const square = squareAround(region, size);
  return { x: square.x, y: square.y, side: square.width, out: Math.min(MAX_SIDE, Math.round(square.width)) };
}

/**
 * The frame as it is sent: in the crop's pixels, without its note, and with a
 * time counted from `t0` (the trainer only uses the gaps between photographs).
 */
export function croppedFrame(frame: CapturedFrame, crop: Crop, jpeg: Blob, t0: number): CapturedFrame {
  const s = crop.out / crop.side;
  const move = (p: Point): Point => ({ x: (p.x - crop.x) * s, y: (p.y - crop.y) * s });
  const toCrop: Matrix3 = [s, 0, -crop.x * s, 0, s, -crop.y * s, 0, 0, 1];
  const fromCrop: Matrix3 = [1 / s, 0, crop.x, 0, 1 / s, crop.y, 0, 0, 1];
  const { note: _note, ...rest } = frame;
  return {
    ...rest,
    ts: frame.ts - t0,
    width: crop.out,
    height: crop.out,
    jpeg,
    calibration: {
      ...frame.calibration,
      imagePoints: frame.calibration.imagePoints.map(move),
      toImage: multiply3(toCrop, frame.calibration.toImage),
      toBoard: multiply3(frame.calibration.toBoard, fromCrop),
      error: frame.calibration.error * s,
      width: crop.out,
      height: crop.out,
    },
    darts: frame.darts.map((dart) => ({ ...dart, img: move(dart.img) })),
    ...(frame.rejected ? { rejected: frame.rejected.map((miss) => ({ ...miss, img: move(miss.img) })) } : {}),
  };
}

/** Draws the crop, scaled, into a JPEG. The browser's canvas in the app; a stand-in in tests. */
export type EncodeCrop = (frame: CapturedFrame, crop: Crop) => Promise<Blob>;

export interface Part {
  id: string;
  zip: Blob;
  /** The photographs on the device it was made from, deleted once it has arrived. */
  frames: CapturedFrame[];
}

/**
 * The labelled photographs as contributions, one part at a time, so only one
 * part's crops are ever held in memory.
 */
export async function* contributionParts(
  frames: readonly CapturedFrame[],
  encode: EncodeCrop,
  consent: Omit<ContributionConsent, 'id' | 'terms' | 'adult'>,
): AsyncGenerator<Part> {
  const labelled = frames.filter((frame) => frame.labelled).sort((a, b) => a.ts - b.ts);
  const t0 = labelled[0]?.ts ?? 0;
  let batch: { frame: CapturedFrame; sent: CapturedFrame }[] = [];
  let bytes = 0;

  const part = async (): Promise<Part> => {
    const id = newContributionId();
    const terms: ContributionConsent = { id, terms: CONTRIBUTION_TERMS, adult: true, ...consent };
    const json = new TextEncoder().encode(JSON.stringify(terms, null, 2));
    const zip = await exportFrames(
      batch.map((entry) => entry.sent),
      [{ name: 'consent.json', data: json }],
    );
    return { id, zip, frames: batch.map((entry) => entry.frame) };
  };

  for (const frame of labelled) {
    const crop = contributionCrop(frame);
    if (!crop) continue;
    const jpeg = await encode(frame, crop);
    if (batch.length > 0 && bytes + jpeg.size > PART_BYTES) {
      yield await part();
      batch = [];
      bytes = 0;
    }
    batch.push({ frame, sent: croppedFrame(frame, crop, jpeg, t0) });
    bytes += jpeg.size;
  }
  if (batch.length > 0) yield await part();
}

/** How a send ended: the IDs that arrived, and the status that stopped it (0: no answer). */
export interface SendResult {
  sent: string[];
  stoppedBy?: number;
}

export interface SendSteps {
  /** A fresh Turnstile token: each is good for one upload. */
  token(): Promise<string>;
  post(part: Part, token: string): Promise<number>;
  /** Called once the Worker has the part: remember its ID, delete its photographs. */
  arrived(part: Part): Promise<void>;
}

/** Sends part after part, and stops at the first that doesn't arrive. */
export async function sendParts(parts: AsyncIterable<Part>, steps: SendSteps): Promise<SendResult> {
  const sent: string[] = [];
  for await (const part of parts) {
    let status: number;
    try {
      status = await steps.post(part, await steps.token());
    } catch {
      status = 0;
    }
    if (status !== 201) return { sent, stoppedBy: status };
    await steps.arrived(part);
    sent.push(part.id);
  }
  return { sent };
}

/** One part to the Worker; the HTTP status, or 0 when nothing answered. */
export async function postPart(url: string, part: Part, token: string): Promise<number> {
  try {
    const response = await fetch(`${url}/contributions`, {
      method: 'POST',
      headers: { 'content-type': 'application/zip', 'x-contribution-id': part.id, 'x-turnstile-token': token },
      body: part.zip,
    });
    return response.status;
  } catch {
    return 0;
  }
}

/** The browser's canvas, drawing the crop at its sent size. */
export const encodeWithCanvas: EncodeCrop = async (frame, crop) => {
  const bitmap = await createImageBitmap(frame.jpeg);
  const canvas = document.createElement('canvas');
  canvas.width = crop.out;
  canvas.height = crop.out;
  canvas.getContext('2d')!.drawImage(bitmap, crop.x, crop.y, crop.side, crop.side, 0, 0, crop.out, crop.out);
  bitmap.close();
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('could not encode'))), 'image/jpeg', 0.9),
  );
};
