import { afterEach, beforeEach, describe, it, mock } from 'bun:test';
import { assert } from 'chai';
import * as Rapid from '../../../modules/headless.js';


describe('NetworkSystem', () => {
  class MockWorkerSystem extends Rapid.MockSystem {
    workerURL;
    listeners;

    constructor(context) {
      super(context);
      this.id = 'worker';
      this.workerURL = null;
      this.listeners = new Map();

      this.registerListener = mock((listenerID, listener) => {
        this.listeners.set(listenerID, listener);
      });

      this.getListener = mock(listenerID => this.listeners.get(listenerID));

      this.dispatch = mock(() => Promise.resolve());
    }
  }


  const context = new Rapid.MockContext();
  let _network;

  beforeEach(async () => {
    _network = new Rapid.NetworkSystem(context);
    await _network.initAsync();
    await _network.startAsync();
  });

  afterEach(async () => {
    await _network.resetAsync();
  });


  // -- lifecycle --

  describe('lifecycle', () => {
    describe('constructor', () => {
      it('constructs a NetworkSystem from a context', () => {
        const network = new Rapid.NetworkSystem(context);
        assert.instanceOf(network, Rapid.NetworkSystem);
        assert.strictEqual(network.id, 'network');
        assert.strictEqual(network.context, context);
        assert.instanceOf(network.requiredDependencies, Set);
        assert.instanceOf(network.optionalDependencies, Set);
        assert.isTrue(network.autoStart);
      });
    });

    describe('initAsync', () => {
      it('returns a promise to init', () => {
        const network = new Rapid.NetworkSystem(context);
        const prom = network.initAsync();
        assert.instanceOf(prom, Promise);
        return prom;
      });

      it('returns the same promise on subsequent calls', () => {
        const network = new Rapid.NetworkSystem(context);
        const prom1 = network.initAsync();
        const prom2 = network.initAsync();
        assert.strictEqual(prom1, prom2);
        return prom1;
      });
    });

    describe('startAsync', () => {
      it('returns a promise to start', () => {
        const network = new Rapid.NetworkSystem(context);
        const prom = network.initAsync().then(() => network.startAsync());
        assert.instanceOf(prom, Promise);
        return prom
          .then(() => assert.isTrue(network.started));
      });
    });

    describe('resetAsync', () => {
      it('returns a promise to reset', () => {
        const network = new Rapid.NetworkSystem(context);
        const prom = network.resetAsync();
        assert.instanceOf(prom, Promise);
        return prom;
      });
    });
  });


  // -- default properties --

  describe('properties', () => {
    it('has a default timeout of 30 seconds', () => {
      assert.strictEqual(_network.defaultTimeout, 30_000);
    });

    it('allows setting defaultTimeout', () => {
      _network.defaultTimeout = 10_000;
      assert.strictEqual(_network.defaultTimeout, 10_000);
    });

    it('clamps negative defaultTimeout to 0', () => {
      _network.defaultTimeout = -100;
      assert.strictEqual(_network.defaultTimeout, 0);
    });

    it('has a default maxInflight of 100', () => {
      assert.strictEqual(_network.maxInflight, 100);
    });

    it('allows setting maxInflight', () => {
      _network.maxInflight = 50;
      assert.strictEqual(_network.maxInflight, 50);
    });

    it('clamps maxInflight to at least 1', () => {
      _network.maxInflight = 0;
      assert.strictEqual(_network.maxInflight, 1);
    });

    it('reports numInflight, numActive, and numQueued as 0 when idle', () => {
      assert.strictEqual(_network.numInflight, 0);
      assert.strictEqual(_network.numActive, 0);
      assert.strictEqual(_network.numQueued, 0);
    });
  });


  // -- fetch --

  describe('fetch', () => {
    it('fetches a URL on the main thread and parses the response', async () => {
      const mockFetch = mock(() =>
        Promise.resolve(new Response(JSON.stringify({ hello: 'world' }), {
          headers: { 'content-type': 'application/json' },
        }))
      );
      globalThis.fetch = mockFetch;

      const result = await _network.fetch('https://example.com/data.json', { timeout: 0 });
      assert.deepStrictEqual(result, { hello: 'world' });
      assert.strictEqual(mockFetch.mock.calls.length, 1);
    });

    it('uses METHOD + URL as the default requestID', async () => {
      const mockFetch = mock(() =>
        Promise.resolve(new Response('{}', {
          headers: { 'content-type': 'application/json' },
        }))
      );
      globalThis.fetch = mockFetch;

      const prom = _network.fetch('https://example.com/test.json', { timeout: 0 });
      assert.isTrue(_network.isInflight('GET https://example.com/test.json'));
      assert.isFalse(_network.isInflight('https://example.com/test.json'));
      await prom;
    });

    it('uses a custom requestID when provided', async () => {
      const mockFetch = mock(() =>
        Promise.resolve(new Response('{}', {
          headers: { 'content-type': 'application/json' },
        }))
      );
      globalThis.fetch = mockFetch;

      const prom = _network.fetch('https://example.com/test.json', { requestID: 'my-key', timeout: 0 });
      assert.isTrue(_network.isInflight('my-key'));
      assert.isFalse(_network.isInflight('GET https://example.com/test.json'));
      await prom;
    });

    it('tracks numInflight correctly', async () => {
      let resolveResponse;
      const mockFetch = mock(() =>
        new Promise((resolve) => {
          resolveResponse = resolve;
        })
      );
      globalThis.fetch = mockFetch;

      assert.strictEqual(_network.numInflight, 0);
      const prom = _network.fetch('https://example.com/pending.json', { timeout: 0 });
      assert.strictEqual(_network.numInflight, 1);

      resolveResponse(new Response('{}', {
        headers: { 'content-type': 'application/json' },
      }));
      await prom;
      assert.strictEqual(_network.numInflight, 0);
    });
  });


  // -- request interceptors --

  describe('request interceptors', () => {
    it('applies request interceptors before fetch', async () => {
      const interceptor = (url, init) => {
        const headers = Object.fromEntries(new Headers(init.headers).entries());
        headers.authorization = 'Bearer token';
        headers['x-request-url'] = url;
        return { ...init, headers };
      };

      const mockFetch = mock(() =>
        Promise.resolve(new Response('{}', {
          headers: { 'content-type': 'application/json' },
        }))
      );
      globalThis.fetch = mockFetch;

      _network.addRequestInterceptor(interceptor);
      await _network.fetch('https://example.com/intercepted', { timeout: 0 });

      const init = mockFetch.mock.calls[0][1];
      const headers = new Headers(init.headers);
      assert.strictEqual(headers.get('authorization'), 'Bearer token');
      assert.strictEqual(headers.get('x-request-url'), 'https://example.com/intercepted');
    });

    it('does not apply removed interceptors', async () => {
      const interceptor = (url, init) => {
        const headers = Object.fromEntries(new Headers(init.headers).entries());
        headers.authorization = 'Bearer token';
        return { ...init, headers };
      };

      const mockFetch = mock(() =>
        Promise.resolve(new Response('{}', {
          headers: { 'content-type': 'application/json' },
        }))
      );
      globalThis.fetch = mockFetch;

      _network.addRequestInterceptor(interceptor);
      _network.removeRequestInterceptor(interceptor);
      await _network.fetch('https://example.com/plain', { timeout: 0 });

      const init = mockFetch.mock.calls[0][1];
      const headers = new Headers(init.headers);
      assert.isNull(headers.get('authorization'));
    });
  });


  // -- deduplication --

  describe('deduplication', () => {
    it('dedups duplicate keys into a single network request', async () => {
      const mockFetch = mock(() =>
        Promise.resolve(new Response(JSON.stringify({ id: 1 }), {
          headers: { 'content-type': 'application/json' },
        }))
      );
      globalThis.fetch = mockFetch;

      const prom1 = _network.fetch('https://example.com/dedup.json', { timeout: 0 });
      const prom2 = _network.fetch('https://example.com/dedup.json', { timeout: 0 });
      const [r1, r2] = await Promise.all([prom1, prom2]);
      assert.deepStrictEqual(r1, r2);
      assert.deepStrictEqual(r1, { id: 1 });
      assert.strictEqual(mockFetch.mock.calls.length, 1);  // only one network request
    });
  });


  // -- abort --

  describe('timeout', () => {
    // Like `fetch`: rejects with the signal's reason (a `TimeoutError`, for a timeout)
    const hangingFetch = (url, init) => new Promise((resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
    });

    it('rejects a request that runs out of time with a `FetchTimeoutError`, an `AbortError` that isn\'t recorded', async () => {
      const prom = _network.fetch('https://example.com/slow.json', { requestID: 'slow', timeout: 10, fetchFn: hangingFetch });
      const err = await prom.then(() => null, e => e);
      assert.instanceOf(err, Rapid.FetchTimeoutError);
      assert.strictEqual(err.name, 'AbortError');
      assert.isFalse(_network.isCompleted('slow'));   // so it can be tried again
    });

    it('rejects a request that is cancelled with a plain `AbortError`', async () => {
      const prom = _network.fetch('https://example.com/slow.json', { requestID: 'slow', timeout: 10_000, fetchFn: hangingFetch });
      _network.abort('slow');
      const err = await prom.then(() => null, e => e);
      assert.strictEqual(err.name, 'AbortError');
      assert.notInstanceOf(err, Rapid.FetchTimeoutError);
    });
  });


  describe('abort', () => {
    it('aborts a specific inflight request by requestID', async () => {
      const mockFetch = mock((url, init) => {
        return new Promise((resolve, reject) => {
          const onAbort = () => { const err = new Error('Aborted'); err.name = 'AbortError'; reject(err); };
          if (init?.signal?.aborted) { onAbort(); return; }
          init?.signal?.addEventListener('abort', onAbort, { once: true });
        });
      });
      globalThis.fetch = mockFetch;

      const prom = _network.fetch('https://example.com/slow.json', { requestID: 'slow', timeout: 0 });
      assert.isTrue(_network.isInflight('slow'));

      _network.abort('slow');

      try {
        await prom;
        assert.fail('should have thrown');
      } catch (e) {
        assert.strictEqual(e.name, 'AbortError');
      }
      assert.isFalse(_network.isInflight('slow'));
    });

    it('is a no-op for unknown requestIDs', () => {
      // Should not throw
      _network.abort('nonexistent');
    });
  });


  // -- abortAll --

  describe('abortAll', () => {
    it('aborts all inflight requests', async () => {
      const mockFetch = mock((url, init) => {
        return new Promise((resolve, reject) => {
          const onAbort = () => { const err = new Error('Aborted'); err.name = 'AbortError'; reject(err); };
          if (init?.signal?.aborted) { onAbort(); return; }
          init?.signal?.addEventListener('abort', onAbort, { once: true });
        });
      });
      globalThis.fetch = mockFetch;

      const prom1 = _network.fetch('https://example.com/a.json', { requestID: 'a', timeout: 0 });
      const prom2 = _network.fetch('https://example.com/b.json', { requestID: 'b', timeout: 0 });
      assert.strictEqual(_network.numInflight, 2);

      _network.abortAll();

      const results = await Promise.allSettled([prom1, prom2]);
      assert.strictEqual(results[0].status, 'rejected');
      assert.strictEqual(results[1].status, 'rejected');
      assert.strictEqual(_network.numInflight, 0);
    });
  });


  // -- abortMatching --

  describe('abortMatching', () => {
    it('aborts only requests matching the predicate', async () => {
      let resolveKeep;
      const mockFetch = mock((url, init) => {
        if (url.includes('keep')) {
          return new Promise(resolve => { resolveKeep = resolve; });
        }
        return new Promise((resolve, reject) => {
          const onAbort = () => { const err = new Error('Aborted'); err.name = 'AbortError'; reject(err); };
          if (init?.signal?.aborted) { onAbort(); return; }
          init?.signal?.addEventListener('abort', onAbort, { once: true });
        });
      });
      globalThis.fetch = mockFetch;

      const promAbort = _network.fetch('https://example.com/tiles/1', { requestID: 'tile-1', timeout: 0 });
      const promKeep = _network.fetch('https://example.com/keep', { requestID: 'keep-1', timeout: 0 });
      assert.strictEqual(_network.numInflight, 2);

      _network.abortMatching(requestID => requestID.startsWith('tile-'));

      const abortResult = await Promise.allSettled([promAbort]);
      assert.strictEqual(abortResult[0].status, 'rejected');
      assert.isTrue(_network.isInflight('keep-1'));

      // Clean up
      resolveKeep(new Response('{}', { headers: { 'content-type': 'application/json' } }));
      await promKeep;
    });
  });


  // -- hasMatching --

  describe('hasMatching', () => {
    it('returns false when nothing is inflight', () => {
      assert.isFalse(_network.hasMatching(() => true));
    });

    it('returns true when an inflight request matches the predicate', async () => {
      let resolver;
      const mockFetch = mock(() => new Promise(resolve => { resolver = resolve; }));
      globalThis.fetch = mockFetch;

      const prom = _network.fetch('https://example.com/data', { requestID: 'osm-tile-1', timeout: 0 });
      assert.isTrue(_network.hasMatching(id => id.startsWith('osm-tile-')));
      assert.isFalse(_network.hasMatching(id => id.startsWith('osm-note-')));

      resolver(new Response('{}', { headers: { 'content-type': 'application/json' } }));
      await prom;
    });

    it('returns false after matching requests complete', async () => {
      const mockFetch = mock(() =>
        Promise.resolve(new Response('{}', { headers: { 'content-type': 'application/json' } }))
      );
      globalThis.fetch = mockFetch;

      await _network.fetch('https://example.com/data', { requestID: 'osm-changeset-create', timeout: 0 });
      assert.isFalse(_network.hasMatching(id => id.startsWith('osm-changeset-')));
    });

    it('matches queued requests too', async () => {
      _network.maxInflight = 1;
      let resolver;
      const mockFetch = mock(() => new Promise(resolve => { resolver = resolve; }));
      globalThis.fetch = mockFetch;

      const prom1 = _network.fetch('https://example.com/1', { requestID: 'active-1', timeout: 0 });
      const prom2 = _network.fetch('https://example.com/2', { requestID: 'queued-1', timeout: 0 });
      assert.strictEqual(_network.numQueued, 1);

      // queued request is still visible to hasMatching
      assert.isTrue(_network.hasMatching(id => id === 'queued-1'));

      // Clean up
      _network.abort('queued-1');
      resolver(new Response('{}', { headers: { 'content-type': 'application/json' } }));
      await Promise.allSettled([prom1, prom2]);
    });
  });


  // -- completed / isCompleted / getStatus / markCompleted / forget --

  describe('completed tracking', () => {
    it('records a successfully completed request with its HTTP status', async () => {
      const mockFetch = mock(() =>
        Promise.resolve(new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }))
      );
      globalThis.fetch = mockFetch;

      assert.isFalse(_network.isCompleted('osm-tile-1'));
      await _network.fetch('https://example.com/data', { requestID: 'osm-tile-1', timeout: 0 });
      assert.isTrue(_network.isCompleted('osm-tile-1'));
      assert.strictEqual(_network.getStatus('osm-tile-1'), 200);
    });

    it('records an HTTP-error request with its status (so it is "completed")', async () => {
      const mockFetch = mock(() =>
        Promise.resolve(new Response('Not Found', { status: 404, statusText: 'Not Found' }))
      );
      globalThis.fetch = mockFetch;

      await _network.fetch('https://example.com/missing', { requestID: 'osm-tile-404', timeout: 0 })
        .catch(() => { /* fetch() throws FetchError on http-error */ });

      assert.isTrue(_network.isCompleted('osm-tile-404'));
      assert.strictEqual(_network.getStatus('osm-tile-404'), 404);
    });

    it('does not record an aborted request', async () => {
      const mockFetch = mock((url, init) => {
        return new Promise((resolve, reject) => {
          const onAbort = () => { const err = new Error('Aborted'); err.name = 'AbortError'; reject(err); };
          if (init?.signal?.aborted) { onAbort(); return; }
          init?.signal?.addEventListener('abort', onAbort, { once: true });
        });
      });
      globalThis.fetch = mockFetch;

      const prom = _network.fetch('https://example.com/data', { requestID: 'osm-tile-2', timeout: 0 });
      _network.abort('osm-tile-2');
      await Promise.allSettled([prom]);
      assert.isFalse(_network.isCompleted('osm-tile-2'));
      assert.isUndefined(_network.getStatus('osm-tile-2'));
    });

    it('markCompleted records a skipped request without sending it', () => {
      assert.isFalse(_network.isCompleted('skip-1'));
      _network.markCompleted('skip-1');
      assert.isTrue(_network.isCompleted('skip-1'));
      assert.strictEqual(_network.getStatus('skip-1'), -1);  // STATUS_SKIPPED
    });

    it('markCompleted accepts an explicit status', () => {
      _network.markCompleted('skip-2', 204);
      assert.strictEqual(_network.getStatus('skip-2'), 204);
    });

    it('forget removes a recorded request so it can be retried', () => {
      _network.markCompleted('forget-1');
      assert.isTrue(_network.isCompleted('forget-1'));
      _network.forget('forget-1');
      assert.isFalse(_network.isCompleted('forget-1'));
      assert.isUndefined(_network.getStatus('forget-1'));
    });
  });


  // -- clearAll --

  describe('clearAll', () => {
    it('aborts inflight requests and clears the completed set', async () => {
      const mockFetch = mock(() =>
        Promise.resolve(new Response('{}', { headers: { 'content-type': 'application/json' } }))
      );
      globalThis.fetch = mockFetch;

      await _network.fetch('https://example.com/a', { requestID: 'a', timeout: 0 });
      assert.isTrue(_network.isCompleted('a'));

      _network.clearAll();
      assert.isFalse(_network.isCompleted('a'));
    });
  });


  // -- clearMatching --

  describe('clearMatching', () => {
    it('clears only completed requests matching the predicate', async () => {
      const mockFetch = mock(() =>
        Promise.resolve(new Response('{}', { headers: { 'content-type': 'application/json' } }))
      );
      globalThis.fetch = mockFetch;

      await _network.fetch('https://example.com/1', { requestID: 'osm-tile-1', timeout: 0 });
      await _network.fetch('https://example.com/2', { requestID: 'osm-tile-2', timeout: 0 });
      await _network.fetch('https://example.com/3', { requestID: 'esri-tile-1', timeout: 0 });

      _network.clearMatching(id => id.startsWith('osm-'));

      assert.isFalse(_network.isCompleted('osm-tile-1'));
      assert.isFalse(_network.isCompleted('osm-tile-2'));
      assert.isTrue(_network.isCompleted('esri-tile-1'));  // not matched, retained
    });

    it('passes the full requestID to the predicate (not a substring)', async () => {
      // Regression: iterating the `completed` Map must yield full requestID keys.
      // A buggy `for (const id of completed)` iterates [key, value] entries (or a
      // buggy `for (const [id] of completed)` over a Set destructures each string to
      // its first character), so the predicate would never match.
      const mockFetch = mock(() =>
        Promise.resolve(new Response('{}', { headers: { 'content-type': 'application/json' } }))
      );
      globalThis.fetch = mockFetch;

      await _network.fetch('https://example.com/1', { requestID: 'osm-tile-1', timeout: 0 });
      await _network.fetch('https://example.com/2', { requestID: 'osmose-tile-1', timeout: 0 });

      _network.clearMatching(id => id.startsWith('osm-'));

      assert.isFalse(_network.isCompleted('osm-tile-1'));    // 'osm-' prefix matched
      assert.isTrue(_network.isCompleted('osmose-tile-1'));  // 'osmose-' must NOT match 'osm-'
    });
  });


  // -- fetchRaw --

  describe('fetchRaw', () => {
    it('returns the raw Response without parsing', async () => {
      const rawResponse = new Response('raw body text', {
        headers: { 'content-type': 'text/plain' },
      });
      const mockFetch = mock(() => Promise.resolve(rawResponse));
      globalThis.fetch = mockFetch;

      const response = await _network.fetchRaw('https://example.com/raw', { timeout: 0 });
      assert.instanceOf(response, Response);
      const text = await response.text();
      assert.strictEqual(text, 'raw body text');
    });

    it('supports dedup for fetchRaw', async () => {
      const mockFetch = mock(() => Promise.resolve(new Response('ok')));
      globalThis.fetch = mockFetch;

      const prom1 = _network.fetchRaw('https://example.com/raw', { timeout: 0 });
      const prom2 = _network.fetchRaw('https://example.com/raw', { timeout: 0 });
      await Promise.all([prom1, prom2]);
      assert.strictEqual(mockFetch.mock.calls.length, 1);  // only one network request
    });
  });


  // -- concurrency limiting --

  describe('concurrency limiting', () => {
    it('queues requests when at maxInflight', async () => {
      _network.maxInflight = 2;
      const resolvers = [];
      const mockFetch = mock(() => {
        return new Promise(resolve => {
          resolvers.push(resolve);
        });
      });
      globalThis.fetch = mockFetch;

      const prom1 = _network.fetch('https://example.com/1', { requestID: 'c1', timeout: 0 });
      const prom2 = _network.fetch('https://example.com/2', { requestID: 'c2', timeout: 0 });
      const prom3 = _network.fetch('https://example.com/3', { requestID: 'c3', timeout: 0 });

      assert.strictEqual(_network.numInflight, 3);   // all tracked
      assert.strictEqual(_network.numActive, 2);     // two dispatched
      assert.strictEqual(_network.numQueued, 1);     // third is queued
      assert.strictEqual(mockFetch.mock.calls.length, 2);  // only 2 dispatched

      // Complete first request → third should drain from queue
      resolvers[0](new Response('{}', { headers: { 'content-type': 'application/json' } }));
      await prom1;

      await Bun.sleep(5);  // Give microtask queue a chance to drain
      assert.strictEqual(_network.numQueued, 0);
      assert.strictEqual(mockFetch.mock.calls.length, 3);  // all 3 dispatched now

      // Clean up remaining
      resolvers[1](new Response('{}', { headers: { 'content-type': 'application/json' } }));
      resolvers[2](new Response('{}', { headers: { 'content-type': 'application/json' } }));
      await Promise.all([prom2, prom3]);
    });

    it('aborts queued requests without making a network request', async () => {
      _network.maxInflight = 1;
      let resolver;
      const mockFetch = mock(() => {
        return new Promise(resolve => { resolver = resolve; });
      });
      globalThis.fetch = mockFetch;

      const prom1 = _network.fetch('https://example.com/1', { requestID: 'q1', timeout: 0 });
      const prom2 = _network.fetch('https://example.com/2', { requestID: 'q2', timeout: 0 });

      assert.strictEqual(_network.numQueued, 1);
      assert.strictEqual(mockFetch.mock.calls.length, 1);  // only first dispatched

      _network.abort('q2');
      assert.strictEqual(_network.numQueued, 0);

      const r2 = await Promise.allSettled([prom2]);
      assert.strictEqual(r2[0].status, 'rejected');
      assert.strictEqual(r2[0].reason.name, 'AbortError');

      // Still only 1 fetch was made
      assert.strictEqual(mockFetch.mock.calls.length, 1);

      // Clean up
      resolver(new Response('{}', { headers: { 'content-type': 'application/json' } }));
      await prom1;
    });
  });


  // -- custom fetchFn --

  describe('fetchFn option', () => {
    it('uses a custom fetch function when provided', async () => {
      const customFetch = mock(() =>
        Promise.resolve(new Response(JSON.stringify({ auth: true }), {
          headers: { 'content-type': 'application/json' },
        }))
      );

      const result = await _network.fetch('https://example.com/auth', {
        fetchFn: customFetch,
        timeout: 0,
      });
      assert.deepStrictEqual(result, { auth: true });
      assert.strictEqual(customFetch.mock.calls.length, 1);
    });

    it('honors mainThread even when a worker is available', async () => {
      const originalWorker = context.systems.worker;
      const worker = new MockWorkerSystem(context);
      worker.workerURL = 'https://example.com/worker.js';

      const network = new Rapid.NetworkSystem(context);
      const mockFetch = mock(() =>
        Promise.resolve(new Response(JSON.stringify({ mainThread: true }), {
          headers: { 'content-type': 'application/json' },
        }))
      );

      context.systems.worker = worker;
      globalThis.fetch = mockFetch;

      try {
        await network.initAsync();
        await network.startAsync();

        const result = await network.fetch('https://example.com/main-thread', {
          mainThread: true,
          timeout: 0,
        });

        assert.deepStrictEqual(result, { mainThread: true });
        assert.strictEqual(worker.dispatch.mock.calls.length, 0);
        assert.strictEqual(mockFetch.mock.calls.length, 1);
      } finally {
        context.systems.worker = originalWorker;
      }
    });
  });


  // -- worker/listener dispatch --

  describe('worker/listener dispatch', () => {
    it('falls back to a main-thread listener when no workerURL is set', async () => {
      const originalWorker = context.systems.worker;
      const worker = new MockWorkerSystem(context);

      const network = new Rapid.NetworkSystem(context);

      context.systems.worker = worker;

      try {
        await network.initAsync();
        await network.startAsync();

        worker.registerListener('test:echo', (payload, signal) =>
          Promise.resolve({ ok: true, status: 200, value: { payload, aborted: signal.aborted } }));

        const result = await network.fetch('https://example.com/listener', {
          listenerID: 'test:echo',
          listenerData: { hello: 'world' },
          timeout: 0,
        });

        assert.deepStrictEqual(result.payload, {
          url: 'https://example.com/listener',
          init: {},
          hello: 'world'
        });
        assert.isFalse(result.aborted);
        assert.strictEqual(worker.dispatch.mock.calls.length, 0);
        assert.isAtLeast(worker.getListener.mock.calls.length, 1);
      } finally {
        context.systems.worker = originalWorker;
      }
    });

    it('dispatches listener requests through WorkerSystem and forwards resultPriority', async () => {
      const originalWorker = context.systems.worker;
      const worker = new MockWorkerSystem(context);
      worker.workerURL = 'https://example.com/worker.js';

      const network = new Rapid.NetworkSystem(context);

      worker.dispatch = mock((listenerID, payload, signal, options) => {
        return Promise.resolve({ ok: true, status: 200, value: { listenerID, payload, hasSignal: signal instanceof AbortSignal, options } });
      });

      context.systems.worker = worker;

      try {
        await network.initAsync();
        await network.startAsync();

        network.addRequestInterceptor((url, init) => {
          const headers = Object.fromEntries(new Headers(init.headers).entries());
          headers.authorization = 'Bearer token';
          headers['x-worker-url'] = url;
          return { ...init, headers };
        });

        const result = await network.fetch('https://example.com/tiles/1', {
          listenerID: 'test:worker-listener',
          listenerData: { tileID: '1' },
          resultPriority: 'normal',
          timeout: 0,
        });

        assert.strictEqual(result.listenerID, 'test:worker-listener');
        assert.strictEqual(result.payload.url, 'https://example.com/tiles/1');
        assert.strictEqual(result.payload.tileID, '1');
        assert.strictEqual(new Headers(result.payload.init.headers).get('authorization'), 'Bearer token');
        assert.strictEqual(new Headers(result.payload.init.headers).get('x-worker-url'), 'https://example.com/tiles/1');
        assert.isTrue(result.hasSignal);
        assert.deepStrictEqual(result.options, { resultPriority: 'normal' });
      } finally {
        context.systems.worker = originalWorker;
      }
    });

    it('forwards an affinity key, so tasks that share state go to the same worker', async () => {
      const originalWorker = context.systems.worker;
      const worker = new MockWorkerSystem(context);
      worker.workerURL = 'https://example.com/worker.js';
      worker.dispatch = mock((listenerID, payload, signal, options) => Promise.resolve({ ok: true, status: 200, value: { payload, options } }));
      context.systems.worker = worker;

      try {
        const network = new Rapid.NetworkSystem(context);
        await network.initAsync();
        await network.startAsync();

        const result = await network.fetch('https://example.com/archive.pmtiles', {
          requestID: 'tile-1',
          listenerID: 'test:worker-listener',
          affinity: 'https://example.com/archive.pmtiles',
          timeout: 0
        });
        assert.deepStrictEqual(result.options, { affinity: 'https://example.com/archive.pmtiles' });
        assert.notProperty(result.payload.init, 'affinity', 'not part of the request');
      } finally {
        context.systems.worker = originalWorker;
      }
    });
  });


  // -- cleanup after reset --

  describe('resetAsync', () => {
    it('aborts all inflight requests on reset', async () => {
      const mockFetch = mock((url, init) => {
        return new Promise((resolve, reject) => {
          const onAbort = () => { const err = new Error('Aborted'); err.name = 'AbortError'; reject(err); };
          if (init?.signal?.aborted) { onAbort(); return; }
          init?.signal?.addEventListener('abort', onAbort, { once: true });
        });
      });
      globalThis.fetch = mockFetch;

      const prom = _network.fetch('https://example.com/reset.json', { requestID: 'reset', timeout: 0 });
      assert.strictEqual(_network.numInflight, 1);

      await _network.resetAsync();

      const result = await Promise.allSettled([prom]);
      assert.strictEqual(result[0].status, 'rejected');
      assert.strictEqual(_network.numInflight, 0);
    });
  });


  // -- inflight cleanup in .finally() --

  describe('inflight cleanup', () => {
    it('removes inflight entry even when fetch rejects with a non-abort error', async () => {
      const mockFetch = mock(() => Promise.reject(new Error('network error')));
      globalThis.fetch = mockFetch;

      const prom = _network.fetch('https://example.com/fail.json', { requestID: 'fail', timeout: 0 });
      assert.isTrue(_network.isInflight('fail'));

      try {
        await prom;
      } catch {
        // expected
      }
      assert.isFalse(_network.isInflight('fail'));
    });
  });
});
