import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createVideo, NO_VIDEO, type Signal, type VideoState } from '@/online/video.js';

const track = (kind: string) => ({ kind, stop: vi.fn(), clone: () => track(kind) }) as unknown as MediaStreamTrack;
class FakeStream {
  constructor(private readonly tracks: MediaStreamTrack[]) {}
  getTracks = () => this.tracks;
  getVideoTracks = () => this.tracks.filter(({ kind }) => kind === 'video');
  getAudioTracks = () => this.tracks.filter(({ kind }) => kind === 'audio');
}

/** Connects when both descriptions are there and `reachable` says so. */
let reachable: (servers: RTCIceServer[]) => boolean;
let calls: FakeConnection[];
class FakeConnection {
  connectionState = 'new';
  localDescription: unknown = null;
  remote: { type: string } | null = null;
  onconnectionstatechange: (() => void) | null = null;
  onicecandidate: unknown = null;
  places: { sender: { track: unknown; replaceTrack: (t: unknown) => Promise<void>; getParameters: () => { encodings: object[] }; setParameters: () => Promise<void> }; receiver: { track: MediaStreamTrack }; direction: string }[] = [];
  constructor(private config: { iceServers: RTCIceServer[] }) {
    calls.push(this);
  }
  addTransceiver(kind: string) {
    const sender = { track: null as unknown, replaceTrack: async (t: unknown) => void (sender.track = t), getParameters: () => ({ encodings: [{}] }), setParameters: async () => undefined };
    this.places.push({ sender, receiver: { track: track(kind) }, direction: 'sendrecv' });
  }
  getTransceivers = () => this.places;
  setConfiguration = (config: { iceServers: RTCIceServer[] }) => void (this.config = config);
  createOffer = async () => ({ type: 'offer' });
  async setLocalDescription(description: { type: string } = { type: 'answer' }) {
    this.localDescription = { ...description, toJSON: () => description };
    this.settle();
  }
  async setRemoteDescription(description: { type: string }) {
    this.remote = description;
    if (!this.places.length) ['video', 'video', 'audio'].forEach((kind) => this.addTransceiver(kind));
    this.settle();
  }
  private settle() {
    if (!this.localDescription || !this.remote || !reachable(this.config.iceServers)) return;
    this.connectionState = 'connected';
    this.onconnectionstatechange?.();
  }
  getStats = async () => {
    const candidateType = this.config.iceServers.some(({ username }) => username) ? 'relay' : 'host';
    return new Map(Object.entries({ t: { id: 't', type: 'transport', selectedCandidatePairId: 'p' }, p: { id: 'p', localCandidateId: 'l' }, l: { id: 'l', candidateType } }));
  };
  close = () => (this.connectionState = 'closed');
}

/** Two computers whose signals reach each other, and a room that answers for the relay. */
function pair(relay: (now: number) => Parameters<ReturnType<typeof createVideo>['onRelay']>[0]) {
  const asked = vi.fn();
  const sides = (['host', 'guest'] as const).map(() => {
    let state: VideoState = NO_VIDEO;
    return { get: () => state, set: (change: Partial<VideoState>) => void (state = { ...state, ...change }) };
  });
  const videos: ReturnType<typeof createVideo>[] = sides.map((state, i) =>
    createVideo(state, {
      signal: (signal: Signal) => void Promise.resolve().then(() => videos[1 - i]!.hear(structuredClone(signal))),
      askRelay: () => {
        asked();
        const access = relay(Date.now());
        videos.forEach((video) => void video.onRelay(access));
      },
    }),
  );
  videos[0]!.meet('host');
  videos[1]!.meet('guest');
  return { host: videos[0]!, guest: videos[1]!, paths: () => sides.map((side) => side.get().path), states: () => sides.map((side) => side.get()), asked };
}
const settle = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const hour = (now: number) => ({ iceServers: [{ urls: 'turn:x', username: 'u', credential: 'c' }], until: now + 3_600_000 });

describe('the video of an online match', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    calls = [];
    reachable = () => true;
    vi.stubGlobal('RTCPeerConnection', FakeConnection);
    vi.stubGlobal('MediaStream', FakeStream);
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async ({ video }: { video: unknown }) => new FakeStream([track(video ? 'video' : 'audio')]) } });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('calls only when someone shows something, and takes it away when it is turned off', async () => {
    const { guest, host, paths, states, asked } = pair(hour);
    await settle();
    expect(calls).toHaveLength(0);
    await guest.toggleCamera();
    await settle();
    expect(paths()).toEqual(['direct', 'direct']);
    expect(states()[0]!.friend).toMatchObject({ camera: expect.any(FakeStream), board: null, voice: null });
    await host.toggleMic();
    await settle();
    expect(states()[1]!.friend.voice).not.toBeNull();
    const mine = states()[1]!.camera!.getTracks()[0]!;
    await guest.toggleCamera();
    await settle();
    expect(mine.stop).toHaveBeenCalled();
    expect(states()[0]!.friend.camera).toBeNull();
    expect(calls).toHaveLength(2); // one call, all along
    expect(asked).not.toHaveBeenCalled();
  });

  it('shows the webcam as my board when it looks at it, until a phone does', async () => {
    const { host, states } = pair(hour);
    await host.toggleCamera();
    await host.setWebcam('board');
    await settle();
    expect(states()[1]!.friend).toMatchObject({ camera: null, board: expect.any(FakeStream) });
    await host.setBoard(new FakeStream([track('video')]) as unknown as MediaStream);
    await settle();
    expect(states()[1]!.friend).toMatchObject({ camera: expect.any(FakeStream), board: expect.any(FakeStream) });
  });

  it('asks for the relay only when the direct path fails, and again before its hour ends', async () => {
    reachable = (servers) => servers.some(({ username }) => username);
    const { host, paths, asked } = pair(hour);
    await host.toggleCamera();
    await settle(14_000);
    expect(asked).not.toHaveBeenCalled();
    await settle(2_000);
    expect(paths()).toEqual(['relay', 'relay']);
    expect(asked).toHaveBeenCalledTimes(1);
    const open = calls.length;
    await settle(3_600_000);
    expect(asked).toHaveBeenCalledTimes(2);
    expect(calls).toHaveLength(open); // renewed inside the same call
  });

  it('tries the direct path again after a drop, before any relay', async () => {
    const { host, paths, asked } = pair(hour);
    await host.toggleCamera();
    await settle();
    calls[0]!.connectionState = 'failed';
    calls[0]!.onconnectionstatechange!();
    await settle();
    expect(paths()).toEqual(['direct', 'direct']);
    expect(asked).not.toHaveBeenCalled();
  });

  it('turns the camera and the microphone off at once, even when the connection never answers', async () => {
    const { host, states } = pair(hour);
    await host.toggleCamera();
    await host.toggleMic();
    await settle();
    const { camera, mic } = states()[0]!;
    for (const { sender } of calls[0]!.places) sender.replaceTrack = () => new Promise(() => undefined);
    host.hide();
    for (const stream of [camera!, mic!]) expect(stream.getTracks()[0]!.stop).toHaveBeenCalled();
    expect(states()[0]).toMatchObject({ camera: null, mic: null });
  });

  it('turns off a camera that was allowed only after the end', async () => {
    const { host, states } = pair(hour);
    const late = track('video');
    navigator.mediaDevices.getUserMedia = async () => (await new Promise((done) => setTimeout(done, 1000)), new FakeStream([late]) as unknown as MediaStream);
    void host.toggleCamera();
    host.end();
    await settle(1000);
    expect(late.stop).toHaveBeenCalled();
    expect(states()[0]!.camera).toBeNull();
  });

  it('says when the relay is spent, and tries again later', async () => {
    let left = false;
    reachable = (servers) => servers.some(({ username }) => username);
    const { host, paths } = pair((now) => (left ? hour(now) : null));
    await host.toggleCamera();
    await settle(16_000);
    expect(paths()).toEqual(['spent', 'spent']);
    left = true;
    await settle(60_000);
    expect(paths()).toEqual(['relay', 'relay']);
  });

  it('calls anew when the friend comes back from a reload, and turns everything off at the end', async () => {
    const { host, guest, states, paths } = pair(hour);
    await host.toggleCamera();
    await settle();
    guest.end();
    host.meet('host'); // the room tells both
    guest.meet('guest');
    await settle();
    expect(paths()).toEqual(['direct', 'direct']);
    expect(states()[1]!.friend.camera).not.toBeNull();
    const mine = states()[0]!.camera!.getTracks()[0]!;
    host.end();
    expect(mine.stop).toHaveBeenCalled();
    expect(states()[0]).toEqual(NO_VIDEO);
  });
});
