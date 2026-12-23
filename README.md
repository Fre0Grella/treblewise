<p align="center">
  <a href="https://treblewise.pages.dev/">
    <img src="docs/assets/banner.svg" alt="treblewise: darts, scored properly" width="100%">
  </a>
</p>

<p align="center">
  <a href="https://treblewise.pages.dev/"><img alt="Play it in your browser" src="https://img.shields.io/badge/play-in_your_browser-c0182f?style=for-the-badge"></a>
  <a href="LICENSE"><img alt="License: AGPL-3.0" src="https://img.shields.io/badge/license-AGPL--3.0-00713c?style=for-the-badge"></a>
  <a href="https://ko-fi.com/freogrella"><img alt="Support on Ko-fi" src="https://img.shields.io/badge/ko--fi-support-eacf75?style=for-the-badge&logo=ko-fi&logoColor=15130f&labelColor=15130f"></a>
</p>

<p align="center">
  <b><a href="https://treblewise.pages.dev/">Play it</a></b> ·
  <a href="#what-comes-next">Roadmap</a> ·
  <a href="#documentation">Docs</a> ·
  <a href="CONTRIBUTING.md">Contributing</a>
</p>

A web app for playing darts: X01 scoring, a spoken caller, checkout help, deep
statistics, and a camera autoscorer that reads the board and scores your darts
for you, all running in the browser on a phone or a laptop.

<p align="center">
  <img src="docs/assets/screenshot.png" alt="The treblewise landing page on a laptop and a phone" width="100%">
</p>

## Features

| | |
|---|---|
| 🎯&nbsp;**X01** | 301 → 1001 · straight, double, triple or master in and out · legs and sets · 1–8 players · a checkout route on every finishable score, following the out rule · every dart can be undone. |
| 👆&nbsp;**Board&nbsp;input** | Tap where the dart landed (a magnifying lens rises offset from your finger, so a treble is hittable on a phone screen) or tap its number. A tapped dart keeps its **position in board millimetres**, not just `T20`. |
| 🔊&nbsp;**Caller** | Every visit called out loud from ~440 recorded clips, the delivery rising with the score up to the 180. One MP3 pack with a byte-range index, fetched on the first tap; player names go through `speechSynthesis`. |
| 📈&nbsp;**Statistics** | Classical: 3-dart and first-9 average, checkout %, darts at double, a per-double table, scoring bands, the session trend. Positional: a heatmap, grouping along and across the sector, what happens when you go at your number, and an **aim map** built from your own spread. |
| 📷&nbsp;**Autoscorer** | The camera reads each dart as it lands and proposes the score; you correct the odd one, and each correction is a labelled training sample that makes the next model sharper. |
| 📱&nbsp;**Phone&nbsp;+&nbsp;laptop** | The phone is only a camera, the laptop runs the game. WebRTC, with the handshake carried by QR codes both ways: no signalling server, and it works on a hotspot with no internet. No webcam? A 103-character code instead. |
| 🔒&nbsp;**Local&#8209;first** | Everything lives in IndexedDB on your device, and works with no account. Sign in only if you want your matches on all your devices. The photos you label stay there until you export them. |

## Quick start

```bash
npm install
npm test          # core rules + geometry
npm run dev       # app on http://localhost:5173
```

## How it works

### Every dart is an event

A match is an append-only log of darts and their corrections, and every dart
keeps where it landed, in millimetres on the board. Legs, sets, busts, whose
throw it is and who won are **folded from the log, never stored**, so they
cannot disagree with the darts, and a fixed statistics bug fixes your history
too. Positions are what make the positional statistics possible at all.

### The autoscorer pipeline

```
camera ──▶ change gate ──▶ rectify ──────▶ detect tips ──▶ reconcile ──▶ score ──────▶ propose
           64×64 grey      homography,     heatmap model,   which tip     mm → polar    call it;
           board crop:     board to a      128² grid at     is new since  → sector      you can
           still + changed 512² top-down   stride 4         the last one  and ring      correct it
```

- **One dart at a time.** Each dart is read as it lands, so dart 3 cannot hide
  dart 2's tip: dart 2 was already locked in.
- **Rectify first.** The model only ever sees one geometry (board filling the
  frame, 20 at the top), so camera angle and distance stop being things it has to
  learn.
- **In the browser.** ONNX Runtime Web on WebAssembly, loaded only when you
  switch proposals on. The model is checked by SHA-256 against its release
  manifest, so the app runs exactly the file that was evaluated, or nothing.
- **Calibration** is automatic: the app finds the board from its red and green
  beds and its wires, you check it, and it follows the board between visits.

### Stack

| | |
|---|---|
| `packages/core` | Pure TypeScript, no DOM, no I/O: board geometry, X01 rules, checkout routes, statistics, homography. Tested with Vitest. |
| `apps/web` | Vue 3 (`<script setup>`), Vite 7, strict TypeScript checked by `vue-tsc`, Pinia, Vue Router. No component library. |
| `ml/` | Python: dataset loading, PyTorch training, evaluation against the accuracy gate, ONNX export. Weights are release artefacts, never committed. |
| Deploy | Static, on GitHub Pages; the tests gate every deploy. |

## What comes next

| | | |
|:-:|---|---|
| 🟢 | **Now** | **Scoring, the caller, statistics and the camera.** All working today. The camera scores a match by itself: it reads each dart, calls it, and you correct the odd one it gets wrong. It installs as an app on a phone or a computer, and after one visit plays a whole match with no connection. |
| 🟢 | **Shipped** | **Automatic board calibration.** The camera finds the board by itself, instead of you tapping four points on it. |
| 🟢 | **Shipped** | **More games, and training.** Cricket, around the clock, Shanghai and Killer, and three drills: Bob's 27, Halve-it and Count-up. |
| 🟡 | **Next** | **Improve the autoscorer accuracy.** Taught on more real boards, lights and throws, so the camera reads more darts right and you correct fewer. |
| ⚪ | **Later** | **Cloud sync with your Google account.** Sign in to keep your matches and statistics on every device. Only if you want it: without it, everything stays on this one. |

Plans, not promises. The work itself is in the
[issues](https://github.com/Fre0Grella/treblewise/issues).

## Documentation

| Doc | What's in it |
|---|---|
| [Architecture](docs/architecture.md) | The overview: goals, building blocks, runtime, deployment, the decision log, known debt. Start here. |
| [Accounts and sync](docs/design/accounts-and-sync.md) | Approved, not built: who an account is for, what syncs, the cost. |
| [Autoscorer](docs/design/autoscorer.md) | The pipeline, the tip model, the data, the accuracy gate. |
| [Automatic calibration](docs/design/auto-calibration.md) | How the board is found in a photo. |
| [Camera screens](docs/design/camera-screens.md) | The capture lab and the match's camera badges. |
| [Game modes](docs/design/game-modes.md) | Every game and drill, with its rules. |
| [Pairing](docs/design/pairing.md) | Phone as camera, laptop as brain. |
| [Remote matches](docs/design/remote-matches.md) | Approved, not built: playing a friend online with live video, the cost. |
| [Statistics](docs/design/statistics.md) | Every stat, with its formula. |
| [Voice](docs/design/voice.md) | The caller, and the plan for scoring by voice. |
| [Photo contributions](docs/design/photo-contributions.md) | How labelled photos are sent and collected. |
| [Licensing & data](docs/licensing-and-data.md) | What may and may not be used here. Read before importing anything. |

## License

[AGPL-3.0](LICENSE). The scorer and the autoscorer stay free and open source,
including for anyone who runs them as a service.

Caller voice: Chatterbox by Resemble AI. The wordmark is drawn from Barlow (SIL
OFL 1.1).

<p align="center">
  <a href="https://ko-fi.com/freogrella">☕ Buy me a coffee on Ko-fi</a>
</p>
