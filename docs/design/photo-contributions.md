# Photo contributions

Status: **implemented** (2026-12-09), approved 2026-12-01; revised after a review
with the maintainer on 2026-12-09 (see *Decisions*). Issue #33.

Players send labelled photographs of their board so the tip model can be
retrained on more boards and cameras. Issue #33 proposed a Nextcloud file drop.
This design replaces that with a **Cloudflare R2 bucket behind a small Worker**,
and the **home server pulls** the contributions down and trains on them. It
follows BottleCount's cover photos (BottleCount ADR 0007), especially the
budget that keeps R2 inside its free tier.

## Goals and non-goals

Goals:

- A **"Contribute your photos"** flow in the app: consent, anonymise on the
  device, one button to send. No file to save and drop somewhere by hand.
- **It can never cost money.** R2 has no spending cap, so the Worker keeps one:
  every operation R2 bills comes out of a daily budget first and is refused once
  that budget is spent. The cap stays in place whatever happens to traffic.
- **Nothing is exposed at home.** No open ports, no tunnel, and no secrets in
  GitHub that could reach the home server.
- **The bucket is a mailbox, not an archive.** Contributions stay in R2 only
  until the home server has pulled them, then they are deleted.
- **Collecting is one command** on the home server, which pulls, checks and
  files every contribution waiting. Training stays by hand on the home server's
  GPU, and publishing a model stays a manual step, as it is today
  (`model-release.yml`). A timer and automatic retraining come later, once
  contributions are actually coming in.

Non-goals:

- Training on GitHub's runners. They have no GPU, a job stops after 6 hours,
  and treblewise is a public repository, so its logs and artifacts are public
  too. One debug line or `upload-artifact` would publish contributors' photos.
  `model-release.yml` already promises that the data never leaves the training
  machine, and this keeps that promise.
- Publishing the dataset. Contributors grant the right to train on their photos
  and publish the model, nothing more (see *Consent*).
- Accounts or sign-in. A contribution is anonymous apart from its ID.
- Reviewing photos in a web UI. They are checked at home by the trainer's own
  validation.

## The app stays browser-only

The Worker is used only for sending a contribution. Playing, scoring,
calibration, statistics and the capture lab never call it, and work exactly as
they do now with the Worker down, deleted or never deployed. If `POST
/contributions` cannot be reached, the app offers the zip to save instead (the
capture lab's export as it is today), so contributing still works by hand.

Any upload needs some server to receive it. Issue #33's own proposal used a
Nextcloud server at home. The Worker is the smallest such server, and it keeps
the home server off the internet.

## Overview

```mermaid
flowchart LR
  subgraph Phone["Player's browser"]
    A[Capture lab frames] --> B[Crop to board square<br/>re-encode, drop EXIF]
    B --> C[zip + consent.json]
  end
  C -- "POST /contributions" --> W[Contributions Worker]
  W -- "spend from budget" --> D[(D1: ledger + r2_usage)]
  W -- put --> R[(R2: treblewise-contributions<br/>EU jurisdiction)]
  subgraph Home["Home server (GPU)"]
    T[by hand<br/>timer later] --> P[treblewise_ml.collect]
    P --> V[capture_export validation]
    V --> O[ml/data/contrib/*.zip]
    O --> RT[train by hand]
  end
  P -- "GET /admin/pending<br/>GET + DELETE /admin/contributions/:id" --> W
  RT -. "manual: Publish model workflow" .-> GH[GitHub release + deploy]
```

## Interfaces and data contracts

### The contribution zip

This is the zip `exportFrames` already writes, in the trainer's format, with
two changes:

- every image is the **board-square crop** (`vision/crop.ts`), scaled to at
  most 1024 px across and re-encoded as JPEG through a canvas. The crop leaves
  out the room around the board. (Frames come from a canvas already, so they
  never carried EXIF.) The marks and the homography are moved into the crop's
  coordinates; the trainer warps every photo to a 512 px square anyway;
- `note` (free text) is left out. `ts` becomes relative to the first frame:
  the trainer only uses the gaps between frames, not the time of day.
  `matchId` stays, it is a random ID;
- a `consent.json` at the root:

```json
{
  "id": "c_7K2MQP4X9DNR",
  "terms": "contrib-terms-v1",
  "agreedAt": "2026-12-01T18:04:00Z",
  "adult": true,
  "app": "1.14.0",
  "model": "tips-v2"
}
```

The ID is made on the device and shown to the contributor, who quotes it to
ask for deletion. It is also the object key, so the server never has to look
anything up to find a contribution.

### Worker routes

| Route | Who calls it | What it does |
| --- | --- | --- |
| `POST /contributions` | the app | Stores one zip. 201 `{id}`; 403 no valid Turnstile token; 413 too big; 415 not a zip; 429 rate limit; 503 today's budget is spent; 507 bucket full. |
| `GET /admin/pending` | home server | Lists the contributions waiting, read from **D1, not R2** (an R2 listing is billed as a Class A operation). |
| `GET /admin/contributions/:id` | home server | Streams one zip. Each read is one Class B operation, so it is spent from the budget. |
| `DELETE /admin/contributions/:id` | home server, maintainer | Deletes the object, then its ledger row. Deletes are free in R2 and are never refused. Also used for withdrawal requests. |

The `/admin` routes need `Authorization: Bearer <ADMIN_TOKEN>`, a Wrangler
secret that only the home server holds. It is compared in constant time.
`POST /contributions` sends CORS headers for the app's origin only.

### D1 schema

The ledger and usage table are copied from BottleCount's migration 0007:

```sql
-- What the bucket holds: SUM(bytes) is the storage in use, with no R2 listing.
-- A row is written before its object and removed after it, so the ledger may
-- over-count for a moment but never under-counts.
CREATE TABLE contributions (
  id        TEXT PRIMARY KEY,
  bytes     INTEGER NOT NULL,
  stored_at TEXT NOT NULL
);

-- Operations spent per UTC day, by kind: 'write' (Class A), 'read' (Class B).
CREATE TABLE r2_usage (
  day   TEXT NOT NULL,
  kind  TEXT NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (day, kind)
);
```

## Design

### The budget (copied from BottleCount)

`spend(kind, day, limit)` is BottleCount's single statement, unchanged: the
first operation of the day inserts 1, and each later one adds 1 only while the
count is under the limit. Above the limit no row comes back, which means
"spent". If the ledger cannot answer, the request is refused, because a budget
that cannot be checked counts as spent.

Daily rather than monthly limits, for the same reason as BottleCount:
Cloudflare bills from the account's billing date, not the calendar month, and
31 days of a daily limit always fit in one bill.

**R2's free tier belongs to the whole account, not to each bucket.** Treblewise
shares the account with BottleCount (decision, 2026-12-01), so the two budgets
must add up to less than the allowance:

| R2 per month (free) | BottleCount (`R2_BUDGET`) | Treblewise (`CONTRIB_BUDGET`) | Both, 31 days |
| --- | --- | --- | --- |
| 10 GB stored | 4 GB | **5 GB** | 9 GB |
| 1M Class A (writes) | 500/day | **100/day** | 18,600 |
| 10M Class B (reads) | 30,000/day | **300/day** | 939,300 |

The storage cap counts what is held at any one moment. R2 bills the average
over the month, so this errs on the safe side. The bucket is emptied whenever
the home server collects, so 5 GB is room for weeks between collections.
(Changed on 2026-12-09 from 2 GB, with BottleCount lowered from 5 GB to 4 GB.) BottleCount's README gets
a line saying that its budget shares the account with treblewise. Raising
either side then means checking the other.

Other limits, all of which **refuse requests rather than bill** on Workers
Free:

- Workers Free, 100,000 requests a day for the whole account: one contribution
  is one request, and the nightly pull is a few hundred.
- D1 Free: each upload writes two rows (ledger and usage). That is far below
  100,000 rows a day.

As a second line of defence, a Cloudflare billing notification is set up on the
account, so any charge at all sends an email the same day.

### Upload limits and abuse

The endpoint is public, and its URL ships in the app's code, so assume anyone
can call it. What protects it is the budget plus validation, not secrecy:

- **At most 25 MB per zip.** The body is read a chunk at a time, so a false
  `content-length` cannot get past the limit (as BottleCount does).
- **It must start with the zip signature** (`PK\x03\x04`), whatever the
  content type claims. The zip is not unpacked on the Worker, which would cost
  CPU time. Full validation happens at home.
- **Turnstile** (free): the Send step runs a managed widget, and the Worker
  checks its token with `siteverify` before reading the body. No valid token
  is a 403. Development and tests use Cloudflare's published test keys.
- **A per-IP rate limit:** 5 uploads a minute, using the Workers `ratelimit`
  binding as BottleCount's invite links do.
- **The ID must match `^c_[0-9A-Z]{12}$`,** and an ID that is already stored is
  refused, so one upload can't overwrite another.

At worst, junk fills today's 100 uploads and the real contributors try again
tomorrow. Nothing is billed.

### The bucket

- `treblewise-contributions`, created with `--jurisdiction eu`, so the photos
  stay in the EU. The consent screen says so.
- Key: `contrib/<id>.zip`.
- No lifecycle rule: contributions wait until they are collected, which may be
  rare while few come in. The storage cap bounds the wait: once it is full,
  uploads get 507 and players keep their photographs. (A 30-day expiry was
  tried and removed on 2026-12-09: it would lose contributions between rare
  collections, and leave the ledger counting objects R2 had deleted.)

### Pulling at home

`python -m treblewise_ml.collect`, run by hand on the home server for now:

1. `GET /admin/pending`. Only the D1 ledger is read, so nothing is spent from
   the R2 budget. Everything waiting is pulled, however little.
2. For each pending contribution: download it, validate it with
   `capture_export.py` (marks against homography and score), then move it into
   `ml/data/contrib/accepted/` or `ml/data/contrib/rejected/` with the reason.
   Delete it from R2 only after it is written to disk.
3. Rejected ones stay in `rejected/` until I have looked at them, then I delete
   them: that catches bugs in the validation as well as junk.
4. Training and publishing stay as they are today, by hand. In training, the
   **contribution ID is the group** for the split, so a whole contribution
   lands in train, val or test, and about 1 in 5 is held out: the model card
   reports accuracy on boards that aren't mine.

Since 2026-12-22 `ml/retrain.sh` on the home server does all of it with one
command: collect, train, compare with the live model on the same held-out
photographs, and leave a **draft** release. Publishing stays a person's
decision (`publish --approve`), because a new model can be worse and the
held-out set is still small. It needs a GitHub token on the server, limited to
this repository's contents. A systemd timer may come later.

The home server makes outbound HTTPS calls only. No port opens, and no tunnel
or GitHub runner is involved.

### The flow in the app

1. **Settings → Contribute your photos** (next to the capture lab's export),
   shown only once there are labelled frames. It also lists the IDs and dates
   of past contributions (IDs only, no photos), to quote for withdrawal.
2. **The consent screen.** The box starts unticked. The screen says:
   - who receives the photos: Marco Galeri, freogrella@gmail.com (also on the
     privacy page);
   - the purpose: training the tip model, which is published with the app;
   - what is sent: board-square crops and marks, nothing else;
   - where they are kept and for how long: Cloudflare R2 in the EU until
     collected, then on the maintainer's own server for as
     long as they are used for training, reviewed once a year. Contributions
     that fail the checks are deleted;
   - the licence: the right to train on them and to publish models trained on
     them. The photos themselves are never published;
   - withdrawal: email the ID and the contribution is deleted. A model that was
     already published cannot unlearn it, but the next model will not include
     it;
   - an 18+ declaration.
3. **Preview** of the crops. To leave a frame out, delete it in the capture lab
   first.
4. **Send**, after Turnstile. Frames go in **parts of at most 25 MB**, each its
   own contribution with its own ID: a Worker request has a 100 MB ceiling,
   the zip is built in the phone's memory, and a failed part is all that is
   sent again. A part's frames are **deleted from the device only once the
   Worker has confirmed that part** (201), so a failure part-way loses nothing
   and sends nothing twice. On a 503 or 507 it says "the inbox is full today,
   try again tomorrow". If the Worker or Turnstile can't be reached, it offers
   the zip to save instead.
5. **Done**, with the IDs ready to copy (and kept in the list).

## Alternatives

| Alternative | Why not |
| --- | --- |
| Nextcloud file drop (issue #33's proposal) | It needs a public share, a tunnel to the home server and CORS at the reverse proxy, and the home server takes the junk directly. R2 keeps the home server private. |
| Train on GitHub-hosted runners | No GPU, 6 hours per job, and photos on GitHub's machines in a **public** repository where logs and artifacts are public. |
| GitHub self-hosted runner at home | GitHub advises against them for public repositories: a workflow change in a pull request can run code on the home server. The timer does the same job without that risk. |
| GitHub Action pushes to home through a tunnel | Photos pass through GitHub, and it needs a tunnel and an Access service token: the most moving parts and the most secrets. |
| The browser uploads straight to R2 with a presigned URL | Signing still needs a Worker, and the upload would skip the ledger's byte count. |
| Store the zips in D1 | A database on Workers Free is capped at 500 MB, and storage there costs 50 times R2's price (BottleCount ADR 0007). |

## Where the code goes

- `apps/contributions/`: the Worker (plain `fetch` handler, no framework, four
  routes), `wrangler.jsonc`, `migrations/`, and `tests/` mirroring `src/`
  (fake bucket and fake ledger, as in BottleCount's `tests/support`).
- `packages/core/`: the contribution ID and the `consent.json` type, shared by
  the app and the Worker.
- `apps/web/`: the consent screen, the preview and the sender. The zip still
  comes from `exportFrames`.
- `ml/treblewise_ml/collect.py` and `ml/tests/test_collect.py`. The systemd
  unit and timer come later.
- `.github/workflows/deploy.yml`: one more job that runs `wrangler deploy` and
  the D1 migrations on pushes to `main`. It needs a `CLOUDFLARE_API_TOKEN`
  secret, scoped to Workers, D1 and R2 for this account only, and never
  available to pull requests.

## Testing

- **Worker** (Vitest, fakes): every refusal (403, 413, 415, 429, 503, 507, a
  duplicate ID, a bad token); the budget at limit − 1, at the limit and on a new
  day; the ledger row written before the put and removed when the put fails;
  `pending` never touching R2.
- **`spend`** against real SQLite through `wrangler dev`, since the
  single-statement upsert is the part that keeps us off a bill.
- **App:** the crop moves the marks and the homography correctly; the split
  keeps parts under 25 MB; a part's frames are deleted only after its 201, and
  a failed part keeps its frames; the consent screen cannot send until the box
  is ticked.
- **Collect** (pytest): with the Worker mocked, it deletes only what it wrote,
  and a rejected zip still leaves R2 but lands in `rejected/`.
- **By hand, once:** a real contribution goes from the phone through R2 to the
  home server, then a draft release.

## Decisions (2026-12-01)

- R2 behind a Worker instead of the Nextcloud file drop.
- The home server pulls (by hand at first, a timer later). No GitHub Action
  touches the data.
- The same Cloudflare account as BottleCount, on Workers Free, and the R2
  budgets split as in the table above.
- Training runs on the home server's GPU (Linux), and publishing stays manual.
  `retrain.ps1` moves into `treblewise_ml.retrain`.
- Licence: train and publish models only. The photos are never published.

These go into the arc42 decision log when the docs move to
`docs/architecture.md`.

## Decisions (2026-12-09)

Settled in a review with the maintainer, before building:

- First build: the Worker, the app's flow and `collect`, run by hand. The
  timer, `treblewise_ml.retrain` and automatic retraining wait until
  contributions come in.
- No minimum batch: `collect` pulls everything waiting.
- Controller: Marco Galeri, freogrella@gmail.com.
- Retention at home: as long as contributions are used for training, reviewed
  once a year; rejected ones deleted once looked at. Withdrawal by email,
  handled by hand.
- The contribution ID is the split group: whole contributions are held out.
- Turnstile on the upload, on top of the rate limit and the budget.
- Sends split into 25 MB parts; a part's frames are deleted once it is
  confirmed; the app keeps the list of contribution IDs.
- The Worker deploys from `deploy.yml`, as designed.
