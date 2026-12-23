import { afterEach, describe, expect, it, vi } from 'vitest';

import { loadClips, spokenLength } from '@/caller/clips.js';

/** A clip: `voice` seconds at full level, then `room` seconds of tail 40 dB down. */
function clip(voice: number, room: number, sampleRate = 8000) {
  const data = new Float32Array(Math.round((voice + room) * sampleRate));
  data.forEach((_, i) => (data[i] = Math.sin(i / 3) * (i < voice * sampleRate ? 0.8 : 0.008)));
  return { sampleRate, length: data.length, getChannelData: () => data };
}

describe('where a clip\'s words end', () => {
  it('leaves the room dying away after the words out', () => {
    expect(spokenLength(clip(0.6, 0.5))).toBeCloseTo(0.6, 1);
  });

  it('is the whole clip when it has no tail', () => {
    expect(spokenLength(clip(0.4, 0))).toBeCloseTo(0.4, 2);
  });
});

describe('the volume', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is asked again at every clip', async () => {
    vi.stubGlobal('fetch', async (path: string) => (path.endsWith('.json') ? Response.json({ file: 'a.mp3', clips: { bull: [0, 1] } }) : new Response(new Uint8Array(1))));
    const gain = { value: 0 };
    const audio = {
      state: 'running',
      createGain: () => ({ gain, connect: () => undefined }),
      createBufferSource: () => ({ connect: () => undefined, start: () => undefined }),
      decodeAudioData: async () => clip(0.01, 0),
    } as unknown as AudioContext;
    let volume = 1;
    const clips = (await loadClips(audio, '/', () => volume))!;
    await clips.play('Bull');
    const full = gain.value;
    volume = 0.5;
    await clips.play('Bull');
    expect(gain.value).toBe(full / 2);
  });
});
