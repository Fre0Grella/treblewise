# apps/contributions

The Worker that receives contributed photographs into R2, and lets the home
server collect them (`docs/design/photo-contributions.md`). It never bills: every
R2 operation is spent from a daily budget in D1 first (`src/index.ts`), and its
share of the account's free tier is set beside BottleCount's.

## Deploying

CI deploys it from `.github/workflows/deploy.yml` on every push to `main` that
passes the checks, with the D1 migrations first. It needs two repository
secrets: `CLOUDFLARE_ACCOUNT_ID`, and `CLOUDFLARE_API_TOKEN`, a token scoped to
that account with *Workers Scripts: Edit*, *D1: Edit* and *Workers R2 Storage:
Edit*. Without them the job warns and skips.

By hand, from this folder: `npm run deploy`.

Made once, already done:

```sh
wrangler d1 create treblewise-contributions --location weur
wrangler r2 bucket create treblewise-contributions --jurisdiction eu
wrangler r2 bucket lifecycle add treblewise-contributions --jurisdiction eu --name expire-30d --expire-days 30
wrangler turnstile widget create treblewise-contributions --domain fre0grella.github.io --mode managed
wrangler secret put TURNSTILE_SECRET   # the widget's secret
wrangler secret put ADMIN_TOKEN        # the home server's token (ml/README.md)
```

## Running it locally

```sh
cat > .dev.vars <<'VARS'
ALLOWED_ORIGIN=http://localhost:5173
TURNSTILE_SECRET=1x0000000000000000000000000000000AA
ADMIN_TOKEN=dev
VARS
npx wrangler d1 migrations apply treblewise-contributions --local
npm run dev
```

The app in development (`npm run dev` at the root) sends to
`http://localhost:8787` with Cloudflare's always-passing Turnstile test key.
`.dev.vars` is not committed.
