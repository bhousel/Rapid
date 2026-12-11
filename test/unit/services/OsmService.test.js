import { afterAll, afterEach, beforeAll, beforeEach, describe, it, mock } from 'bun:test';
import { promisify } from 'bun:util';
import { assert } from 'chai';
import { DOMImplementation, XMLSerializer } from '@xmldom/xmldom';
import fetchMock from 'fetch-mock';
import * as Rapid from '../../../modules/headless.js';
import * as sample from './OsmService.sample.js';


describe('OsmService', () => {
  // Setup context..
  const context = new Rapid.MockContext();
  context.systems = {
    gfx:     new Rapid.MockGfxSystem(context),
    network: new Rapid.NetworkSystem(context),
    spatial: new Rapid.SpatialSystem(context),
    worker:  new Rapid.WorkerSystem(context),
  };

  // Spy on redraws..
  const gfx = context.systems.gfx;
  const spyRedraw = mock();
  // What the spatial system reports of the data that a load wrote: the map's layers draw what arrived from that
  const spyReport = mock();
  context.systems.spatial.on('datachange', changes => {
    if ([...changes.values()].some(change => !change.cleared)) spyReport(changes);
  });
  gfx.immediateRedraw = spyRedraw;
  gfx.deferredRedraw = spyRedraw;
  gfx.requestFrame = spyRedraw;   // (a frame without a pass: what a loaded tile asks for)

  // Setup fetchMock..
  beforeAll(() => {
    fetchMock
      .mockGlobal()
      .sticky(/api\/capabilities\.json/, sample.capabilitiesJSON)
      .sticky(/user\/details\.json/, sample.userJSON)
      .sticky(/user\/preferences\.json/, sample.preferencesJSON)
      .sticky(/changesets\.json\?user=/, sample.changesetsJSON);
  });

  afterAll(() => {
    fetchMock.hardReset({ includeSticky: true });
    spyRedraw.mockReset();
  });

  beforeEach(() => {
    fetchMock.removeRoutes().clearHistory();
    spyRedraw.mockClear();
    spyReport.mockClear();
  });


  // Test construction and startup of the service..
  describe('lifecycle', () => {
    describe('constructor', () => {
      it('constructs an OsmService from a context', () => {
        const osm = new Rapid.OsmService(context);
        assert.instanceOf(osm, Rapid.OsmService);
        assert.strictEqual(osm.id, 'osm');
        assert.strictEqual(osm.context, context);
        assert.instanceOf(osm.requiredDependencies, Set);
        assert.instanceOf(osm.optionalDependencies, Set);
        assert.isTrue(osm.autoStart);

        assert.deepEqual(osm._tileCache, {});
        assert.deepEqual(osm._noteCache, {});
        assert.deepEqual(osm._userCache, {});
        assert.strictEqual(osm.connectionID, 0);
      });
    });

    describe('initAsync', () => {
      it('returns a promise to init', () => {
        const osm = new Rapid.OsmService(context);
        const prom = osm.initAsync();
        assert.instanceOf(prom, Promise);
        return prom
          .then(() => {
            assert.isNull(osm._tileCache.lastv);
            assert.instanceOf(osm._noteCache.toLoad, Set);
            assert.instanceOf(osm._userCache.toLoad, Set);
            assert.isAbove(osm.connectionID, 0);
          });
      });

      it('rejects if a dependency is missing', () => {
        const osm = new Rapid.OsmService(context);
        osm.requiredDependencies.add('missing');
        const prom = osm.initAsync();
        assert.instanceOf(prom, Promise);
        return prom
          .then(() => assert.fail('Promise was fulfilled but should have been rejected'))
          .catch(err => assert.match(err, /cannot init/i));
      });
    });

    describe('startAsync', () => {
      it('returns a promise to start', () => {
        const osm = new Rapid.OsmService(context);
        const prom = osm.initAsync().then(() => osm.startAsync());
        assert.instanceOf(prom, Promise);
        return prom
          .then(() => assert.isTrue(osm.started));
      });
    });

    describe('resetAsync', () => {
      it('returns a promise to reset', () => {
        const osm = new Rapid.OsmService(context);
        osm._tileCache = {};
        osm._noteCache = {};
        osm._userCache = {};

        const prom = osm.resetAsync();
        assert.instanceOf(prom, Promise);
        return prom
          .then(() => {
            assert.isNull(osm._tileCache.lastv);
            assert.instanceOf(osm._noteCache.toLoad, Set);
            assert.instanceOf(osm._userCache.toLoad, Set);
          });
      });
    });

    describe('switchAsync', () => {
      it('returns a promise to switch connection and reset', () => {
        const osm = new Rapid.OsmService(context);
        const opts = {
          url: 'https://www.example.com',
          apiUrl: 'https://api.example.com'
        };

        const prom = osm.switchAsync(opts);
        assert.instanceOf(prom, Promise);
        return prom
          .then(() => {
            assert.strictEqual(osm.wwwroot, 'https://www.example.com');
          });
      });

      it('emits an authchange event and requests a redraw', () => {
        const osm = new Rapid.OsmService(context);
        const spyAuthChange = mock();
        osm.on('authchange', spyAuthChange);
        const opts = {
          url: 'https://www.example.com',
          apiUrl: 'https://api.example.com'
        };

        const prom = osm.switchAsync(opts);
        assert.instanceOf(prom, Promise);
        return prom
          .then(() => {
            assert.lengthOf(spyAuthChange.mock.calls, 1);   // authchange emitted once
            assert.lengthOf(spyRedraw.mock.calls, 1);       // redraw called once
          });
      });
    });
  });


  // Test an already-constructed instance of the service..
  // Note that `beforeEach` resets and logs out the user.
  // You'll need to call `loginAsync` if you want to test as a logged-in user.
  describe('methods', () => {
    let _osm;

    function loginAsync() {
      return _osm.switchAsync({
        url: 'https://www.openstreetmap.org',
        apiUrl: 'https://api.openstreetmap.org',
        client_id: 'O3g0mOUuA2WY5Fs826j5tP260qR3DDX7cIIE2R2WWSc',
        access_token: 'foo'  // preauth
      });
    }

    beforeAll(() => {
      _osm = new Rapid.OsmService(context);
      return _osm.initAsync().then(() => _osm.startAsync());
    });

    beforeEach(() => {
      // reset viewport
      context.viewport.transform = { x: -116508, y: 0, z: 14 };  // [10°, 0°]
      context.viewport.dimensions = [64, 64];
      _osm.logout();                  // note: logout now triggers a redraw.
      spyRedraw.mockClear();    // exclude that redraw from the call count
      return _osm.resetAsync();
    });

    afterEach(() => {
      context.systems.scheduler?.cancel('osm-reload-api-status');
    });


    describe('connectionID', () => {
      it('changes the connectionID every time service is reset', () => {
        const originalID = _osm.connectionID;
        return _osm.resetAsync()
          .then(() => {
            assert.isAbove(_osm.connectionID, originalID);
          });
      });

      it('changes the connectionID every time service is switched', () => {
        const originalID = _osm.connectionID;
        const opts = {
          url: 'https://api06.dev.openstreetmap.org',
          apiUrl: 'https://api06.dev.openstreetmap.org'
        };
        return _osm.switchAsync(opts)
          .then(() => {
            assert.isAbove(_osm.connectionID, originalID);
          });
      });
    });


    describe('changesetURL', () => {
      it('provides a changeset url based on wwwroot', () => {
        assert.strictEqual(_osm.changesetURL(2), `${_osm.wwwroot}/changeset/2`);
      });
    });


    describe('changesetsURL', () => {
      it('provides a local changesets url based on wwwroot', () => {
        const center = [-74.65, 40.65];
        const zoom = 17;
        assert.strictEqual(_osm.changesetsURL(center, zoom), `${_osm.wwwroot}/history#map=17/40.65000/-74.65000`);
      });
    });


    describe('entityURL', () => {
      it('provides an entity url for a node based on wwwroot', () => {
        const e = new Rapid.OsmNode(context, { id: 'n1' });
        assert.strictEqual(_osm.entityURL(e), `${_osm.wwwroot}/node/1`);
      });

      it('provides an entity url for a way based on wwwroot', () => {
        const e = new Rapid.OsmWay(context, { id: 'w1' });
        assert.strictEqual(_osm.entityURL(e), `${_osm.wwwroot}/way/1`);
      });

      it('provides an entity url for a relation based on wwwroot', () => {
        const e = new Rapid.OsmRelation(context, { id: 'r1' });
        assert.strictEqual(_osm.entityURL(e), `${_osm.wwwroot}/relation/1`);
      });
    });


    describe('historyURL', () => {
      it('provides a history url for a node based on wwwroot', () => {
        const e = new Rapid.OsmNode(context, { id: 'n1' });
        assert.strictEqual(_osm.historyURL(e), `${_osm.wwwroot}/node/1/history`);
      });

      it('provides a history url for a way based on wwwroot', () => {
        const e = new Rapid.OsmWay(context, { id: 'w1' });
        assert.strictEqual(_osm.historyURL(e), `${_osm.wwwroot}/way/1/history`);
      });

      it('provides a history url for a relation based on wwwroot', () => {
        const e = new Rapid.OsmRelation(context, { id: 'r1' });
        assert.strictEqual(_osm.historyURL(e), `${_osm.wwwroot}/relation/1/history`);
      });
    });


    describe('userURL', () => {
      it('provides a user url based on wwwroot', () => {
        assert.strictEqual(_osm.userURL('bob'), `${_osm.wwwroot}/user/bob`);
      });
    });


    describe('loadFromAPI', () => {
      const path = '/api/0.6/map.json?bbox=-74.542,40.655,-74.541,40.656';
      it('returns an object', () => {
        const loadFromAPI = promisify(_osm.loadFromAPI).bind(_osm);
        fetchMock.route(/map\.json/, sample.mapJSON);

        return loadFromAPI(path)
          .then(result => {
            assert.isObject(result);
          });
      });

      it('retries an authenticated call unauthenticated if 400 Bad Request', () => {
        const loadFromAPI = promisify(_osm.loadFromAPI).bind(_osm);
        const badResponse = { status: 400, body: 'Bad Request', headers: { 'Content-Type': 'text/plain' } };
        fetchMock
          .route(match => /map\.json/.test(match.url) && match.options.headers?.authorization,  badResponse)
          .route(match => /map\.json/.test(match.url) && !match.options.headers?.authorization, sample.mapJSON);

        return loginAsync()
          .then(() => loadFromAPI(path))
          .then(result => {
            assert.isObject(result);
            assert.isNotOk(_osm.authenticated());

            const calls = fetchMock.callHistory.calls().filter(call => call.url.includes('map.json'));
            assert.lengthOf(calls, 2);
            assert.property((calls[0].options.headers || {}), 'authorization');
            assert.notProperty((calls[1].options.headers || {}), 'authorization');
          });
      });

      it(`doesn't log out when a call asks for too many nodes`, () => {
        const loadFromAPI = promisify(_osm.loadFromAPI).bind(_osm);
        const tooMany = { status: 400, body: 'You requested too many nodes (limit is 50000). Either request a smaller area, or use planet.osm', headers: { 'Content-Type': 'text/plain' } };
        fetchMock.route(/map\.json/, tooMany);

        return loginAsync()
          .then(() => loadFromAPI(path))
          .then(() => assert.fail('expected an error'), err => {
            assert.isTrue(err.tooManyNodes);
            assert.isOk(_osm.authenticated(), 'still logged in');
            const calls = fetchMock.callHistory.calls().filter(call => call.url.includes('map.json'));
            assert.lengthOf(calls, 1, 'not tried again');
          });
      });

      it('retries an authenticated call unauthenticated if 401 Unauthorized', () => {
        const loadFromAPI = promisify(_osm.loadFromAPI).bind(_osm);
        const badResponse = { status: 401, body: 'Unauthorized', headers: { 'Content-Type': 'text/plain' } };
        fetchMock
          .route(match => /map\.json/.test(match.url) && match.options.headers?.authorization,  badResponse)
          .route(match => /map\.json/.test(match.url) && !match.options.headers?.authorization, sample.mapJSON);

        return loginAsync()
          .then(() => loadFromAPI(path))
          .then(result => {
            assert.isObject(result);
            assert.isNotOk(_osm.authenticated());

            const calls = fetchMock.callHistory.calls().filter(call => call.url.includes('map.json'));
            assert.lengthOf(calls, 2);
            assert.property((calls[0].options.headers || {}), 'authorization');
            assert.notProperty((calls[1].options.headers || {}), 'authorization');
          });
      });

      it('retries an authenticated call unauthenticated if 403 Forbidden', done => {
        const loadFromAPI = promisify(_osm.loadFromAPI).bind(_osm);
        const badResponse = { status: 403, body: 'Forbidden', headers: { 'Content-Type': 'text/plain' } };
        fetchMock
          .route(match => /map\.json/.test(match.url) && match.options.headers?.authorization,  badResponse)
          .route(match => /map\.json/.test(match.url) && !match.options.headers?.authorization, sample.mapJSON);

        return loginAsync()
          .then(() => loadFromAPI(path))
          .then(result => {
            assert.isObject(result);
            assert.isNotOk(_osm.authenticated());

            const calls = fetchMock.callHistory.calls().filter(call => call.url.includes('map.json'));
            assert.lengthOf(calls, 2);
            assert.property((calls[0].options.headers || {}), 'authorization');
            assert.notProperty((calls[1].options.headers || {}), 'authorization');
          });
      });

      it('receives an error when receiving a partial response', () => {
        const loadFromAPI = promisify(_osm.loadFromAPI).bind(_osm);
        const path = '/api/0.6/map.json?bbox=-74.542,40.655,-74.541,40.656';
        fetchMock.route(/map\.json/, sample.mapJSONerror1);

        return loginAsync()
          .then(() => loadFromAPI(path))
          .then(val => assert.fail(`Promise was fulfilled but should have been rejected: ${val}`))
          .catch(err => assert.match(err.message, /partial response:\s+something went wrong loading postgres/i));
      });
    });


    describe('loadTiles', () => {
      beforeEach(() => {
        const v = context.viewport;
        v.transform.zoom = 20;
        v.transform.translation = [55212042.434589595, 33248879.510193843];  // -74.0444216, 40.6694299
        v.dimensions = [64, 64];
      });

      it('loads a tile of data and requests a redraw', async () => {
        fetchMock.route(/map\.json/, sample.mapJSON, { delay: 1 });
        _osm.loadTiles();

        await Bun.sleep(5);  // after all fetches have settled
        assert.isTrue(_osm.isDataLoaded([-74.0444216, 40.6694299]), 'tile was loaded');
        const mapCalls = fetchMock.callHistory.calls().filter(c => /map\.json/.test(c.url));
        assert.lengthOf(mapCalls, 1, 'map.json fetched once');
        assert.lengthOf(spyRedraw.mock.calls, 1, 'redraw called once');
      });

      it('returns only the entities, not the response bounds', async () => {
        fetchMock.route(/map\.json/, sample.mapJSON, { delay: 1 });
        const types = [];
        _osm.loadTiles((err, results) => types.push(...(results?.data ?? []).map(d => d.type)));

        await Bun.sleep(5);  // after all fetches have settled
        assert.isNotEmpty(types);
        assert.sameMembers([...new Set(types)], ['node', 'way', 'relation']);
      });

      it(`doesn't retry inflight tiles`, async () => {
        fetchMock.route(/map\.json/, sample.mapJSON, { delay: 1 });
        _osm.loadTiles();
        context.viewport.transform.v++;  // touch viewport
        _osm.loadTiles();               // try again

        await Bun.sleep(5);  // after all fetches have settled
        assert.isTrue(_osm.isDataLoaded([-74.0444216, 40.6694299]), 'tile was loaded');
        const mapCalls = fetchMock.callHistory.calls().filter(c => /map\.json/.test(c.url));
        assert.lengthOf(mapCalls, 1, 'map.json fetched once');
        assert.lengthOf(spyRedraw.mock.calls, 1, 'redraw called once');
      });

      it(`doesn't retry loaded tiles`, async () => {
        fetchMock.route(/map\.json/, sample.mapJSON, { delay: 1 });
        _osm.loadTiles();

        await Bun.sleep(5);  // after all fetches have settled
        assert.isTrue(_osm.isDataLoaded([-74.0444216, 40.6694299]), 'tile was loaded');

        context.viewport.transform.v++;  // touch viewport
        _osm.loadTiles();               // try again

        await Bun.sleep(5);  // after all fetches have settled
        const mapCalls = fetchMock.callHistory.calls().filter(c => /map\.json/.test(c.url));
        assert.lengthOf(mapCalls, 1, 'map.json fetched once');
        assert.lengthOf(spyRedraw.mock.calls, 1, 'redraw called once');
      });

      it('aborts unwanted tile requests', async () => {
        fetchMock.route(/map\.json/, sample.mapJSON, { delay: 1 });
        _osm.loadTiles();

        // Move the viewport far away while fetches are still pending
        // (shift by 50000 units at zoom 20 to land on a different zoom-16 tile)
        const v = context.viewport;
        v.transform.translation = [55262042.434589595, 33248879.510193843];
        _osm.loadTiles();

        await Bun.sleep(5);  // after all fetches have settled
        assert.isFalse(_osm.isDataLoaded([-74.0444216, 40.6694299]), 'old tile was not loaded');
        const mapCalls = fetchMock.callHistory.calls().filter(c => /map\.json/.test(c.url));
        assert.lengthOf(mapCalls, 2, 'map.json fetched twice - but one was aborted');
      });

      it('allows retrying errored tiles', async () => {
        const errResponse = { status: 403, body: 'Forbidden', headers: { 'Content-Type': 'text/plain' } };
        fetchMock.route(/map\.json/, errResponse, { delay: 1 });
        _osm.loadTiles();

        await Bun.sleep(5);  // after all fetches have settled
        assert.isFalse(_osm.isDataLoaded([-74.0444216, 40.6694299]), 'tile is NOT considered loaded');
        let mapCalls = fetchMock.callHistory.calls().filter(c => /map\.json/.test(c.url));
        assert.lengthOf(mapCalls, 1, 'map.json fetched once');
        assert.lengthOf(spyRedraw.mock.calls, 0, 'redraw not called on error');

        context.viewport.transform.v++;  // touch viewport
        _osm.loadTiles();               // try again

        await Bun.sleep(5);  // after all fetches have settled
        mapCalls = fetchMock.callHistory.calls().filter(c => /map\.json/.test(c.url));
        assert.lengthOf(mapCalls, 2, 'map.json fetched again (retry allowed)');
      });
    });


    // The API answers 400 to a map call for an area with more than 50,000 nodes in it.
    describe('tiles with too many nodes', () => {
      const HERE = [-74.0444216, 40.6694299];
      const tooMany = { status: 400, body: 'You requested too many nodes (limit is 50000). Either request a smaller area, or use planet.osm', headers: { 'Content-Type': 'text/plain' } };
      const mapCalls = () => fetchMock.callHistory.calls().filter(c => /map\.json/.test(c.url));
      const bboxOf = (x, y, z) => _osm._makeTile(x, y, z).wgs84Extent.toParam();   // what `loadTile` asks for, for a tile
      let dense;   // the bboxes that have too many nodes

      beforeEach(() => {
        const v = context.viewport;
        v.transform.zoom = 20;
        v.transform.translation = [55212042.434589595, 33248879.510193843];  // -74.0444216, 40.6694299
        v.dimensions = [64, 64];
        const [x, y, z] = _osm.getTileAtLoc(HERE).xyz;
        dense = new Set([bboxOf(x, y, z)]);
        fetchMock.route(/map\.json/, call => dense.has(new URL(call.url).searchParams.get('bbox')) ? tooMany : sample.mapJSON, { delay: 1 });
      });

      it('loads the tile as its four children', async () => {
        const loaded = [];
        _osm.loadTiles((err, results) => { if (!err) loaded.push(results.tile.id); });

        await Bun.sleep(10);  // after all fetches have settled
        const [x, y] = [19288, 24650];   // the zoom-16 tile here
        assert.sameMembers(loaded, [`${2 * x},${2 * y},17`, `${2 * x + 1},${2 * y},17`, `${2 * x},${2 * y + 1},17`, `${2 * x + 1},${2 * y + 1},17`]);
        assert.lengthOf(mapCalls(), 5, 'the tile, then its children');
        assert.isTrue(_osm.isDataLoaded(HERE));
        assert.strictEqual(_osm.getTileAtLoc(HERE).xyz[2], 17, 'its tile there is a child now');
      });

      it('asks for the children, not the tile, after that', async () => {
        _osm.loadTiles();
        await Bun.sleep(10);  // after all fetches have settled
        assert.lengthOf(mapCalls(), 5);

        await _osm.resetAsync();   // (forgets what was loaded, and which tiles are dense)
        _osm._denseTiles.add(_osm.getTileAtLoc(HERE).id);
        context.viewport.transform.v++;
        _osm.loadTiles();
        await Bun.sleep(10);
        assert.lengthOf(mapCalls(), 9, 'only the four children again');
      });

      it('loads its children when it is asked for by itself', async () => {
        const tile = _osm.getTileAtLoc(HERE);
        _osm._denseTiles.add(tile.id);
        _osm.loadTile(tile);

        await Bun.sleep(10);  // after all fetches have settled
        assert.lengthOf(mapCalls(), 4, 'only the four children');
        assert.isTrue(_osm.isDataLoaded(HERE));
      });

      it(`doesn't abort the children while the view still covers the tile`, async () => {
        fetchMock.removeRoutes()
          .route(call => dense.has(new URL(call.url).searchParams.get('bbox')), tooMany, { delay: 1 })
          .route(/map\.json/, sample.mapJSON, { delay: 20 });
        _osm.loadTiles();
        await Bun.sleep(8);   // the tile was refused, and its children are in flight

        context.viewport.transform.v++;   // (the view changes, and still covers the tile)
        _osm.loadTiles();
        await Bun.sleep(40);  // after all fetches have settled
        assert.lengthOf(mapCalls(), 5, 'the children were asked for once');
        assert.isTrue(_osm.isDataLoaded(HERE));
      });

      it('splits a child again, if it has too many nodes too', async () => {
        const [x, y, z] = _osm.getTileAtLoc(HERE).xyz;
        dense.add(bboxOf(2 * x, 2 * y, z + 1));
        _osm.loadTiles();

        await Bun.sleep(15);  // after all fetches have settled
        assert.lengthOf(mapCalls(), 1 + 4 + 4, 'the tile, its children, and one child\'s children');
        assert.isTrue(_osm.isDataLoaded(Rapid.sdk.projWorldToWgs84(_osm._makeTile(4 * x, 4 * y, z + 2).worldExtent.center())));
      });

      it('puts the children on the wanted list, in place of a wanted tile', async () => {
        const east = [HERE[0] + 0.006 * 3, HERE[1]];
        const [x, y, z] = _osm.getTileAtLoc(east).xyz;
        dense = new Set([bboxOf(x, y, z)]);
        _osm.loadTileAtLoc(east);

        await Bun.sleep(15);  // after all fetches have settled
        assert.lengthOf(mapCalls(), 5);
        assert.isTrue(_osm.isDataLoaded(east));
        assert.strictEqual(_osm._wanted.size, 0);
      });
    });


    describe('loadTileAtLoc', () => {
      const HERE = [-74.0444216, 40.6694299];
      const east = k => [HERE[0] + 0.006 * k, HERE[1]];   // k zoom-16 tiles east of here (0.0055° wide)
      const mapCalls = () => fetchMock.callHistory.calls().filter(c => /map\.json/.test(c.url));
      const requestID = loc => `osm-data-tile-${_osm.getTileAtLoc(loc).id}`;

      beforeEach(() => {
        const v = context.viewport;
        v.transform.zoom = 20;
        v.transform.translation = [55212042.434589595, 33248879.510193843];  // -74.0444216, 40.6694299
        v.dimensions = [64, 64];
      });

      it('loads a tile outside the view', async () => {
        fetchMock.route(/map\.json/, sample.mapJSON, { delay: 1 });
        _osm.loadTileAtLoc(east(3));

        await Bun.sleep(5);  // after all fetches have settled
        assert.isTrue(_osm.isDataLoaded(east(3)));
        assert.lengthOf(mapCalls(), 1);
      });

      it(`doesn't abort a wanted tile when the view moves away`, async () => {
        fetchMock.route(/map\.json/, sample.mapJSON, { delay: 1 });
        _osm.loadTileAtLoc(HERE);

        const v = context.viewport;
        v.transform.translation = [55262042.434589595, 33248879.510193843];   // a different zoom-16 tile
        _osm.loadTiles();

        await Bun.sleep(5);  // after all fetches have settled
        assert.isTrue(_osm.isDataLoaded(HERE), 'the wanted tile was loaded');
      });

      it('waits for the view\'s own tiles', async () => {
        fetchMock.route(/map\.json/, sample.mapJSON, { delay: 1 });
        _osm.loadTiles();
        _osm.loadTileAtLoc(east(3));
        assert.isFalse(context.systems.network.isInflight(requestID(east(3))), 'not while the view loads');

        await Bun.sleep(10);  // after all fetches have settled
        assert.isTrue(_osm.isDataLoaded(HERE));
        assert.isTrue(_osm.isDataLoaded(east(3)), 'then it was loaded');
      });

      it('loads a few at a time, nearest the view first', async () => {
        fetchMock.route(/map\.json/, sample.mapJSON, { delay: 1 });
        _osm.loadTiles();                                       // (the view's tile, so the others wait)
        for (const k of [4, 6, 1, 5, 3, 2]) _osm.loadTileAtLoc(east(k));

        const network = context.systems.network;
        await Bun.sleep(2);  // the view's tile has settled, and its `done` sent the wanted ones
        const inflight = [1, 2, 3, 4, 5, 6].filter(k => network.isInflight(requestID(east(k))));
        assert.deepEqual(inflight, [1, 2, 3, 4]);

        await Bun.sleep(20);  // after all fetches have settled
        assert.isTrue([1, 2, 3, 4, 5, 6].every(k => _osm.isDataLoaded(east(k))));
      });

      it('tries a failed tile again, after a while', async () => {
        const errResponse = { status: 403, body: 'Forbidden', headers: { 'Content-Type': 'text/plain' } };
        fetchMock.route(/map\.json/, errResponse, { delay: 1 });
        _osm.loadTileAtLoc(east(3));

        await Bun.sleep(5);  // after all fetches have settled
        assert.isFalse(_osm.isDataLoaded(east(3)));
        _osm.loadTileAtLoc(east(3));   // (asked again right away)
        assert.lengthOf(mapCalls(), 1, 'not again right away');

        const realNow = Date.now;
        try {
          Date.now = () => realNow() + 2001;
          _osm.loadTileAtLoc(east(3));
        } finally {
          Date.now = realNow;
        }
        await Bun.sleep(5);  // after all fetches have settled
        assert.lengthOf(mapCalls(), 2, 'again after a while');
      });

      it('drops a tile that nothing has asked for again in a while', async () => {
        fetchMock.route(/map\.json/, sample.mapJSON, { delay: 1 });
        _osm.loadTiles();                // (the view's tile, so the other one waits)
        _osm.loadTileAtLoc(east(3));

        const realNow = Date.now;
        try {
          Date.now = () => realNow() + 30001;
          await Bun.sleep(5);           // the view's tile settles meanwhile
        } finally {
          Date.now = realNow;
        }
        await Bun.sleep(5);
        assert.isFalse(_osm.isDataLoaded(east(3)));
        assert.lengthOf(mapCalls(), 1, 'only the view\'s tile');
      });

      it('makes room for a nearer tile when the list is full, by dropping the furthest', () => {
        fetchMock.route(/map\.json/, sample.mapJSON, { delay: 1 });
        _osm.loadTiles();                // (the view's tile, so the others wait)
        const max = _osm.maxWantedTiles;
        for (let k = 2; k < max + 2; k++) _osm.loadTileAtLoc(east(k));
        assert.strictEqual(_osm._wanted.size, max);

        _osm.loadTileAtLoc(east(max + 5));   // further than all of them: no room
        assert.isFalse(_osm._wanted.has(requestID(east(max + 5))));

        _osm.loadTileAtLoc(east(1));         // nearer: the furthest gives way
        assert.strictEqual(_osm._wanted.size, max);
        assert.isTrue(_osm._wanted.has(requestID(east(1))));
        assert.isFalse(_osm._wanted.has(requestID(east(max + 1))));
      });
    });


    // The OSM API answers 429 to map requests when one address has downloaded too much.
    // Its other calls (capabilities, user details) go on working meanwhile.
    describe('rate limits', () => {
      const tooMany = seconds => ({
        status: 429,
        body: `You have downloaded too much data. Please try again in ${seconds} seconds.`,
        headers: { 'Content-Type': 'text/plain' }
      });
      const mapCalls = () => fetchMock.callHistory.calls().filter(c => /map\.json/.test(c.url));
      let statuses;
      const onStatusChange = status => statuses.push(status);

      beforeEach(() => {
        const v = context.viewport;
        v.transform.zoom = 20;
        v.transform.translation = [55212042.434589595, 33248879.510193843];  // -74.0444216, 40.6694299
        v.dimensions = [64, 64];
        statuses = [];
        _osm.on('apistatuschange', onStatusChange);
      });

      afterEach(() => {
        _osm.off('apistatuschange', onStatusChange);
      });

      it('reports a rate limit for as long as the API said, though its status check succeeds', async () => {
        fetchMock.route(/map\.json/, tooMany(30), { delay: 1 });
        _osm.loadTiles();

        await Bun.sleep(10);  // the tile's 429, then the status check it sets off
        assert.deepEqual(statuses, ['ratelimit']);
        const rateLimit = _osm.getRateLimit();
        assert.isOk(rateLimit, 'the rate limit is still on');
        assert.strictEqual(rateLimit.duration, 30);
        assert.isAtMost(rateLimit.remaining, 30);
      });

      it('asks for no tiles while the rate limit is on', async () => {
        fetchMock.route(/map\.json/, tooMany(30), { delay: 1 });
        _osm.loadTiles();
        await Bun.sleep(10);
        assert.lengthOf(mapCalls(), 1);

        context.viewport.transform.v++;  // touch viewport
        _osm.loadTiles();
        await Bun.sleep(5);
        assert.lengthOf(mapCalls(), 1, 'no second request');
      });

      it('keeps the longer of two rate limits', async () => {
        _osm.setRateLimit(30);
        _osm.setRateLimit(5);
        assert.strictEqual(_osm.getRateLimit().duration, 30);
        _osm.setRateLimit(60);
        assert.strictEqual(_osm.getRateLimit().duration, 60);
      });

      it('when the time is up, says the API is back and loads the view again by itself', async () => {
        fetchMock.route(/map\.json/, tooMany(1), { delay: 1 });
        _osm.loadTiles();
        await Bun.sleep(10);
        assert.deepEqual(statuses, ['ratelimit']);
        assert.isFalse(_osm.isDataLoaded([-74.0444216, 40.6694299]));

        // The API answers again..
        fetchMock.removeRoutes();
        fetchMock.route(/map\.json/, sample.mapJSON, { delay: 1 });
        spyRedraw.mockClear();

        await Bun.sleep(1700);  // ..and the second is over
        assert.isNull(_osm.getRateLimit());
        assert.deepEqual(statuses, ['ratelimit', 'online']);
        assert.isAtLeast(spyRedraw.mock.calls.length, 1, 'a redraw was requested');

        // The redraw asks for the view's tiles, as the map does on every frame. The view hasn't moved.
        _osm.loadTiles();
        await Bun.sleep(10);
        assert.lengthOf(mapCalls(), 2, 'the tile was asked for again');
        assert.isTrue(_osm.isDataLoaded([-74.0444216, 40.6694299]), 'and loaded');
      });

      it('does nothing when the time is up after a reset', async () => {
        fetchMock.route(/map\.json/, tooMany(1), { delay: 1 });
        _osm.loadTiles();
        await Bun.sleep(10);
        await _osm.resetAsync();
        statuses = [];
        spyRedraw.mockClear();

        await Bun.sleep(1700);
        assert.deepEqual(statuses, []);
        assert.lengthOf(spyRedraw.mock.calls, 0);
      });
    });


////    it('isDataLoaded', () => {
////      expect(_osm.isDataLoaded([-74.0444216, 40.6694299])).to.be.false;
////
////      const bbox = { minX: -75, minY: 40, maxX: -74, maxY: 41, id: 'fake' };
////      _osm._tileCache.rbush.insert(bbox);
////
////      expect(_osm.isDataLoaded([-74.0444216, 40.6694299])).to.be.true;
////    });
//  });


    describe('loadEntityAsync', () => {
      it('loads a node', () => {
        fetchMock.route(/node\/1\.json/, sample.nodeJSON);

        const id = 'n1';
        const prom = _osm.loadEntityAsync(id);
        assert.instanceOf(prom, Promise);

        return prom
          .then(results => {
            const data = results.data;
            assert.isArray(data);
            assert.lengthOf(data, 1);
            assert.strictEqual(data[0].type, 'node');
            assert.strictEqual(data[0].id, id);
          });
      });

      it('loads a way', () => {
        fetchMock.route(/way\/1\/full\.json/, sample.wayJSON);

        const id = 'w1';
        const prom = _osm.loadEntityAsync(id);
        assert.instanceOf(prom, Promise);

        return prom
          .then(results => {
            const data = results.data;
            assert.isArray(data);
            assert.lengthOf(data, 1);
            assert.strictEqual(data[0].type, 'way');
            assert.strictEqual(data[0].id, id);
          });
      });

      it('does not cache repeat requests', () => {
        fetchMock.route(/node\/1\.json/, sample.nodeJSON);

        const id = 'n1';
        let entity1, entity2;
        const prom = _osm.loadEntityAsync(id);
        assert.instanceOf(prom, Promise);

        return prom
          .then(results => {
            const data = results.data;
            assert.isArray(data);
            assert.lengthOf(data, 1);
            entity1 = data[0];
            assert.strictEqual(data[0].id, id);
          })
          .then(() => _osm.loadEntityAsync(id))
          .then(results => {
            const data = results.data;
            assert.isArray(data);
            assert.lengthOf(data, 1);
            entity2 = data[0];

            assert.deepEqual(entity1, entity2);
            assert.notStrictEqual(entity1, entity2);  // !==
          });
      });
    });


    describe('loadEntityVersionAsync', () => {
      it('loads a node', () => {
        fetchMock.route(/node\/1\/1\.json/, sample.nodeJSON);

        const id = 'n1';
        const prom = _osm.loadEntityVersionAsync(id, 1);
        assert.instanceOf(prom, Promise);

        return prom
          .then(results => {
            const data = results.data;
            assert.isArray(data);
            assert.lengthOf(data, 1);
            assert.strictEqual(data[0].type, 'node');
            assert.strictEqual(data[0].id, id);
          });
      });

      it('loads a way', () => {
        fetchMock.route(/way\/1\/1\.json/, sample.wayJSON);

        const id = 'w1';
        const prom = _osm.loadEntityVersionAsync(id, 1);
        assert.instanceOf(prom, Promise);

        return prom
          .then(results => {
            const data = results.data;
            assert.isArray(data);
            assert.lengthOf(data, 1);
            assert.strictEqual(data[0].type, 'way');
            assert.strictEqual(data[0].id, id);
          });
      });

      it('does not cache repeat requests', () => {
        fetchMock.route(/node\/1\/1\.json/, sample.nodeJSON);

        const id = 'n1';
        let entity1, entity2;
        const prom = _osm.loadEntityVersionAsync(id, 1);
        assert.instanceOf(prom, Promise);

        return prom
          .then(results => {
            const data = results.data;
            assert.isArray(data);
            assert.lengthOf(data, 1);
            entity1 = data[0];
            assert.strictEqual(data[0].id, id);
          })
          .then(() => _osm.loadEntityVersionAsync(id, 1))
          .then(results => {
            const data = results.data;
            assert.isArray(data);
            assert.lengthOf(data, 1);
            entity2 = data[0];

            assert.deepEqual(entity1, entity2);
            assert.notStrictEqual(entity1, entity2);  // !==
          });
      });
    });


    describe('loadEntityVersionsAsync', () => {
      // Answers like the OSM API: 404 for the whole request if any version in it can't be found.
      // (Here, that's node 2 version 9.)  Without a version, the current version is 5.
      function nodesResponse(callLog) {
        const ids = new URL(callLog.url).searchParams.get('nodes').split(',');
        if (ids.includes('2v9')) return 404;
        const elements = ids.map(s => {
          const [id, version] = s.split('v');
          return { type: 'node', id: +id, lat: 0, lon: 0, version: +(version ?? 5), visible: true };
        });
        return { version: '0.6', elements: elements };
      }

      it('loads entities at the given versions, or the current version', () => {
        fetchMock.route(/nodes\.json\?nodes=/, nodesResponse);

        const prom = _osm.loadEntityVersionsAsync(new Map([['n1', 3], ['n3', undefined]]));
        assert.instanceOf(prom, Promise);

        return prom
          .then(data => {
            assert.sameDeepMembers(data.map(d => [d.id, d.version]), [['n1', 3], ['n3', 5]]);
            assert.lengthOf(fetchMock.callHistory.calls(), 1);   // in one request
            assert.include(fetchMock.callHistory.lastCall().url, 'nodes=1v3,3');
          });
      });

      it('asks for them in id order, whatever order they were given in', () => {
        fetchMock.route(/nodes\.json\?nodes=/, nodesResponse);

        return _osm.loadEntityVersionsAsync(new Map([['n30', 1], ['n4', 2], ['n100', 3]]))
          .then(() => {
            assert.include(fetchMock.callHistory.lastCall().url, 'nodes=4v2,30v1,100v3');
          });
      });

      it('leaves out versions that can\'t be found', () => {
        fetchMock.route(/nodes\.json\?nodes=/, nodesResponse);

        return _osm.loadEntityVersionsAsync(new Map([['n1', 3], ['n2', 9], ['n3', 1]]))
          .then(data => {
            assert.sameDeepMembers(data.map(d => [d.id, d.version]), [['n1', 3], ['n3', 1]]);
          });
      });

      it('rejects if a request fails for another reason', () => {
        fetchMock.route(/nodes\.json\?nodes=/, 500);

        return _osm.loadEntityVersionsAsync(new Map([['n1', 3]]))
          .then(() => assert.fail('Promise was fulfilled but should have been rejected'))
          .catch(err => assert.strictEqual(err.status, 500));
      });
    });


    describe('getUserDetailsAsync', () => {
      it('rejects if not logged in', () => {
        const prom = _osm.getUserDetailsAsync();
        assert.instanceOf(prom, Promise);
        return prom
          .then(val => assert.fail(`Promise was fulfilled but should have been rejected: ${val}`))
          .catch(err => assert.match(err, /not logged in/i));
      });

      it('retrieves user details', () => {
        return loginAsync()
          .then(() => _osm.getUserDetailsAsync())
          .then(result => {
            assert.strictEqual(result.type, 'user');
            assert.strictEqual(result.id, '100');
          });
      });
    });


    describe('getUserPreferencesAsync', () => {
      it('rejects if not logged in', () => {
        const prom = _osm.getUserPreferencesAsync();
        assert.instanceOf(prom, Promise);
        return prom
          .then(val => assert.fail(`Promise was fulfilled but should have been rejected: ${val}`))
          .catch(err => assert.match(err, /not logged in/i));
      });

      it('retrieves user preferences', () => {
        return loginAsync()
          .then(() => _osm.getUserPreferencesAsync())
          .then(result => {
            assert.isObject(result);
            assert.strictEqual(result.foo, 'bar');
          });
      });

      it('decodes `~` back to dots in preference keys', () => {
        return loginAsync()
          .then(() => _osm.getUserPreferencesAsync())
          .then(result => {
            assert.strictEqual(result['rapid.settings.areaFill'], 'partial');
            assert.isUndefined(result['rapid~settings~areaFill']);
          });
      });

      it('leaves other applications\' keys with `~` alone', () => {
        return loginAsync()
          .then(() => _osm.getUserPreferencesAsync())
          .then(result => {
            assert.strictEqual(result['other~app'], 'tilde');
            assert.isUndefined(result['other.app']);
          });
      });

      it('skips Rapid settings keys stored with dots, which the single-key API cannot address', () => {
        return loginAsync()
          .then(() => _osm.getUserPreferencesAsync())
          .then(result => {
            assert.isUndefined(result['rapid.settings.meta.updatedAt']);
          });
      });
    });


    describe('putUserPreferencesAsync', () => {
      it('rejects if not logged in', () => {
        const prom = _osm.putUserPreferencesAsync({ foo: 'bar' });
        assert.instanceOf(prom, Promise);
        return prom
          .then(val => assert.fail(`Promise was fulfilled but should have been rejected: ${val}`))
          .catch(err => assert.match(err, /not logged in/i));
      });

      it('uploads the full set of preferences and resolves with the updated userPreferences data', () => {
        fetchMock.route(
          match => (match.options.method || '').toUpperCase() === 'PUT' && /user\/preferences$/.test(match.url),
          { status: 200, body: '' }
        );
        const allPreferences = { 'rapid.settings.ui.foo': 'bar' };

        return loginAsync()
          .then(() => _osm.putUserPreferencesAsync(allPreferences))
          .then(result => {
            assert.isObject(result);
            assert.deepEqual(result, allPreferences);
            const calls = fetchMock.callHistory.calls()
              .filter(c => /user\/preferences$/.test(c.url) && (c.options.method || '').toUpperCase() === 'PUT');
            assert.lengthOf(calls, 1);
          });
      });

// This limit of 150 preferences seems to be a documentation error.
// From what we can tell of the openstreetmap-website code, no such limit exists.
//      it('rejects when there are too many preferences', () => {
//        const many = {};
//        for (let i = 0; i < 151; i++) many[`k${i}`] = 'v';
//
//        return loginAsync()
//          .then(() => _osm.putUserPreferencesAsync(many))
//          .then(val => assert.fail(`Promise was fulfilled but should have been rejected: ${val}`))
//          .catch(err => assert.match(err, /too many preferences/i));
//      });

      it('rejects when a value is too long', () => {
        const longValue = 'x'.repeat(256);

        return loginAsync()
          .then(() => _osm.putUserPreferencesAsync({ foo: longValue }))
          .then(val => assert.fail(`Promise was fulfilled but should have been rejected: ${val}`))
          .catch(err => assert.match(err, /must be 1-255/i));
      });

      it('rejects when a value is empty', () => {
        return loginAsync()
          .then(() => _osm.putUserPreferencesAsync({ foo: '' }))
          .then(val => assert.fail(`Promise was fulfilled but should have been rejected: ${val}`))
          .catch(err => assert.match(err, /must be 1-255/i));
      });
    });


    describe('putUserPreferenceAsync', () => {
      it('rejects if not logged in', () => {
        const prom = _osm.putUserPreferenceAsync('foo', 'bar');
        assert.instanceOf(prom, Promise);
        return prom
          .then(val => assert.fail(`Promise was fulfilled but should have been rejected: ${val}`))
          .catch(err => assert.match(err, /not logged in/i));
      });

      it('rejects when the value is too long', () => {
        return loginAsync()
          .then(() => _osm.putUserPreferenceAsync('foo', 'x'.repeat(256)))
          .then(val => assert.fail(`Promise was fulfilled but should have been rejected: ${val}`))
          .catch(err => assert.match(err, /too long/i));
      });

      it('rejects when the value is empty', () => {
        return loginAsync()
          .then(() => _osm.putUserPreferenceAsync('foo', ''))
          .then(val => assert.fail(`Promise was fulfilled but should have been rejected: ${val}`))
          .catch(err => assert.match(err, /value is required/i));
      });

      it('updates a single user preference and resolves with the updated userPreferences data', () => {
        fetchMock.route(
          match => (match.options.method || '').toUpperCase() === 'PUT' && /user\/preferences\/foo$/.test(match.url),
          { status: 200, body: '' }
        );

        return loginAsync()
          .then(() => _osm.putUserPreferenceAsync('foo', 'updated'))
          .then(result => {
            assert.isObject(result);
            assert.strictEqual(result.foo, 'updated');
            const getCalls = fetchMock.callHistory.calls()
              .filter(c => c.url.includes('foo') && (c.options.method || '').toUpperCase() === 'PUT');
            assert.lengthOf(getCalls, 1);  // single PUT call was made
          });
      });

      it('substitutes dots with `~` in the key for the URL', () => {
        fetchMock.route(
          match => (match.options.method || '').toUpperCase() === 'PUT' && /user\/preferences\/rapid~settings~foo$/.test(match.url),
          { status: 200, body: '' }
        );

        return loginAsync()
          .then(() => _osm.putUserPreferenceAsync('rapid.settings.foo', 'bar'))
          .then(result => {
            assert.isObject(result);
            assert.strictEqual(result['rapid.settings.foo'], 'bar');
            const getCalls = fetchMock.callHistory.calls()
              .filter(c => c.url.includes('foo') && (c.options.method || '').toUpperCase() === 'PUT');
            assert.lengthOf(getCalls, 1);  // single PUT call was made
          });
      });

      it('avoids an api call if the preference is already set to the given value', () => {
        fetchMock.route(
          match => (match.options.method || '').toUpperCase() === 'PUT' && /user\/preferences\/hello$/.test(match.url),
          { status: 200, body: '' }
        );

        return loginAsync()
          .then(() => _osm.putUserPreferenceAsync('hello', 'world'))
          .then(result => {   // resolves, does not reject
            assert.isObject(result);
            assert.isUndefined(result.missing);
            const getCalls = fetchMock.callHistory.calls()
              .filter(c => c.url.includes('hello') && (c.options.method || '').toUpperCase() === 'PUT');
            assert.lengthOf(getCalls, 0);  // didn't attempt the call
          });
      });
    });


    describe('deleteUserPreferenceAsync', () => {
      it('rejects if not logged in', () => {
        const prom = _osm.deleteUserPreferenceAsync('foo');
        assert.instanceOf(prom, Promise);
        return prom
          .then(val => assert.fail(`Promise was fulfilled but should have been rejected: ${val}`))
          .catch(err => assert.match(err, /not logged in/i));
      });

      it('deletes a single user preference and resolves with the updated userPreferences data', () => {
        fetchMock.route(
          match => (match.options.method || '').toUpperCase() === 'DELETE' && /user\/preferences\/foo$/.test(match.url),
          { status: 200, body: '' }
        );

        return loginAsync()
          .then(() => _osm.deleteUserPreferenceAsync('foo'))
          .then(result => {
            assert.isObject(result);
            assert.isUndefined(result.foo);

            const getCalls = fetchMock.callHistory.calls()
              .filter(c => c.url.includes('foo') && (c.options.method || '').toUpperCase() === 'DELETE');
            assert.lengthOf(getCalls, 1);  // single DELETE call was made
          });
      });

      it('avoids an api call if the preference is already deleted/missing', () => {
        fetchMock.route(
          match => (match.options.method || '').toUpperCase() === 'DELETE' && /user\/preferences\/missing$/.test(match.url),
          { status: 404, body: '' }
        );

        return loginAsync()
          .then(() => _osm.deleteUserPreferenceAsync('missing'))
          .then(result => {   // resolves, does not reject
            assert.isObject(result);
            assert.isUndefined(result.missing);
            const getCalls = fetchMock.callHistory.calls()
              .filter(c => c.url.includes('missing') && (c.options.method || '').toUpperCase() === 'DELETE');
            assert.lengthOf(getCalls, 0);  // didn't attempt the call
          });
      });
    });


    describe('getUserChangesetsAsync', () => {
      it('rejects if not logged in', () => {
        const prom = _osm.getUserChangesetsAsync();
        assert.instanceOf(prom, Promise);
        return prom
          .then(val => assert.fail(`Promise was fulfilled but should have been rejected: ${val}`))
          .catch(err => assert.match(err, /not logged in/i));
      });

      it('retrieves user changesets', () => {
        return loginAsync()
          .then(() => _osm.getUserChangesetsAsync())
          .then(results => {
            assert.isArray(results);
            assert.lengthOf(results, 3);
            assert.strictEqual(results[0].type, 'changeset');
            assert.strictEqual(results[0].id, 'c1');
          });
      });
    });


    describe('sendChangeset', () => {
      const changes = { created: [], modified: [], deleted: [] };
      const sendAsync = () => new Promise(resolve => {
        const changeset = new Rapid.OsmChangeset(context, { tags: { comment: 'test' } });
        _osm.sendChangeset(changeset, changes, (err, updated) => resolve({ err, updated }));
      });
      const changesetJSON = (count) => ({ version: '0.6', changeset: { id: 123, open: true, changes_count: count, tags: {} } });

      // Unit tests have no DOM, and JXON needs one to write the changeset XML.
      let _document, _XMLSerializer;
      beforeAll(() => {
        _document = globalThis.document;
        _XMLSerializer = globalThis.XMLSerializer;
        globalThis.document = { implementation: new DOMImplementation() };
        globalThis.XMLSerializer = XMLSerializer;
      });
      afterAll(() => {
        globalThis.document = _document;
        globalThis.XMLSerializer = _XMLSerializer;
      });

      beforeEach(() => {
        fetchMock.route(/changeset\/create/, { body: '123', headers: { 'Content-Type': 'text/plain' } });
        fetchMock.route(/changeset\/123\/close/, 200);
      });

      it('reports an error the server answers with', () => {
        fetchMock.route(/changeset\/123\/upload/, 409);

        return loginAsync()
          .then(() => sendAsync())
          .then(({ err }) => {
            assert.strictEqual(err.status, 409);
            const checks = fetchMock.callHistory.calls().filter(c => /changeset\/123\.json/.test(c.url));
            assert.lengthOf(checks, 0);   // no need to ask whether it went through
          });
      });

      it('waits for `beforeUpload` before uploading, and uploads even if it fails', () => {
        fetchMock.route(/changeset\/123\/upload/, 409);
        const seen = [];
        const beforeUpload = (changeset) => {
          const uploads = fetchMock.callHistory.calls().filter(c => /upload/.test(c.url));
          seen.push([changeset.id, uploads.length]);
          return new Promise((_, reject) => { setTimeout(() => reject(new Error('no database')), 10); });
        };

        return loginAsync()
          .then(() => new Promise(resolve => {
            const changeset = new Rapid.OsmChangeset(context, { tags: { comment: 'test' } });
            _osm.sendChangeset(changeset, changes, (err) => resolve(err), beforeUpload);
          }))
          .then(err => {
            assert.deepEqual(seen, [['123', 0]]);
            assert.strictEqual(err.status, 409);   // it still uploaded
          });
      });

      it('reports a lost connection while creating the changeset', () => {
        fetchMock.removeRoutes();
        fetchMock.route(/changeset\/create/, { throws: new TypeError('Failed to fetch') });

        return loginAsync()
          .then(() => sendAsync())
          .then(({ err }) => assert.strictEqual(err.message, 'Failed to fetch'));
      });

      it('succeeds if the upload got no answer, but the changeset has the changes', () => {
        fetchMock.route(/changeset\/123\/upload/, { throws: new TypeError('Failed to fetch') });
        fetchMock.route(/changeset\/123\.json/, changesetJSON(2));

        return loginAsync()
          .then(() => sendAsync())
          .then(({ err, updated }) => {
            assert.isNull(err);
            assert.strictEqual(updated.id, '123');
          });
      });

      it('reports status -5 if the upload got no answer, and the changeset is closed with no changes', () => {
        fetchMock.route(/changeset\/123\/upload/, { throws: new TypeError('Failed to fetch') });
        fetchMock.route(/changeset\/123\.json/, changesetJSON(0));

        return loginAsync()
          .then(() => sendAsync())
          .then(({ err }) => {
            assert.strictEqual(err.status, -5);
            const urls = fetchMock.callHistory.calls().map(c => c.url);
            const closed = urls.findIndex(url => /changeset\/123\/close/.test(url));
            const counted = urls.findIndex(url => /changeset\/123\.json/.test(url));
            assert.isAbove(closed, -1, 'closed the changeset');
            assert.isAbove(counted, closed, 'before counting its changes');
          });
      });

      it('opens a new changeset after an upload that got no answer and wasn\'t applied', () => {
        fetchMock.route(/changeset\/123\/upload/, { throws: new TypeError('Failed to fetch') }, { repeat: 1 });
        fetchMock.route(/changeset\/123\.json/, changesetJSON(0));

        return loginAsync()
          .then(() => sendAsync())
          .then(({ err }) => {
            assert.strictEqual(err.status, -5);
            return sendAsync();   // the user saves again
          })
          .then(() => {
            const creates = fetchMock.callHistory.calls().filter(c => /changeset\/create/.test(c.url));
            assert.lengthOf(creates, 2, 'a new changeset, since the old one is closed');
          });
      });

      it('reports status -6 if the upload got no answer, and the changeset can\'t be closed yet', () => {
        // The server may still be applying the upload: it holds the changeset, so a close fails
        fetchMock.removeRoutes();
        fetchMock.route(/changeset\/create/, { body: '123', headers: { 'Content-Type': 'text/plain' } });
        fetchMock.route(/changeset\/123\/close/, { status: 409, body: 'Changeset 123 is currently locked by another process.' });
        fetchMock.route(/changeset\/123\/upload/, { throws: new TypeError('Failed to fetch') });
        fetchMock.route(/changeset\/123\.json/, changesetJSON(0));

        return loginAsync()
          .then(() => sendAsync())
          .then(({ err }) => assert.strictEqual(err.status, -6));
      });

      it('reports status -6 if the upload got no answer, and the changeset can\'t be checked', () => {
        fetchMock.route(/changeset\/123\/upload/, { throws: new TypeError('Failed to fetch') });
        fetchMock.route(/changeset\/123\.json/, { throws: new TypeError('Failed to fetch') });

        return loginAsync()
          .then(() => sendAsync())
          .then(({ err }) => assert.strictEqual(err.status, -6));
      });

      it('doesn\'t reuse the changeset after it can\'t tell whether the upload went through', () => {
        fetchMock.route(/changeset\/123\/upload/, { throws: new TypeError('Failed to fetch') }, { repeat: 1 });
        fetchMock.route(/changeset\/123\.json/, { throws: new TypeError('Failed to fetch') });

        return loginAsync()
          .then(() => sendAsync())
          .then(({ err }) => {
            assert.strictEqual(err.status, -6);
            return sendAsync();   // the user saves again
          })
          .then(() => {
            const creates = fetchMock.callHistory.calls().filter(c => /changeset\/create/.test(c.url));
            assert.lengthOf(creates, 2, 'a new changeset');
          });
      });

      it('reuses the changeset after an upload that wasn\'t applied', () => {
        fetchMock.route(/changeset\/123\/upload/, 409, { repeat: 1 });

        return loginAsync()
          .then(() => sendAsync())
          .then(({ err }) => {
            assert.strictEqual(err.status, 409);
            return sendAsync();
          })
          .then(() => {
            const creates = fetchMock.callHistory.calls().filter(c => /changeset\/create/.test(c.url));
            assert.lengthOf(creates, 1, 'the same changeset');
          });
      });

      it('opens a new changeset after the API says the open one was closed', () => {
        const closed = 'The changeset 123 was closed at 2026-10-27 12:00:00 UTC';
        fetchMock.route(/changeset\/123\/upload/, { status: 409, body: closed }, { repeat: 1 });

        return loginAsync()
          .then(() => sendAsync())
          .then(({ err }) => {
            assert.strictEqual(err.status, 409);
            assert.isTrue(_osm.isChangesetClosedError(err));
            return sendAsync();   // the uploader saves again
          })
          .then(() => {
            const creates = fetchMock.callHistory.calls().filter(c => /changeset\/create/.test(c.url));
            assert.lengthOf(creates, 2, 'a new changeset');
          });
      });

      it('tells a closed changeset from a version conflict', () => {
        assert.isTrue(_osm.isChangesetClosedError({ status: 409, body: 'The changeset 123 was closed at 2026-10-27 12:00:00 UTC' }));
        assert.isFalse(_osm.isChangesetClosedError({ status: 409, body: 'Version mismatch: Provided 1, server had: 2 of Node 1' }));
        assert.isFalse(_osm.isChangesetClosedError({ status: 404, body: 'The changeset 123 was closed' }));
        assert.isFalse(_osm.isChangesetClosedError(null));
      });

      it('reports status -6 if the connection was switched while the upload was out, even if it succeeded', () => {
        let finishUpload;
        fetchMock.route(/changeset\/123\/upload/, new Promise(resolve => { finishUpload = resolve; }).then(() => 200));

        return loginAsync()
          .then(() => {
            const result = sendAsync();
            return new Promise(resolve => { setTimeout(resolve, 10); })   // the upload is out
              .then(() => {
                _osm._connectionID++;   // what `resetAsync` and `switchAsync` do
                finishUpload();         // the upload succeeds
                return result;
              });
          })
          .then(({ err }) => assert.strictEqual(err.status, -6));
      });
    });


    describe('getCapabilitiesAsync', () => {
      it('gets the API capabilities', () => {
        const prom = _osm.getCapabilitiesAsync();
        assert.instanceOf(prom, Promise);

        return prom
          .then(results => {
            assert.isObject(results);
            assert.hasAllKeys(results, ['osm', 'api', 'policy']);
            assert.deepInclude(results.osm, { version: 0.6, generator: 'OpenStreetMap server' });
            assert.deepEqual(results.api, sample.apiResult);
            assert.deepEqual(results.policy, sample.policyResult);
          });
      });
    });


    describe('loadNotes', () => {
      it('loads a tile of notes and reports it to the spatial system', async () => {
        fetchMock.route(/notes/, sample.notesJSON);
        _osm.loadNotes({ /*no options*/ });
        // no errback to promisify :-(

        await Bun.sleep(10);
        assert.lengthOf(fetchMock.callHistory.calls(), 1);  // fetch called once
        assert.lengthOf(spyReport.mock.calls, 1);           // reported once

        assert.isNotEmpty(_osm.getNotes());  // notes were loaded into the visible area
      });
    });


    describe('with data loaded', () => {
      beforeEach(() => {
        // load the notes around [10°, 0°]
        // (this needs to be beforeEach because the parent beforeEach resets)
        fetchMock.route(/notes/, sample.notesJSON);
        _osm.loadNotes({ /*no options*/ });
        return Bun.sleep(10);
      });

      describe('getNotes', () => {
        it('returns notes in the visible map area', () => {
          const result = _osm.getNotes();
          assert.isArray(result);
          assert.lengthOf(result, 2);

          const m1 = result[0];
          assert.instanceOf(m1, Rapid.MarkerData);
          assert.deepInclude(m1.props, { id: '1', type: 'note', serviceID: 'osm' });

          const m1comments = m1.props.comments;
          assert.isArray(m1comments);
          assert.lengthOf(m1comments, 1);
          assert.deepEqual(m1comments[0].action, 'opened');

          const m2 = result[1];
          assert.instanceOf(m2, Rapid.MarkerData);
          assert.deepInclude(m2.props, { id: '2', type: 'note', serviceID: 'osm' });
          assert.isArray(m2.props.comments);
          assert.lengthOf(m2.props.comments, 2);

          const m2comments = m2.props.comments;
          assert.isArray(m2comments);
          assert.lengthOf(m2comments, 2);
          assert.deepEqual(m2comments[0].action, 'opened');
          assert.deepEqual(m2comments[1].action, 'commented');
        });
      });

      describe('getNote', () => {
        it('returns a note with the given id', () => {
          const result = _osm.getNote('1');
          assert.instanceOf(result, Rapid.MarkerData);
          assert.deepInclude(result.props, { id: '1', type: 'note', serviceID: 'osm' });
        });
      });
    });

  });

//
//  describe('caches', () => {
//    it('loads reset caches', () => {
//      const caches = _osm.caches();
//      expect(caches.tile).to.have.all.keys(['lastv','toLoad','inflight','seen']);
//      expect(caches.note).to.have.all.keys(['lastv','toLoad','inflight','inflightPost','note','closed']);
//      expect(caches.user).to.have.all.keys(['toLoad','user']);
//    });
//
//    describe('sets/gets caches', () => {
////      it('sets/gets a tile', () => {
////        const obj = {
////          tile: { loaded: new Set(['1,2,16', '3,4,16']) }
////        };
////        _osm.caches(obj);
////        const result = _osm.caches();
////        expect(result.tile.loaded.has('1,2,16')).to.eql(true);
////        expect(result.tile.loaded.size).to.eql(2);
////      });
//
//      it('sets/gets a note', () => {
//        const note1 = new Rapid.MarkerData(context, { id: '1', loc: [0, 0], serviceID: 'osm' });
//        const note2 = new Rapid.MarkerData(context, { id: '2', loc: [0, 0], serviceID: 'osm' });
//        const obj = {
//          note: { note: { '1': note1, '2': note2 } }
//        };
//        _osm.caches(obj);
//        const result = _osm.caches();
//        expect(result.note.note[note1.id]).to.deep.equal(note1);
//        expect(Object.keys(result.note.note).length).to.eql(2);
//      });
//
//      it('sets/gets a user', () => {
//        const user = { id: '1', display_name: 'Name' };
//        const user2 = { id: '2', display_name: 'Name' };
//        const obj = {
//          user: { user: { '1': user, '2': user2 } }
//        };
//        _osm.caches(obj);
//        const result = _osm.caches();
//        expect(result.user.user[user.id]).to.eql(user);
//        expect(Object.keys(result.user.user).length).to.eql(2);
//      });
//    });
//  });
//
//
//    describe('notes', () => {
//      beforeEach(() => {
//        const v = context.viewport;
//        v.transform = { x: -116508, y: 0, z: 14 };  // [10°, 0°]
//        v.dimensions = [64, 64];
//      });
//
//      it('returns notes in the visible map area', () => {
//        const notes = [
//          { minX: 10, minY: 0, maxX: 10, maxY: 0, data: { key: '0', loc: [10,0] } },
//          { minX: 10, minY: 0, maxX: 10, maxY: 0, data: { key: '1', loc: [10,0] } },
//          { minX: 10, minY: 1, maxX: 10, maxY: 1, data: { key: '2', loc: [10,1] } }
//        ];
//
//        _osm._noteCache.rbush.load(notes);
//        const result = _osm.getNotes();
//        expect(result).to.deep.eql([
//          { key: '0', loc: [10,0] },
//          { key: '1', loc: [10,0] }
//        ]);
//      });
//    });
//
//
//  describe('replaceNote', () => {
//    it('adds a note', () => {
//      const noteID = '-1';
//      const note = new Rapid.MarkerData(context, { id: noteID, loc: [0, 0], serviceID: 'osm', isNew: true });
//      const result = _osm.replaceNote(note);
//      expect(result).to.equal(note);  // strict ===
//      expect(_osm._noteCache.note[noteID]).to.equal(note);  // note is added to cache
//
//      const rbush = _osm._noteCache.rbush;
//      const result_rbush = rbush.search({ 'minX': -1, 'minY': -1, 'maxX': 1, 'maxY': 1 });
//      expect(result_rbush.length).to.eql(1);        // note is added to rbush
//      expect(result_rbush[0].data).to.equal(note);  // strict ===
//    });
//
//    it('replaces a note', () => {
//      const noteID = '1';
//      const note1 = new Rapid.MarkerData(context, { id: noteID, loc: [0, 0], serviceID: 'osm' });
//      _osm.replaceNote(note1);  // note1 added to caches
//
//      const note2 = note1.update({ status: 'closed' });  // note2 is an updated note1
//      expect(note2).to.not.equal(note1);
//      expect(note2.id).to.equal(noteID);  // id unchanged
//      const result = _osm.replaceNote(note2);
//      expect(result).to.equal(note2);  // strict ===
//      expect(_osm._noteCache.note[noteID]).to.equal(note2);  // note2 has replaced note1 in cache
//
//      const rbush = _osm._noteCache.rbush;
//      const result_rbush = rbush.search({ 'minX': -1, 'minY': -1, 'maxX': 1, 'maxY': 1 });
//      expect(result_rbush.length).to.eql(1);
//      expect(result_rbush[0].data).to.equal(note2);  // note2 has replaced note1 in rbush
//    });
//  });
//
//  describe('getNote', () => {
//    it('returns a note from the cache', () => {
//      const noteID = '3';
//      const note = new Rapid.MarkerData(context, { id: noteID, loc: [0, 0], serviceID: 'osm' });
//      _osm.replaceNote(note);  // note added to caches
//      const result = _osm.getNote(noteID);
//      expect(result).to.equal(note);  // strict ===
//    });
//  });
//
//  describe('removeNote', () => {
//    it('removes a note', () => {
//      const noteID = '4';
//      const note = new Rapid.MarkerData(context, { id: noteID, loc: [0, 0], serviceID: 'osm', isNew: true });
//      _osm.replaceNote(note);  // note added to caches
//      expect(_osm._noteCache.note[noteID]).to.equal(note);  // note is added to cache
//
//      _osm.removeNote(note);
//      expect(_osm._noteCache.note[noteID]).to.be.undefined;  // note is removed from cache
//
//      const rbush = _osm._noteCache.rbush;
//      const result_rbush = rbush.search({ 'minX': -1, 'minY': -1, 'maxX': 1, 'maxY': 1 });
//      expect(result_rbush.length).to.eql(0);  // note is removed from rbush
//    });
//  });
//
//
});
