/** Everything under /api, sockets included, is the API's (apps/api). */
export const onRequest = ({ request, env }: { request: Request; env: { API: { fetch(request: Request): Promise<Response> } } }) => env.API.fetch(request);
