/**
 * Seeing each other: the webcam, the board and the voice, straight from one
 * computer to the other (docs/design/remote-matches.md). The match never waits
 * for it.
 *
 * The host always calls and the guest answers, so the two never call at once.
 * The three streams have their places from the start, empty or not: turning
 * the camera on puts a track in its place, with nothing to agree on again.
 *
 * The direct path is tried first. Only when it fails is the relay asked for.
 */

import type { FromRoom } from '@treblewise/core';

import type { Slice } from '../store/slice.js';

export type RelayAnswer = Extract<FromRoom, { type: 'relay' }>['access'];

export type VideoPath =
  /** Nobody shows anything. */
  | 'off'
  | 'connecting'
  | 'direct'
  | 'relay'
  /** No path for now; it is tried again. */
  | 'lost'
  /** Only the relay would do, and its budget is spent. */
  | 'spent';

export interface VideoState {
  /** My webcam, once I have turned it on. */
  camera: MediaStream | null;
  mic: MediaStream | null;
  /** The webcam looks at my board, not at me: only while no phone does. */
  webcam: 'face' | 'board';
  /** Why the camera or the microphone did not start. */
  refused: 'camera' | 'mic' | null;
  /** What the friend shows, and the tracks it arrives on. */
  friend: { camera: MediaStream | null; board: MediaStream | null; voice: MediaStream | null };
  path: VideoPath;
}

export const NO_VIDEO: VideoState = {
  camera: null,
  mic: null,
  webcam: 'face',
  refused: null,
  friend: { camera: null, board: null, voice: null },
  path: 'off',
};

interface Shows {
  camera: boolean;
  board: boolean;
  mic: boolean;
}

export type Signal =
  /** What I show now, and the call I am in. */
  | { type: 'shows'; call: string | null; shows: Shows }
  | { type: 'description'; call: string; description: RTCSessionDescriptionInit }
  | { type: 'candidate'; call: string; candidate: RTCIceCandidateInit };

export interface VideoDeps {
  signal(signal: Signal): void;
  askRelay(): void;
}

const STUN: RTCIceServer = { urls: 'stun:stun.cloudflare.com:3478' };
const GIVE_UP_MS = 15_000;
const RETRY_MS = 30_000;
/** The relay is renewed this long before its hour ends. */
const RENEW_MS = 5 * 60_000;
const PLAYER = { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 24, max: 24 } };

/** Camera, board, voice: the order of the three places in a call. */
const LIMITS = [
  // Short of data, a smaller picture rather than a choppy one.
  { maxBitrate: 1_500_000, maxFramerate: 24, degradationPreference: 'maintain-framerate' },
  { maxBitrate: 300_000, maxFramerate: 5, degradationPreference: 'maintain-resolution' },
  { maxBitrate: 40_000 },
] as const;

export function createVideo(state: Slice<VideoState>, deps: VideoDeps) {
  let seat: 'host' | 'guest' | null = null;
  let pc: RTCPeerConnection | null = null;
  let call: string | null = null;
  let theirs: Shows = { camera: false, board: false, mic: false };
  let board: MediaStreamTrack | null = null;
  let relay: { servers: RTCIceServer[]; until: number } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let renewal: ReturnType<typeof setTimeout> | undefined;
  /** Signals are handled one at a time: an answer must not overtake the offer before it. */
  let queue = Promise.resolve();

  const outgoing = (): (MediaStreamTrack | null)[] => {
    const { camera, mic, webcam } = state.get();
    const track = camera?.getVideoTracks()[0] ?? null;
    const atBoard = webcam === 'board' && !board;
    return [atBoard ? null : track, atBoard ? track : board, mic?.getAudioTracks()[0] ?? null];
  };
  const mine = (): Shows => {
    const [camera, boardOut, voice] = outgoing().map((track) => track !== null);
    return { camera: camera!, board: boardOut!, mic: voice! };
  };
  const any = (shows: Shows) => shows.camera || shows.board || shows.mic;
  const tellShows = () => seat && deps.signal({ type: 'shows', call, shows: mine() });

  function showFriend() {
    const arriving = pc?.getTransceivers().map((place) => place.receiver.track) ?? [];
    const { friend } = state.get();
    const [camera, boardIn, voice] = [theirs.camera, theirs.board, theirs.mic].map((on, i) => {
      const track = on ? arriving[i] : undefined;
      if (!track) return null;
      const was = [friend.camera, friend.board, friend.voice][i];
      return was?.getTracks()[0] === track ? was : new MediaStream([track]); // the same one, or the picture would blink
    });
    state.set({ friend: { camera: camera ?? null, board: boardIn ?? null, voice: voice ?? null } });
  }

  function hangUp() {
    clearTimeout(timer);
    clearTimeout(renewal);
    if (pc) {
      pc.onconnectionstatechange = pc.onicecandidate = null;
      pc.close();
    }
    pc = null;
    call = null;
  }

  /** Puts my tracks in their places, each within its limits. */
  async function place() {
    const now = pc;
    if (!now) return;
    const tracks = outgoing();
    await Promise.all(
      now.getTransceivers().map(async ({ sender }, i) => {
        const track = tracks[i] ?? null;
        if (sender.track !== track) await sender.replaceTrack(track);
        const parameters = sender.getParameters();
        const encoding = parameters.encodings?.[0];
        const limits = LIMITS[i];
        if (!encoding || !limits) return;
        encoding.maxBitrate = limits.maxBitrate;
        if ('maxFramerate' in limits) {
          encoding.maxFramerate = limits.maxFramerate;
          parameters.degradationPreference = limits.degradationPreference;
        }
        // The phone's video changes size as it goes, so a limit and not a factor. A browser without it sends the size it gets.
        if (i === 1) Object.assign(encoding, { scaleResolutionDownTo: { maxWidth: 1280, maxHeight: 720 } });
        await sender.setParameters(parameters);
      }),
    ).catch(() => undefined); // a browser that refuses a limit still sends
  }

  function open(id: string): RTCPeerConnection {
    hangUp();
    call = id;
    const opened = (pc = new RTCPeerConnection({ iceServers: relay && relay.until > Date.now() ? relay.servers : [STUN] }));
    state.set({ path: 'connecting' });
    opened.onicecandidate = ({ candidate }) => candidate && deps.signal({ type: 'candidate', call: id, candidate: candidate.toJSON() });
    opened.onconnectionstatechange = () => {
      if (pc !== opened) return;
      if (opened.connectionState === 'connected') void connected(opened);
      if (opened.connectionState === 'failed') failed();
    };
    timer = setTimeout(failed, GIVE_UP_MS);
    return opened;
  }

  async function connected(now: RTCPeerConnection) {
    clearTimeout(timer);
    const stats = [...(await now.getStats()).values()] as { id: string; type: string; selectedCandidatePairId?: string; localCandidateId?: string; remoteCandidateId?: string; candidateType?: string }[];
    if (pc !== now) return;
    const of = (id?: string) => stats.find((one) => one.id === id);
    const pair = of(stats.find((one) => one.type === 'transport')?.selectedCandidatePairId);
    const relayed = [of(pair?.localCandidateId), of(pair?.remoteCandidateId)].some((one) => one?.candidateType === 'relay');
    state.set({ path: relayed ? 'relay' : 'direct' });
    clearTimeout(renewal);
    if (relayed && relay && seat === 'host') renewal = setTimeout(deps.askRelay, Math.max(relay.until - RENEW_MS - Date.now(), 0));
  }

  /** The host decides what comes next: the relay, if it has not been tried, or the same again in a while. */
  function failed() {
    clearTimeout(timer);
    const { path } = state.get();
    if (path !== 'spent') state.set({ path: 'lost' });
    if (seat !== 'host') return;
    if (path === 'direct') return void start(); // it worked a moment ago: no relay for a short drop
    timer = setTimeout(() => void start(), RETRY_MS); // before asking: an answer clears it
    if (!relay || relay.until <= Date.now()) deps.askRelay();
  }

  async function offer(restart = false) {
    const now = pc!;
    const id = call!;
    await now.setLocalDescription(await now.createOffer({ iceRestart: restart }));
    if (pc === now) deps.signal({ type: 'description', call: id, description: now.localDescription!.toJSON() as RTCSessionDescriptionInit });
  }

  async function start() {
    if (seat !== 'host' || !(any(mine()) || any(theirs))) return;
    const opened = open(crypto.randomUUID());
    for (const kind of ['video', 'video', 'audio'] as const) opened.addTransceiver(kind, { direction: 'sendrecv' });
    await offer();
  }

  async function hear(signal: Signal) {
    if (signal.type === 'shows') {
      theirs = { camera: signal.shows?.camera === true, board: signal.shows?.board === true, mic: signal.shows?.mic === true };
      showFriend();
      // Not in the same call: the friend reloaded, or nobody showed anything until now.
      if (seat === 'host' && (call === null || signal.call !== call) && state.get().path !== 'connecting') await start();
      return;
    }
    if (signal.type === 'description') {
      if (signal.description.type === 'offer' && seat === 'guest') {
        const now = call === signal.call && pc ? pc : open(signal.call);
        await now.setRemoteDescription(signal.description);
        for (const one of now.getTransceivers()) one.direction = 'sendrecv';
        await now.setLocalDescription();
        deps.signal({ type: 'description', call: signal.call, description: now.localDescription!.toJSON() as RTCSessionDescriptionInit });
      } else if (signal.description.type === 'answer' && call === signal.call && pc) await pc.setRemoteDescription(signal.description);
      else return;
      await place();
      showFriend();
      return;
    }
    if (signal.type === 'candidate' && signal.call === call && pc) await pc.addIceCandidate(signal.candidate);
  }

  async function changed() {
    await place();
    tellShows();
    if (seat === 'host' && !pc) await start();
  }

  /** One more at every end: a camera allowed after that must not stay on. */
  let ends = 0;
  const waiting = { camera: false, mic: false };
  const stop = (stream: MediaStream | null) => stream?.getTracks().forEach((track) => track.stop());

  async function toggle(what: 'camera' | 'mic') {
    const on = state.get()[what];
    if (on) {
      state.set({ [what]: null });
      stop(on); // first: what follows may wait for a connection that is gone
      await changed();
      return;
    }
    if (waiting[what]) return;
    waiting[what] = true;
    const before = ends;
    try {
      const stream = await navigator.mediaDevices.getUserMedia(
        what === 'camera' ? { video: PLAYER, audio: false } : { video: false, audio: { echoCancellation: true, noiseSuppression: true } },
      );
      if (ends !== before) return stop(stream);
      state.set({ [what]: stream, refused: null });
      await changed();
    } catch {
      if (ends === before) state.set({ refused: what });
    } finally {
      waiting[what] = false;
    }
  }

  return {
    toggleCamera: () => toggle('camera'),
    toggleMic: () => toggle('mic'),
    /** What my webcam looks at. */
    async setWebcam(webcam: VideoState['webcam']) {
      state.set({ webcam });
      await changed();
    },

    /** The phone's video of my board, or null when no phone is paired. */
    async setBoard(stream: MediaStream | null) {
      const track = stream?.getVideoTracks()[0] ?? null;
      if (!track && !board) return;
      board?.stop();
      // A copy: the autoscorer reads the same video, and must not feel these limits.
      board = track ? track.clone() : null;
      if (board) board.contentHint = 'detail';
      await changed();
    },

    /** Both are here, a first time or again. The call may have outlived a drop of the room. */
    meet(as: 'host' | 'guest') {
      seat = as;
      tellShows();
    },

    hear(signal: unknown) {
      queue = queue.then(() => hear(signal as Signal)).catch((error: unknown) => console.warn('[treblewise] video:', error));
    },

    async onRelay(access: RelayAnswer) {
      if (!access) {
        relay = null;
        // What still gets through goes on until it stops.
        if (pc?.connectionState !== 'connected') state.set({ path: 'spent' });
        return;
      }
      relay = { servers: access.iceServers as RTCIceServer[], until: access.until };
      if (pc?.connectionState === 'connected') {
        // Another hour, without a break: the same call on new access.
        pc.setConfiguration({ iceServers: relay.servers });
        if (seat === 'host') {
          await offer(true);
          renewal = setTimeout(deps.askRelay, Math.max(relay.until - RENEW_MS - Date.now(), 0));
        }
      } else if (seat === 'host') {
        clearTimeout(timer);
        await start();
      }
    },

    /** Off to a screen that does not show them: camera and microphone off, the call goes on. */
    hide() {
      ends += 1;
      for (const what of ['camera', 'mic'] as const) if (state.get()[what]) void toggle(what);
    },

    /** Done with the room: camera and microphone off. */
    end() {
      ends += 1;
      hangUp();
      const { camera, mic } = state.get();
      stop(camera);
      stop(mic);
      board?.stop();
      board = null;
      seat = null;
      relay = null;
      theirs = { camera: false, board: false, mic: false };
      state.set(NO_VIDEO);
    },
  };
}
