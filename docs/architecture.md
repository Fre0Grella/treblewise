# Architecture

How treblewise is built and why, following [arc42](https://arc42.org). This page
stays at the overview level; the detail is in the [design docs](#design-docs).
The project's own terms are defined in [CONTEXT.md](../CONTEXT.md).

## 1. Introduction and goals

Throw darts without stopping to do arithmetic or look at a screen. The camera
reads the score when it can, the caller always says it out loud, and you correct
it in one tap when the camera is wrong.

The promise is **not** "the AI never misses". It is fast scoring you can check
and correct, with manual entry good enough to be the whole product.

| Quality goal | What it means here |
| --- | --- |
| Playable without a camera | Manual scoring never depends on the vision path |
| Correctable | Every dart can be undone or corrected, at any time |
| Private | Everything stays on the device unless the player sends it |
| Offline | After one visit, a whole match plays with no connection |
| Readable from the oche | Huge numerals and high contrast at 2–3 metres, in bad light |

**In scope:** X01, Cricket, Around the clock, Shanghai, Killer and three drills;
1–8 players or teams at one board; a spoken caller; checkout routes; statistics;
one device, or a phone as the camera of a laptop.

**Not today:** bot opponents, native apps, soft-tip boards.

**Free, with no limits, and staying that way:** scoring, camera autoscoring,
every game, statistics on your device, and online matches with a friend.
Accounts and sync are free too, with a storage limit per account. Nothing is
for sale today. If something paid ever comes, it will be new, never something
taken away.

The one limit on online matches is video: when two networks cannot connect
directly, it goes through a relay with a monthly cap. Past the cap, the match
goes on without video.

## 2. Constraints

| Constraint | Consequence |
| --- | --- |
| Browsers only give camera access over HTTPS | The app must be deployed before it can see a board |
| GitHub Pages: static files, no custom headers, no rewrites | No WASM threads (they need cross-origin isolation); a copy of `index.html` for every route |
| One camera cannot always see a tip behind another dart | The app shows what it believes, and one tap corrects it |
| Poor light and part-hidden darts are the normal case | Test photographs must look like that too |
| Hosting must cost nothing | Static site; the one server has a hard budget inside the free tier |
| AGPL-3.0, with relicensing kept possible | Every import is traced: [licensing and data](licensing-and-data.md) |

## 3. Context

```mermaid
flowchart LR
  P([Player]) -->|throws, taps, listens| T[treblewise<br/>in the browser]
  Ph[Phone as camera] <-->|WebRTC, local network| T
  GP[Cloudflare Pages] -->|app, model, caller clips| T
  T -->|labelled photos, only if the player sends them| CF[Contributions Worker<br/>Cloudflare]
  M([Maintainer]) -->|collects, trains, publishes| ML[ml/ on own machines]
  CF -->|collected by hand| ML
  ML -->|model release| GH[GitHub Releases]
  GH -->|newest model, at deploy| GP
```

## 4. Solution strategy

| Goal | Approach |
| --- | --- |
| Scores that cannot contradict the darts | A match is an append-only event log; everything else is derived |
| Statistics nobody else has | Every dart keeps its position in millimetres, not just "T20" |
| Rules that are easy to test | `packages/core` is pure TypeScript, with no DOM and no I/O |
| A camera that never blocks the game | The vision code only proposes; the game decides |
| A small network that works from any angle | The photo is warped to one top-down view first |
| Nothing in the middle | Two devices pair by QR code and talk directly |

## 5. Building blocks

```mermaid
flowchart TB
  subgraph web["apps/web: Vue 3, Vite, PWA"]
    S[screens, components] --> ST[store: Pinia]
    S --> G[game: game visit]
    S --> C[capture: marking session]
    G --> V[vision: camera, settle, detector]
    C --> V
    PA[pairing: WebRTC] --> V
    ST --> CA[caller]
    ST --> DB[(storage: IndexedDB)]
    CO[contribute]
    ON[online] --> ST
    AC[account] --> DB
  end
  web --> core["packages/core<br/>board, rules, statistics, homography, board finder"]
  CO -->|HTTPS| W["apps/contributions<br/>Cloudflare Worker, D1, R2"]
  W --> core
  ON -->|WebSocket| R["apps/api<br/>Cloudflare Worker, rooms, D1"]
  AC -->|HTTPS| R
  R --> core
  ml["ml/: Python, PyTorch"] -->|ONNX model| V
```

| Block | Responsibility | Design |
| --- | --- | --- |
| `packages/core/board`, `game` | Board geometry, turn engine, X01 and the other modes, checkouts, teams | [Game modes](design/game-modes.md) |
| `packages/core/stats` | Every statistic, computed from the event log | [Statistics](design/statistics.md) |
| `packages/core/vision` | Homography, calibration, tip decoding | [Autoscorer](design/autoscorer.md) |
| `packages/core/vision/boardFinder` | Finds the board in a photo, with no model | [Automatic calibration](design/auto-calibration.md) |
| `apps/web/vision` | Camera, motion gate, tip model, board watcher | [Autoscorer](design/autoscorer.md) |
| `apps/web/capture`, `game` | Marking session and game visit, the two owners of the board watcher | [Camera screens](design/camera-screens.md) |
| `apps/web/pairing` | Phone as camera, laptop as brain | [Pairing](design/pairing.md) |
| `apps/web/caller` | Calls the score out loud | [Voice](design/voice.md) |
| `apps/web/storage` | The only code that touches IndexedDB | [Storage](#storage) |
| `apps/web/contribute`, `apps/contributions` | Sends labelled photos to train on | [Photo contributions](design/photo-contributions.md) |
| `apps/web/online`, `apps/api` | A match with a friend at another board: two equal copies, and the room between them | [Remote matches](design/remote-matches.md) |
| `apps/web/account`, `apps/api` | Sign-in, the same finished matches on all of a player's devices, and matches shared between accounts | [Accounts and sync](design/accounts-and-sync.md) |
| `ml/` | Trains, evaluates and exports the tip model | [ml/README](../ml/README.md) |

## 6. Runtime

### A dart, seen by the camera

```mermaid
sequenceDiagram
  participant C as Camera
  participant S as Settle gate
  participant W as Board watcher
  participant D as Tip model
  participant G as Game visit
  participant L as Event log
  C->>S: video frames (64×64 thumbnail)
  S->>S: still, and changed since the last photo?
  S->>W: one photograph
  W->>D: read the photo
  D-->>W: tips in board mm
  W->>G: at most one new dart
  G->>L: dart.thrown (source: auto)
  L-->>G: new score, called out loud
```

With the autoscorer off, the player enters the dart and the rest is the same.
When a visit is over, the **pull-out phase** waits for an empty board before
reading again.

### Two devices

The laptop is the hub: it holds the game, runs the model and shows the score.
The phone only sends video, and a full-size photograph when asked. See
[Pairing](design/pairing.md).

## 7. Deployment

```mermaid
flowchart LR
  push[push to main] --> check[checks:<br/>types, tests, build]
  check --> pages[Cloudflare Pages:<br/>app + newest model]
  check --> worker[Cloudflare Workers:<br/>migrations, then code]
  rel[Publish model workflow] --> check
```

- The site is <https://treblewise.pages.dev/>. The old address,
  <https://fre0grella.github.io/treblewise/>, leads there
  (`apps/web/old-address/`). A red check never reaches either.
- The deploy downloads the newest `model-*` release, checks it against its model
  card and writes `models/manifest.json`. The app checks the SHA-256 again.
- A new version waits until the player presses "Reload", never mid-match.
- The app works in full with the Worker down.

## 8. Cross-cutting concepts

### The event log

Events are added at the end, and undo removes the last one. Nothing is edited in
place.

```ts
type DartThrown = {
  type: 'dart.thrown'
  id: string; ts: number
  pos?: { x: number; y: number }   // mm from the centre, +x right, +y up
  hit: { sector: number; ring: Ring; value: number }
  source: 'manual' | 'voice' | 'auto'
  confidence?: number              // autoscorer only
  frameRef?: string                // the stored photo, if kept
}
type DartCorrected = { type: 'dart.corrected'; id: string; ts: number
  target: string; hit: Hit; pos?: Point; source: 'manual' | 'voice' }
type MatchEnded = { type: 'match.ended'; id: string; ts: number }
```

- **Derived, never stored:** legs, sets, busts, whose throw it is, who won,
  averages. They cannot disagree with the darts, and fixing a statistics bug
  fixes the history too.
- **`pos` is optional:** the keypad gives a score with no position. A tap on the
  board gives a position less exact than the camera's; `source` tells them apart.
- **A correction keeps the original reading.** That gives undo, a live accuracy
  figure (corrections ÷ auto darts) and a labelled training sample.

### Storage

IndexedDB, with an in-memory fallback when the browser blocks it.

| Store | Contents |
| --- | --- |
| `matches` | One record per match: its settings and whole event log |
| `settings` | Caller, entry mode, camera and photo choices, sent contribution IDs |
| `profiles` | The players who live on this device |
| `frames` | Labelled photos with their calibration, only if "Keep photos" is on |

### Players

A **profile**'s ID is fixed when it is made and never derived from the name
again, so a rename keeps the history. A **guest** lasts until the tab closes, is
scored normally and is never in the statistics.

### State and screens

- Vue 3 and strict TypeScript, Pinia for state, Vue Router with real paths. Each
  screen loads when first opened.
- Logic that outlives a render (board watcher, game visit, marking session) is
  in plain modules with no framework, wrapped by a small composable.
- No component library.
- On the board, a lens rises above the finger and never moves relative to it: a
  treble is about six pixels wide on a phone.

### Language

English only today. Strings, phrases and number words are data, one file per
locale, never glued together in code.

### Testing

| What | How |
| --- | --- |
| `packages/core` | Vitest: board mapping, busts, finishes, checkouts, geometry on a synthetic camera |
| `apps/web` | Vitest and Testing Library; the camera modules run on synthetic thumbnails and a fake model |
| `apps/contributions` | Vitest with a fake bucket and ledger |
| `apps/api` | Vitest with fake sockets and Node's SQLite |
| `ml/` | pytest, and a fixture that holds the TypeScript decoder to the Python one |
| Model accuracy | Not a unit test: an evaluation on held-out photos, see [the gate](design/autoscorer.md#evaluation-and-the-gate) |

## 9. Decision log

System-level decisions. Newest last.

| Date | Decision | Why | Rejected |
| --- | --- | --- | --- |
| 2026-09-22 | AGPL-3.0 | The scorer stays open even when someone hosts it | Permissive licences |
| 2026-09-22 | Append-only event log, all else derived | State cannot contradict the darts | Stored scores and averages |
| 2026-09-22 | Every dart keeps its position | Heatmaps, grouping, aim map and training data need it | Storing "T20" |
| 2026-09-22 | ONNX Runtime Web | Runs any PyTorch export, in every browser | TensorFlow.js, LiteRT, OpenCV.js |
| 2026-09-22 | Warp the photo before detecting | The model sees one geometry, so it needs less data | Detecting in the raw photo (DeepDarts) |
| 2026-09-22 | No Ultralytics weights shipped | They carry AGPL and would block an app store release | YOLO as the shipped model |
| 2026-09-23 | Pair by QR code, with no server | Works on a hotspot with no internet; nobody in the middle | Signalling server, Bluetooth |
| 2026-10-03 | Autoscoring is opt-in and marked experimental before the gate is met | Real play shows how good it is | Waiting for the gate |
| 2026-10-04 | Vue 3, Pinia and Vue Router | The maintainer knows Vue best, and it is lighter (#12) | Staying on React |
| 2026-10-10 | Recorded caller clips; browser speech for names only | Same voice everywhere, and offline | `speechSynthesis` alone, a speech model in the page |
| 2026-10-30 | Find the board with classical vision | No training data needed, and measured on the wires themselves | A trained board-pose model, kept as a fallback for boards in other colours |
| 2026-12-01 | Photos go to R2 behind a Worker, and the home server pulls them | Nothing at home is exposed, and a budget stops any bill | Nextcloud, GitHub runners |
| 2026-12-09 | Contributions do not expire in R2 | Collecting is rare, and the storage cap bounds them | 30-day expiry |
| 2026-12-22 | Retraining ends in a draft release that a person approves | A new model can be worse, and the held-out set is small | Publishing every new model by itself |
| 2026-12-22 | One account per person, optional; the device keeps its player list | In-person play stays quick, and each match can reach the people who played it ([design](design/accounts-and-sync.md)) | An account per household, everyone signing in at the board |
| 2026-12-22 | Whole finished matches sync, newest copy wins | One device scores a match, and undo does not survive a merge | CRDT, merging event logs |
| 2026-12-22 | Move to `treblewise.pages.dev`, a domain at release | Its own storage and a safe session cookie, for free | Staying on `github.io` |
| 2026-12-22 | Online matches need paired mode, with video straight between the two computers | Seeing the friend throw is the point, and direct video is free ([design](design/remote-matches.md)) | Scores only, all video through a server, one phone at each board |
| 2026-12-22 | Both computers hold an online match; the server passes darts on in order and stores none | Survives a drop, works without a direct path, almost nothing to store | The server holds the match, darts sent only over the direct path |
| 2026-12-23 | Friends and account sit in the top right of every page but a match; requests wait in the friends panel, with no notifications | One place for everything about people, and a match is never interrupted ([design](design/accounts-and-sync.md)) | A bell, entries in the menu |
| 2026-12-23 | The relay is counted before it is given, over any 31 days, and the real usage is read every minute | Cloudflare has no spending limit of its own ([design](design/remote-matches.md)) | A monthly count, no relay |
| 2026-12-23 | Who is online and invites go through one Durable Object that stores nothing | Instant, within the free plan, and nothing kept about when people play ([design](design/remote-matches.md#friends)) | Asking the server every few seconds, push notifications |
| 2026-12-22 | The video relay has our own monthly cap, below the free 1,000 GB | Cloudflare documents no spending limit | No relay, a relay with no cap |
| 2026-12-22 | The core stays free with no limits, and nothing is sold for now | Players should be able to rely on it, and the camera must meet its accuracy goal first | Limits on free play |

## 10. Risks and technical debt

| Risk or debt | Effect | What we do |
| --- | --- | --- |
| The model is below its gate | Wrong darts in a game | Opt-in, one-tap correction, more photos (#33) |
| The tip model runs on the UI thread, on one WASM thread | Can freeze the screen while a dart is read, most of all on a phone alone | Measure it, then move it to a Worker |
| Speed on real phones has not been measured | The latency gate cannot be judged | Same work |
| The app never asks when it is unsure | A low-confidence dart is scored like any other | Not built |
| Settle thresholds are reasoned, not measured | A dart missed, or a needless photo | The capture lab shows both numbers live |
| A dropped phone needs pairing again | An interruption in a match | Reconnecting without a new scan is not built |
| Data lives on one device | Clearing the browser loses it | [Accounts and sync](design/accounts-and-sync.md), approved, not built |
| Few network pairs tested for direct video | The relay may be needed more often than the 10 to 25% others publish | Test with more pairs; the cap holds either way ([remote matches](design/remote-matches.md)) |
| Trademark search not done | The name might have to change | Before anything is sold |

## 11. Glossary

The project's own terms are in [CONTEXT.md](../CONTEXT.md). Technical ones used
here:

| Term | Meaning |
| --- | --- |
| Homography | The 3×3 matrix that maps the board's plane to the photo's pixels |
| Hub | In paired mode, the laptop that runs the game |
| PCS | Percent correct score: visits whose total is exactly right |
| Shadow mode | The model proposes, the player scores, and the two are compared |

## Design docs

One per main module: [accounts and sync](design/accounts-and-sync.md) ·
[autoscorer](design/autoscorer.md) ·
[automatic calibration](design/auto-calibration.md) ·
[camera screens](design/camera-screens.md) ·
[game modes](design/game-modes.md) · [pairing](design/pairing.md) ·
[photo contributions](design/photo-contributions.md) ·
[remote matches](design/remote-matches.md) ·
[statistics](design/statistics.md) · [voice](design/voice.md)
