interface PagesContext {
  request: Request;
  env: { FOTOSHI_RAPID_OVERLAY_TOKEN?: string };
  params: { path?: string | string[] };
}

/** Validate bounded read paths before attaching the server-only credential. */
export function overlayPath(value: string | string[] | undefined): string | null {
  const path = Array.isArray(value) ? value.join('/') : value ?? '';
  const tile = /^tiles\/15\/(\d{1,5})\/(\d{1,5})$/.exec(path);
  if (tile && Number(tile[1]) < 32768 && Number(tile[2]) < 32768) return path;
  return /^places\/[A-Za-z0-9_-]{1,128}$/.test(path) ? path : null;
}

/** Allow this preview and local development, without reflecting arbitrary origins. */
export function allowedOrigin(origin: string): boolean {
  return /^https:\/\/([a-z0-9-]+\.)?fotoshi-rapid-preview\.pages\.dev$/.test(origin)
    || /^http:\/\/(localhost|127\.0\.0\.1):8080$/.test(origin);
}

/** Serve the existing provider contract without exposing its credential to Rapid. */
export async function onRequest(context: PagesContext): Promise<Response> {
  const { request, env, params } = context;
  const origin = request.headers.get('Origin');
  const headers = new Headers({ 'cache-control': 'no-store', 'content-type': 'application/json' });
  if (origin && !allowedOrigin(origin)) return new Response(null, { status: 403, headers });
  if (origin) {
    headers.set('access-control-allow-origin', origin);
    headers.set('vary', 'Origin');
    headers.set('access-control-allow-methods', 'GET, OPTIONS');
  }
  if (!['GET', 'OPTIONS'].includes(request.method)) {
    headers.set('allow', 'GET, OPTIONS');
    return new Response(null, { status: 405, headers });
  }
  const path = overlayPath(params.path);
  if (!path) return new Response(null, { status: 404, headers });
  const query = new URL(request.url).searchParams;
  const includes = query.getAll('include');
  const values = includes[0]?.split(',') ?? [];
  if ([...query.keys()].some(key => key !== 'include') || includes.length > 1
    || (values.length && (path.startsWith('tiles/') || new Set(values).size !== values.length
      || values.some(value => !['overture_tags', 'suggested_tags'].includes(value))))) {
    return new Response(null, { status: 400, headers });
  }
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  const token = env.FOTOSHI_RAPID_OVERLAY_TOKEN?.trim();
  if (!token) return new Response('{"error":"overlay_unavailable"}', { status: 503, headers });
  const suffix = values.length ? `?include=${values.sort().join(',')}` : '';
  const cache = (globalThis.caches as CacheStorage & { default?: Cache } | undefined)?.default;
  const cacheKey = new Request(`https://fotoshi-rapid-preview.pages.dev/api/fotoshi/overlay/${path}${suffix}`);
  try {
    const cached = await cache?.match(cacheKey);
    const upstream = cached ?? await fetch(`https://api.fotoshi.com/v1/integrations/osm/overlay/${path}${suffix}`, {
      headers: { accept: 'application/json', authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10000)
    });
    const body = await upstream.arrayBuffer();
    if (upstream.ok && !cached && cache) {
      try {
        await cache.put(cacheKey, new Response(body.slice(0), {
          headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=15' }
        }));
      } catch { /* A cache failure must not discard a successful read. */ }
    }
    const retryAfter = upstream.headers.get('retry-after');
    if (retryAfter) headers.set('retry-after', retryAfter);
    return new Response(body, { status: upstream.status, headers });
  } catch {
    return new Response('{"error":"overlay_unavailable"}', { status: 502, headers });
  }
}
