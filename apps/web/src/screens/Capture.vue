<!--
  The capture lab: the camera pointed at the board, and the practice round
  that proves it works. Two addresses: /camera only finds the board, /photos
  ("Take photos") is all of it.

  It opens on the live picture, ready to throw at. You throw a dart, the app
  photographs the board the moment it settles, you tap the dart in the
  picture, and it calls the score back at you. That single loop does three
  jobs at once:

   - it shows you whether the camera is set up properly, because a wrong
     calibration gives a wrong score and you will hear it;
   - it is the least tedious way anyone has found to label training data,
     since a dart you have just thrown is a dart you can still see; and
   - one throw is one labelled sample, so the count going up is the training
     set being built.

  Finding the board is a button, not a step: after a confirmation, the board
  finder runs on a frozen photograph over the same view, the markers are
  checked and saved, and the lab is back on the live picture. The darts are
  not pulled between throws, because a model has to learn the second and
  third dart of a visit with the first ones in the way. That loop is the
  marking session (capture/markingSession.ts); this screen finds the board
  and renders the session.
-->
<script setup lang="ts">
import {
  CALIBRATION_BOARD_POINTS,
  applyHomography,
  assessBoardView,
  boardRegion,
  formatHit,
  type Matrix3,
  type Point,
} from '@treblewise/core';
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import BoardFit from '../components/BoardFit.vue';
import BoardOverlay, { type OverlayHandle } from '../components/BoardOverlay.vue';
import ExposureControl from '../components/ExposureControl.vue';
import FinderSteps from '../components/FinderSteps.vue';
import PhoneBattery from '../components/PhoneBattery.vue';
import ConnectionBadge from '../components/ConnectionBadge.vue';
import QualityMarks from '../components/QualityMarks.vue';
import SetupCoach from '../components/SetupCoach.vue';
import Fold from '../components/ui/Fold.vue';
import Icon from '../components/ui/Icon.vue';
import ThrowStrip from '../components/ui/ThrowStrip.vue';
import Toggle from '../components/ui/Toggle.vue';
import { useBoardDrift } from '../composables/useBoardDrift.js';
import { useBoardFinder } from '../composables/useBoardFinder.js';
import { useCamera, withoutMoved } from '../composables/useCamera.js';
import { useExposure } from '../composables/useExposure.js';
import { useMarkingSession } from '../composables/useMarkingSession.js';
import { fill, useStrings } from '../i18n/index.js';
import { download } from '../lib/download.js';
import { backTarget } from '../router/back.js';
import { PATHS } from '../router/paths.js';
import { storageEstimate } from '../storage/db.js';
import { calibrate, countFrames, deleteFrame, exportFrames, listFrames } from '../storage/frames.js';
import { useLobbyStore, useSettingsStore } from '../store/stores.js';
import { cameraSupported, type GrabbedFrame } from '../vision/camera.js';
import { cropFrameStyle, squareAround } from '../vision/crop.js';
import type { FinderResult } from '../vision/findBoard.js';
import { referenceOf, THUMB_VERSION } from '../vision/imageStats.js';

/** The lab itself, or finding the board over it. */
type Mode = 'lab' | 'calibrate';

/** Four sensible starting positions, spread over the middle of the frame. */
function defaultHandles(width: number, height: number): Point[] {
  const cx = width / 2;
  const cy = height / 2;
  const r = Math.min(width, height) * 0.34;
  return [
    { x: cx, y: cy - r },
    { x: cx + r, y: cy },
    { x: cx, y: cy + r },
    { x: cx - r, y: cy },
  ];
}

const t = useStrings();
const route = useRoute();
const router = useRouter();
const settings = useSettingsStore();
const lobby = useLobbyStore();

const calibration = computed(() => settings.settings.calibration);
/** Taking photographs, or here only to find the board. */
const taking = route.name === 'takePhotos';
const fromGame = computed(() => route.query.from === 'game');

// The camera starts with the lab: there is no setting up before it.
const cameraOn = ref(true);
const mode = ref<Mode>('lab');
/** "Find the board" asked to be sure the phone is where it will stay: the scan starts the moment it is confirmed. */
const confirming = ref(false);
// Shallow, like everything that ends up stored: a deep ref makes each point a
// Vue proxy, the calibration carries them, and IndexedDB refuses to store it.
const draft = shallowRef<Point[]>([]);
const frozen = shallowRef<{ url: string; jpeg: Blob; width: number; height: number } | null>(null);
/** Finding the board on the frozen photograph: the step lit while it works, and what it came to. */
const { shown: findingStep, findIn, cancel: cancelFinding } = useBoardFinder();
const finderResult = shallowRef<FinderResult | null>(null);

/**
 * Try-it: the photograph being marked, the one waiting behind it, the darts in
 * the board, saving, undo and the leave prompt (capture/markingSession.ts). The
 * session drives the board watcher; this screen only hands it settles and taps,
 * and renders what it says.
 */
const { session, state: marking } = useMarkingSession();
const photo = computed(() => marking.value.photo);
const inBoard = computed(() => marking.value.inBoard);
const pullingOut = computed(() => marking.value.pullingOut);
/** The model the site ships, known from its manifest; the model itself loads only when asked for. */
const modelInfo = computed(() => marking.value.model.manifest);
// Off until a model has been tested on this board (issue #5): a proposal from
// one that has not marks flights as often as tips.
const proposing = ref(false);

const stats = ref({ total: 0, labelled: 0, bytes: 0 });
const usage = ref<{ usage: number; quota: number } | null>(null);
const confirmDelete = ref(false);
const busy = ref(false);

const paired = computed(() => lobby.mode === 'paired' && lobby.remoteStream !== null);
/** The video as the phone sends it: when its size keeps changing, so do the board's thumbnails. */
const sending = computed(() => (paired.value ? (lobby.phone?.sending ?? null) : null));

async function refreshStats() {
  stats.value = await countFrames();
  usage.value = await storageEstimate();
}
onMounted(refreshStats);

/** A settled photograph goes to the marking session, in try-it only. Nothing is ever saved here (issue #3). */
function onSettle(grabbed: GrabbedFrame, thumbnail?: Uint8Array, before?: Uint8Array | null) {
  if (taking && mode.value === 'lab') session.settle(grabbed, thumbnail, before);
}

const region = computed(() => {
  const c = calibration.value;
  return c && c.width > 0 ? boardRegion(c.toImage, { width: c.width, height: c.height }) : null;
});
const reference = computed(() => referenceOf(calibration.value));
const oldReference = computed(() => !!calibration.value?.reference && reference.value === null);

const camera = useCamera({
  active: () => cameraOn.value || paired.value,
  onSettle,
  onStill(thumbnail) {
    if (mode.value === 'lab') session.still(thumbnail);
  },
  captureOnSettle: () => taking && mode.value === 'lab' && calibration.value !== null,
  region,
  reference,
  stream: () => (paired.value ? lobby.remoteStream : null),
  grab: () => {
    const pairing = lobby.pairing;
    return paired.value && pairing ? () => pairing.requestPhoto() : null;
  },
  // Aligning the board is done on a still photograph: nothing to watch for.
  paused: () => mode.value === 'calibrate',
  exposure: () => settings.settings.exposure,
});
const exposure = useExposure(camera);
// Finding the board again is what a moved camera asks for: while it is being
// done, the coach does not go on saying so.
const coachQuality = computed(() => {
  const quality = camera.quality.value;
  return quality && mode.value === 'calibrate' ? withoutMoved(quality) : quality;
});
// Between visits, on the empty board, the calibration follows the board when it has moved.
const { followed } = useBoardDrift(session, camera);

// Sent here by a match's "Find the board again": the confirmation open, as
// the phone may need turning first.
if (route.query.find === '1') confirming.value = true;

const frameSize = computed(() =>
  photo.value && mode.value === 'lab'
    ? { width: photo.value.grabbed.width, height: photo.value.grabbed.height }
    : mode.value === 'calibrate' && frozen.value
      ? { width: frozen.value.width, height: frozen.value.height }
      : { width: camera.width.value || 1280, height: camera.height.value || 720 },
);

const staleCalibration = computed(
  () =>
    calibration.value !== null &&
    camera.width.value > 0 &&
    (calibration.value.width !== camera.width.value || calibration.value.height !== camera.height.value),
);

// Marking darts needs the board, not the wall around it: once calibrated, only
// the square around the board is shown. Calibrating needs the lot.
const crop = computed(() =>
  mode.value === 'lab' && region.value && !staleCalibration.value && calibration.value?.width === frameSize.value.width
    ? squareAround(region.value, frameSize.value)
    : null,
);

// ---- calibration -----------------------------------------------------------

const draftCalibration = computed(() =>
  mode.value === 'calibrate' && draft.value.length === 4 ? calibrate(draft.value, CALIBRATION_BOARD_POINTS, frameSize.value) : null,
);

const view = computed(() => {
  // While the board is being found the markers are only where they start: the
  // coach goes on judging the calibration in use until there is something new.
  const source = mode.value === 'calibrate' && findingStep.value === null ? draftCalibration.value : calibration.value;
  return source ? assessBoardView(source.toImage, { width: source.width, height: source.height }) : null;
});

function askScan() {
  confirming.value = true;
}

async function startCalibration() {
  confirming.value = false;
  const grabbed = await camera.capture();
  if (!grabbed) return;
  if (frozen.value) URL.revokeObjectURL(frozen.value.url);
  frozen.value = { url: URL.createObjectURL(grabbed.jpeg), jpeg: grabbed.jpeg, width: grabbed.width, height: grabbed.height };
  // Where the markers start if the board is not found: where the current
  // calibration puts the landmarks, not the points tapped for it, which may
  // be landmarks that have since moved.
  const current = calibration.value && !staleCalibration.value ? calibration.value : null;
  draft.value = current
    ? CALIBRATION_BOARD_POINTS.map((point) => applyHomography(current.toImage, point))
    : defaultHandles(grabbed.width, grabbed.height);
  mode.value = 'calibrate';
  await findTheBoard();
}

/** Finds the board on the frozen photograph, from nothing or from `near`, and puts the markers on it. */
async function findTheBoard(near?: Matrix3) {
  const jpeg = frozen.value?.jpeg;
  if (!jpeg) return;
  finderResult.value = null;
  const result = await findIn(jpeg, near);
  if (!result || mode.value !== 'calibrate') return;
  finderResult.value = result;
  if (!('notFound' in result)) draft.value = result.imagePoints.map((p) => ({ x: p.x, y: p.y }));
}

const findAgain = () => void findTheBoard(draftCalibration.value?.toImage);

/** A marker has been dragged since the board was found. */
const adjusted = computed(() => {
  const result = finderResult.value;
  if (!result || 'notFound' in result) return false;
  return result.imagePoints.some((p, i) => {
    const now = draft.value[i];
    return !now || Math.hypot(now.x - p.x, now.y - p.y) > 0.5;
  });
});

function finishCalibration(save: boolean) {
  const made = draftCalibration.value;
  if (save && made) {
    const boardRect = boardRegion(made.toImage, { width: made.width, height: made.height });
    const thumb = camera.sampleThumbnail(boardRect);
    const found = finderResult.value && !('notFound' in finderResult.value) ? finderResult.value.toImage : null;
    settings.saveCalibration({
      ...made,
      ts: Date.now(),
      ...(thumb ? { reference: Array.from(thumb), referenceVersion: THUMB_VERSION } : {}),
      // Plain numbers, as everything stored must be: what following the board compares with.
      ...(found ? { found: [...found] as unknown as Matrix3 } : {}),
    });
  }
  if (frozen.value) URL.revokeObjectURL(frozen.value.url);
  frozen.value = null;
  draft.value = [];
  cancelFinding();
  finderResult.value = null;
  mode.value = 'lab';
}
onBeforeUnmount(() => {
  if (frozen.value) URL.revokeObjectURL(frozen.value.url);
});

const handles = computed<OverlayHandle[]>(() => [
  { label: t.capture.landmarkTop, hint: t.capture.landmarkHintTop, point: draft.value[0] ?? { x: 0, y: 0 } },
  { label: t.capture.landmarkRight, hint: t.capture.landmarkHintRight, point: draft.value[1] ?? { x: 0, y: 0 } },
  { label: t.capture.landmarkBottom, hint: t.capture.landmarkHintBottom, point: draft.value[2] ?? { x: 0, y: 0 } },
  { label: t.capture.landmarkLeft, hint: t.capture.landmarkHintLeft, point: draft.value[3] ?? { x: 0, y: 0 } },
]);

function moveHandle(index: number, point: Point) {
  draft.value = draft.value.map((p, i) => (i === index ? point : p));
}

// ---- try it ----------------------------------------------------------------

watch(calibration, (next) => session.setCalibration(next), { immediate: true });
watch(() => settings.settings.callerEnabled, (on) => session.setCaller(on), { immediate: true });
watch(mode, (now) => taking && now === 'lab' && void session.findModel(), { immediate: true });
// The runtime and the model are only fetched once proposals are switched on.
watch(proposing, (on) => void session.switchModel(on), { immediate: true });
// It could not be loaded here: say so by switching back off.
watch(
  () => marking.value.model.status,
  (status) => {
    if (status === 'unavailable') proposing.value = false;
  },
);

// Leaving try-it ends the visit: by the time anyone comes back the darts may be
// out, or the camera recalibrated, and a mark of a dart in the board would be a
// ghost. Unmounting cannot ask, so it saves nothing: Back asks first.
watch(mode, (now) => now !== 'lab' && session.end());
onBeforeUnmount(() => session.end());

// Done and Back go once the session lets them: straight away, or after the
// question about marks nobody saved has been answered.
watch(
  () => marking.value.leaving,
  (leaving) => {
    if (!leaving || leaving.asking) return;
    if (leaving.exit === 'back') void router.push(backTarget(route, lobby.session !== null));
  },
);

/** The storage numbers follow whatever wrote or deleted a photograph. */
const refreshIf = (wrote: boolean) => {
  if (wrote) void refreshStats();
};

// Keeping photographs is off for players until they say otherwise (issue #32).
// Saving is what this lab is for, so a save while it is off asks first, and
// goes ahead once it is on.
const keepPhotos = computed({
  get: () => settings.settings.keepPhotos,
  set: (on: boolean) => settings.setKeepPhotos(on),
});
const askingKeep = shallowRef<(() => void) | null>(null);
function whenKept(write: () => void) {
  if (keepPhotos.value) write();
  else askingKeep.value = write;
}
function keepAndSave() {
  const write = askingKeep.value;
  askingKeep.value = null;
  keepPhotos.value = true;
  write?.();
}

const save = () => whenKept(() => void session.save().then(refreshIf));
const noNewDart = () => whenKept(() => void session.noNewDart().then(refreshIf));
const undo = () => void session.undo().then(refreshIf);
const answer = (choice: 'save' | 'discard') =>
  choice === 'save' ? whenKept(() => void session.answer(choice).then(refreshIf)) : void session.answer(choice).then(refreshIf);

async function captureNow() {
  const grabbed = await camera.capture();
  if (grabbed) onSettle(grabbed);
}

// ---- export ----------------------------------------------------------------

async function exportAll() {
  busy.value = true;
  try {
    const frames = await listFrames(Number.MAX_SAFE_INTEGER);
    download(await exportFrames(frames), `treblewise-captures-${new Date().toISOString().slice(0, 10)}.zip`);
  } finally {
    busy.value = false;
  }
}

async function deleteAll() {
  if (!confirmDelete.value) {
    confirmDelete.value = true;
    setTimeout(() => (confirmDelete.value = false), 4000);
    return;
  }
  confirmDelete.value = false;
  const frames = await listFrames(Number.MAX_SAFE_INTEGER);
  await Promise.all(frames.map((frame) => deleteFrame(frame.id)));
  void refreshStats();
}

const overlayToImage = computed(() =>
  mode.value === 'calibrate'
    ? findingStep.value === null
      ? (draftCalibration.value?.toImage ?? null)
      : null
    : staleCalibration.value
      ? null
      : (calibration.value?.toImage ?? null),
);
const overlayDarts = computed(() => {
  const shown = photo.value;
  if (mode.value !== 'lab' || !shown) return [];
  return shown.darts.map((dart, index) => ({
    img: dart.img,
    label: dart.by === 'model' ? `${formatHit(dart.hit)}?` : formatHit(dart.hit),
    kind: index < shown.inBoard ? ('inBoard' as const) : dart.by === 'model' ? ('proposed' as const) : ('new' as const),
  }));
});
const tap = (point: Point) => taking && mode.value === 'lab' && session.mark(point);

const ready = computed(() => (cameraOn.value || paired.value) && calibration.value !== null && !staleCalibration.value);
/** The coach says the camera has moved, with its own "Find the board again": no second one. */
const moved = computed(() => camera.quality.value?.issues.includes('moved') ?? false);

const coachMessage = computed(() => {
  const shown = photo.value;
  if (!taking) return t.capture.found;
  if (!shown && pullingOut.value) return t.capture.pullOut;
  if (!shown) return inBoard.value.length > 0 ? fill(t.capture.throwNext, { n: inBoard.value.length }) : t.capture.throwOne;
  if (shown.checking) return t.capture.looking;
  if (shown.proposed > 0 && !shown.edited) {
    return fill(t.capture.proposal, { hits: shown.darts.slice(-shown.proposed).map((dart) => formatHit(dart.hit)).join(', ') });
  }
  const fresh = shown.darts.length - shown.inBoard;
  if (fresh === 0 && shown.failed) return t.capture.modelFailed;
  if (fresh === 0 && shown.missed) return t.capture.modelSawNothing;
  if (fresh > 0) return fill(t.capture.markedSoFar, { inBoard: shown.inBoard, fresh, total: shown.darts.length });
  return shown.inBoard > 0 ? fill(t.capture.tapTheNewDart, { n: shown.inBoard }) : t.capture.tapTheDart;
});

const saveLabel = computed(() => {
  const shown = photo.value;
  if (shown && shown.proposed > 0 && !shown.edited) return t.capture.saveProposal;
  return shown && shown.darts.length > 0 ? fill(t.capture.saveFrame, { n: shown.darts.length }) : t.capture.saveFrameEmpty;
});

const attachVideo = (element: unknown) => {
  camera.video.value = element as HTMLVideoElement | null;
};
const supported = cameraSupported();

const stageStyle = computed(() => {
  const { width, height } = frameSize.value;
  return { aspectRatio: crop.value ? '1 / 1' : `${width} / ${height}` };
});
const storageLine = computed(() => {
  const { bytes } = stats.value;
  const size = bytes < 1_000_000 ? `${Math.round(bytes / 1000)} kB` : fill(t.capture.storage, { mb: (bytes / 1_000_000).toFixed(1) });
  return usage.value && usage.value.quota > 0 ? `${size} / ${(usage.value.quota / 1_000_000_000).toFixed(1)} GB` : size;
});
</script>

<template>
  <div class="screen screen-capture">
    <!-- One tree in both modes, so the video element is never remounted (it
         would lose its stream). On a wide screen the side column holds
         everything to read and press, and the board sits beside it; on a
         phone it all stacks, board under the coach. -->
    <div class="capture-work capture-work-split">
      <div class="capture-side">
        <header class="screen-head">
          <!-- Back asks first when there are marks nobody saved (the marking session's leave). -->
          <button type="button" class="screen-back" @click="session.leave('back')">
            <Icon name="back" /> {{ fromGame ? t.capture.backToMatch : t.capture.back }}
          </button>
          <h1>{{ taking ? t.capture.photosTitle : t.capture.title }}</h1>
          <Fold id="capture-about" closed :summary="t.capture.foldAbout">
            <p>{{ taking ? t.capture.trySubtitle : t.capture.calibrateAbout }}</p>
          </Fold>
        </header>

        <p v-if="!supported" class="warning">{{ t.capture.noCamera }}</p>
        <p v-if="camera.error.value" class="warning">{{ camera.error.value }}</p>
        <p v-if="staleCalibration && mode === 'lab'" class="warning">
          {{
            fill(t.capture.calibrateStale, {
              old: `${calibration!.width}×${calibration!.height}`,
              now: `${camera.width.value}×${camera.height.value}`,
            })
          }}
        </p>

        <!-- Finding the board: the view the markers are judged on. -->
        <SetupCoach
          v-if="(cameraOn || paired) && mode === 'calibrate'"
          :calibrated="draftCalibration !== null"
          :view="view"
          :quality="coachQuality"
          show-numbers
        />
        <template v-if="mode === 'lab'">
          <div v-if="ready" :class="`coach ${photo || pullingOut ? 'coach-warn' : 'coach-ready'}`" role="status">
            <span class="coach-dot" aria-hidden="true" />
            <span class="coach-message">{{ coachMessage }}</span>
          </div>
          <!-- Only what is wrong: the board not found yet, moved, cut off, or a
               picture too dark or blurry. A photograph taken through a moved
               camera is labelled against the wrong board. -->
          <SetupCoach
            v-if="cameraOn || paired"
            problems-only
            :calibrated="calibration !== null && !staleCalibration"
            :old-reference="oldReference"
            :view="view"
            :quality="camera.quality.value"
            :on-find-again="confirming ? undefined : askScan"
          />
        </template>

        <div v-if="confirming && mode === 'lab'" class="panel" role="alertdialog" :aria-label="t.capture.calibrate">
          <p>{{ t.capture.scanConfirm }}</p>
          <div class="controls">
            <button type="button" class="btn-primary" :disabled="!camera.ready.value" @click="startCalibration">{{ t.capture.scan }}</button>
            <button type="button" class="btn-sm" @click="confirming = false">{{ t.capture.notNow }}</button>
          </div>
        </div>

        <PhoneBattery />
        <!-- The connection to the phone, as in a match: here too it is often why nothing works. -->
        <ConnectionBadge />

        <section v-if="mode === 'calibrate'" class="panel">
          <h2>{{ t.capture.calibrateTitle }}</h2>
          <BoardFit v-if="finderResult" :result="finderResult" :adjusted="adjusted" />
          <div class="controls">
            <button
              type="button"
              class="btn-primary"
              :disabled="!draftCalibration || findingStep !== null"
              @click="finishCalibration(true)"
            >
              {{ t.capture.calibrateSave }}
            </button>
            <button type="button" class="btn-sm" :disabled="!draftCalibration || findingStep !== null" @click="findAgain">
              {{ t.capture.findAgain }}
            </button>
            <button type="button" class="btn-sm" @click="finishCalibration(false)">{{ t.capture.calibrateCancel }}</button>
          </div>
          <Fold id="capture-calibrate-help" closed :summary="t.capture.foldCalibrate">
            <p class="hint">
              {{ finderResult && !('notFound' in finderResult) ? t.capture.calibrateHelpFound : t.capture.calibrateHelp }}
            </p>
            <ul class="landmark-list">
              <li v-for="handle in handles" :key="handle.label">
                <b>{{ handle.label }}</b> {{ handle.hint }}
              </li>
            </ul>
            <p v-if="!finderResult || 'notFound' in finderResult" class="hint">
              {{ t.capture.calibrateError }}: <b>{{ draftCalibration ? `${draftCalibration.error.toFixed(1)} px` : '—' }}</b>
            </p>
            <p class="hint">{{ t.capture.findAgainHelp }}</p>
          </Fold>
        </section>

        <div v-if="mode === 'lab'" class="capture-actions">
          <button v-if="!ready && !confirming" type="button" class="btn-primary" :disabled="!camera.ready.value" @click="askScan">
            {{ t.capture.calibrate }}
          </button>

          <button v-else-if="!taking && !moved && !confirming" type="button" class="btn-sm" @click="askScan">{{ t.capture.recalibrate }}</button>

          <template v-if="taking && ready">
            <div class="controls">
              <button type="button" class="btn-primary" :disabled="!marking.canSave" @click="save">{{ saveLabel }}</button>
              <button type="button" class="btn-sm" :disabled="!photo" @click="session.skip()">{{ t.capture.skipPhoto }}</button>
              <button v-if="photo && photo.proposed > 0 && !photo.edited" type="button" class="btn-sm" @click="noNewDart">
                {{ t.capture.noNewDart }}
              </button>
              <!-- Also the way out when the empty-board check cannot see the darts
                   are gone (a shadow that was not there at calibration). -->
              <button
                type="button"
                class="btn-sm"
                :disabled="inBoard.length === 0 && (!photo || photo.inBoard === 0) && !pullingOut"
                @click="session.boardCleared()"
              >
                {{ t.capture.boardCleared }}
              </button>
              <button type="button" class="btn-sm" :disabled="!camera.ready.value" @click="captureNow">{{ t.capture.captureNow }}</button>
              <button type="button" class="btn-sm" :disabled="!marking.canUndo" @click="undo">{{ t.capture.undo }}</button>
              <button v-if="!moved && !confirming" type="button" class="btn-sm" @click="askScan">{{ t.capture.recalibrate }}</button>
            </div>

            <div v-if="askingKeep" class="panel" role="alertdialog" :aria-label="t.capture.askKeep">
              <p>{{ t.capture.askKeep }}</p>
              <div class="controls">
                <button type="button" class="btn-primary" @click="keepAndSave">{{ t.capture.askKeepYes }}</button>
                <button type="button" class="btn-sm" @click="askingKeep = null">{{ t.capture.askKeepNo }}</button>
              </div>
            </div>

            <ThrowStrip
              v-if="marking.marked.length > 0"
              :who="fill(t.capture.markedCount, { n: marking.marked.length })"
              :darts="marking.marked.slice(-4)"
            />

            <Fold id="capture-marking" closed :summary="t.capture.foldMarking">
              <p class="hint">
                <b>{{ t.capture.markEveryDart }}</b> {{ t.capture.tryHelp }}
              </p>
            </Fold>
            <p v-if="marking.saved" class="hint">
              {{ fill(t.capture.savedNote, { n: marking.saved.length, hits: marking.saved.map((dart) => formatHit(dart.hit)).join(', ') }) }}
            </p>
            <p v-if="marking.waiting" class="warning">{{ t.capture.photoWaiting }}</p>

            <section v-if="modelInfo" class="panel">
              <div class="controls">
                <button type="button" :class="['btn-sm', { 'toggle-on': proposing }]" :aria-pressed="proposing" @click="proposing = !proposing">
                  {{ proposing ? (marking.model.status === 'ready' ? t.capture.proposingOn : t.capture.proposingLoading) : t.capture.proposingOff }}
                </button>
              </div>
              <p v-if="photo?.blind" class="hint">{{ t.capture.blindFrame }}</p>
              <p v-if="marking.tally.letStand + marking.tally.corrected > 0" class="hint">
                {{ fill(t.capture.verdicts, { right: marking.tally.letStand, n: marking.tally.letStand + marking.tally.corrected }) }}
              </p>
              <Fold id="capture-autoscorer" closed :summary="t.capture.foldAutoscorer">
                <p class="hint">{{ proposing ? t.capture.proposingHelp : t.capture.proposingOffHelp }}</p>
                <p class="hint">
                  {{ fill(t.capture.modelName, { name: modelInfo.name }) }}
                  <template v-if="modelInfo.deepdarts">{{ ` ${t.capture.deepdartsCredit}` }}</template>
                  <template v-if="modelInfo.dartscribe">{{ ` ${t.capture.dartscribeCredit}` }}</template>
                </p>
              </Fold>
            </section>
          </template>

          <!-- Back with marks nobody saved: asked whatever else is showing. -->
          <div v-if="marking.leaving?.asking" class="panel" role="alertdialog" :aria-label="t.capture.unsavedTitle">
            <p>{{ t.capture.unsavedTitle }}</p>
            <div class="controls">
              <button type="button" class="btn-primary" @click="answer('save')">{{ t.capture.unsavedSave }}</button>
              <button type="button" class="btn-sm" @click="answer('discard')">{{ t.capture.unsavedDiscard }}</button>
              <button type="button" class="btn-sm" @click="session.answer('stay')">{{ t.capture.unsavedStay }}</button>
            </div>
          </div>
        </div>

        <div class="capture-more">
          <Fold id="capture-camera" closed :summary="t.capture.foldCamera">
            <div class="controls">
              <span v-if="paired" class="status status-ok"><span class="status-dot" aria-hidden="true" />{{ t.capture.phoneCamera }}</span>
              <Toggle v-else v-model="cameraOn" :label="cameraOn ? t.capture.stop : t.capture.start" />
            </div>
            <ExposureControl
              v-if="exposure.range.value"
              :range="exposure.range.value"
              :value="exposure.value.value"
              @change="exposure.set"
            />
            <p v-else-if="camera.ready.value" class="hint">{{ t.capture.exposureUnsupported }}</p>
            <p v-if="cameraOn || paired" class="capture-status">
              {{ camera.moving.value ? t.capture.moving : t.capture.waiting }} · {{ camera.motion.value.toFixed(1) }} /
              {{ camera.change.value.toFixed(1) }} · {{ fill(t.capture.photoSize, { size: `${camera.width.value}×${camera.height.value}` }) }}
              <template v-if="camera.photo.value">
                · {{ fill(t.capture.photoTime, { ms: camera.photo.value.ms, dropped: camera.photo.value.dropped }) }}
              </template>
              <template v-if="followed">· {{ fill(t.report.followed, { mm: followed.shiftMm.toFixed(1) }) }}</template>
              <template v-if="pullingOut && marking.emptyCheck">
                · {{ fill(t.capture.emptyCheck, { score: marking.emptyCheck.score.toFixed(1), limit: marking.emptyCheck.limit }) }}
              </template>
              <template v-if="sending">
                ·
                {{
                  fill(sending.limitation === 'none' ? t.capture.videoSent : t.capture.videoHeldBack, {
                    size: `${sending.width}×${sending.height}`,
                    reason: sending.limitation,
                  })
                }}
              </template>
            </p>
          </Fold>

          <section v-if="taking" class="panel">
            <h2>{{ t.capture.frames }}</h2>
            <p><b>{{ stats.labelled }}</b> {{ t.capture.labelled }} · {{ storageLine }}</p>
            <div class="controls">
              <Toggle v-model="keepPhotos" :label="keepPhotos ? t.capture.keepPhotosOn : t.capture.keepPhotosOff" />
            </div>
            <Fold id="capture-privacy" closed :summary="t.capture.foldPrivacy">
              <p class="hint">{{ t.capture.privacy }}</p>
              <p v-if="!keepPhotos" class="hint">{{ t.capture.keepPhotosOffHelp }}</p>
            </Fold>
            <div class="controls">
              <button type="button" class="btn-sm" :disabled="busy || stats.total === 0" @click="exportAll">
                {{ stats.total === 0 ? t.capture.exportEmpty : t.capture.export }}
              </button>
              <button type="button" class="btn-sm" :disabled="stats.total === 0" @click="router.push(PATHS.review)">{{ t.review.open }}</button>
              <button type="button" class="btn-sm" :disabled="stats.labelled === 0" @click="router.push(PATHS.contribute)">{{ t.contribute.open }}</button>
              <button type="button" :class="['btn-sm', confirmDelete ? 'btn-danger-solid' : 'btn-danger']" :disabled="stats.total === 0" @click="deleteAll">
                {{ confirmDelete ? t.capture.deleteAllConfirm : t.capture.deleteAll }}
              </button>
            </div>
          </section>
        </div>
      </div>

      <div class="stage" :style="stageStyle">
        <div class="stage-frame" :style="cropFrameStyle(crop, frameSize)">
          <video :ref="attachVideo" class="stage-video" playsinline muted />
          <QualityMarks
            v-if="mode === 'lab'"
            :width="frameSize.width"
            :height="frameSize.height"
            :region="region ?? { x: 0, y: 0, width: frameSize.width, height: frameSize.height }"
            :quality="camera.quality.value"
          />
          <img v-if="mode === 'calibrate' && frozen" class="stage-frozen" :src="frozen.url" alt="" />
          <img v-if="mode === 'lab' && photo" class="stage-frozen" :src="photo.url" alt="" />

          <BoardOverlay
            :width="frameSize.width"
            :height="frameSize.height"
            :to-image="overlayToImage"
            :handles="mode === 'calibrate' && findingStep === null ? handles : []"
            :on-handle-move="moveHandle"
            :lens-src="mode === 'calibrate' ? frozen?.url : null"
            :darts="overlayDarts"
            :on-dart-move="session.move"
            :on-tap="tap"
          />
          <FinderSteps v-if="mode === 'calibrate' && findingStep !== null" :shown="findingStep" />
        </div>
      </div>
    </div>
  </div>
</template>
