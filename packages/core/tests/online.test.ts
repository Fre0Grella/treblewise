import { describe, expect, it } from 'vitest';

import { newRoomCode, readRoomCode, showRoomCode } from '../src/index.js';

describe('a room code', () => {
  it('is read from what people type or paste', () => {
    for (const text of ['K7M4QX', 'k7m-4qx', ' K7M 4QX ', 'https://treblewise.pages.dev/online#K7M-4QX', '#k7m4qx']) expect(readRoomCode(text)).toBe('K7M4QX');
    for (const text of ['', 'K7M4Q', 'K7M4QXX', 'K0M4QX', 'https://treblewise.pages.dev/online']) expect(readRoomCode(text)).toBeNull();
  });

  it('is always one that can be read back', () => {
    for (let n = 0; n < 256; n += 1) {
      const code = newRoomCode(new Uint8Array(6).fill(n));
      expect(readRoomCode(showRoomCode(code))).toBe(code);
    }
  });
});
