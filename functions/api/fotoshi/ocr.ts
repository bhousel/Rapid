type Context = { request: Request; env: { FOTOSHI_RAPID_OVERLAY_TOKEN?: string } };
import { allowedOrigin } from './overlay/[[path]].ts';

// IPv6 /64 grouping prevents trivial quota resets by cycling interface IDs.
export function networkKey(ip: string): string {
    if (!ip.includes(':')) return ip;
    const [left, right = ''] = ip.split('::');
    const a = left ? left.split(':') : [], b = right ? right.split(':') : [];
    return [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill('0'), ...b]
        .slice(0, 4).map(x => x.padStart(4, '0').toLowerCase()).join(':');
}
export async function onRequest({ request, env }: Context) {
    const origin = request.headers.get('origin') || '';
    // Only this preview project and its explicit local-development origin may use OCR.
    const validOrigin = allowedOrigin(origin);
    const headers: Record<string,string> = { 'content-type': 'application/json', 'cache-control': 'no-store', vary: 'Origin' };
    if (validOrigin) Object.assign(headers, { 'access-control-allow-origin': origin, 'access-control-allow-methods': 'POST, OPTIONS', 'access-control-allow-headers': 'Content-Type', 'access-control-expose-headers': 'Retry-After' });
    const reply = (status: number, value: unknown) => new Response(JSON.stringify(value), { status, headers });
    if (!validOrigin) return reply(403, { error: 'origin_not_allowed' });
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
    if (request.method !== 'POST') return reply(405, { error: 'method_not_allowed' });
    if (!env.FOTOSHI_RAPID_OVERLAY_TOKEN) return reply(503, { error: 'ocr_unavailable' });
    if (!request.headers.get('content-type')?.startsWith('application/json')) return reply(415, { error: 'json_required' });
    if (Number(request.headers.get('content-length')) > 2048) return reply(413, { error: 'request_too_large' });
    const reader = request.body?.getReader();
    if (!reader) return reply(400, { error: 'invalid_request' });
    let bytes = new Uint8Array(0);
    while (true) {
        const { value, done } = await reader.read(); if (done) break;
        if (bytes.length + value.length > 2048) { await reader.cancel(); return reply(413, { error: 'request_too_large' }); }
        const next = new Uint8Array(bytes.length + value.length); next.set(bytes); next.set(value, bytes.length); bytes = next;
    }
    let body;
    try { body = JSON.parse(new TextDecoder().decode(bytes)); } catch { return reply(400, { error: 'invalid_json' }); }
    const box = body?.box;
    if (!body || typeof body.photo_id !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(body.photo_id) || Object.keys(body).some(k => !['photo_id','box','image_revision'].includes(k)) || !Array.isArray(box) || box.length !== 4 || box.some(n => typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 1) || box[2] <= 0 || box[3] <= 0 || box[0] + box[2] > 1.000000001 || box[1] + box[3] > 1.000000001) return reply(400, { error: 'invalid_request' });
    const ip = request.headers.get('cf-connecting-ip');
    if (!ip) return reply(503, { error: 'client_unavailable' });
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey('raw', encoder.encode(env.FOTOSHI_RAPID_OVERLAY_TOKEN), { name:'HMAC', hash:'SHA-256' }, false, ['sign']);
    const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(`${new Date().toISOString().slice(0,10)}:${networkKey(ip)}`));
    const client = Array.from(new Uint8Array(signature), b => b.toString(16).padStart(2,'0')).join('');
    try {
        const upstream = await fetch('https://api.fotoshi.com/v1/integrations/osm/ocr', { method:'POST', headers: { 'content-type':'application/json', authorization:`Bearer ${env.FOTOSHI_RAPID_OVERLAY_TOKEN}`, 'x-fotoshi-ocr-client':client }, body:JSON.stringify(body), signal:AbortSignal.timeout(25000) });
        const retry = upstream.headers.get('retry-after'); if (retry) headers['retry-after'] = retry;
        return new Response(await upstream.text(), { status:upstream.status, headers });
    } catch { return reply(503, { error:'ocr_unavailable' }); }
}
