import { afterAll, beforeAll, beforeEach, describe, it, mock, setSystemTime } from 'bun:test';
import { assert } from 'chai';
import fetchMock from 'fetch-mock';
import * as Rapid from '../../../modules/headless.js';
import * as sample from './MapWithAIService.sample.js';


describe('MapWithAIService', () => {
  // Setup context..
  const context = new Rapid.MockContext();
  context.systems = {
    gfx:     new Rapid.MockGfxSystem(context),
    network: new Rapid.NetworkSystem(context),
    spatial: new Rapid.SpatialSystem(context),
    worker:  new Rapid.WorkerSystem(context)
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

  // Setup fetchMock..
  beforeAll(() => {
    fetchMock.mockGlobal();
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
      it('constructs a MapWithAIService from a context', () => {
        const mapwithai = new Rapid.MapWithAIService(context);
        assert.instanceOf(mapwithai, Rapid.MapWithAIService);
        assert.strictEqual(mapwithai.id, 'mapwithai');
        assert.strictEqual(mapwithai.context, context);
        assert.instanceOf(mapwithai.requiredDependencies, Set);
        assert.instanceOf(mapwithai.optionalDependencies, Set);
        assert.isTrue(mapwithai.autoStart);

        assert.instanceOf(mapwithai._datasets, Map);
      });
    });

    describe('initAsync', () => {
      it('returns a promise to init', () => {
        const mapwithai = new Rapid.MapWithAIService(context);
        const prom = mapwithai.initAsync();
        assert.instanceOf(prom, Promise);
        return prom
          .then(() => {
            const datasets = mapwithai._datasets;
            assert.hasAllKeys(datasets, 'rapid_intro_graph');
          });
      });

      it('rejects if a dependency is missing', () => {
        const mapwithai = new Rapid.MapWithAIService(context);
        mapwithai.requiredDependencies.add('missing');
        const prom = mapwithai.initAsync();
        assert.instanceOf(prom, Promise);
        return prom
          .then(() => assert.fail('Promise was fulfilled but should have been rejected'))
          .catch(err => assert.match(err, /cannot init/i));
      });
    });

    describe('startAsync', () => {
      it('returns a promise to start', () => {
        const mapwithai = new Rapid.MapWithAIService(context);
        const prom = mapwithai.initAsync().then(() => mapwithai.startAsync());
        assert.instanceOf(prom, Promise);
        return prom
          .then(() => assert.isTrue(mapwithai.started));
      });
    });

    describe('resetAsync', () => {
      it('returns a promise to reset', () => {
        const mapwithai = new Rapid.MapWithAIService(context);
        const ds = mapwithai.getDataset('test');
        ds.seen.add('n1');

        const prom = mapwithai.resetAsync();
        assert.instanceOf(prom, Promise);
        return prom
          .then(() => {
            const ds = mapwithai.getDataset('test');
            assert.isEmpty(ds.seen);
          });
      });
    });
  });


  // Test an already-constructed instance of the service..
  describe('methods', () => {
    let _mapwithai;

    const origError = console.error;
    const spyError = mock();

    beforeAll(() => {
      console.error = spyError;
      _mapwithai = new Rapid.MapWithAIService(context);

      // We will replace the tiler to make testing a little easier.
      // The default MapWithAI tiler is zoomed into 16.
      // This tiler mimics what the other tests do
      _mapwithai._tiler = new Rapid.Tiler().zoomRange(14);

      return _mapwithai.initAsync().then(() => _mapwithai.startAsync());
    });

    afterAll(() => {
      console.error = origError;
    });

    beforeEach(() => {
      spyError.mockClear();

      // reset viewport
      context.viewport.transform = { x: -116508, y: 0, z: 14 };  // [10°, 0°]
      context.viewport.dimensions = [64, 64];
      return _mapwithai.resetAsync();
    });


    describe('getAvailableDatasets', () => {
      it('returns datasets provided by this service', () => {
        const results = _mapwithai.getAvailableDatasets();
        assert.isArray(results);

        const ds0 = results[0];
        assert.instanceOf(ds0, Rapid.RapidDataset);
        assert.strictEqual(ds0.id, 'fbRoads');

        const ds1 = results[1];
        assert.instanceOf(ds1, Rapid.RapidDataset);
        assert.strictEqual(ds1.id, 'msBuildings');
        assert.deepEqual(ds0.conflation.rules, Rapid.matchRulesFor('roads'));
        assert.deepEqual(ds1.conflation.rules, Rapid.matchRulesFor('buildings'));

        const ds2 = results[2];
        assert.instanceOf(ds2, Rapid.RapidDataset);
        assert.strictEqual(ds2.id, 'rapid_intro_graph');
        assert.strictEqual(ds2.label, 'Rapid Walkthrough');
      });
    });

    describe('getDataset', () => {
      it('creates a cache for the given datasetID', () => {
        const ds = _mapwithai.getDataset('test');
        assert.isObject(ds);
        assert.strictEqual(ds.id, 'test');
        assert.instanceOf(ds.graph, Rapid.Graph);
        assert.instanceOf(ds.seen, Set);
        assert.instanceOf(ds.seenFirstNodeID, Set);
        assert.isNull(ds.lastv);
      });

      it('repeated calls return the same dataset cache', () => {
        const ds1 = _mapwithai.getDataset('test_repeat');
        const ds2 = _mapwithai.getDataset('test_repeat');
        assert.strictEqual(ds1, ds2);   // ===
      });
    });

    describe('loadTiles', () => {
      it('loads a tile of data and reports it to the spatial system', async () => {
        fetchMock.route(/ml_roads/, {
          body: sample.data10,
          status: 200,
          headers: { 'Content-Type': 'text/xml' }
        }, { delay: 1 });
        _mapwithai.loadTiles('msBuildings');

        await Bun.sleep(5);  // after all fetches have settled
        const tileID = '8647,8192,14';
        const network = context.systems.network;
        assert.isTrue(network.isCompleted(`mapwithai-msBuildings-tile-${tileID}`), 'tile at [10°, 0°] was loaded');
        assert.lengthOf(fetchMock.callHistory.calls(), 1, 'fetch called once');
        assert.lengthOf(spyReport.mock.calls, 1, 'reported once');
        assert.lengthOf(spyError.mock.calls, 0, 'console.error not called');
      });

      it('loads a tile again after removeDataset, which forgets the data', async () => {
        fetchMock.route(/ml_roads/, { body: sample.data10, status: 200, headers: { 'Content-Type': 'text/xml' } }, { delay: 1 });
        const spatial = context.systems.spatial;
        _mapwithai.loadTiles('msBuildings');
        await Bun.sleep(5);  // after all fetches have settled
        const before = spatial.getAllItems('msBuildings').length;
        assert.isAbove(before, 0);

        _mapwithai.removeDataset('msBuildings');
        assert.isEmpty(spatial.getAllItems('msBuildings'));

        _mapwithai.loadTiles('msBuildings');
        await Bun.sleep(5);
        assert.lengthOf(spatial.getAllItems('msBuildings'), before);
        assert.lengthOf(fetchMock.callHistory.calls(), 2);
      });

      it(`doesn't retry inflight tiles`, async () => {
        fetchMock.route(/ml_roads/, {
          body: sample.data10,
          status: 200,
          headers: { 'Content-Type': 'text/xml' }
        }, { delay: 1 });
        _mapwithai.loadTiles('msBuildings');
        context.viewport.transform.v++;       // touch viewport
        _mapwithai.loadTiles('msBuildings');   // try again

        await Bun.sleep(5);  // after all fetches have settled
        const tileID = '8647,8192,14';
        const network = context.systems.network;
        assert.isTrue(network.isCompleted(`mapwithai-msBuildings-tile-${tileID}`), 'tile at [10°, 0°] was loaded');
        assert.lengthOf(fetchMock.callHistory.calls(), 1, 'fetch called once');
        assert.lengthOf(spyReport.mock.calls, 1, 'reported once');
      });

      it(`doesn't retry loaded tiles`, async () => {
        fetchMock.route(/ml_roads/, {
          body: sample.data10,
          status: 200,
          headers: { 'Content-Type': 'text/xml' }
        }, { delay: 1 });
        _mapwithai.loadTiles('msBuildings');

        await Bun.sleep(5);  // after all fetches have settled
        const tileID = '8647,8192,14';
        const network = context.systems.network;
        assert.isTrue(network.isCompleted(`mapwithai-msBuildings-tile-${tileID}`), 'tile at [10°, 0°] was loaded');

        context.viewport.transform.v++;        // touch viewport
        _mapwithai.loadTiles('msBuildings');   // try again

        await Bun.sleep(5);  // after all fetches have settled
        assert.lengthOf(fetchMock.callHistory.calls(), 1, 'fetch called once');
        assert.lengthOf(spyReport.mock.calls, 1, 'reported once');
        assert.lengthOf(spyError.mock.calls, 0, 'console.error not called');
      });

      it('aborts unwanted tile requests', async () => {
        fetchMock.route(/ml_roads/, {
          body: sample.data10,
          status: 200,
          headers: { 'Content-Type': 'text/xml' }
        }, { delay: 1 });
        _mapwithai.loadTiles('msBuildings');

        // Move the viewport while fetches are still pending
        context.viewport.transform = { x: -233017, y: 0, z: 14 };  // [20°, 0°]
        _mapwithai.loadTiles('msBuildings');

        await Bun.sleep(5);  // after all fetches have settled

        const network = context.systems.network;
        assert.isFalse(network.isCompleted('mapwithai-msBuildings-tile-8647,8192,14'), 'old tile at [10°, 0°] was not loaded');
        assert.isTrue(network.isCompleted('mapwithai-msBuildings-tile-9102,8192,14'), 'new tile at [20°, 0°] was loaded');
        assert.lengthOf(fetchMock.callHistory.calls(), 2, 'fetch called twice - but one was aborted');
        assert.lengthOf(spyReport.mock.calls, 1, 'reported once');
        assert.lengthOf(spyError.mock.calls, 0, 'console.error not called');
      });

      it('allows retrying errored tiles', async () => {
        const errResponse = { status: 403, body: 'Forbidden', headers: { 'Content-Type': 'text/plain' } };
        fetchMock.route(/ml_roads/, errResponse, { delay: 1 });
        _mapwithai.loadTiles('msBuildings');

        await Bun.sleep(5);  // after all fetches have settled
        const tileID = '8647,8192,14';
        const network = context.systems.network;
        assert.isFalse(network.isCompleted(`mapwithai-msBuildings-tile-${tileID}`), 'tile at [10°, 0°] was not loaded');
        assert.lengthOf(fetchMock.callHistory.calls(), 1, 'fetch called once');
        assert.lengthOf(spyReport.mock.calls, 0, 'nothing reported');
        assert.lengthOf(spyError.mock.calls, 1, 'console.error called once');

        context.viewport.transform.v++;       // touch viewport
        _mapwithai.loadTiles('msBuildings');   // too soon
        assert.lengthOf(fetchMock.callHistory.calls(), 1, 'not called again yet');
        assert.strictEqual(_mapwithai.getLoads('msBuildings').problem, 'retrying');

        try {
          setSystemTime(new Date(Date.now() + 5001));
          _mapwithai.loadTiles('msBuildings');   // try again (the view is the same)
          _mapwithai.loadTiles('msBuildings');   // (only once)
        } finally {
          setSystemTime();
        }

        await Bun.sleep(5);  // after all fetches have settled
        assert.lengthOf(fetchMock.callHistory.calls(), 2, 'fetch called again (retry allowed)');
        assert.lengthOf(spyError.mock.calls, 2, 'console.error called again');
      });
    });


    describe('_connectSplitWays', () => {
      function node(id, loc) {
        return { type: 'node', id: id, visible: true, loc: loc, tags: {} };
      }
      function way(id, origID, nodes) {
        return { type: 'way', id: id, visible: true, tags: { highway: 'residential' }, nodes: nodes, orig_id: origID };
      }

      it('extends a survivor already in the dataset graph without changing it in place', () => {
        const ds = _mapwithai.getDataset('test_split');
        const graph = ds.graph;

        // First tile has the first piece of the split way
        _mapwithai._gotTile(ds, {
          osm: {},
          seenIDs: new Set(),
          data: [ node('n1', [10, 0]), node('n2', [10.001, 0]), way('w1', 'w100', ['n1', 'n2']) ]
        });

        const before = graph.entity('w100');
        assert.deepEqual(before.nodes, ['n1', 'n2']);

        // Second tile has another piece that connects to it
        _mapwithai._gotTile(ds, {
          osm: {},
          seenIDs: new Set(),
          data: [ node('n3', [10.002, 0]), way('w2', 'w100', ['n3', 'n2']) ]
        });

        const after = graph.entity('w100');
        assert.deepEqual(after.nodes, ['n1', 'n2', 'n3']);
        assert.notStrictEqual(after, before, 'survivor is a new way');
        assert.deepEqual(before.nodes, ['n1', 'n2'], 'old survivor is unchanged');
        assert.deepEqual(graph.parentWays(graph.entity('n3')).map(w => w.id), ['w100'], 'new node knows its parent way');
      });
    });


    describe('with data loaded', () => {
      beforeEach(() => {
        // load the data around [10°, 0°]
        // (this needs to be beforeEach because the parent beforeEach resets)
        fetchMock.route(/ml_roads/, {
          body: sample.data10,
          status: 200,
          headers: { 'Content-Type': 'text/xml' }
        });
        _mapwithai.loadTiles('msBuildings');
        return Bun.sleep(5);  // after all fetches have settled
      });

      describe('getData', () => {
        it('returns data in the visible map area', () => {
          const result = _mapwithai.getData('msBuildings');
          assert.isArray(result);
          assert.lengthOf(result, 5);  // 4 nodes and 1 way

//          const item1 = result[0];
//          assert.instanceOf(item1, Rapid.GeoJSONData);
//          assert.deepInclude(item1.props, { serviceID: 'mapwithai' });
//          assert.deepInclude(item1.props?.geojson?.properties, { id: 1, type: 'scribble', color: '#ffffff' });
//
//          const item2 = result[1];
//          assert.instanceOf(item2, Rapid.GeoJSONData);
//          assert.deepInclude(item2.props, { serviceID: 'mapwithai' });
//          assert.deepInclude(item2.props?.geojson?.properties, { id: 2, type: 'label', color: null });
        });
      });
    });

  });
});
