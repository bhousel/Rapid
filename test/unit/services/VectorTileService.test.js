import { beforeEach, describe, it, setSystemTime, spyOn } from 'bun:test';
import { assert } from 'chai';
import * as Rapid from '../../../modules/headless.js';
import { fetchPMTilesHeader, prepareVTFeatures } from '../../../modules/services/VectorTileService.worker.ts';


describe('VectorTileService', () => {
  // Setup context..
  // VectorTileService only requires `network` + `spatial`; `gfx` is optional and is
  // safely skipped here (the service no-ops on `gfx?.deferredRedraw()`).
  const context = new Rapid.MockContext();
  context.systems = {
    formulas: new Rapid.FormulaSystem(context),
    network: new Rapid.NetworkSystem(context),
    spatial: new Rapid.SpatialSystem(context)
  };

  const TEMPLATE = 'https://example.com/{z}/{x}/{y}.vector.pbf';


  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  /** Build a GeoJSON Polygon Feature from WGS84 [west, south, east, north]. */
  function rect(w, s, e, n, props) {
    return {
      type: 'Feature',
      properties: { ...props },
      geometry: { type: 'Polygon', coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] }
    };
  }

  /** Build a GeoJSON Polygon from fractional [x0,y0,x1,y1] coords (0..1) within a tile. */
  function subRect(tile, x0, y0, x1, y1, props) {
    const ex = tile.wgs84Extent;
    const w = ex.max[0] - ex.min[0];
    const h = ex.max[1] - ex.min[1];
    return rect(ex.min[0] + w * x0, ex.min[1] + h * y0, ex.min[0] + w * x1, ex.min[1] + h * y1, props);
  }

  /** Build a GeoJSON LineString Feature. */
  function line(coords, props) {
    return {
      type: 'Feature',
      properties: { ...props },
      geometry: { type: 'LineString', coordinates: coords }
    };
  }


  let _service;
  let _source;

  beforeEach(async () => {
    _service = new Rapid.VectorTileService(context);
    await _service.initAsync();
    await _service.resetAsync();

    // Set up a viewport large enough that the tiler returns a 2x2+ block of tiles.
    // The absolute location doesn't matter - feature coords are derived from the tile extents.
    context.viewport.transform = { x: -100000, y: -100000, z: 16 };
    context.viewport.dimensions = [1024, 1024];

    _source = await _service._getSourceAsync(TEMPLATE);
  });

  /** Find a mutually-adjacent 2x2 block among the tiles covering the viewport. */
  function getGrid() {
    const tiles = _source.tiler.getTiles(context.viewport).tiles;
    const byId = new Map(tiles.map(t => [t.id, t]));
    for (const TL of tiles) {
      const [x, y, z] = TL.xyz;
      const TR = byId.get(`${x + 1},${y},${z}`);
      const BL = byId.get(`${x},${y + 1},${z}`);
      const BR = byId.get(`${x + 1},${y + 1},${z}`);
      if (TR && BL && BR) return { TL, TR, BL, BR, z };
    }
    throw new Error('test setup: viewport did not yield a 2x2 tile block');
  }

  /** Feed parsed features into a tile (mimics a completed tile fetch, decode and prepare in the worker). */
  function feed(tile, features) {
    _source.loaded.set(tile.id, tile);
    const results = features.map((feature, i) => ({ layerID: 'test', origID: i + 1, feature }));
    _service._processVTResults(_source, tile, prepareVTFeatures(results, tile.xyz, { idField: _source.idField }));
  }

  /** All GeoJSONData currently cached for the given zoom. */
  function cached(z) {
    return context.systems.spatial.getAllItems(`${_source.id}.z${z}`);
  }

  /** WGS84 extent of a cached GeoJSONData feature. */
  function extentOf(d) {
    return Rapid.geojsonExtent(d.props.geojson);
  }


  // ---------------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------------
  describe('lifecycle', () => {
    describe('constructor', () => {
      it('constructs a VectorTileService from a context', () => {
        const service = new Rapid.VectorTileService(context);
        assert.instanceOf(service, Rapid.VectorTileService);
        assert.strictEqual(service.id, 'vectortile');
        assert.strictEqual(service.context, context);
        assert.instanceOf(service.requiredDependencies, Set);
        assert.isTrue(service.requiredDependencies.has('network'));
        assert.isTrue(service.requiredDependencies.has('spatial'));
        assert.isTrue(service.optionalDependencies.has('gfx'));
      });
    });

    describe('initAsync', () => {
      it('returns a promise to init', () => {
        const service = new Rapid.VectorTileService(context);
        const prom = service.initAsync();
        assert.instanceOf(prom, Promise);
        return prom;
      });

      it('rejects if a required dependency is missing', () => {
        const service = new Rapid.VectorTileService(context);
        service.requiredDependencies.add('missing');
        return service.initAsync()
          .then(() => assert.fail('Promise was fulfilled but should have been rejected'))
          .catch(err => assert.match(String(err), /cannot init/i));
      });
    });

    describe('startAsync', () => {
      it('returns a promise to start', () => {
        const service = new Rapid.VectorTileService(context);
        return service.initAsync()
          .then(() => service.startAsync())
          .then(() => assert.isTrue(service._started));
      });
    });

    describe('resetAsync', () => {
      it('clears sources and cached data', async () => {
        const { TL, z } = getGrid();
        feed(TL, [ subRect(TL, 0.4, 0.4, 0.6, 0.6, { leisure: 'park' }) ]);
        assert.isAbove(cached(z).length, 0, 'data cached before reset');
        assert.strictEqual(_service._sources.size, 1, 'source exists before reset');

        await _service.resetAsync();
        assert.strictEqual(_service._sources.size, 0, 'sources cleared');
        assert.lengthOf(cached(z), 0, 'spatial cache cleared');
      });
    });
  });


  // ---------------------------------------------------------------------------
  // _getSourceAsync
  // ---------------------------------------------------------------------------
  describe('_getSourceAsync', () => {
    it('creates a source for a z/x/y template', async () => {
      const src = await _service._getSourceAsync(TEMPLATE);
      assert.isString(src.id);
      assert.strictEqual(src.template, TEMPLATE);
      assert.exists(src.tiler);
      assert.instanceOf(src.loaded, Map);
      assert.strictEqual(src.loaded.size, 0);
      assert.isNull(src.lastv);
    });

    it('returns the same source object for the same template', async () => {
      const a = await _service._getSourceAsync(TEMPLATE);
      const b = await _service._getSourceAsync(TEMPLATE);
      assert.strictEqual(a, b);
    });

    it('gives each source its own tiler (no cross-source zoom-range leakage)', async () => {
      const a = await _service._getSourceAsync(TEMPLATE);
      const b = await _service._getSourceAsync('https://other.example.com/{z}/{x}/{y}.pbf');
      assert.notStrictEqual(a.tiler, b.tiler);
    });

    it('starts the source over when the conditions that leave features out change', async () => {
      const a = await _service._getSourceAsync(TEMPLATE, 'ds', { leaveOut: ['x == "1"'] });
      assert.deepEqual(a.leaveOut, ['x == "1"']);
      assert.strictEqual(await _service._getSourceAsync(TEMPLATE, 'ds', { leaveOut: ['x == "1"'] }), a, 'the same conditions');

      const b = await _service._getSourceAsync(TEMPLATE, 'ds', { leaveOut: ['x == "2"'] });
      assert.notStrictEqual(b, a);
      assert.deepEqual(b.leaveOut, ['x == "2"']);
      assert.strictEqual(_service._sources.get(TEMPLATE), b);

      const c = await _service._getSourceAsync(TEMPLATE, 'ds');
      assert.notStrictEqual(c, b, 'none now');
      assert.deepEqual(c.leaveOut, []);
    });

    it('keeps the features that the conditions leave out, by their properties, once each', async () => {
      _source = await _service._getSourceAsync(TEMPLATE, 'ds', { idField: 'id', leaveOut: ['source.status == "retired"'] });
      const { TL, TR, z } = getGrid();
      const point = tile => ({ type: 'Point', coordinates: Rapid.geojsonExtent({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [[tile.wgs84Extent.min, tile.wgs84Extent.max, tile.wgs84Extent.min]] } }).center() });
      for (const tile of [TL, TR]) {
        _source.loaded.set(tile.id, tile);
        const results = [
          { layerID: 'test', origID: 1, feature: { type: 'Feature', properties: { id: 'a', status: 'retired' }, geometry: point(tile) } },
          { layerID: 'test', origID: 2, feature: { type: 'Feature', properties: { id: `b-${tile.id}`, status: 'active' }, geometry: point(tile) } }
        ];
        _service._processVTResults(_source, tile, prepareVTFeatures(results, tile.xyz, { idField: 'id', leaveOut: _source.leaveOut }));
      }
      assert.lengthOf(cached(z), 2, 'the active ones');
      const excluded = _service.excludedFeatures('ds');
      assert.deepEqual(excluded.map(d => d.properties.status), ['retired'], 'one, though two tiles hold it');
      assert.deepEqual(_service.excludedFeatures('other'), []);
    });

    it('rejects when no template is given', () => {
      return _service._getSourceAsync('')
        .then(() => assert.fail('Promise was fulfilled but should have been rejected'))
        .catch(err => assert.match(String(err), /no template/i));
    });
  });


  // ---------------------------------------------------------------------------
  // _processVTResults
  // ---------------------------------------------------------------------------
  describe('a dataset whose archive can\'t be read', () => {
    const URL = 'https://example.com/down.pmtiles';

    it('reads its header again later, and says so meanwhile', async () => {
      const spyError = spyOn(console, 'error').mockImplementation(() => {});
      const fetch = context.systems.network.fetch;
      let calls = 0;
      let answer = () => Promise.reject(new Error('Bad response code: 410'));
      context.systems.network.fetch = (url, options) => {
        if (!/header$/.test(options.requestID)) return Promise.resolve([]);
        calls++;
        return answer();
      };
      try {
        _service.registerDataset(new Rapid.RapidDataset(context, { id: 'down', serviceID: 'vectortile', idField: 'id', sourceUrl: URL }));
        const loads = _service.getLoads('down');
        _service.loadTiles('down');
        _service.loadTiles('down');   // (the next frame)
        await Bun.sleep(1);
        _service.loadTiles('down');
        assert.strictEqual(calls, 1);
        assert.strictEqual(loads.problem, 'retrying');

        answer = () => Promise.resolve({ tileType: 1, minZoom: 0, maxZoom: 14 });
        setSystemTime(new Date(Date.now() + 5001));
        _service.loadTiles('down');
        await Bun.sleep(1);
        assert.strictEqual(calls, 2);
        assert.isNull(loads.problem);

        // One that isn't of vector tiles never will be
        _service._sources.clear();
        answer = () => Promise.resolve({ tileType: 2, minZoom: 0, maxZoom: 14 });
        _service.loadTiles('down');
        await Bun.sleep(1);
        assert.strictEqual(loads.problem, 'failed');
      } finally {
        setSystemTime();
        context.systems.network.fetch = fetch;
        spyError.mockRestore();
      }
    });

    it('asks the server again after a failure (the reader would remember it)', async () => {
      const fetch = globalThis.fetch;
      let calls = 0;
      globalThis.fetch = () => { calls++; return Promise.resolve(new Response('', { status: 410 })); };
      try {
        for (let i = 1; i <= 2; i++) {
          const err = await fetchPMTilesHeader({ url: URL }).then(() => null, err => err);
          assert.match(err.message, /410/);
          assert.strictEqual(calls, i);
        }
      } finally {
        globalThis.fetch = fetch;
      }
    });
  });


  describe('_processVTResults', () => {
    it('adds parsed features to the spatial cache', () => {
      const { TL, z } = getGrid();
      feed(TL, [ subRect(TL, 0.4, 0.4, 0.6, 0.6, { leisure: 'park' }) ]);

      const data = cached(z);
      assert.lengthOf(data, 1);
      assert.instanceOf(data[0], Rapid.GeoJSONData);
    });

    it('splits Multi features into single-part features', () => {
      const { TL, z } = getGrid();
      const ex = TL.wgs84Extent;
      const w = ex.max[0] - ex.min[0];
      const h = ex.max[1] - ex.min[1];
      const multi = {
        type: 'Feature',
        properties: { leisure: 'park' },
        geometry: {
          type: 'MultiPolygon',
          coordinates: [
            rect(ex.min[0] + w * 0.1, ex.min[1] + h * 0.1, ex.min[0] + w * 0.3, ex.min[1] + h * 0.3).geometry.coordinates,
            rect(ex.min[0] + w * 0.6, ex.min[1] + h * 0.6, ex.min[0] + w * 0.8, ex.min[1] + h * 0.8).geometry.coordinates
          ]
        }
      };
      feed(TL, [ multi ]);

      assert.lengthOf(cached(z), 2, 'MultiPolygon split into two single-part features');
    });

    it('keeps a feature\'s `id` property (e.g. Overture\'s GERS ID) as `stableID`, not as a tag', () => {
      const { TL, z } = getGrid();
      feed(TL, [ subRect(TL, 0.4, 0.4, 0.6, 0.6, { id: '08b2a100d2c8dfff0200e7d1cd6f4d8e', building: 'yes' }) ]);

      const [d] = cached(z);
      assert.strictEqual(d.props.stableID, '08b2a100d2c8dfff0200e7d1cd6f4d8e');
      assert.notProperty(d.properties, 'id');
      assert.strictEqual(d.properties.building, 'yes');
    });
  });


  // ---------------------------------------------------------------------------
  // Cross-tile merging (issue Rapid#1080)
  // ---------------------------------------------------------------------------
  describe('merging across tile edges', () => {
    const PARK = { leisure: 'park' };

    it('reassembles a polygon split across a vertical tile edge', () => {
      const { TL, TR, z } = getGrid();
      const L = TL.wgs84Extent.max[0];                            // shared longitude
      const w = TL.wgs84Extent.max[0] - TL.wgs84Extent.min[0];
      const h = TL.wgs84Extent.max[1] - TL.wgs84Extent.min[1];
      const dx = w * 0.05;                                        // buffer past the edge
      const s = TL.wgs84Extent.min[1] + h * 0.25;
      const n = TL.wgs84Extent.min[1] + h * 0.75;

      feed(TL, [ rect(TL.wgs84Extent.min[0] + w * 0.1, s, L + dx, n, PARK) ]);
      feed(TR, [ rect(L - dx, s, TR.wgs84Extent.max[0] - w * 0.1, n, PARK) ]);
      assert.lengthOf(cached(z), 2, 'two pieces before merge');

      _service._performMerges(_source);

      const merged = cached(z);
      assert.lengthOf(merged, 1, 'one feature after merge');
      const ext = extentOf(merged[0]);
      assert.isBelow(ext.min[0], L, 'merged feature reaches into the left tile');
      assert.isAbove(ext.max[0], L, 'merged feature reaches into the right tile');
    });

    it('reassembles a polygon split across a horizontal tile edge', () => {
      const { TL, BL, z } = getGrid();
      const Ly = TL.wgs84Extent.min[1];                          // shared latitude
      const w = TL.wgs84Extent.max[0] - TL.wgs84Extent.min[0];
      const h = TL.wgs84Extent.max[1] - TL.wgs84Extent.min[1];
      const dy = h * 0.05;
      const wlon0 = TL.wgs84Extent.min[0] + w * 0.25;
      const wlon1 = TL.wgs84Extent.min[0] + w * 0.75;

      feed(TL, [ rect(wlon0, Ly - dy, wlon1, TL.wgs84Extent.max[1] - h * 0.1, PARK) ]);
      feed(BL, [ rect(wlon0, BL.wgs84Extent.min[1] + h * 0.1, wlon1, Ly + dy, PARK) ]);
      assert.lengthOf(cached(z), 2, 'two pieces before merge');

      _service._performMerges(_source);

      const merged = cached(z);
      assert.lengthOf(merged, 1, 'one feature after merge');
      const ext = extentOf(merged[0]);
      assert.isBelow(ext.min[1], Ly, 'merged feature reaches into the bottom tile');
      assert.isAbove(ext.max[1], Ly, 'merged feature reaches into the top tile');
    });

    it('merges across an edge even when the second tile loads in a later pass', () => {
      // Incremental correctness: TL is merged on its own first, then TR loads in a separate pass.
      // TR is the only new tile, so the sweep must still process TR's *left* edge back to TL.
      const { TL, TR, z } = getGrid();
      const L = TL.wgs84Extent.max[0];
      const w = TL.wgs84Extent.max[0] - TL.wgs84Extent.min[0];
      const h = TL.wgs84Extent.max[1] - TL.wgs84Extent.min[1];
      const dx = w * 0.05;
      const s = TL.wgs84Extent.min[1] + h * 0.25;
      const n = TL.wgs84Extent.min[1] + h * 0.75;

      feed(TL, [ rect(TL.wgs84Extent.min[0] + w * 0.1, s, L + dx, n, { leisure: 'park' }) ]);
      _service._performMerges(_source);
      assert.lengthOf(cached(z), 1, 'TL piece present, queued on its (not-yet-loaded) east edge');

      feed(TR, [ rect(L - dx, s, TR.wgs84Extent.max[0] - w * 0.1, n, { leisure: 'park' }) ]);
      _service._performMerges(_source);
      assert.lengthOf(cached(z), 1, 'TL and TR pieces merged across separate passes');
    });

    it('reassembles a polygon spanning a 2x2 block of tiles loaded out of order', () => {
      const { TL, TR, BL, BR, z } = getGrid();
      const Lx = TL.wgs84Extent.max[0];   // vertical boundary (left|right columns)
      const Ly = TL.wgs84Extent.min[1];   // horizontal boundary (top|bottom rows)
      const w = TL.wgs84Extent.max[0] - TL.wgs84Extent.min[0];
      const h = TL.wgs84Extent.max[1] - TL.wgs84Extent.min[1];
      const dx = w * 0.05;
      const dy = h * 0.05;
      const pw = TL.wgs84Extent.min[0] + w * 0.1;   // park west
      const pe = TR.wgs84Extent.max[0] - w * 0.1;   // park east
      const pn = TL.wgs84Extent.max[1] - h * 0.1;   // park north
      const ps = BL.wgs84Extent.min[1] + h * 0.1;   // park south

      // Each quadrant of the park, clipped to its tile (+ a small buffer past internal edges).
      const pieces = [
        [BR, rect(Lx - dx, ps, pe, Ly + dy, PARK)],
        [TL, rect(pw, Ly - dy, Lx + dx, pn, PARK)],
        [BL, rect(pw, ps, Lx + dx, Ly + dy, PARK)],
        [TR, rect(Lx - dx, Ly - dy, pe, pn, PARK)]
      ];
      for (const [tile, feature] of pieces) {   // intentionally scrambled order
        feed(tile, [ feature ]);
      }
      assert.lengthOf(cached(z), 4, 'four pieces before merge');

      _service._performMerges(_source);

      const merged = cached(z);
      assert.lengthOf(merged, 1, 'the four pieces reassemble into one feature');

      // The merged feature should cover the center of every tile.
      const ext = extentOf(merged[0]);
      for (const tile of [TL, TR, BL, BR]) {
        const c = tile.wgs84Extent.center();
        const covered = c[0] >= ext.min[0] && c[0] <= ext.max[0] && c[1] >= ext.min[1] && c[1] <= ext.max[1];
        assert.isTrue(covered, `merged feature covers the center of tile ${tile.id}`);
      }
    });

    it('is idempotent - a redundant pass does not churn already-merged features', () => {
      const { TL, TR, z } = getGrid();
      const L = TL.wgs84Extent.max[0];
      const w = TL.wgs84Extent.max[0] - TL.wgs84Extent.min[0];
      const h = TL.wgs84Extent.max[1] - TL.wgs84Extent.min[1];
      const dx = w * 0.05;
      const s = TL.wgs84Extent.min[1] + h * 0.25;
      const n = TL.wgs84Extent.min[1] + h * 0.75;

      feed(TL, [ rect(TL.wgs84Extent.min[0] + w * 0.1, s, L + dx, n, PARK) ]);
      feed(TR, [ rect(L - dx, s, TR.wgs84Extent.max[0] - w * 0.1, n, PARK) ]);

      _service._performMerges(_source);
      const after1 = cached(z);
      assert.lengthOf(after1, 1, 'merged on the first pass');
      const id = after1[0].id;

      _service._performMerges(_source);   // run again
      const after2 = cached(z);
      assert.lengthOf(after2, 1, 'still one feature');
      assert.strictEqual(after2[0].id, id, 'feature id is unchanged (no churn)');
    });

    it('keeps distinct same-property features apart when they are not adjacent', () => {
      const { TL, TR, z } = getGrid();
      const L = TL.wgs84Extent.max[0];
      const w = TL.wgs84Extent.max[0] - TL.wgs84Extent.min[0];
      const h = TL.wgs84Extent.max[1] - TL.wgs84Extent.min[1];
      const dx = w * 0.05;
      // Two disjoint latitude bands, both straddling the edge, identical properties.
      const aS = TL.wgs84Extent.min[1] + h * 0.6, aN = TL.wgs84Extent.min[1] + h * 0.8;
      const bS = TL.wgs84Extent.min[1] + h * 0.2, bN = TL.wgs84Extent.min[1] + h * 0.4;
      const lw = TL.wgs84Extent.min[0] + w * 0.1;
      const rw = TR.wgs84Extent.max[0] - w * 0.1;

      feed(TL, [ rect(lw, aS, L + dx, aN, PARK), rect(lw, bS, L + dx, bN, PARK) ]);
      feed(TR, [ rect(L - dx, aS, rw, aN, PARK), rect(L - dx, bS, rw, bN, PARK) ]);
      assert.lengthOf(cached(z), 4, 'four pieces before merge');

      _service._performMerges(_source);

      assert.lengthOf(cached(z), 2, 'each band reassembles, but the two bands stay separate');
    });

    it('does not merge or churn disjoint same-property features that merely touch the edge', () => {
      // Two parks with identical properties that both touch the A|B edge from their own side, but
      // are completely disjoint from each other (no overlap).  The union returns 2 parts = input
      // count, so nothing should be replaced and the features should keep their original ids.
      //
      //    A  ┆    B
      //  ┌────┐
      //  └────┘
      //       ┆
      //       ┌────┐
      //       └────┘
      //       ┆
      const { TL, TR, z } = getGrid();
      const L = TL.wgs84Extent.max[0];   // A|B boundary
      const w = TL.wgs84Extent.max[0] - TL.wgs84Extent.min[0];
      const h = TL.wgs84Extent.max[1] - TL.wgs84Extent.min[1];

      // Park A is entirely in tile TL but its right edge = L (touches the boundary).
      const s0 = TL.wgs84Extent.min[1];
      const parkA = rect(TL.wgs84Extent.min[0] + w * 0.1, s0 + h * 0.6, L, s0 + h * 0.9, PARK);
      // Park B is entirely in tile TR but its left edge = L (touches the boundary).
      const parkB = rect(L, s0 + h * 0.1, TR.wgs84Extent.max[0] - w * 0.1, s0 + h * 0.4, PARK);

      feed(TL, [ parkA ]);
      feed(TR, [ parkB ]);
      assert.lengthOf(cached(z), 2, 'two disjoint features before merge attempt');

      const idA = cached(z).find(d => extentOf(d).max[0] <= L)?.id;
      const idB = cached(z).find(d => extentOf(d).min[0] >= L)?.id;
      assert.exists(idA, 'park A found');
      assert.exists(idB, 'park B found');

      _service._performMerges(_source);

      assert.lengthOf(cached(z), 2, 'still two features - they did not merge');
      // The features must not have been replaced with new objects (no id churn).
      assert.strictEqual(cached(z).find(d => d.id === idA)?.id, idA, 'park A id unchanged');
      assert.strictEqual(cached(z).find(d => d.id === idB)?.id, idB, 'park B id unchanged');
    });

    it('does not merge features with different properties', () => {
      const { TL, TR, z } = getGrid();
      const L = TL.wgs84Extent.max[0];
      const w = TL.wgs84Extent.max[0] - TL.wgs84Extent.min[0];
      const h = TL.wgs84Extent.max[1] - TL.wgs84Extent.min[1];
      const dx = w * 0.05;
      const s = TL.wgs84Extent.min[1] + h * 0.25;
      const n = TL.wgs84Extent.min[1] + h * 0.75;
      const lw = TL.wgs84Extent.min[0] + w * 0.1;
      const rw = TR.wgs84Extent.max[0] - w * 0.1;
      const WATER = { natural: 'water' };

      feed(TL, [ rect(lw, s, L + dx, n, PARK), rect(lw, s, L + dx, n, WATER) ]);
      feed(TR, [ rect(L - dx, s, rw, n, PARK), rect(L - dx, s, rw, n, WATER) ]);
      assert.lengthOf(cached(z), 4, 'four pieces before merge');

      _service._performMerges(_source);

      // park pieces merge with each other, water pieces merge with each other, but not across.
      assert.lengthOf(cached(z), 2, 'park and water reassemble independently');
    });

    it('does not stitch lines that share no coincident segment', () => {
      // Two pieces that overlap geometrically but share no identical segment (2-point lines) - this
      // also covers the road-junction case (a shared point is not enough to stitch).
      const { TL, TR, z } = getGrid();
      const L = TL.wgs84Extent.max[0];
      const w = TL.wgs84Extent.max[0] - TL.wgs84Extent.min[0];
      const h = TL.wgs84Extent.max[1] - TL.wgs84Extent.min[1];
      const dx = w * 0.05;
      const mid = TL.wgs84Extent.min[1] + h * 0.5;

      feed(TL, [ line([[TL.wgs84Extent.min[0] + w * 0.1, mid], [L + dx, mid]], { highway: 'residential' }) ]);
      feed(TR, [ line([[L - dx, mid], [TR.wgs84Extent.max[0] - w * 0.1, mid]], { highway: 'residential' }) ]);
      assert.lengthOf(cached(z), 2, 'two line pieces before merge');

      _service._performMerges(_source);

      assert.lengthOf(cached(z), 2, 'left untouched (no coincident segment to stitch on)');
    });

    // Known problem: lines are stitched only when they have stable IDs (see "assembling features by
    // stable ID" below). For other sources, that isn't built yet (see `design/vector-tiles.md`).
    it.failing('stitches LineStrings split across a tile edge (trimming buffer stubs)', () => {
      // (the tile-buffer overlap) plus a clip stub past the boundary.  The shared p-q segment lets
      // us stitch them, and the stubs (clipA/clipB) get pruned.
      const { TL, TR, z } = getGrid();
      const L = TL.wgs84Extent.max[0];
      const w = TL.wgs84Extent.max[0] - TL.wgs84Extent.min[0];
      const h = TL.wgs84Extent.max[1] - TL.wgs84Extent.min[1];
      const mid = TL.wgs84Extent.min[1] + h * 0.5;
      const a = [L - w * 0.4, mid];        // well inside TL
      const p = [L - w * 0.02, mid];       // shared (buffer band)
      const q = [L + w * 0.02, mid];       // shared (buffer band)
      const b = [L + w * 0.4, mid];        // well inside TR
      const clipA = [L + w * 0.05, mid];   // TL's clip stub (past the edge)
      const clipB = [L - w * 0.05, mid];   // TR's clip stub (before the edge)

      feed(TL, [ line([a, p, q, clipA], { highway: 'residential' }) ]);
      feed(TR, [ line([clipB, p, q, b], { highway: 'residential' }) ]);
      assert.lengthOf(cached(z), 2, 'two line pieces before stitch');

      _service._performMerges(_source);

      const merged = cached(z);
      assert.lengthOf(merged, 1, 'stitched into a single line');
      const coords = merged[0].geoms.parts[0].orig.coords;
      assert.lengthOf(coords, 4, 'buffer stubs trimmed - original 4 vertices kept');
      const lons = coords.map(c => c[0]);
      assert.isBelow(Math.min(...lons), L, 'line reaches into the left tile');
      assert.isAbove(Math.max(...lons), L, 'line reaches into the right tile');
    });

    it('reassembles a C-shape whose arms are disconnected in the middle tiles', () => {
      // A "C" opening to the right, spanning three tiles in a row (A | B | C).  The left wall lives
      // in tile A and joins both arms there, so in the middle/right tiles (B, C) the top and bottom
      // arms are *separate* pieces.  This is the case where merging the B|C edge reassembles each
      // arm without dropping the overall piece count - the per-component progress check must still
      // see each arm-merge as progress, and the notch must survive into the final feature.
      //
      //    A    ┆    B    ┆   C
      //  ┌──────┆─────────┆──────┐
      //  │  ┌───┆─────────┆──────┘   <- top arm
      //  │  │   ┆(hollow) ┆
      //  │  └───┆─────────┆──────┐
      //  └──────┆─────────┆──────┘   <- bottom arm
      //
      const tiles = _source.tiler.getTiles(context.viewport).tiles;
      const byId = new Map(tiles.map(t => [t.id, t]));
      let A, B, C;
      for (const t of tiles) {
        const [x, y, zz] = t.xyz;
        const right = byId.get(`${x + 1},${y},${zz}`);
        const right2 = byId.get(`${x + 2},${y},${zz}`);
        if (right && right2) { A = t; B = right; C = right2; break; }
      }
      if (!A) throw new Error('test setup: viewport did not yield three tiles in a row');

      const z = A.xyz[2];
      const PARK = { leisure: 'park' };
      const w = A.wgs84Extent.max[0] - A.wgs84Extent.min[0];
      const h = A.wgs84Extent.max[1] - A.wgs84Extent.min[1];
      const s0 = A.wgs84Extent.min[1];        // tiles' south edge
      const dx = w * 0.05;                     // buffer past shared edges
      const Lab = A.wgs84Extent.max[0];        // A|B boundary
      const Lbc = B.wgs84Extent.max[0];        // B|C boundary
      const pw = A.wgs84Extent.min[0] + w * 0.1;    // park west (in A)
      const ce = C.wgs84Extent.max[0] - w * 0.1;    // park east (in C)
      const n = s0 + h * 0.9;                  // park north
      const s = s0 + h * 0.1;                  // park south
      const topArmBot = s0 + h * 0.65;         // bottom of the top arm
      const botArmTop = s0 + h * 0.35;         // top of the bottom arm
      const leftWallRight = A.wgs84Extent.min[0] + w * 0.4;

      // Tile A: a single C-shaped polygon (left wall + both arm stubs, all connected).
      const cShape = {
        type: 'Feature',
        properties: { ...PARK },
        geometry: { type: 'Polygon', coordinates: [[
          [pw, s],
          [Lab + dx, s],
          [Lab + dx, botArmTop],
          [leftWallRight, botArmTop],
          [leftWallRight, topArmBot],
          [Lab + dx, topArmBot],
          [Lab + dx, n],
          [pw, n],
          [pw, s]
        ]] }
      };

      // Tiles B and C: top and bottom arms as separate pieces (the notch splits them).
      const pieces = [
        [C, rect(Lbc - dx, s, ce, botArmTop, PARK)],          // C bottom arm
        [A, cShape],
        [B, rect(Lab - dx, topArmBot, Lbc + dx, n, PARK)],    // B top arm
        [C, rect(Lbc - dx, topArmBot, ce, n, PARK)],          // C top arm
        [B, rect(Lab - dx, s, Lbc + dx, botArmTop, PARK)]     // B bottom arm
      ];
      for (const [tile, feature] of pieces) {   // intentionally scrambled order
        feed(tile, [ feature ]);
      }
      assert.lengthOf(cached(z), 5, 'five pieces before merge (1 in A, 2 in B, 2 in C)');

      _service._performMerges(_source);

      const merged = cached(z);
      assert.lengthOf(merged, 1, 'the C reassembles into a single feature');

      // The notch must survive - it should be a C, not a filled rectangle.
      const poly = merged[0].props.geojson.geometry.coordinates[0];  // outer ring
      const midLon = B.wgs84Extent.center()[0];
      assert.isTrue(Rapid.geomPointInPolygon([midLon, s0 + h * 0.775], poly), 'top arm is filled');
      assert.isTrue(Rapid.geomPointInPolygon([midLon, s0 + h * 0.225], poly), 'bottom arm is filled');
      assert.isFalse(Rapid.geomPointInPolygon([midLon, s0 + h * 0.5], poly), 'the notch stays hollow');
    });

    it('merges heavily-overlapping buffer copies of a crossing feature', () => {
      // Simulate MVT tile buffers: each tile carries a copy that extends well past the shared edge,
      // so the two copies overlap in a wide band rather than meeting cleanly at the seam.  They must
      // still collapse to a single feature with no leftover overlap.
      const { TL, TR, z } = getGrid();
      const L = TL.wgs84Extent.max[0];
      const w = TL.wgs84Extent.max[0] - TL.wgs84Extent.min[0];
      const h = TL.wgs84Extent.max[1] - TL.wgs84Extent.min[1];
      const buf = w * 0.25;   // wide overlap band straddling the edge
      const s = TL.wgs84Extent.min[1] + h * 0.25;
      const n = TL.wgs84Extent.min[1] + h * 0.75;

      feed(TL, [ rect(TL.wgs84Extent.min[0] + w * 0.1, s, L + buf, n, { leisure: 'park' }) ]);
      feed(TR, [ rect(L - buf, s, TR.wgs84Extent.max[0] - w * 0.1, n, { leisure: 'park' }) ]);
      assert.lengthOf(cached(z), 2, 'two overlapping copies before merge');

      _service._performMerges(_source);
      assert.lengthOf(cached(z), 1, 'overlapping copies collapse into one');
    });
  });


  // ---------------------------------------------------------------------------
  // The problems found in Dec 2026 (see `design/vector-tiles-log.md`). `it.failing` marks the ones
  // not fixed yet: it passes while the test fails, and when one is fixed, Bun reports it.
  // ---------------------------------------------------------------------------
  describe('problems found in Dec 2026', () => {
    const PARK = { leisure: 'park' };

    /** Feed parsed features into a tile, each with its own layer and `origID`. */
    function feedResults(tile, results) {
      _source.loaded.set(tile.id, tile);
      _service._processVTResults(_source, tile, prepareVTFeatures(results, tile.xyz, { idField: _source.idField }));
    }

    /** A piece of a rectangle, as a tile with a buffer of `buf` (a fraction of a tile) would hold it. */
    function clipToTile(tile, [w, s, e, n], buf, props) {
      const ex = tile.wgs84Extent;
      const bw = (ex.max[0] - ex.min[0]) * buf;
      const bh = (ex.max[1] - ex.min[1]) * buf;
      return rect(
        Math.max(w, ex.min[0] - bw), Math.max(s, ex.min[1] - bh),
        Math.min(e, ex.max[0] + bw), Math.min(n, ex.max[1] + bh),
        props
      );
    }

    /** Every order of an array's items. */
    function permutations(items) {
      if (items.length <= 1) return [items];
      return items.flatMap((item, i) =>
        permutations([...items.slice(0, i), ...items.slice(i + 1)]).map(rest => [item, ...rest])
      );
    }


    it('merges across a horizontal edge when the top tile loads after the bottom one was merged', () => {
      // `_checkEdges` set `search.min[1]` where it meant `search.max[1]`, for a piece that reaches
      // past the south edge of its tile (world y grows to the south). Its search box was upside down,
      // so it found neither itself nor the piece below it. The bottom piece's own search found the
      // top piece only if the top tile was there when it was checked.
      const { TL, BL, z } = getGrid();
      const Ly = TL.wgs84Extent.min[1];
      const w = TL.wgs84Extent.max[0] - TL.wgs84Extent.min[0];
      const h = TL.wgs84Extent.max[1] - TL.wgs84Extent.min[1];
      const dy = h * 0.05;
      const wlon0 = TL.wgs84Extent.min[0] + w * 0.25;
      const wlon1 = TL.wgs84Extent.min[0] + w * 0.75;

      feed(BL, [ rect(wlon0, BL.wgs84Extent.min[1] + h * 0.1, wlon1, Ly + dy, PARK) ]);
      _service._performMerges(_source);

      feed(TL, [ rect(wlon0, Ly - dy, wlon1, TL.wgs84Extent.max[1] - h * 0.1, PARK) ]);
      _service._performMerges(_source);

      assert.lengthOf(cached(z), 1, 'the two pieces merge');
    });


    it('reassembles a polygon over four tiles in any load order, merging after each tile', async () => {
      // Like Mapbox Streets past its top zoom (z16): an overzoomed tile carries nearly a whole tile
      // of buffer, so every piece overlaps its neighbors widely.
      const { TL, TR, BL, BR, z } = getGrid();
      const w = TL.wgs84Extent.max[0] - TL.wgs84Extent.min[0];
      const h = TL.wgs84Extent.max[1] - TL.wgs84Extent.min[1];
      const park = [
        TL.wgs84Extent.min[0] + w * 0.2, BL.wgs84Extent.min[1] + h * 0.2,
        TR.wgs84Extent.max[0] - w * 0.2, TL.wgs84Extent.max[1] - h * 0.2
      ];

      const failed = [];
      for (const order of permutations([TL, TR, BL, BR])) {
        await _service.resetAsync();
        _source = await _service._getSourceAsync(TEMPLATE);
        for (const tile of order) {
          feed(tile, [ clipToTile(tile, park, 0.9, PARK) ]);
          _service._performMerges(_source);   // as `loadTiles` does after each batch of tiles
        }
        const count = cached(z).length;
        if (count !== 1) failed.push(`${order.map(t => t.id).join(' ')}: ${count} features`);
      }

      assert.deepEqual(failed, [], 'the park is one feature, whatever order its tiles load in');
    });


    it('doesn\'t keep a part of a multi-part feature that lies wholly in the tile\'s buffer', () => {
      // The worker leaves out a feature that lies wholly in the buffer, but a Multi* feature is split
      // into parts after that. A part in the buffer is a copy of what the neighbor tile has. If the
      // neighbor's copy doesn't reach an edge of its own tile, it's never a candidate for merging, so
      // when the neighbor loaded second, the copy stayed, and was drawn twice.
      const { TL, TR, z } = getGrid();
      const L = TL.wgs84Extent.max[0];
      const w = TL.wgs84Extent.max[0] - TL.wgs84Extent.min[0];
      const h = TL.wgs84Extent.max[1] - TL.wgs84Extent.min[1];
      const s = TL.wgs84Extent.min[1] + h * 0.4;
      const n = TL.wgs84Extent.min[1] + h * 0.6;
      const inside = [[[L - w * 0.4, s], [L - w * 0.2, s], [L - w * 0.2, n], [L - w * 0.4, n], [L - w * 0.4, s]]];
      const inBuffer = [[[L + w * 0.02, s], [L + w * 0.08, s], [L + w * 0.08, n], [L + w * 0.02, n], [L + w * 0.02, s]]];
      const parking = { amenity: 'parking' };

      feed(TL, [{ type: 'Feature', properties: parking, geometry: { type: 'MultiPolygon', coordinates: [inside, inBuffer] } }]);
      _service._performMerges(_source);

      feed(TR, [{ type: 'Feature', properties: parking, geometry: { type: 'Polygon', coordinates: inBuffer } }]);
      _service._performMerges(_source);

      assert.lengthOf(cached(z), 2, 'one feature in each tile, no copy');
    });


    it('doesn\'t keep a point of a MultiPoint that lies in the tile\'s buffer', () => {
      const { TL, TR, z } = getGrid();
      const L = TL.wgs84Extent.max[0];
      const w = TL.wgs84Extent.max[0] - TL.wgs84Extent.min[0];
      const mid = TL.wgs84Extent.center()[1];
      const inside = [L - w * 0.3, mid];
      const inBuffer = [L + w * 0.03, mid];
      const bench = { amenity: 'bench' };

      feed(TL, [{ type: 'Feature', properties: bench, geometry: { type: 'MultiPoint', coordinates: [inside, inBuffer] } }]);
      feed(TR, [{ type: 'Feature', properties: bench, geometry: { type: 'Point', coordinates: inBuffer } }]);
      _service._performMerges(_source);

      assert.lengthOf(cached(z), 2, 'one bench in each tile, no copy');
    });


    it('doesn\'t merge features from different layers that have the same properties', () => {
      // The property hash that decides what's merged left out the layer.
      const { TL, TR, z } = getGrid();
      const L = TL.wgs84Extent.max[0];
      const w = TL.wgs84Extent.max[0] - TL.wgs84Extent.min[0];
      const h = TL.wgs84Extent.max[1] - TL.wgs84Extent.min[1];
      const dx = w * 0.05;
      const s = TL.wgs84Extent.min[1] + h * 0.25;
      const n = TL.wgs84Extent.min[1] + h * 0.75;
      const grass = { class: 'grass' };

      feedResults(TL, [
        { layerID: 'landuse', origID: 1, feature: rect(TL.wgs84Extent.min[0] + w * 0.1, s, L + dx, n, grass) },
        { layerID: 'landcover', origID: 2, feature: rect(TL.wgs84Extent.min[0] + w * 0.1, s, L + dx, n, grass) }
      ]);
      feedResults(TR, [
        { layerID: 'landuse', origID: 1, feature: rect(L - dx, s, TR.wgs84Extent.max[0] - w * 0.1, n, grass) },
        { layerID: 'landcover', origID: 2, feature: rect(L - dx, s, TR.wgs84Extent.max[0] - w * 0.1, n, grass) }
      ]);
      _service._performMerges(_source);

      const layers = cached(z).map(d => d.props.layerID).sort();
      assert.deepEqual(layers, ['landcover', 'landuse'], 'one feature in each layer');
    });


    it('unions the pieces of a polygon over many tiles once', () => {
      // Each piece was unioned with the pieces near it, and the result queued again, so a polygon
      // over many tiles grew a few pieces at a time, unioned again each time (Mapbox Terrain's
      // hillshade near Mount Rainier took hours). Now the pieces that meet are grouped first.
      const { TL, z } = getGrid();
      const [x0, y0] = TL.xyz;
      const tiles = [];
      for (let y = y0; y < y0 + 4; y++) {
        for (let x = x0; x < x0 + 4; x++) {
          tiles.push(_service.getTile(`${x},${y},${z}`));
        }
      }
      const nw = tiles[0].wgs84Extent;
      const se = tiles[15].wgs84Extent;
      const w = nw.max[0] - nw.min[0];
      const h = nw.max[1] - nw.min[1];
      const park = [nw.min[0] + w * 0.2, se.min[1] + h * 0.2, se.max[0] - w * 0.2, nw.max[1] - h * 0.2];
      for (const tile of tiles) {
        feed(tile, [ clipToTile(tile, park, 0.05, PARK) ]);
      }
      assert.lengthOf(cached(z), 16, 'a piece in each tile');

      const unions = [];
      const mergePolygons = _service._mergePolygons.bind(_service);
      _service._mergePolygons = (cache, group) => { unions.push(group.size); return mergePolygons(cache, group); };
      _service._performMerges(_source);
      delete _service._mergePolygons;

      assert.lengthOf(cached(z), 1, 'one park');
      assert.deepEqual(unions, [16], 'one union, of all 16 pieces');
    });


    it('unions only pieces that meet along a tile edge', () => {
      // A merged polygon was queued again with its whole box to search, so it was unioned again with
      // any piece of the same kind in that box, met or not.
      const { TL, TR, z } = getGrid();
      const L = TL.wgs84Extent.max[0];
      const w = TL.wgs84Extent.max[0] - TL.wgs84Extent.min[0];
      const h = TL.wgs84Extent.max[1] - TL.wgs84Extent.min[1];
      const dx = w * 0.05;
      const s0 = TL.wgs84Extent.min[1];
      const top = TR.wgs84Extent.max[1];

      // Park A: most of TL, and a bar along the bottom of TR. Park B: in TR, reaching TR's north edge,
      // inside A's box but apart from it.
      feed(TL, [ rect(TL.wgs84Extent.min[0] + w * 0.1, s0 + h * 0.1, L + dx, s0 + h * 0.9, PARK) ]);
      feed(TR, [
        rect(L - dx, s0 + h * 0.1, L + w * 0.6, s0 + h * 0.2, PARK),
        rect(L + w * 0.3, s0 + h * 0.5, L + w * 0.4, top, PARK)
      ]);

      const unions = [];
      const mergePolygons = _service._mergePolygons.bind(_service);
      _service._mergePolygons = (cache, group) => { unions.push(group.size); return mergePolygons(cache, group); };
      _service._performMerges(_source);
      _service._performMerges(_source);
      delete _service._mergePolygons;

      assert.lengthOf(cached(z), 2, 'park A in one piece, and park B');
      assert.deepEqual(unions, [2], 'only A\'s two pieces were unioned');
    });


    it('merges in idle tasks, one group at a time, when there\'s a scheduler', async () => {
      const tasks = [];
      context.systems.scheduler = {
        scheduleIdleTask: fn => new Promise(resolve => { tasks.push(() => { fn(); resolve(); }); })
      };
      const drain = async () => {
        while (tasks.length) {
          tasks.shift()();
          await Promise.resolve();
        }
      };

      try {
        const { TL, TR, BL, BR, z } = getGrid();
        const w = TL.wgs84Extent.max[0] - TL.wgs84Extent.min[0];
        const h = TL.wgs84Extent.max[1] - TL.wgs84Extent.min[1];
        const north = [TL.wgs84Extent.min[0] + w * 0.2, TL.wgs84Extent.min[1] + h * 0.6, TR.wgs84Extent.max[0] - w * 0.2, TL.wgs84Extent.max[1] - h * 0.2];
        const south = [BL.wgs84Extent.min[0] + w * 0.2, BL.wgs84Extent.min[1] + h * 0.2, BR.wgs84Extent.max[0] - w * 0.2, BL.wgs84Extent.max[1] - h * 0.6];

        feed(TL, [ clipToTile(TL, north, 0.05, PARK) ]);
        feed(TR, [ clipToTile(TR, north, 0.05, PARK) ]);
        feed(BL, [ clipToTile(BL, south, 0.05, PARK) ]);
        _service._performMerges(_source);
        assert.lengthOf(cached(z), 3, 'nothing merged yet');

        tasks.shift()();   // the first group
        await Promise.resolve();
        assert.lengthOf(cached(z), 2, 'the north park merged');

        feed(BR, [ clipToTile(BR, south, 0.05, PARK) ]);   // a tile arrives while the pass runs
        _service._performMerges(_source);                   // (the pass that's running takes it)
        await drain();
        assert.lengthOf(cached(z), 2, 'the south park merged too, in the same pass');

        // A reset while a pass is running ends it.
        await _service.resetAsync();
        _source = await _service._getSourceAsync(TEMPLATE);
        feed(TL, [ clipToTile(TL, north, 0.05, PARK) ]);
        feed(TR, [ clipToTile(TR, north, 0.05, PARK) ]);
        _service._performMerges(_source);
        await _service.resetAsync();
        await drain();
        assert.lengthOf(cached(z), 0, 'nothing left after the reset');

      } finally {
        delete context.systems.scheduler;
      }
    });
  });


  // ---------------------------------------------------------------------------
  // A source whose features have stable IDs (Overture's GERS IDs, in its `id` property)
  // ---------------------------------------------------------------------------
  describe('assembling features by stable ID', () => {
    const GERS = '08b2a100d2c8dfff0200c5a9a3ad0e4f';

    beforeEach(async () => {
      await freshSource();
    });

    /** Every order of an array's items. */
    function permutations(items) {
      if (items.length <= 1) return [items];
      return items.flatMap((item, i) =>
        permutations([...items.slice(0, i), ...items.slice(i + 1)]).map(rest => [item, ...rest])
      );
    }

    /** The part of a rectangle that a tile with a buffer of `buf` (a fraction of a tile) holds. */
    function rectPiece(tile, [w, s, e, n], buf, props) {
      const ex = tile.wgs84Extent;
      const bw = (ex.max[0] - ex.min[0]) * buf;
      const bh = (ex.max[1] - ex.min[1]) * buf;
      return rect(
        Math.max(w, ex.min[0] - bw), Math.max(s, ex.min[1] - bh),
        Math.min(e, ex.max[0] + bw), Math.min(n, ex.max[1] + bh),
        props
      );
    }

    /** The part of a line along a latitude that a tile with a buffer of `buf` holds. */
    function linePiece(tile, west, east, lat, buf, props) {
      const ex = tile.wgs84Extent;
      const bw = (ex.max[0] - ex.min[0]) * buf;
      return line([[Math.max(west, ex.min[0] - bw), lat], [Math.min(east, ex.max[0] + bw), lat]], props);
    }

    /** Three tiles in a row. */
    function getRow() {
      const tiles = _source.tiler.getTiles(context.viewport).tiles;
      const byId = new Map(tiles.map(t => [t.id, t]));
      for (const t of tiles) {
        const [x, y, z] = t.xyz;
        const B = byId.get(`${x + 1},${y},${z}`);
        const C = byId.get(`${x + 2},${y},${z}`);
        if (B && C) return { A: t, B, C, z };
      }
      throw new Error('test setup: viewport did not yield three tiles in a row');
    }

    // A source with an ID field, but no top zoom: assembled by ID, with a cache for each zoom.
    async function freshSource() {
      await _service.resetAsync();
      _source = await _service._getSourceAsync(TEMPLATE, undefined, { idField: 'id' });
    }


    it('names a feature by its stable ID once its pieces are merged', () => {
      const { TL, TR, z } = getGrid();
      const L = TL.wgs84Extent.max[0];
      const w = TL.wgs84Extent.max[0] - TL.wgs84Extent.min[0];
      const h = TL.wgs84Extent.max[1] - TL.wgs84Extent.min[1];
      const dx = w * 0.05;
      const s = TL.wgs84Extent.min[1] + h * 0.25;
      const n = TL.wgs84Extent.min[1] + h * 0.75;
      const building = { id: GERS, subtype: 'residential' };

      feed(TL, [ rect(TL.wgs84Extent.min[0] + w * 0.1, s, L + dx, n, building) ]);
      feed(TR, [ rect(L - dx, s, TR.wgs84Extent.max[0] - w * 0.1, n, building) ]);

      const merged = cached(z);
      assert.lengthOf(merged, 1);
      assert.strictEqual(merged[0].id, GERS);
      assert.strictEqual(merged[0].dataID, `${_source.id}:${GERS}`);
      assert.strictEqual(merged[0].props.stableID, GERS);
      assert.notProperty(merged[0].props.geojson.properties, 'id', 'the ID doesn\'t become a tag');
      assert.strictEqual(merged[0].props.geojson.properties.subtype, 'residential');
    });


    it('assembles a polygon over four tiles to the same shape in any load order', async () => {
      const { TL, TR, BL, BR, z } = getGrid();
      const w = TL.wgs84Extent.max[0] - TL.wgs84Extent.min[0];
      const h = TL.wgs84Extent.max[1] - TL.wgs84Extent.min[1];
      const park = [
        TL.wgs84Extent.min[0] + w * 0.2, BL.wgs84Extent.min[1] + h * 0.2,
        TR.wgs84Extent.max[0] - w * 0.2, TL.wgs84Extent.max[1] - h * 0.2
      ];

      for (const buf of [0.05, 0.9]) {
        const results = new Set();
        for (const order of permutations([TL, TR, BL, BR])) {
          await freshSource();
          for (const tile of order) {
            feed(tile, [ rectPiece(tile, park, buf, { id: GERS, leisure: 'park' }) ]);
          }
          const data = cached(z);
          assert.lengthOf(data, 1, `one park, loaded ${order.map(t => t.id).join(' ')}`);
          assert.strictEqual(data[0].id, GERS);
          const ext = extentOf(data[0]);
          results.add([...ext.min, ...ext.max, data[0].geoms.parts[0].world.area].map(v => v.toFixed(9)).join(','));
        }
        assert.strictEqual(results.size, 1, `the same shape in every order (buffer ${buf})`);
      }
    });


    it('stitches a line across three tiles in any load order, without the buffers\' stubs', async () => {
      const { A, B, C, z } = getRow();
      const w = A.wgs84Extent.max[0] - A.wgs84Extent.min[0];
      const west = A.wgs84Extent.min[0] + w * 0.3;
      const east = C.wgs84Extent.max[0] - w * 0.3;
      const lat = A.wgs84Extent.center()[1];

      for (const order of permutations([A, B, C])) {
        await freshSource();
        for (const tile of order) {
          feed(tile, [ linePiece(tile, west, east, lat, 0.05, { id: GERS, class: 'secondary' }) ]);
        }
        const data = cached(z);
        assert.lengthOf(data, 1, `one road, loaded ${order.map(t => t.id).join(' ')}`);
        assert.strictEqual(data[0].id, GERS);

        const lons = data[0].geoms.parts[0].orig.coords.map(c => c[0]);
        const ascending = lons.every((lon, i) => i === 0 || lon > lons[i - 1]);
        const descending = lons.every((lon, i) => i === 0 || lon < lons[i - 1]);
        assert.isTrue(ascending || descending, 'the line never doubles back (no stubs from the buffers)');
        assert.closeTo(Math.min(...lons), west, 1e-12);
        assert.closeTo(Math.max(...lons), east, 1e-12);
      }
    });


    it('joins the pieces of a line whose ends at a tile edge differ by a little', () => {
      // Each tile works out where the line crosses its edge from its own copy of the line, whose
      // points past the buffer are rounded to that tile's grid.
      const { TL, TR, z } = getGrid();
      const L = TL.wgs84Extent.max[0];
      const w = TL.wgs84Extent.max[0] - TL.wgs84Extent.min[0];
      const h = TL.wgs84Extent.max[1] - TL.wgs84Extent.min[1];
      const lat = TL.wgs84Extent.center()[1];
      const cell = h / 4096;

      feed(TL, [ line([[L - w * 0.3, lat], [L + w * 0.05, lat + 0.4 * cell]], { id: GERS }) ]);
      feed(TR, [ line([[L - w * 0.05, lat - 0.4 * cell], [L + w * 0.3, lat]], { id: GERS }) ]);

      const data = cached(z);
      assert.lengthOf(data, 1, 'one line');
      assert.lengthOf(data[0].geoms.parts[0].orig.coords, 3, 'its two ends, and one point where it crosses the edge');
    });


    it('gives each part of a feature in several parts its own ID, and replaces them when another tile joins them', () => {
      // A "U" opening to the west: in TL it's two arms, which TR's piece joins.
      const { TL, TR, z } = getGrid();
      const L = TL.wgs84Extent.max[0];
      const w = TL.wgs84Extent.max[0] - TL.wgs84Extent.min[0];
      const h = TL.wgs84Extent.max[1] - TL.wgs84Extent.min[1];
      const s0 = TL.wgs84Extent.min[1];
      const dx = w * 0.05;
      const props = { id: GERS, leisure: 'park' };

      feed(TL, [{ type: 'Feature', properties: props, geometry: { type: 'MultiPolygon', coordinates: [
        rect(L - w * 0.5, s0 + h * 0.6, L + dx, s0 + h * 0.8).geometry.coordinates,   // top arm
        rect(L - w * 0.5, s0 + h * 0.2, L + dx, s0 + h * 0.4).geometry.coordinates    // bottom arm
      ] } }]);
      assert.deepEqual(cached(z).map(d => d.id).sort(), [`${GERS}:0`, `${GERS}:1`], 'two parts');

      feed(TR, [ rect(L - dx, s0 + h * 0.2, L + w * 0.3, s0 + h * 0.8, props) ]);
      assert.deepEqual(cached(z).map(d => d.id), [GERS], 'one part, and the two old ones are gone');
    });


    it('doesn\'t merge features with different stable IDs, even with the same properties', () => {
      const { TL, TR, z } = getGrid();
      const L = TL.wgs84Extent.max[0];
      const w = TL.wgs84Extent.max[0] - TL.wgs84Extent.min[0];
      const h = TL.wgs84Extent.max[1] - TL.wgs84Extent.min[1];
      const s = TL.wgs84Extent.min[1] + h * 0.25;
      const n = TL.wgs84Extent.min[1] + h * 0.75;

      // Two buildings that share a wall on the tile edge
      feed(TL, [ rect(L - w * 0.2, s, L, n, { id: 'a', subtype: 'residential' }) ]);
      feed(TR, [ rect(L, s, L + w * 0.2, n, { id: 'b', subtype: 'residential' }) ]);

      assert.deepEqual(cached(z).map(d => d.id).sort(), ['a', 'b']);
    });


    it('keeps a point that two tiles hold once', () => {
      const { TL, TR, z } = getGrid();
      const onEdge = [TL.wgs84Extent.max[0], TL.wgs84Extent.center()[1]];
      const place = { id: GERS, basic_category: 'cafe' };

      feed(TL, [{ type: 'Feature', properties: place, geometry: { type: 'Point', coordinates: onEdge } }]);
      feed(TR, [{ type: 'Feature', properties: place, geometry: { type: 'Point', coordinates: onEdge } }]);

      assert.deepEqual(cached(z).map(d => d.id), [GERS]);
    });


    it('doesn\'t add a copy when a tile is loaded again', () => {
      const { TL, z } = getGrid();
      const piece = subRect(TL, 0.4, 0.4, 0.6, 0.6, { id: GERS, leisure: 'park' });

      feed(TL, [ piece ]);
      feed(TL, [ structuredClone(piece) ]);

      assert.deepEqual(cached(z).map(d => d.id), [GERS]);
    });


    describe('knowing when a feature is complete', () => {
      // A building that crosses from TL into TR, 5% of a tile past the edge (as far as a buffer reaches)
      function crossing() {
        const { TL, TR, BL, z } = getGrid();
        const L = TL.wgs84Extent.max[0];
        const w = TL.wgs84Extent.max[0] - TL.wgs84Extent.min[0];
        const h = TL.wgs84Extent.max[1] - TL.wgs84Extent.min[1];
        const s = TL.wgs84Extent.min[1] + h * 0.25;
        const n = TL.wgs84Extent.min[1] + h * 0.75;
        const box = [L - w * 0.3, s, L + w * 0.3, n];
        return { TL, TR, BL, z, box };
      }

      it('a feature inside its tile is complete', () => {
        const { TL, z } = getGrid();
        feed(TL, [ subRect(TL, 0.4, 0.4, 0.6, 0.6, { id: GERS }) ]);

        const [d] = cached(z);
        assert.isTrue(d.isComplete());
        assert.isUndefined(d.props.missingTileIDs);
      });

      it('isn\'t complete until every tile it goes on into is loaded', () => {
        const { TL, TR, z, box } = crossing();

        feed(TL, [ rectPiece(TL, box, 0.05, { id: GERS }) ]);
        let [d] = cached(z);
        assert.isFalse(d.isComplete());
        assert.deepEqual(d.props.missingTileIDs, [TR.id], 'only the tile across the edge it reaches');

        feed(TR, [ rectPiece(TR, box, 0.05, { id: GERS }) ]);
        [d] = cached(z);
        assert.isTrue(d.isComplete());
      });

      it('counts a piece that ends at a tile edge as reaching it (a source whose tiles have no buffer)', () => {
        const { TL, TR, z, box } = crossing();
        feed(TL, [ rectPiece(TL, box, 0, { id: GERS }) ]);
        assert.deepEqual(cached(z)[0].props.missingTileIDs, [TR.id]);
      });

      it('is complete when a tile it goes on into arrives with no piece of it, without assembling it again', async () => {
        const { TL, TR, BL, z, box } = crossing();
        const others = [
          ['with other features', tile => feed(tile, [ subRect(tile, 0.4, 0.4, 0.6, 0.6, { id: 'other' }) ])],
          ['empty (or with no data, from PMTiles)', tile => { _source.loaded.set(tile.id, tile); _service._processVTResults(_source, tile, []); }]
        ];

        const get = () => context.systems.spatial.getItem(`${_source.id}.z${z}`, GERS);
        for (const [label, arrive] of others) {
          await freshSource();
          feed(TL, [ rectPiece(TL, box, 0.05, { id: GERS }) ]);
          const before = get();
          assert.isFalse(before.isComplete());

          arrive(BL);   // a tile it doesn't go on into
          assert.strictEqual(get(), before, `unchanged (${label})`);

          arrive(TR);
          const after = get();
          assert.notStrictEqual(after, before, `a new datum (${label})`);
          assert.isTrue(after.isComplete(), `complete (${label})`);
          assert.strictEqual(after.geoms.parts[0].world.area, before.geoms.parts[0].world.area, `the same shape (${label})`);
        }
      });

      it('a line across three tiles is complete only once all three are loaded, in any order', async () => {
        const { A, B, C, z } = getRow();
        const w = A.wgs84Extent.max[0] - A.wgs84Extent.min[0];
        const west = A.wgs84Extent.min[0] + w * 0.3;
        const east = C.wgs84Extent.max[0] - w * 0.3;
        const lat = A.wgs84Extent.center()[1];

        for (const order of permutations([A, B, C])) {
          await freshSource();
          for (const [i, tile] of order.entries()) {
            feed(tile, [ linePiece(tile, west, east, lat, 0.05, { id: GERS }) ]);
            const data = cached(z);
            const isLast = i === order.length - 1;
            const loadedIDs = order.slice(0, i + 1).map(t => t.id).join(' ');
            assert.isTrue(data.every(d => d.isComplete() === isLast), `complete: ${isLast}, with ${loadedIDs} loaded`);
          }
        }
      });


      it('a source that cuts lines by stretch cuts a line once it\'s complete, in any order', async () => {
        const { A, B, C, z } = getRow();
        const w = A.wgs84Extent.max[0] - A.wgs84Extent.min[0];
        const west = A.wgs84Extent.min[0] + w * 0.3;
        const east = C.wgs84Extent.max[0] - w * 0.3;
        const lat = A.wgs84Extent.center()[1];
        const rules = JSON.stringify([{ value: 'sidewalk', between: [0, 0.25] }, { value: 'crosswalk', between: [0.25, 1] }]);

        for (const order of permutations([A, B, C])) {
          await _service.resetAsync();
          _source = await _service._getSourceAsync(TEMPLATE, undefined, { idField: 'id', cutByStretch: true });
          for (const [i, tile] of order.entries()) {
            feed(tile, [ linePiece(tile, west, east, lat, 0.05, { id: GERS, subclass_rules: rules }) ]);
            const data = cached(z);
            if (i < order.length - 1) {
              assert.isTrue(data.every(d => !d.id.includes('@')), 'not cut while it isn\'t complete');
            } else {
              assert.deepEqual(data.map(d => d.id).sort(), [`${GERS}@0-0.25`, `${GERS}@0.25-1`], `cut, loaded ${order.map(t => t.id).join(' ')}`);
              const rulesOf = id => JSON.parse(data.find(d => d.id === id).props.geojson.properties.subclass_rules);
              assert.deepEqual(rulesOf(`${GERS}@0-0.25`), [{ value: 'sidewalk' }]);
              const lons = data.find(d => d.id === `${GERS}@0-0.25`).geoms.parts[0].orig.coords.map(c => c[0]);
              assert.closeTo(Math.max(...lons) - Math.min(...lons), (east - west) * 0.25, (east - west) * 0.001);
            }
          }
        }
      });

      it('cuts a line that a tile with no piece of it makes complete', async () => {
        const { A, B, z } = getRow();
        const w = A.wgs84Extent.max[0] - A.wgs84Extent.min[0];
        const west = A.wgs84Extent.min[0] + w * 0.3;
        const east = A.wgs84Extent.max[0];   // (it ends at the edge, so it may go on into B)
        const lat = A.wgs84Extent.center()[1];
        const rules = JSON.stringify([{ value: 'a', between: [0, 0.5] }, { value: 'b', between: [0.5, 1] }]);

        await _service.resetAsync();
        _source = await _service._getSourceAsync(TEMPLATE, undefined, { idField: 'id', cutByStretch: true });
        feed(A, [ linePiece(A, west, east, lat, 0, { id: GERS, subclass_rules: rules }) ]);
        assert.deepEqual(cached(z).map(d => d.id), [GERS]);

        _source.loaded.set(B.id, B);
        _service._processVTResults(_source, B, []);
        assert.deepEqual(cached(z).map(d => d.id).sort(), [`${GERS}@0-0.5`, `${GERS}@0.5-1`]);
      });
    });


    describe('loading the tiles a feature is missing', () => {
      // Instead of fetching: each requested tile is recorded, and settles when the test says so,
      // loaded with `pieces(tile)`, or failed.
      let requested;
      function stubLoading(pieces) {
        requested = [];
        _service._loadTileAsync = (source, tile) => {
          if (source.loaded.has(tile.id)) return undefined;
          let settle;
          const promise = new Promise(resolve => { settle = resolve; });
          requested.push({
            tileID: tile.id,
            load: () => { feed(tile, pieces?.(tile) ?? []); settle(); return promise; },
            fail: () => { settle(); return promise; }
          });
          return promise;
        };
      }

      // A feature that says it's missing some tiles, held by `heldIDs`
      function wants(tileIDs, heldIDs = ['x']) {
        return new Rapid.GeoJSONData(context, {
          id: GERS, spatialID: _source.id, missingTileIDs: tileIDs, tileIDs: heldIDs,
          geojson: { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [0, 0] } }
        });
      }

      // Tiles in a row east of a tile, the nearest first
      function eastOf(tile, count) {
        const [x, y, z] = tile.xyz;
        return Array.from({ length: count }, (_, i) => `${x + 3 + i},${y},${z}`);
      }

      it('loads them, and the feature is complete once they arrive', async () => {
        const { TL, TR, z } = getGrid();
        const L = TL.wgs84Extent.max[0];
        const w = TL.wgs84Extent.max[0] - TL.wgs84Extent.min[0];
        const h = TL.wgs84Extent.max[1] - TL.wgs84Extent.min[1];
        const box = [L - w * 0.3, TL.wgs84Extent.min[1] + h * 0.25, L + w * 0.3, TL.wgs84Extent.min[1] + h * 0.75];
        stubLoading(tile => [ rectPiece(tile, box, 0.05, { id: GERS }) ]);

        feed(TL, [ rectPiece(TL, box, 0.05, { id: GERS }) ]);
        const partial = cached(z)[0];
        _service.loadMissingTiles(partial);
        assert.deepEqual(requested.map(r => r.tileID), [TR.id]);

        await requested[0].load();
        const [whole] = cached(z);
        assert.isTrue(whole.isComplete());
        assert.isAbove(whole.geoms.parts[0].world.area, partial.geoms.parts[0].world.area);
        assert.strictEqual(_source.wanted.size, 0);
      });

      it('loads a few at a time, nearest the view first', async () => {
        const { TL } = getGrid();
        stubLoading();
        const tileIDs = eastOf(TL, 6);
        _service.loadMissingTiles(wants([...tileIDs].reverse()));
        assert.deepEqual(requested.map(r => r.tileID), tileIDs.slice(0, 4));

        await requested[0].load();
        assert.deepEqual(requested.map(r => r.tileID), tileIDs.slice(0, 5), 'the next one, when one is done');
      });

      // Says that one of the view's tiles is loading (or not, with `null`)
      function viewTileLoading(tile) {
        context.systems.network.hasMatching = tile ? (predicate => predicate(`vt-${_source.id}-${tile.id}`)) : (() => false);
      }

      it('waits for the view\'s own tiles', () => {
        const { TL } = getGrid();
        stubLoading();
        viewTileLoading(TL);
        try {
          _service.loadMissingTiles(wants(eastOf(TL, 1)));
          assert.lengthOf(requested, 0);
          assert.strictEqual(_source.wanted.size, 1, 'on the list');

          viewTileLoading(null);
          _service._loadWanted(_source);
          assert.lengthOf(requested, 1);
        } finally {
          delete context.systems.network.hasMatching;
        }
      });

      it('tries a tile that failed again a while later', async () => {
        const { TL } = getGrid();
        stubLoading();
        const [tileID] = eastOf(TL, 1);
        _service.loadMissingTiles(wants([tileID]));
        await requested[0].fail();

        const wanted = _source.wanted.get(tileID);
        assert.strictEqual(wanted.failures, 1);
        assert.isAbove(wanted.retryAt, Date.now());
        assert.lengthOf(requested, 1, 'not right away');

        wanted.retryAt = 0;
        _service._loadWanted(_source);
        assert.lengthOf(requested, 2);
      });

      it('drops a tile that nothing has asked for in a while', async () => {
        const { TL } = getGrid();
        stubLoading();
        const [first, second] = eastOf(TL, 2);
        viewTileLoading(TL);   // (so neither is requested yet)
        try {
          _service.loadMissingTiles(wants([first, second]));
          _source.wanted.get(second).askedAt = Date.now() - 31 * 1000;

          viewTileLoading(null);
          _service._loadWanted(_source);
          assert.deepEqual(requested.map(r => r.tileID), [first]);
          assert.isFalse(_source.wanted.has(second));
        } finally {
          delete context.systems.network.hasMatching;
        }
      });

      it('asks for none for a feature that would need too many tiles', () => {
        const { TL } = getGrid();
        stubLoading();
        const held = Array.from({ length: 10 }, (_, i) => `${i},0,14`);
        _service.loadMissingTiles(wants(eastOf(TL, 3), held));
        assert.lengthOf(requested, 0);
        assert.strictEqual(_source.wanted.size, 0);
      });
    });  });


  // ---------------------------------------------------------------------------
  // getData
  // ---------------------------------------------------------------------------
  describe('getData', () => {
    it('returns an empty array for an unknown template', () => {
      assert.lengthOf(_service.getData('https://unknown.example.com/{z}/{x}/{y}'), 0);
    });

    it('returns cached data visible in the current map view', () => {
      const tiles = _source.tiler.getTiles(context.viewport).tiles;
      const c = context.viewport.visibleWorldExtent().center();
      const tile = tiles.find(t => {
        const b = t.worldExtent.bbox();
        return c[0] >= b.minX && c[0] <= b.maxX && c[1] >= b.minY && c[1] <= b.maxY;
      }) ?? tiles[0];

      feed(tile, [ subRect(tile, 0.4, 0.4, 0.6, 0.6, { leisure: 'park' }) ]);

      const data = _service.getData(TEMPLATE);
      assert.lengthOf(data, 1);
      assert.instanceOf(data[0], Rapid.GeoJSONData);
    });
  });

  describe('registerDataset', () => {
    const URL = 'https://example.com/addresses.pmtiles';

    it('loads and reads a registered dataset by its datasetID', () => {
      const ds = new Rapid.RapidDataset(context, { id: 'my-addresses', serviceID: 'vectortile', sourceUrl: URL, clean: { leaveOut: ['source.x == "1"'] } });
      _service.registerDataset(ds);

      const calls = [];
      _service._getSourceAsync = (...args) => {
        calls.push(args);
        return new Promise(() => {});
      };
      _service.loadTiles('my-addresses');
      assert.deepEqual(calls, [[URL, 'my-addresses', { idField: undefined, keyPoints: true, leaveOut: ['source.x == "1"'], cutByStretch: false }]]);
      assert.deepEqual(_service.getData('my-addresses'), [], 'nothing loaded yet');
    });

    it('uses the dataset\'s ID field, if it has one', () => {
      _service.registerDataset(new Rapid.RapidDataset(context, { id: 'my-trees', serviceID: 'vectortile', sourceUrl: URL, idField: 'tree_id' }));
      const calls = [];
      _service._getSourceAsync = (...args) => {
        calls.push(args[2]);
        return new Promise(() => {});
      };
      _service.loadTiles('my-trees');
      assert.strictEqual(calls[0].idField, 'tree_id');
      assert.isFalse(calls[0].keyPoints);
    });

    it('leaves another service\'s dataset alone', () => {
      _service.registerDataset(new Rapid.RapidDataset(context, { id: 'overture-places', serviceID: 'overture', sourceUrl: URL }));
      assert.strictEqual(_service._datasets.size, 0);
    });

    it('removeDataset forgets the dataset and its data, and nobody else\'s', async () => {
      const spatial = context.systems.spatial;
      _source = await _service._getSourceAsync(TEMPLATE.replace('example', 'other'), 'my-dataset');
      const tile = getGrid().TL;
      feed(tile, [ subRect(tile, 0.4, 0.4, 0.6, 0.6, { a: '1' }) ]);
      const otherID = [..._service._sources.values()][0].id;
      spatial.addData(otherID, [new Rapid.GeoJSONData(context, { id: 'x', spatialID: otherID, geojson: subRect(tile, 0.4, 0.4, 0.6, 0.6) })]);
      assert.lengthOf(cached(tile.xyz[2]), 1);

      _service.registerDataset(new Rapid.RapidDataset(context, { id: 'my-dataset', serviceID: 'vectortile', sourceUrl: URL }));
      _service.removeDataset('nope');
      assert.strictEqual(_service._sources.size, 2);
      _service.removeDataset('my-dataset');
      assert.hasAllKeys(_service._sources, [TEMPLATE]);
      assert.isUndefined(_service.getLoads('my-dataset'));
      assert.isEmpty(cached(tile.xyz[2]));
      assert.lengthOf(spatial.getAllItems(otherID), 1);
    });

    it('loads nothing for a dataset without a sourceUrl', () => {
      _service.registerDataset(new Rapid.RapidDataset(context, { id: 'no-url', serviceID: 'vectortile' }));
      _service._getSourceAsync = () => assert.fail('it has nothing to load');
      _service.loadTiles('no-url');
      assert.deepEqual(_service.getData('no-url'), []);
    });
  });


  describe('one cache for a source with stable IDs and a top zoom', () => {
    const GERS = '08b2a100d2c8dfff0200c5a9a3ad0e4f';

    it('keeps the data in one cache named by the source, loading only the top zoom', async () => {
      const { TL, TR, z } = getGrid();
      await _service.resetAsync();
      _source = await _service._getSourceAsync(TEMPLATE, 'my-dataset', { idField: 'id', topZoom: z });
      assert.deepEqual(_source.tiler.zoomRange(), [z, z], 'tiles of the top zoom only');

      const L = TL.wgs84Extent.max[0];
      const w = TL.wgs84Extent.max[0] - TL.wgs84Extent.min[0];
      const h = TL.wgs84Extent.max[1] - TL.wgs84Extent.min[1];
      const s = TL.wgs84Extent.min[1] + h * 0.25;
      const n = TL.wgs84Extent.min[1] + h * 0.75;
      feed(TL, [ rect(TL.wgs84Extent.min[0] + w * 0.1, s, L + w * 0.05, n, { id: GERS, building: 'yes' }) ]);
      feed(TR, [ rect(L - w * 0.05, s, TR.wgs84Extent.max[0] - w * 0.1, n, { id: GERS, building: 'yes' }) ]);

      const spatial = context.systems.spatial;
      const items = spatial.getAllItems('my-dataset');
      assert.lengthOf(items, 1, 'one building, in the cache named by the source');
      assert.strictEqual(items[0].dataID, `my-dataset:${GERS}`);
      assert.strictEqual(spatial.getData(`my-dataset:${GERS}`), items[0], 'found by its data ID, with no resolver');
      assert.lengthOf(spatial.getAllItems(`my-dataset.z${z}`), 0, 'no cache for the zoom');
      assert.isTrue(_service.holdsData(TEMPLATE, 'my-dataset'));
      assert.deepEqual(_service.getData(TEMPLATE).map(d => d.id), [GERS]);
    });

    it('gives points without an ID one made from their contents, the same on every load', async () => {
      const { TL, z } = getGrid();
      const w = TL.wgs84Extent.min[0];
      const n = TL.wgs84Extent.max[1];
      const size = TL.wgs84Extent.max[0] - w;
      const at = (x, props) => ({ type: 'Feature', properties: props, geometry: { type: 'Point', coordinates: [w + size * x, n - size * 0.3] } });
      const address = { 'addr:housenumber': '12', 'addr:street': 'Main Street' };
      const points = [at(0.2, address), at(0.4, address), at(0.4, { ...address, 'addr:unit': 'B' })];

      const load = async features => {
        await _service.resetAsync();
        _source = await _service._getSourceAsync(TEMPLATE, 'my-addresses', { keyPoints: true, topZoom: z });
        const results = features.map(feature => ({ layerID: 'addresses', feature: structuredClone(feature) }));
        _service._processVTResults(_source, TL, prepareVTFeatures(results, TL.xyz, { keyPoints: true }));
        return context.systems.spatial.getAllItems('my-addresses').map(d => d.dataID).sort();
      };

      const first = await load(points);
      assert.lengthOf(new Set(first), 3, 'one for each: the place and the tags both count');
      assert.isTrue(first.every(dataID => !dataID.includes('geojson-')));
      assert.deepEqual(await load([...points].reverse()), first, 'the same IDs, in any order');
    });

    it('gives lines without an ID none, even if points are given one', () => {
      const { TL } = getGrid();
      const [w, s] = TL.wgs84Extent.min;
      const prepared = prepareVTFeatures([{ layerID: 'roads', feature: line([[w, s], TL.wgs84Extent.center()], { highway: 'path' }) }], TL.xyz, { keyPoints: true });
      assert.lengthOf(prepared, 1);
      assert.isUndefined(prepared[0].stableID);
    });

    it('keeps a cache for each zoom when the top zoom isn\'t known', async () => {
      const { TL, z } = getGrid();
      await _service.resetAsync();
      _source = await _service._getSourceAsync(TEMPLATE, 'my-dataset', { idField: 'id' });
      feed(TL, [ subRect(TL, 0.4, 0.4, 0.6, 0.6, { id: GERS, building: 'yes' }) ]);

      const spatial = context.systems.spatial;
      assert.lengthOf(spatial.getAllItems(`my-dataset.z${z}`), 1, 'in the cache for its zoom');
      assert.strictEqual(spatial.getData(`my-dataset:${GERS}`)?.id, GERS, 'found through the resolver');
    });

    it('keeps a cache for each zoom without stable IDs, but asks for no tiles past the top zoom', async () => {
      await _service.resetAsync();
      _source = await _service._getSourceAsync(TEMPLATE, 'my-dataset', { topZoom: 14 });
      assert.deepEqual(_source.tiler.zoomRange(), [0, 14]);
      assert.isFalse(_service._hasOneCache(_source));
    });
  });


  describe('finding data by data ID', () => {
    it('finds data in the source\'s zoom caches, by the source\'s spatial ID', () => {
      const { TL } = getGrid();
      feed(TL, [ subRect(TL, 0.4, 0.4, 0.6, 0.6, { leisure: 'park' }) ]);

      const d = _service.getData(TEMPLATE)[0] ?? cached(TL.xyz[2])[0];
      assert.exists(d);
      assert.strictEqual(d.dataID, `${_source.id}:${d.id}`);
      assert.strictEqual(context.systems.spatial.getData(d.dataID), d);
    });

    it('stops finding the data after a reset', async () => {
      const { TL } = getGrid();
      feed(TL, [ subRect(TL, 0.4, 0.4, 0.6, 0.6, { leisure: 'park' }) ]);
      const d = cached(TL.xyz[2])[0];

      await _service.resetAsync();
      assert.isUndefined(context.systems.spatial.getData(d.dataID));
    });
  });

});
