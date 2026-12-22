import { afterAll, beforeAll, beforeEach, describe, it, mock } from 'bun:test';
import { assert } from 'chai';
import fetchMock from 'fetch-mock';
import * as Rapid from '../../../modules/headless.js';
import * as sample from './EsriService.sample.js';


describe('EsriService', () => {
  // Setup context..
  const context = new Rapid.MockContext();
  context.systems = {
    gfx:     new Rapid.MockGfxSystem(context),
    network: new Rapid.NetworkSystem(context),
    spatial: new Rapid.SpatialSystem(context)
  };

  // Spy on redraws..
  const gfx = context.systems.gfx;
  const spyRedraw = mock();
  gfx.immediateRedraw = spyRedraw;
  gfx.deferredRedraw = spyRedraw;

  // Setup fetchMock..
  beforeAll(() => {
    fetchMock
      .mockGlobal()
      .sticky(/search\?.*&start=1$/, sample.datasetsPage1)
      .sticky(/search\?.*&start=101$/, sample.datasetsPage2);
  });

  afterAll(() => {
    fetchMock.hardReset({ includeSticky: true });
    spyRedraw.mockReset();
  });

  beforeEach(() => {
    fetchMock.removeRoutes().clearHistory();
    spyRedraw.mockClear();
  });


  // Test construction and startup of the service..
  describe('lifecycle', () => {
    describe('constructor', () => {
      it('constructs an EsriService from a context', () => {
        const esri = new Rapid.EsriService(context);
        assert.instanceOf(esri, Rapid.EsriService);
        assert.strictEqual(esri.id, 'esri');
        assert.strictEqual(esri.context, context);
        assert.instanceOf(esri.requiredDependencies, Set);
        assert.instanceOf(esri.optionalDependencies, Set);
        assert.isTrue(esri.autoStart);

        const datasets = esri._datasets;
        assert.instanceOf(datasets, Map);
        assert.isEmpty(datasets);
      });
    });

    describe('initAsync', () => {
      it('returns a promise to init', () => {
        const esri = new Rapid.EsriService(context);
        const prom = esri.initAsync();
        assert.instanceOf(prom, Promise);
        return prom
          .then(() => {
            const datasets = esri._datasets;
            assert.instanceOf(datasets, Map);
            assert.lengthOf(datasets, 198);    // expect 198 datasets loaded in 2 pages
            const calls = fetchMock.callHistory.calls();
            assert.lengthOf(calls, 2);
          });
      });

      it('rejects if a dependency is missing', () => {
        const esri = new Rapid.EsriService(context);
        esri.requiredDependencies.add('missing');
        const prom = esri.initAsync();
        assert.instanceOf(prom, Promise);
        return prom
          .then(() => assert.fail('Promise was fulfilled but should have been rejected'))
          .catch(err => assert.match(err, /cannot init/i));
      });
    });

    describe('startAsync', () => {
      it('returns a promise to start', () => {
        const esri = new Rapid.EsriService(context);
        const prom = esri.initAsync().then(() => esri.startAsync());
        assert.instanceOf(prom, Promise);
        return prom
          .then(() => assert.isTrue(esri.started));
      });
    });

    describe('resetAsync', () => {
      it('returns a promise to reset', () => {
        const esri = new Rapid.EsriService(context);
        const prom = esri.resetAsync();
        assert.instanceOf(prom, Promise);
        return prom
          .then(() => assert.isTrue(true));
      });
    });
  });


  // Test an already-constructed instance of the service..
  describe('methods', () => {
    let _esri;

    beforeAll(() => {
      _esri = new Rapid.EsriService(context);
      return _esri.initAsync().then(() => _esri.startAsync());
    });

    beforeEach(() => {
      return _esri.resetAsync();
    });

    describe('getAvailableDatasets', () => {
      it('returns datasets provided by this service', () => {
        const results = _esri.getAvailableDatasets();
        assert.isArray(results);
        assert.lengthOf(results, 198);    // expect 198 datasets loaded in 2 pages

        const ds0 = results[0];
        assert.instanceOf(ds0, Rapid.RapidDataset);
        assert.strictEqual(ds0.id, '660457fac76344b195c555e0dff386ff');
        assert.strictEqual(ds0.label, 'Africa Buildings');
      });

      it('gives each dataset the match rules for what it has, with matching off', () => {
        const datasets = _esri.getAvailableDatasets();
        const kinds = { buildings: 'buildings', addresses: 'addresses', footways: 'footways', roads: 'roads', trees: 'things' };
        for (const [category, id] of Object.entries(kinds)) {
          const ds = datasets.find(ds => ds.categories.has(category));
          assert.isFalse(ds.conflated, category);
          assert.deepEqual(ds.conflation.rules, Rapid.matchRulesFor(id), category);
        }
        const survey = datasets.find(ds => ds.label === 'NOAA NGS OPUS Survey Points');
        assert.deepEqual(survey.conflation.rules, []);
      });
    });

    describe('getDataUsed', () => {
      it('rewrites the data used string for the Google Buildings datasets', () => {
        const result = _esri.getDataUsed('Google Buildings for Argentina');
        assert.strictEqual(result, 'Google Open Buildings');
      });
      it('doesn\'t rewrite the data used string other datasets', () => {
        const result = _esri.getDataUsed('United States Addresses');
        assert.strictEqual(result, 'United States Addresses');
      });
    });

    describe('loaded data', () => {
      const datasetID = '660457fac76344b195c555e0dff386ff';

      // A layer the way `_loadDatasetLayersAsync` sets it up.
      function layer(id) {
        return { id: id, objectIdField: 'OBJECTID', fields: [], _cache: { seenIDs: new Set(), nextPage: new Map() } };
      }

      function building(objectID, x) {
        const ring = [[x, 0], [x + 0.0001, 0], [x + 0.0001, 0.0001], [x, 0.0001], [x, 0]];
        return { type: 'Feature', properties: { OBJECTID: objectID }, geometry: { type: 'Polygon', coordinates: [ring] } };
      }

      it('keeps features as GeoJSON, with data IDs from the layer and object ID', () => {
        const ds = _esri._datasets.get(datasetID);
        _esri._gotTile(ds, layer(0), { type: 'FeatureCollection', features: [building(7, 0), building(7, 0)] });
        _esri._gotTile(ds, layer(2), { type: 'FeatureCollection', features: [building(7, 1)] });

        const spatial = context.systems.spatial;
        const a = spatial.getData(`${datasetID}:0-7`);
        const b = spatial.getData(`${datasetID}:2-7`);
        assert.instanceOf(a, Rapid.GeoJSONData);
        assert.instanceOf(b, Rapid.GeoJSONData);
        assert.strictEqual(a.props.datasetID, datasetID);
        assert.strictEqual(a.properties.source, 'esri/Google_Africa_Buildings');
        assert.lengthOf(spatial.getAllItems(datasetID), 2);   // the repeated feature is skipped
      });

      it('resetAsync clears the data', () => {
        const ds = _esri._datasets.get(datasetID);
        _esri._gotTile(ds, layer(0), { type: 'FeatureCollection', features: [building(7, 0)] });
        return _esri.resetAsync()
          .then(() => assert.isUndefined(context.systems.spatial.getData(`${datasetID}:0-7`)));
      });
    });

  });

});

