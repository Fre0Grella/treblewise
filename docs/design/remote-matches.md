# Remote matches with live video

Status: **approved** 2026-12-22. Built: all of the order of work but
getting back in from another computer.
The study for issue #61.

Two friends, each at their own board, play a match and see each other throw.

## Goals and non-goals

Goals:

- **Seeing the other person is the point.** Scores alone feel like playing a bot.
- **The score never depends on the video.** If the video drops, the match goes on.
- **No account needed.** With one, inviting is quicker.
- **Every game works**, as online play does not touch the rules.
- **It cannot run up a bill.**

Non-goals: matching strangers, more than two players, teams, spectators, sound
effects sent across, recording, anti-cheat, playing online with only a phone.

## What each player needs

Paired mode: a computer with a webcam, and the phone at the board. Phone-only
mode stays as it is, for a quick match in person. An invite opened on a phone
says "open this on your computer".

```text
+----------------------+---------------------+
| Friend's camera      |                     |
| 720p, up to 24 fps   |     Scoreboard      |
+----------------------+                     |
| Friend's board       |                     |
| 5 fps, a check       |                     |
+----------------------+---------------------+
```

| Stream | From | Quality | Limit |
| --- | --- | --- | --- |
| Player | The computer's webcam | 720p, 24 fps | 1,500 kbps |
| Board | The phone's video, passed on by the computer | 720p, 5 fps | 300 kbps |
| Voice | The computer's microphone | Off until the player turns it on | about 40 kbps |

**When data is short, the picture gets smaller before the motion suffers.** In
the test, 720p kept at a low bitrate turned choppy, and that was worse to watch
than a smaller picture. The player stream is built first, the board stream right
after.

## How it fits together

```mermaid
flowchart LR
  subgraph Marco
    PA[Phone] -- local video --> CA[Computer]
  end
  subgraph Luca
    CB[Computer] --- PB[Phone]
  end
  CA <-- video, direct --> CB
  CA <-- darts --> R[Room: passes them on]
  CB <-- darts --> R
  CA -. video, when direct fails .-> T[Cloudflare relay]
  T -.-> CB
```

- **Both computers hold the whole match**, saved as local matches are today. If
  one drops, it gets what it missed from the other.
- **The room only passes messages on**, and stores no darts. It also introduces
  the two computers so that the video can start.
- **Video goes from computer to computer.** The relay is asked for only when the
  direct path fails.
- **Local pairing does not change.** It still needs no server.

## A match, step by step

```mermaid
sequenceDiagram
  participant M as Marco
  participant R as Room
  participant L as Luca
  M->>R: open a room
  R-->>M: code K7M-4QX, and a link with the same code
  L->>R: joins with the link or the code, and a name
  R-->>M: Luca wants to play
  M->>R: Let in
  M->>L: video connects
  Note over M: chooses the game, with the friend already there
  Note over M,L: who starts: chosen, random, or a bull-off on both boards
  M->>R: a dart
  R-->>L: the dart, on both screens
  Note over M,L: the match ends, and both keep it
```

- The code works for 24 hours, for one friend. Both see their own camera before
  they join.
- **With an account**: "Play" beside a friend, choose the game, "Ask Luca". No
  code and no "Let in" ([Friends](#friends)).
- One online match at a time.

### Friends

One Durable Object, the **presence hub** (`apps/api/src/presence.ts`), holds a
socket for each open app of who is signed in. It stores nothing.

| Friends see | When |
| --- | --- |
| Online | The app is open on a computer |
| In a match | A match is on, or both are in an online room |
| On a phone | Only on a phone, which cannot play online |
| Offline | The app is closed, or "Friends see me online" is off |

- Only friends who both said yes are told. The hub reads that from D1 at every
  message, and takes who you are from the session, never from the app.
- An invite carries the room's code and a line about the game. It lasts a
  minute and reaches only a friend who is online. One you missed stays on that
  device for the day.
- Never during a match: it goes straight to the missed ones.
- Limits: 5,000 connections a day for everyone, 10 open apps and 200 messages in
  10 minutes per account. Past them the friends look offline; nothing else stops.
- Without a phone at the board, the webcam can show your board and not you.

### Who starts

The host chooses the order, spins the wheel or opens a **bull-off**, which the
guest is brought to.

- Both throw at the same time, each at their own board, by camera or by hand.
- The friend's dart stays hidden until yours is in: until then the screen says
  only that they have thrown. This is not anti-cheat.
- The closest starts, and a tie is thrown again, by the rules of a local game.
- Your dart can be taken back until both are in. After that the host can have it
  thrown again.
- The room passes on where the dart landed. Each computer works out the bed and
  the winner itself.
- Each bull-off has an id and counts its rounds, so an old dart never counts.
- After a drop or a reload it is thrown again from the start, unless the host
  already has the result. If the host reloads it is off, and they choose again.

### Scoring

| Case | What happens |
| --- | --- |
| Whose darts | Each player scores their own board, by camera or by hand |
| Undo and correct | Own darts only; undo only if the last event is yours |
| A dart looks wrong | "Ask for a correction" on that dart. Its owner decides |
| End | Both keep the match in their history. Neither has to accept it |

### When something drops

| What | Then |
| --- | --- |
| The video | The match goes on. The app keeps trying to bring it back |
| A player | The match waits. After 3 minutes the other can save it for 7 days, or end it |
| Coming back | From the link or the home page, on the same computer. With an account, on any computer |
| A phone | That player scores by hand until it is paired again |

## Interfaces and data contracts

The room lives in `apps/api`, the Worker planned in
[accounts and sync](accounts-and-sync.md), at the same address as the app.

| Route | Does |
| --- | --- |
| `POST /api/rooms` | Opens a room; returns the code and the host's seat token |
| `GET /api/rooms/:code/socket` | WebSocket to the room |

A **seat token** is 128 random bits, kept in that browser. It is what lets a
player back in. The code alone only lets someone ask.

The messages are typed in `packages/core/src/online.ts`:

| Message | From | Does |
| --- | --- | --- |
| `hello` | A computer | Comes in: with its token, or asking |
| `admit` | The host | Lets in whoever is asking, or not |
| `over`, `leave` | Either | The match is over; done with the room, for both |
| `seat`, `seats`, `refused` | The room | You are in; who is here; why not |
| `pass` → `passed` | Either, to both | `bull` (the host's: a bull-off opens, or is called off), `bullDart`, `events`, `undo`, `askCorrection`, `have`, `match`, `signal` (starts the video). Never stored |
| `relay` | Either, answered to both | The direct path failed: access for an hour, or none |

- **The room sets the order.** A computer applies its own dart when the room
  sends it back, so both apply the same changes in the same order.
- In a match that travels the players are named by their seats. Each computer
  puts its own player in, and the friend as a guest, out of the statistics.
- `n` counts those changes. **After a drop the higher `n` is the newer copy**,
  and its owner sends the match. The match waits while someone is away, so the
  two copies cannot grow apart. A dart that never came back is sent again.
- **Each computer checks what arrives** with `reduceGame`: shape, size, and
  whose turn it is.
- `frameRef` (the link to a photo on the device) is removed before sending.
- The room stores only the seats and when to erase itself: after 24 hours
  unused, 7 days paused, or 1 hour after the end.

In the app, `store/matches.ts` sends a change to the room and applies it when it
comes back, where today it applies it at once. Local matches keep today's path.

## Cost

Measured on 2026-12-22 with a phone on mobile data and a laptop on Wi-Fi, for 3
minutes, player stream plus a 2 fps board stream:

| | Result |
| --- | --- |
| Path | Direct, 29 ms delay |
| Data, both directions | 1.59 GB an hour |
| Picture sent by the laptop | 720p at 14 fps; looked smooth |
| Picture sent by the phone | 720p at 25 fps |

With the board at 5 fps, count **1.7 GB an hour** per match. Direct video costs
us nothing.

| Free limit | Room for |
| --- | --- |
| Relay: 1,000 GB a month, then $0.05 per GB | about 590 relayed hours a month |
| Durable Objects: 100,000 requests a day, 20 messages count as one, all projects together | about 4,000 matches a day, at 500 messages each |
| Durable Objects: 100,000 rows written a day, all projects together | about 10,000 matches a day, at 10 rows each |

Published estimates of matches that need the relay go from 10 to 25%. At 20%,
590 relayed hours are about 2,900 hours of play a month.

### Relay guard

Cloudflare documents no spending limit for the relay, so we keep our own:

1. The relay is given only to a room with two admitted players, after the direct
   path has failed.
2. Access lasts one hour. **Each hour is counted as 1.7 GB before it is given**,
   and nothing is given past **900 GB a month**.
3. A check every minute reads the real usage from Cloudflare. If it is higher
   than our count, it replaces it; past the limit, access is revoked. So is the
   access of anyone who uses twice what an hour of video needs.
4. No check for 30 minutes means no new access.
5. The 900 GB count over any 31 days, whatever day the bill starts, and at most
   60 relayed hours go in one day.
6. Past the cap, those matches go on without video, and the app says why.

**Later, if relayed hours run short:** the player who is waiting sends a smaller
picture (360p, 300 kbps), which saves about a third. In a test with fake cameras
this changed during the call without a drop.

### Room guard

A player may send 600 messages in ten minutes, over all their connections.
At most 1,000 new rooms a day, about a quarter of the daily limit. The rest
stays free for the other projects. Past it, the app says to try again tomorrow;
matches already open go on.

## Privacy

To check with someone qualified before launch; this is not legal advice.

- **The two players' computers learn each other's internet address**, as in any
  direct call. The app says so before joining.
- Video and voice are encrypted between the two computers, never recorded, and
  never stored. The relay cannot read them.
- The room keeps the two names until it erases itself. Darts pass through it and
  are kept only on the two computers. Rooms are in the EU.
- Only someone you let in sees you. The camera starts only when you press the
  button, and stops when you leave. The board is shown while a phone is paired.

## Alternatives rejected

| Alternative | Why not |
| --- | --- |
| Scores only | Feels like a bot |
| All video through a server | Every match would use the 1,000 GB, not one in five |
| Jitsi or another call service in the page | No control over layout, quality or data used |
| Darts straight between the computers, no room | Fails for pairs with no direct path, unless relayed. The room is needed anyway to introduce them |
| The room stores the match | Up to 300 rows a match, and a third copy nobody needs |
| One player's computer holds the match | The match is lost when it closes |
| A phone alone at each board | One camera cannot show the board and the player |
| X01 first, other games later | The rules are untouched, so it saves nothing |

## Testing

- The room with two fake sockets: third person refused, wrong token refused, same
  order to both, works after a sleep, erased on time.
- Two copies of the match: someone else's dart or undo refused, a dart and a
  correction sent at the same moment, a drop before and after a dart is passed
  on, both reloading at once. Both copies end the same.
- The bull-off: a tie, both darts at once, a drop and a reload in the middle, a
  bad or old message, the same order on both sides.
- Every game mode played through the room gives the same result as offline.
- Guards: past the relay cap no access is given and the match goes on; past the
  room cap no room opens.
- Two real browsers with fake cameras: connect, drop the video, leave and come
  back.
- By hand: two homes, one full match, one with the relay forced.

## Order of work

After the move to `treblewise.pages.dev`:

1. The room, code and link: a full match with scores only. **Done**:
   `apps/api`, `apps/web/src/online/`.
2. The player's video, with the relay and its guard. **Done**:
   `apps/web/src/online/video.ts`, `apps/api/src/relay.ts`.
3. The board stream, microphone, and coming back after a drop. **Done**.
4. With accounts: invite by name and who is online, **done**
   (`apps/api/src/presence.ts`, `apps/web/src/account/presence.ts`); back in from
   any computer, not yet.

## Still to check

- **How many real pairs need the relay.** One pair tested so far, and it was
  direct. More friends can use the test page.
- **Why the laptop sent 14 fps**: the webcam in dim light, or 1,500 kbps being
  too little.
- How the relay counts data when both players go through it.
- Renewing relay access after an hour without a visible break.
- The load on a computer that reads darts and sends two videos at once.

## Sources

Read on 2026-12-22: Cloudflare
[relay FAQ](https://developers.cloudflare.com/realtime/turn/faq/),
[relay pricing](https://developers.cloudflare.com/realtime/sfu/pricing),
[Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/).
