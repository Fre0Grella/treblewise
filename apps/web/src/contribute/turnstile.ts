/**
 * Cloudflare Turnstile, loaded only on the contribute screen. Each token is
 * good for one upload, so the widget is reset before every token after the
 * first.
 */

interface TurnstileApi {
  render(element: HTMLElement, options: Record<string, unknown>): string;
  reset(id: string): void;
  remove(id: string): void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let script: Promise<TurnstileApi> | null = null;

function load(): Promise<TurnstileApi> {
  script ??= new Promise((resolve, reject) => {
    const tag = document.createElement('script');
    tag.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    tag.async = true;
    tag.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error('turnstile')));
    tag.onerror = () => {
      script = null;
      reject(new Error('turnstile'));
    };
    document.head.append(tag);
  });
  return script;
}

export interface Widget {
  token(): Promise<string>;
  remove(): void;
}

/** Renders the widget into `element`; rejects when Turnstile can't load (offline, blocked). */
export async function mountTurnstile(element: HTMLElement, sitekey: string): Promise<Widget> {
  const api = await load();
  let ready: string | null = null;
  let waiting: ((token: string) => void) | null = null;
  let used = false;
  const id = api.render(element, {
    sitekey,
    callback: (token: string) => {
      if (waiting) waiting(token);
      else ready = token;
      waiting = null;
    },
  });
  return {
    async token() {
      if (used) {
        ready = null;
        api.reset(id);
      }
      used = true;
      if (ready) return ready;
      return new Promise((resolve, reject) => {
        waiting = resolve;
        setTimeout(() => reject(new Error('turnstile timed out')), 120_000);
      });
    },
    remove: () => api.remove(id),
  };
}
