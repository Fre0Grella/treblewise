# Accounts and cloud sync

Status: **approved** 2026-12-22. **Implemented** 2026-12-23. The study for issue #60.

A player signs in and finds their matches on every device, including those
scored on a friend's phone. The app still works with no account and no
connection.

## Goals and non-goals

Goals:

- **Playing in person stays as quick as today.** The device keeps its list of
  players; nobody signs in to start a match.
- **An account is optional**, and belongs to one person.
- **Offline first.** The app reads and writes IndexedDB. The server holds a copy.
- **It survives a lost phone or a cleared browser.** Safari deletes a site's
  storage after 7 days of use without a visit, unless it is on the home screen.
- **It cannot run up a bill**, or use up the quota of the other projects in the
  same Cloudflare account.

Non-goals: remote matches (#61), moving a match in progress to another device,
public profiles, search by name, rankings, phone push notifications.

## What others do

From their FAQs and store pages, read on 2026-12-22; the apps were not tried.

| App | Without an account | With an account |
| --- | --- | --- |
| [DartCounter](https://dartcounter.net/faq) | Basic scoring | Saved games, statistics, online play. A match between two accounts is saved in both |
| [Autodarts](https://docs.autodarts.io/how-to-play/lobby-settings/) | Not found | At one board, each person joins with their own account by scanning a QR code |
| [The Darts App](https://apps.apple.com/app/id6822507074) | You can play | Games already played move into the account |

## Who is who

| | Where they live | Statistics | Can become an account |
| --- | --- | --- | --- |
| **Temp** | This session only | No | No |
| **Guest** | The device's list | On this device | Yes, by claiming |
| **Friend** | The device's list, linked to an account | On this device, and in their account | Already is |

Signing in asks "which player is you?" and uploads the device's finished
matches.

### Two ways to link a player

Both need the two people to be signed in, once. After that it works offline.

| | Claim | Friend |
| --- | --- | --- |
| When | Luca has played on Marco's phone and now signs up | Luca already has an account |
| How | Marco opens the guest "Luca", Connect; Luca scans the QR or types the code | Luca shares a link, QR or code; Marco opens it, says which guest Luca is, and Luca accepts |
| Past matches | Go to Luca's account | None |
| New matches | Accepted by themselves | Luca is asked |

A code works once and expires after 7 days. An account can be only one player of
a list, as one person cannot hold two places in a match.

### A match scored on someone else's phone

```mermaid
flowchart TD
  A[Marco's phone scores a match with Luca] --> B[In Marco's history at once]
  A --> C{Luca's rule for Marco}
  C -- always --> E[In Luca's history and statistics]
  C -- ask --> D[Luca's app: Marco logged a match with you]
  C -- blocked --> F[Not linked]
  D -- Accept, or Always accept --> E
  D -- Refuse --> F
```

- Until Luca accepts, the match does not count for him.
- A refused match stays in Marco's history with Luca's name on it. The app does
  not tell Marco.
- Luca can change the rule, or unlink, at any time.
- What waits is in the friends panel (top right, `FriendsPanel.vue`), one line
  per person who scored. The panel holds friends (with an account) and guests
  (without); a person is in one of the two.
- A friend request comes first: the matches of someone not yet accepted wait
  behind it (`contacts.rule = 'asked'`). Refusing removes the link both ways.

## What syncs

| Item | Syncs | Rule |
| --- | --- | --- |
| Finished match | Yes | Only the account that scored it can correct it; the newest copy wins, and reaches everyone who has it |
| Deleting a match | Yes | Leaves your history only. Erased from the server when nobody has it |
| Player list | Yes, between your own devices | The later change wins |
| Match in progress, photos, calibration, settings | No | |

**Whole matches, not single darts.** Merging event logs does not fit: undo
removes the last event, so a merge would bring it back. A match is scored on
one device, so conflicts are rare: the same match corrected on two of your
devices while both were offline. One correction is then lost.

```mermaid
sequenceDiagram
  participant A as Marco's phone
  participant W as Worker
  participant D as D1 (EU)
  participant B as Luca's phone
  A->>A: match ends, saved in IndexedDB, marked "to send"
  A->>W: PUT the match
  W->>D: store it once, with who is in it
  Note over A,W: offline: it stays marked and goes later
  B->>W: on opening: what is new since number 41?
  W-->>B: matches, and notices to answer
```

## The address

| | `github.io` (today) | `treblewise.pages.dev` | Own domain |
| --- | --- | --- | --- |
| Cost | Free | Free | Yearly fee |
| Storage apart from the maintainer's other projects | No, five sites share it | Yes | Yes |
| Session cookie scripts cannot read | No, Safari blocks cookies between two sites | Yes | Yes |
| Name and logo on Google's sign-in page | Doubtful | Doubtful | Yes |

**Decided:** `pages.dev` now, a domain at release. The app and the API share
one address: Pages serves the app and passes `/api` and `/auth` to the Worker,
as BottleCount and maraffometro do.

**Saved matches do not follow a change of address.** The old address became a
redirect once its only player had moved with the backup file (2026-12-23). The
move to the domain, with more players, needs a page that says "move my data".
Photos move with the zip export. An app on the home screen must be installed
again.

Pages refuses files over 25 MiB. The largest today is 14 MB. Of the WebGPU
runtimes that #66 may want, two are over (25.5 and 27 MiB) and one fits (16).

## Sign-in

Google only at first; passkeys and email links can come later. No passwords. We
store Google's account id, the email and the name the player chooses. The
session is a random token, stored hashed, so signing out or deleting the account
ends it at once.

## Interfaces and data contracts

A new Worker, `apps/api`, with its own D1 database created with
`--jurisdiction eu` (it cannot be set later). It stays apart from contributions,
which are anonymous.

| Route | Does |
| --- | --- |
| `GET /auth/google`, `POST /auth/logout` | Sign in, sign out |
| `GET /api/sync?since=N` | Matches, players and notices after N, in pages |
| `PUT`, `DELETE /api/matches/:id` | Store a match; take it out of your history |
| `PUT`, `DELETE /api/players/:id` | The same for a player on your list |
| `POST /api/codes`, `POST /api/codes/:code` | Make a claim or friend code; use one |
| `GET /api/people` | Friends and requests, by which rule, and how many matches of whom wait |
| `PUT /api/people/:id` | Accept a friend, set the rule (ask, always, blocked), answer the matches that wait |
| `DELETE /api/people/:id` | Refuse a friend, or stop being friends |
| `GET`, `PUT`, `DELETE /api/account` | Who is signed in; which player is them, whether friends see them online; erase everything |
| `GET /api/presence` | A socket: which friends are online, and invites ([remote matches](remote-matches.md#friends)) |

```sql
accounts (id, google_sub, email, name, created_at)
sessions (token_hash, account_id, expires_at)
players  (account_id, id, name, linked_account, updated_at, deleted, seq)
matches  (id, scored_by, updated_at, size, body)      -- body: gzipped, in base64, no player names
seats    (match_id, player_id, name, account_id, state)  -- waiting, accepted, refused
history  (account_id, match_id, seq, deleted)         -- what each account sees
contacts (account_id, other_id, rule)                 -- ask, always, blocked
codes    (code, account_id, player_id, expires_at)    -- player_id: a claim
```

The tables as built are in `apps/api/migrations/`. `body` is base64 text, a third bigger,
because D1 hands bytes over as a list of numbers, too slow for the 10 ms below.

- **What to send is found by comparing** the matches with what the server is
  known to have. **A deletion is sent only when the player asked for it**, so a
  browser that lost its storage cannot empty the account.
- **An online match is stored once per player**, under its id and seat.
- **The server never opens `body`.** That keeps it inside the 10 ms of CPU a
  free request gets, and a new game mode needs no server change. The app
  validates what it receives.
- **Names live in `seats`, not in `body`**, so deleting an account can replace
  them.
- **The server checks the rule in `contacts`**, never the phone's word, before a
  match reaches another account.

### Changes in the app

- **Player ids become random.** Today the id is the name (`marco`), so two
  different Marcos would become one person as soon as matches travel. Existing
  ids are replaced at the first sign-in, in the player list and the matches,
  teams included. When a second device signs in, the app lists the names found
  on both and asks "same person?".
- A match received from someone else has the reader's own player id put in their
  place, so statistics keep working as they do now.
- `storage/db.ts`: a "to send" mark, deletion markers, `updatedAt` on players.

## Cost

Measured on synthetic matches, gzipped, without the link to the photo
(`frameRef`):

| Match | Size |
| --- | --- |
| 2 players, 5 legs, 250 darts, camera | 16 KB |
| 8 players, 2,000 darts, camera | 124 KB (D1 allows 2 MB a row) |

Assumed for an active player: 3 such matches a week, 10 requests a day, about 12
rows written per match (indexes included). That is about **2.5 MB a year**. A
match shared by two accounts is stored once.

| Free-plan limit | Room for |
| --- | --- |
| **500 MB per database** | **about 200 player-years: the first limit reached** |
| 100,000 requests a day, all projects together | 10,000 active players a day |
| 100,000 rows written a day, all projects together | 8,000 matches a day |

| Active players, after one year | Data | Cloudflare per month |
| --- | --- | --- |
| 100 | 0.25 GB | $0 |
| 1,000 | 2.5 GB | $5 (Workers Paid minimum) |
| 10,000 | 25 GB | about $20, split over 3 databases (10 GB each at most) |

At 10,000 players that is about $0.002 per player per month, growing with the
history kept. If space runs short, rounding positions to 0.1 mm brings 16 KB
down to 10 KB.

### Budget guard

On Workers Free, D1 refuses requests over the limit and never bills. The guard
keeps one user, or this app, from using up what the others need:

- 20 MB per account (about 8 years at the pace above), 1 MB per match;
- new accounts and new uploads stop when the database reaches 400 MB;
- a daily budget of writes, as contributions have, and for each account a rate
  limit and its own daily share (2,000 calls, 30 codes), so one cannot use up
  everyone's day.

When a limit is reached the app keeps working on the device and says that sync
is paused. Before any move to Workers Paid, the guard must cover the paid usage
too.

## Privacy

To check with someone qualified before launch; this is not legal advice.

- **Controller:** the maintainer. The privacy page needs a name and a contact.
- **Data:** email, Google account id, matches, contacts, and the names of the
  players. **Signing in uploads the names of people who have no account**, and
  the page must say so. Temps are sent as "Guest".
- **Deleting an account:** at once. Matches others also have stay with them,
  under "Deleted player"; the rest is erased. D1's own backups keep erased data
  for 7 more days (30 on the paid plan), and the page must say that.
- **Export:** the backup file in the settings, with or without an
  account.
- **Age:** 14 is the age of digital consent in Italy; other EU countries go up
  to 16.
- **Place:** D1 in the EU. Cloudflare and Google are named on the page.

## Alternatives rejected

| Alternative | Why not |
| --- | --- |
| One account per household | "My statistics" has no meaning, and remote matches need to know who each person is |
| Everyone signs in at the board | Slow to set up, and needs a connection |
| Merging every change (CRDT) | Solves many writers on one record; here there is one |
| A file to save and load, no server | Good as a backup, and the export gives it. Not sync |
| The player's own Google Drive | No way to share a match with a friend |
| End-to-end encryption | A lost key means a lost history |
| The home server | Exposed to the internet, and down when the house is |

## Testing

- Two accounts, three devices and an in-memory server: offline changes, a
  correction, deletion by one of the two, the same name on both sides, sync cut
  half-way.
- Claim: past matches move, a used or expired code fails, a second player for
  the same account is refused.
- Every route refuses another account's data; a blocked or unknown account
  cannot put a match in anyone's history.
- Deleting an account leaves no email, name or session behind.
- The guard: at the limit, sync pauses and the match is still saved.

## Order of work

1. Load the whole history, ask for persistent storage, export to a file. Done:
   `storage/backup.ts`, with the buttons in the settings.
2. The move to `treblewise.pages.dev`, with "move my data".
3. Remote matches by invite link, if #61 says yes. No account needed.
4. Sign-in, account deletion, sync of your own devices.
   **Done**: `apps/api/src/accounts.ts`, `apps/web/src/account/`.
5. Claims, friends and shared matches. **Done**: `apps/api/src/people.ts`,
   `apps/web/src/components/AccountPeople.vue`.

## Still to check

- Whether the move page can hand the data over directly on phones, or needs a
  file.
- Whether Google shows our name on a `pages.dev` address.
- That `treblewise.pages.dev` is free: it did not answer on 2026-12-22.
- Sizes and rows on real matches, not synthetic ones.

## Sources

Read on 2026-12-22: Cloudflare
[D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/),
[D1 limits](https://developers.cloudflare.com/d1/platform/limits/),
[D1 data location](https://developers.cloudflare.com/d1/configuration/data-location/),
[Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/),
[Pages limits](https://developers.cloudflare.com/pages/platform/limits/);
WebKit on [cookies and the 7-day limit](https://webkit.org/blog/10218/full-third-party-cookie-blocking-and-more/) (2020);
Google on [brand verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/brand-verification)
and a [report of trouble with `github.io`](https://discuss.google.dev/t/google-oauth-domain-not-found-for-verified-github-pages-domain/404025);
Garante on [minors](https://www.garanteprivacy.it/temi/minori).
