import { afterEach, expect, it, mock } from 'bun:test';
import { onRequest } from '../../../functions/api/fotoshi/ocr.ts';
const original = globalThis.fetch;
afterEach(() => { globalThis.fetch = original; });
const context = (body, origin = 'https://fotoshi-rapid-preview.pages.dev') => ({
  request: new Request('https://fotoshi-rapid-preview.pages.dev/api/fotoshi/ocr', { method: 'POST', headers: { origin, 'content-type': 'application/json', 'cf-connecting-ip': '192.0.2.1' }, body: JSON.stringify(body) }),
  env: { FOTOSHI_RAPID_OVERLAY_TOKEN: 'fake-test-only' }
});
it('rejects unapproved origins and invalid crop data without inference', async () => {
  globalThis.fetch = mock(async () => Response.json({}));
  expect((await onRequest(context({}, 'https://evil.example'))).status).toBe(403);
  expect((await onRequest(context({ photo_id: 'photo12345', box: [0, 0, 2, 1] }))).status).toBe(400);
  expect(globalThis.fetch).not.toHaveBeenCalled();
});
it('retains the hosted request, credential isolation, quota identity and retry response', async () => {
  globalThis.fetch = mock(async () => Response.json({ error: 'ocr_budget_exhausted' }, { status: 429, headers: { 'retry-after': '60' } }));
  const response = await onRequest(context({ photo_id: 'photo12345', box: [0, 0, 1, 1] }));
  const options = globalThis.fetch.mock.calls[0][1];
  expect(options.headers.authorization).toBe('Bearer fake-test-only');
  expect(options.headers['x-fotoshi-ocr-client']).toMatch(/^[a-f0-9]{64}$/);
  expect(options.headers['x-fotoshi-ocr-client']).not.toContain('192.0.2.1');
  expect(response.status).toBe(429);
  expect(response.headers.get('retry-after')).toBe('60');
  expect(response.headers.get('authorization')).toBeNull();
});
