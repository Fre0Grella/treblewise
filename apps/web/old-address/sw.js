// Takes the place of the installed app's service worker, which would go on
// showing the old app from its cache, and removes itself. Saved matches are
// not in these caches: they stay. Other sites share this origin, so only the
// caches of this scope go.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(names.filter((name) => name.includes(self.registration.scope)).map((name) => caches.delete(name)));
      await self.registration.unregister();
      for (const client of await self.clients.matchAll({ type: 'window' })) client.navigate(client.url).catch(() => undefined);
    })(),
  );
});
