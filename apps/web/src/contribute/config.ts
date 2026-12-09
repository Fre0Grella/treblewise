/**
 * Where contributions go. Both values are public by nature: the Worker guards
 * itself with its budget, Turnstile and a rate limit (apps/contributions).
 * In development the app talks to `wrangler dev`, with Cloudflare's
 * always-passing Turnstile test key (apps/contributions/README.md).
 */
export const CONTRIBUTIONS_URL = import.meta.env.DEV
  ? 'http://localhost:8787'
  : 'https://treblewise-contributions.marco-galeri.workers.dev';

export const TURNSTILE_SITE_KEY = import.meta.env.DEV ? '1x00000000000000000000AA' : '0x4AAAAAAGn6e-EXkjoQsqDw';
