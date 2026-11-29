import { afterEach, describe, expect, it, mock } from 'bun:test';
import { allowedOrigin, onRequest, overlayPath } from '../../../functions/api/fotoshi/overlay/[[path]].ts';

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });
const context = (path, options = {}) => ({
  request: new Request(`https://fotoshi-rapid-preview.pages.dev/api/fotoshi/overlay/${path}`, options),
  env: { FOTOSHI_RAPID_OVERLAY_TOKEN: 'test-only' }, params: { path }
});

describe('Fotoshi preview proxy', () => {
  it('accepts only bounded provider paths and approved origins', () => {
    expect(overlayPath(['tiles', '15', '32767', '0'])).toBe('tiles/15/32767/0');
    for (const path of ['tiles/15/32768/0', 'tiles/14/0/0', 'places/../ops', 'places/a/b']) {
      expect(overlayPath(path)).toBeNull();
    }
    expect(allowedOrigin('https://abc.fotoshi-rapid-preview.pages.dev')).toBe(true);
    expect(allowedOrigin('https://fotoshi-rapid-preview.pages.dev.evil.com')).toBe(false);
  });

  it('rejects origins, write methods, unknown queries and missing credentials without fetching', async () => {
    globalThis.fetch = mock(() => { throw new Error('unexpected fetch'); });
    expect((await onRequest(context('places/a', { headers: { Origin: 'https://evil.com' } }))).status).toBe(403);
    expect((await onRequest(context('places/a', { method: 'POST' }))).status).toBe(405);
    const query = context('places/a');
    query.request = new Request(query.request.url + '?url=https://evil.com');
    expect((await onRequest(query)).status).toBe(400);
    const missing = context('places/a');
    missing.env = {};
    expect((await onRequest(missing)).status).toBe(503);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('attaches the credential upstream and returns only provider data', async () => {
    globalThis.fetch = mock(async () => Response.json({ place: { fid: 'a' } }));
    const response = await onRequest(context('places/a'));
    expect(await response.json()).toEqual({ place: { fid: 'a' } });
    const [url, options] = globalThis.fetch.mock.calls[0];
    expect(url).toBe('https://api.fotoshi.com/v1/integrations/osm/overlay/places/a');
    expect(options.headers.authorization).toBe('Bearer test-only');
    expect(response.headers.get('authorization')).toBeNull();
  });

  it('returns a recoverable failure when upstream times out', async () => {
    globalThis.fetch = mock(async () => { throw new Error('timeout'); });
    expect((await onRequest(context('places/a'))).status).toBe(502);
  });
});
