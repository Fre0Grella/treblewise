# apps/api

The Worker behind `treblewise.pages.dev/api` and `/auth`: rooms for online
matches (`docs/design/remote-matches.md`) and accounts
(`docs/design/accounts-and-sync.md`). A room is a Durable Object that lets two
players in and passes their messages on; it stores no darts. D1 counts the
rooms opened and the video relayed, so the Worker stays in the free tier.

| File | Does |
| --- | --- |
| `src/index.ts` | Routes, limits, room codes |
| `src/room.ts` | One room |
| `src/accounts.ts` | Sign-in with Google, and each account's matches and players |
| `src/people.ts` | Linking a player to their own account, and shared matches |
| `src/relay.ts` | The video relay, and the limit that keeps it free |
| `packages/core/src/online.ts` | The messages, shared with the app |

## Running it locally

```sh
npm run dev --workspace @treblewise/api   # port 8788, with a local database
npm run dev                               # the app; Vite sends /api to it
```

To play both sides on one computer, open the second in another browser or a
private window: a browser holds one seat.

## Deploying

CI deploys it before the site on every push to `main`
(`.github/workflows/deploy.yml`). The database was made once with
`wrangler d1 create treblewise-api --jurisdiction eu`.
