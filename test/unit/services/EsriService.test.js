import { afterAll, afterEach, beforeAll, beforeEach, describe, it, mock, setSystemTime, spyOn } from 'bun:test';
import { assert } from 'chai';
import fetchMock from 'fetch-mock';
import * as Rapid from '../../../modules/headless.js';
import * as sample from './EsriService.sample.js';


describe('EsriService', () => {
  // Setup context..
  const context = new Rapid.MockContext();
  context.systems = {
    formulas: new Rapid.FormulaSystem(context),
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

      it('names a feature by its own id if the server sends the object ID field in lowercase', () => {
        const ds = _esri._datasets.get(datasetID);
        const feature = { ...building(7, 0), id: 7, properties: { objectid: 7 } };
        _esri._gotTile(ds, layer(0), { type: 'FeatureCollection', features: [feature, feature] });

        const ids = context.systems.spatial.getAllItems(datasetID).map(d => d.dataID);
        assert.deepEqual(ids, [`${datasetID}:0-7`]);
      });

      it('resetAsync clears the data', () => {
        const ds = _esri._datasets.get(datasetID);
        _esri._gotTile(ds, layer(0), { type: 'FeatureCollection', features: [building(7, 0)] });
        return _esri.resetAsync()
          .then(() => assert.isUndefined(context.systems.spatial.getData(`${datasetID}:0-7`)));
      });

      it('removeDataset clears the data of one of the group\'s, and keeps it in the list', () => {
        const ds = _esri._datasets.get(datasetID);
        const spatial = context.systems.spatial;
        _esri._gotTile(ds, layer(0), { type: 'FeatureCollection', features: [building(7, 0)] });
        assert.isNotEmpty(spatial.getAllItems(ds.spatialID));
        _esri.removeDataset(datasetID);
        assert.isEmpty(spatial.getAllItems(ds.spatialID));
        assert.strictEqual(_esri._datasets.get(datasetID), ds);
      });

      it('splits a feature with several parts, and numbers them', () => {
        const ds = _esri._datasets.get(datasetID);
        const lines = [[[0, 0], [0, 1]], [[1, 0], [1, 1]]];
        const multi = { type: 'Feature', properties: { OBJECTID: 7 }, geometry: { type: 'MultiLineString', coordinates: lines } };
        const single = { type: 'Feature', properties: { OBJECTID: 8 }, geometry: { type: 'MultiLineString', coordinates: [lines[0]] } };
        _esri._gotTile(ds, layer(0), { type: 'FeatureCollection', features: [multi, single] });

        const ids = context.systems.spatial.getAllItems(datasetID).map(d => d.dataID).sort();
        assert.deepEqual(ids, [`${datasetID}:0-7:0`, `${datasetID}:0-7:1`, `${datasetID}:0-8`]);
      });
    });


    // A server of the user's own choosing, like the Census Bureau's TIGERweb
    describe('custom servers', () => {
      const url = 'https://example.com/arcgis/rest/services/Census/My_Roads/MapServer';

      function serverLayer(id, props = {}) {
        return {
          id: id,
          name: `Roads ${id}`,
          geometryType: 'esriGeometryPolyline',
          capabilities: 'Map,Query,Data',
          supportedQueryFormats: 'JSON, geoJSON, PBF',
          maxRecordCount: 1000,
          minScale: 0,
          maxScale: 0,
          extent: { xmin: -10018754.17, ymin: 0, xmax: 0, ymax: 5621521.49, spatialReference: { wkid: 102100, latestWkid: 3857 } },
          fields: [{ name: 'OBJECTID', type: 'esriFieldTypeOID' }, { name: 'OID', type: 'esriFieldTypeString' }, { name: 'NAME', type: 'esriFieldTypeString' }],
          ...props
        };
      }

      function mockLayers(layers) {
        fetchMock.route(`${url}/layers?f=json`, { layers: layers }, 'layers');
      }

      function mockSample(id, rows) {
        fetchMock.route(new RegExp(`/${id}/query\\?.*outFields`), { features: rows.map(attributes => ({ attributes })) });
      }

      function mockExtent(response) {
        fetchMock.route(/returnExtentOnly/, response);
      }

      function road(props) {
        return { type: 'Feature', properties: props, geometry: { type: 'LineString', coordinates: [[0, 0], [0, 1]] } };
      }

      function dataset(props = {}) {
        return new Rapid.RapidDataset(context, {
          id: 'user-roads', custom: true, serviceID: 'esri', sourceUrl: url, sourceLayers: [{ id: 2 }, { id: 8 }], idField: 'OID', ...props
        });
      }

      // Rejects with the error's code, so a test can compare it
      function codeOf(promise) {
        return promise.then(() => assert.fail('Promise was fulfilled but should have been rejected'), err => err.code);
      }

      afterEach(() => _esri.removeDataset('user-roads'));


      it('reads the url of a server, and the number of a layer', () => {
        assert.deepEqual(_esri.parseServerUrl(url), { url: url, layerID: null });
        assert.deepEqual(_esri.parseServerUrl(` ${url}/ `), { url: url, layerID: null });
        assert.deepEqual(_esri.parseServerUrl(`${url}/8`), { url: url, layerID: 8 });
        assert.deepEqual(_esri.parseServerUrl(`${url}/0/query?where=1%3D1&f=geojson`), { url: url, layerID: 0 });
        assert.deepEqual(_esri.parseServerUrl(`${url}?token=secret`), { url: url, layerID: null });   // (a token isn't kept)
        assert.deepEqual(_esri.parseServerUrl('http://example.com/a/FeatureServer/3'), { url: 'http://example.com/a/FeatureServer', layerID: 3 });
      });

      it('doesn\'t take other urls for a server', () => {
        assert.isNull(_esri.parseServerUrl(''));
        assert.isNull(_esri.parseServerUrl('https://example.com/roads.geojson'));
        assert.isNull(_esri.parseServerUrl('https://example.com/FeatureServers.geojson'));
        assert.isNull(_esri.parseServerUrl('https://example.com/roads.geojson?from=/FeatureServer'));
      });

      it('lists the layers that Rapid can load', async () => {
        mockLayers([
          serverLayer(0, { name: 'All roads', type: 'Group Layer', geometryType: undefined }),
          serverLayer(1, { maxScale: 650001 }),
          serverLayer(2, { maxScale: 1001 }),
          serverLayer(3, { geometryType: 'esriGeometryPolygon' }),
          serverLayer(4, { geometryType: 'esriGeometryPoint' }),
          serverLayer(5, { capabilities: 'Map' })
        ]);
        const info = await _esri.getServerInfoAsync(url);
        assert.deepEqual(info, {
          name: 'My_Roads',
          layers: [
            { id: 1, name: 'Roads 1', geometry: 'line', isZoomedOut: true },
            { id: 2, name: 'Roads 2', geometry: 'line', isZoomedOut: false },
            { id: 3, name: 'Roads 3', geometry: 'area', isZoomedOut: false },
            { id: 4, name: 'Roads 4', geometry: 'point', isZoomedOut: false }
          ]
        });
      });

      it('says why a server can\'t be used', async () => {
        const responses = {
          login: { error: { code: 499, message: 'Token Required' } },   // (with a status of 200)
          server: { error: { code: 400, message: 'Invalid URL' } },
          no_layers: { layers: [serverLayer(0, { geometryType: undefined })] },
          no_geojson: { layers: [serverLayer(0, { supportedQueryFormats: 'JSON, AMF' })] },
          unreachable: { throws: new TypeError('Failed to fetch') }
        };
        for (const [code, response] of Object.entries(responses)) {
          fetchMock.removeRoutes().route(`${url}/layers?f=json`, response);
          assert.strictEqual(await codeOf(_esri.getServerInfoAsync(url)), code);
        }
        fetchMock.removeRoutes().route(`${url}/layers?f=json`, 403);
        assert.strictEqual(await codeOf(_esri.getServerInfoAsync(url)), 'login');
      });

      it('picks an ID field that isn\'t the row number, if its values are all different', async () => {
        mockLayers([serverLayer(2), serverLayer(8)]);
        mockSample(2, [{ OID: 'a' }, { OID: 'b' }]);
        mockSample(8, [{ OID: 'c' }]);
        mockExtent({ extent: { xmin: 1, ymin: 2, xmax: 3, ymax: 4, spatialReference: { wkid: 4326 } } });

        const details = await _esri.getDatasetDetailsAsync(url, [2, 8]);
        assert.strictEqual(details.idField, 'OID');
        assert.deepEqual([details.extent.min, details.extent.max], [[1, 2], [3, 4]]);
      });

      it('falls back to the row number for the ID, and to the extent that the layer says', async () => {
        mockLayers([serverLayer(2), serverLayer(8)]);
        mockSample(2, [{ OID: 'a' }, { OID: 'a' }]);
        mockSample(8, [{ OID: 'c' }]);
        mockExtent({ error: { code: 500, message: 'Timed out' } });

        const details = await _esri.getDatasetDetailsAsync(url, [2, 8]);
        assert.strictEqual(details.idField, 'OBJECTID');
        assert.closeTo(details.extent.min[0], -90, 0.001);
        assert.closeTo(details.extent.max[1], 45, 0.001);
      });

      it('says what the features are, and describes them in plain text', async () => {
        const detailsOf = async (layerIDs, about, layers) => {
          fetchMock.removeRoutes();
          mockLayers(layers ?? [serverLayer(2, { description: '<b>Main</b> roads' }), serverLayer(8), serverLayer(9, { geometryType: 'esriGeometryPoint' })]);
          fetchMock.route(`${url}?f=json`, about);
          mockExtent({ error: { code: 500, message: 'Timed out' } });
          fetchMock.route(/outFields/, { features: [] });
          const { geometry, description } = await _esri.getDatasetDetailsAsync(url, layerIDs);
          return { geometry, description };
        };

        const about = { serviceDescription: '', description: '<p>Roads &amp; signs</p><p>of the county</p>' };
        assert.deepEqual(await detailsOf([2, 8], about), { geometry: 'line', description: 'Roads & signs of the county' });
        assert.deepEqual(await detailsOf([2], about), { geometry: 'line', description: 'Main roads' });   // (the layer's own)
        assert.deepEqual(await detailsOf([8], about), { geometry: 'line', description: 'Roads & signs of the county' });
        assert.deepEqual(await detailsOf([2, 9], { serviceDescription: 'Roads' }), { geometry: undefined, description: 'Roads' });
        assert.deepEqual(await detailsOf([2, 8], 500), { geometry: 'line', description: '' });   // (it can do without)

        const { description } = await detailsOf([2, 8], { serviceDescription: 'road '.repeat(1000) });
        assert.isAtMost(description.length, 500);
        assert.match(description, /road…$/);
      });

      it('loads a sample of each layer, wherever the map is, and doesn\'t load those features again', async () => {
        mockLayers([serverLayer(2), serverLayer(8)]);
        fetchMock.route(/\/2\/query\?.*f=geojson.*where=OBJECTID%3C%3D250/, { features: [road({ OBJECTID: 1, OID: 'a' }), road({ OBJECTID: 2, OID: 'b' })] });
        fetchMock.route(/\/8\/query\?.*where=OBJECTID/, { features: [] });   // (its rows have higher numbers)
        fetchMock.route(/\/8\/query\?.*where=1%3D1/, { features: [road({ OBJECTID: 900, OID: 'c' })] });
        _esri.registerDataset(dataset());

        assert.strictEqual(await _esri.loadSampleAsync('user-roads'), 3);
        const loaded = () => _esri.context.systems.spatial.getAllItems('user-roads').map(d => d.dataID).sort();
        assert.deepEqual(loaded(), ['user-roads:2-a', 'user-roads:2-b', 'user-roads:8-c']);

        const ds = _esri._datasets.get('user-roads');
        _esri._gotTile(ds, ds.layers[0], { type: 'FeatureCollection', features: [road({ OBJECTID: 1, OID: 'a' })] });
        assert.lengthOf(loaded(), 3);
      });

      it('leaves a sample out if the dataset is removed while it loads, and fails if the server does', async () => {
        mockLayers([serverLayer(2), serverLayer(8)]);
        fetchMock.route(/outFields/, { features: [road({ OBJECTID: 1, OID: 'a' })] });
        _esri.registerDataset(dataset());
        const sample = _esri.loadSampleAsync('user-roads');
        _esri.removeDataset('user-roads');
        assert.strictEqual(await sample, 0);
        assert.isEmpty(_esri.context.systems.spatial.getAllItems('user-roads'));

        fetchMock.removeRoutes();
        mockLayers([serverLayer(2)]);
        fetchMock.route(/outFields/, { error: { code: 500, message: 'Timed out' } });
        _esri.registerDataset(dataset());
        assert.strictEqual(await codeOf(_esri.loadSampleAsync('user-roads')), 'server');
      });

      it('looks for the first features of them all if no rows have low numbers', async () => {
        mockLayers([serverLayer(8)]);
        mockExtent({ error: { code: 500, message: 'Timed out' } });
        fetchMock.route(/where=OBJECTID/, { features: [] });
        fetchMock.route(/outFields.*where=1%3D1/, { features: [{ attributes: { OID: 'a' } }] });

        const details = await _esri.getDatasetDetailsAsync(url, [8]);
        assert.strictEqual(details.idField, 'OID');
      });

      it('loads only the chosen layers, and names the features by the ID field', async () => {
        mockLayers([serverLayer(1), serverLayer(2), serverLayer(8)]);
        _esri.registerDataset(dataset());
        const ds = _esri._datasets.get('user-roads');
        await _esri._loadDatasetLayersAsync(ds);
        assert.deepEqual(ds.layers.map(layer => layer.id), [2, 8]);
        assert.strictEqual(ds.layers[0].objectIdField, 'OBJECTID');   // (the server didn't name it)

        const features = [
          road({ OBJECTID: 1, OID: 'a', source: 'survey' }),
          road({ OBJECTID: 1, OID: 'a', source: 'survey' }),   // the same feature, on another tile
          road({ OBJECTID: 2, OID: 'a' }),                     // another feature whose ID repeats
          road({ OBJECTID: 3, OID: null })
        ];
        _esri._gotTile(ds, ds.layers[0], { type: 'FeatureCollection', features: features });
        const data = _esri.context.systems.spatial.getAllItems('user-roads');
        assert.sameMembers(data.map(d => d.dataID), ['user-roads:2-a', 'user-roads:2-a.2', 'user-roads:2-3']);

        const first = data.find(d => d.dataID === 'user-roads:2-a');
        assert.strictEqual(first.properties.source, 'survey');   // the data's own field stays as it is
      });

      it('cleans features as they load, without changing their IDs, and keeps the excluded ones apart', async () => {
        mockLayers([serverLayer(2)]);
        _esri.registerDataset(dataset({
          sourceLayers: [{ id: 2 }],
          clean: { mergeMeters: 0.1, minLineMeters: 1, leaveOut: ['source.kind == "river"'], cutByStretch: true }
        }));
        const ds = _esri._datasets.get('user-roads');
        await _esri._loadDatasetLayersAsync(ds);

        const line = (properties, coordinates) => ({ type: 'Feature', properties, geometry: { type: 'LineString', coordinates } });
        const stretches = [{ value: 'a', between: [0, 0.5] }, { value: 'b', between: [0.5, 1] }];
        _esri._gotTile(ds, ds.layers[0], { type: 'FeatureCollection', features: [
          line({ OID: 'jog' }, [[0, 0], [0.0000001, 0], [0.001, 0]]),    // two points 1 cm apart
          line({ OID: 'tiny' }, [[0, 0], [0.000001, 0]]),                // 11 cm long
          line({ OID: 'river', kind: 'river' }, [[0, 0], [0.001, 0]]),
          line({ OID: 'split', surface: stretches }, [[0, 0], [0.001, 0]])
        ].map((feature, i) => ({ ...feature, id: i + 1 })) });

        const data = _esri.context.systems.spatial.getAllItems('user-roads');
        assert.sameMembers(data.map(d => d.dataID), ['user-roads:2-jog', 'user-roads:2-split@0-0.5', 'user-roads:2-split@0.5-1']);
        assert.lengthOf(data.find(d => d.dataID === 'user-roads:2-jog').asGeoJSON().geometry.coordinates, 2);

        const excluded = _esri.excludedFeatures('user-roads');
        assert.deepEqual(excluded.map(d => d.dataID), ['user-roads:2-river']);
        assert.strictEqual(excluded[0].properties.kind, 'river');
        assert.deepEqual(_esri.excludedFeatures('missing'), []);
      });

      it('forgets the loaded data when the dataset is cleaned otherwise, to load it again', async () => {
        const ctx = _esri.context;
        mockLayers([serverLayer(2)]);
        fetchMock.route(/\/2\/query/, { features: [road({ OBJECTID: 1, OID: 'a' }), road({ OBJECTID: 2, OID: 'b' })] });
        const settings = dataset({ sourceLayers: [{ id: 2 }] });
        ctx.systems.rapid = { catalog: new Map([['user-roads', settings]]) };
        try {
          _esri.registerDataset(settings);
          const loaded = () => ctx.systems.spatial.getAllItems('user-roads').map(d => d.dataID).sort();
          assert.strictEqual(await _esri.loadSampleAsync('user-roads'), 2);
          assert.strictEqual(await _esri.loadSampleAsync('user-roads'), 0);   // (it has them)

          settings.clean = Rapid.cleanSettings({ ...settings.clean, leaveOut: ['source.OID == "a"'] });
          assert.strictEqual(await _esri.loadSampleAsync('user-roads'), 1);
          assert.deepEqual(loaded(), ['user-roads:2-b']);
          assert.lengthOf(_esri.excludedFeatures('user-roads'), 1);

          settings.clean = Rapid.cleanSettings({ ...settings.clean, leaveOut: [] });
          _esri._syncClean(_esri._datasets.get('user-roads'));
          assert.isEmpty(loaded());
          assert.isEmpty(_esri.excludedFeatures('user-roads'));
        } finally {
          delete ctx.systems.rapid;
        }
      });

      it('says that the box it asks for is in degrees, and asks for pages only if it can', async () => {
        mockLayers([serverLayer(2), serverLayer(8, { advancedQueryCapabilities: { supportsPagination: false } })]);
        _esri.registerDataset(dataset());
        const ds = _esri._datasets.get('user-roads');
        await _esri._loadDatasetLayersAsync(ds);

        const tile = { id: '0,0,0', wgs84Extent: new Rapid.Extent([0, 0], [1, 1]) };
        const [paged, unpaged] = ds.layers.map(layer => new URL(_esri._tileURL(ds, layer, tile)).searchParams);
        assert.strictEqual(paged.get('inSR'), '4326');
        assert.strictEqual(paged.get('resultRecordCount'), '1000');
        assert.strictEqual(unpaged.get('inSR'), '4326');
        assert.isFalse(unpaged.has('resultRecordCount'));
      });

      it('doesn\'t ask a server that failed again on every frame', async () => {
        fetchMock.route(`${url}/layers?f=json`, { error: { code: 499, message: 'Token Required' } });
        _esri.registerDataset(dataset());
        const ds = _esri._datasets.get('user-roads');
        const err = await _esri._loadDatasetLayersAsync(ds).then(() => null, err => err);
        assert.match(err.message, /Token Required/);

        _esri.loadTiles('user-roads');
        assert.isNull(ds._layersPromise);
        assert.lengthOf(fetchMock.callHistory.calls(), 1);
        assert.strictEqual(_esri.getLoads('user-roads').problem, 'retrying');
      });

      describe('where a layer has data', () => {
        const world = { xmin: -20000000, ymin: -10000000, xmax: 20000000, ymax: 10000000, spatialReference: { wkid: 102100, latestWkid: 3857 } };
        const isPartitionCall = /returnGeometry=false/;
        const isTileCall = /f=geojson/;
        const count = (pattern) => fetchMock.callHistory.calls().filter(call => pattern.test(call.url)).length;

        // Waits for a condition, without a fixed delay
        async function until(test) {
          const end = Date.now() + 4000;
          while (!test()) {
            if (Date.now() > end) assert.fail('Timed out');
            await new Promise(resolve => { setTimeout(resolve, 5); });
          }
        }

        // Adds a dataset with one layer, puts the map somewhere, and returns the dataset once its layer is known
        async function setup(layer, loc = [21, 44]) {
          mockLayers([serverLayer(2, layer)]);
          _esri.registerDataset(dataset({ sourceLayers: [{ id: 2 }] }));
          const ds = _esri._datasets.get('user-roads');
          await _esri._loadDatasetLayersAsync(ds);
          moveTo(loc);
          return ds;
        }

        function moveTo(loc) {
          const viewport = context.viewport;
          viewport.dimensions = [200, 200];
          const [x, y] = new Rapid.Viewport({ z: 16 }).project(loc);
          viewport.transform = { x: 100 - x, y: 100 - y, z: 16 };
        }

        const statuses = (ds) => [...ds.layers[0]._cache.partitions.values()];

        it('asks for nothing outside of the box that the layer says', async () => {
          const ds = await setup({});   // (from 90° W to 0°, north of the equator)
          _esri.loadTiles('user-roads');
          assert.isEmpty(statuses(ds));
          assert.lengthOf(fetchMock.callHistory.calls(), 1);   // (its layers)
        });

        it('asks about the partition once a tile has nothing, and loads no more tiles there if it has nothing either', async () => {
          fetchMock.route(isPartitionCall, { features: [] });
          fetchMock.route(isTileCall, { type: 'FeatureCollection', features: [] });
          const ds = await setup({ extent: world });
          _esri.loadTiles('user-roads');
          assert.strictEqual(count(isPartitionCall), 0);   // (the tiles don't wait for it)
          const before = count(isTileCall);
          assert.isAbove(before, 0);
          await until(() => statuses(ds)[0] === 'empty');

          moveTo([21.5, 44.5]);   // in the same partition
          _esri.loadTiles('user-roads');
          assert.strictEqual(count(isTileCall), before);
          assert.strictEqual(count(isPartitionCall), 1);

          moveTo([30, 44]);   // in another
          _esri.loadTiles('user-roads');
          assert.isAbove(count(isTileCall), before);
        });

        it('doesn\'t ask about the partition if the tiles have something', async () => {
          fetchMock.route(isTileCall, { type: 'FeatureCollection', features: [road({ OBJECTID: 1, OID: 'a' })] });
          const ds = await setup({ extent: world });
          _esri.loadTiles('user-roads');
          await until(() => !context.systems.network.numInflight);
          assert.deepEqual(statuses(ds), ['load']);
          assert.strictEqual(count(isPartitionCall), 0);
        });

        it('goes on loading tiles if the partition has something, or the server answers with an error', async () => {
          const answers = [
            { features: [{ attributes: { OBJECTID: 1 } }], exceededTransferLimit: true },
            { error: { code: 500, message: 'Timed out' } },
            500
          ];
          fetchMock.route(isTileCall, { type: 'FeatureCollection', features: [] });
          for (const answer of answers) {
            fetchMock.route(isPartitionCall, answer, 'partition');
            const ds = await setup({ extent: world });
            _esri.loadTiles('user-roads');
            await until(() => statuses(ds)[0] === 'load');

            const before = count(isTileCall);
            moveTo([21.5, 44.5]);
            _esri.loadTiles('user-roads');
            assert.isAbove(count(isTileCall), before);
            _esri.removeDataset('user-roads');
            fetchMock.removeRoutes({ names: ['layers', 'partition'] });
          }
        });

        it('doesn\'t ask about partitions if the layer is small, or can\'t give one row at a time', async () => {
          const small = { xmin: 20, ymin: 43, xmax: 22, ymax: 45, spatialReference: { wkid: 4326 } };
          fetchMock.route(isTileCall, { type: 'FeatureCollection', features: [] });
          for (const layer of [{ extent: small }, { extent: world, advancedQueryCapabilities: { supportsPagination: false } }]) {
            const ds = await setup(layer);
            _esri.loadTiles('user-roads');
            await until(() => statuses(ds)[0] === 'load');
            assert.strictEqual(count(isPartitionCall), 0);
            _esri.removeDataset('user-roads');
            fetchMock.removeRoutes({ names: ['layers'] });
          }
        });

        it('loads the tiles if the layer\'s box doesn\'t tell where it is', async () => {
          const unknown = { ...world, spatialReference: { wkid: 2227 } };
          const point = { ...world, xmin: 0, ymin: 0, xmax: 0, ymax: 0 };
          for (const extent of [undefined, unknown, point]) {
            assert.isNull(_esri._layerLimits({ extent }));
          }
          fetchMock.route(/query/, { features: [] });
          await setup({ extent: unknown });
          _esri.loadTiles('user-roads');
          assert.isAbove(count(isTileCall), 0);
        });

        it('forgets the answers when the data is cleared, and ignores one that comes after that', async () => {
          let answer;
          fetchMock.route(isPartitionCall, new Promise(resolve => { answer = resolve; }));
          fetchMock.route(isTileCall, { type: 'FeatureCollection', features: [] });
          const ds = await setup({ extent: world });
          _esri.loadTiles('user-roads');
          await until(() => statuses(ds)[0] === 'asking');
          await _esri.resetAsync();
          answer({ features: [] });
          await new Promise(resolve => { setTimeout(resolve, 20); });
          assert.isEmpty(statuses(ds));
        });

        it('tries a tile that failed again later, in the same view, and says so meanwhile', async () => {
          const spyError = spyOn(console, 'error').mockImplementation(() => {});
          try {
            fetchMock.route(isPartitionCall, { features: [{ attributes: { OBJECTID: 1 } }] });
            fetchMock.route(isTileCall, { error: { code: 500, message: 'Busy' } }, 'tiles');   // (with a status of 200)
            await setup({ extent: world });
            const loads = _esri.getLoads('user-roads');
            _esri.loadTiles('user-roads');
            const before = count(isTileCall);
            await until(() => !context.systems.network.numInflight);
            assert.strictEqual(loads.problem, 'retrying');

            _esri.loadTiles('user-roads');
            assert.strictEqual(count(isTileCall), before, 'not yet');

            fetchMock.removeRoutes({ names: ['tiles'] });
            fetchMock.route(isTileCall, { type: 'FeatureCollection', features: [road({ OBJECTID: 1, OID: 'a' })] });
            setSystemTime(new Date(Date.now() + 5001));
            _esri.loadTiles('user-roads');
            setSystemTime();
            assert.strictEqual(count(isTileCall), 2 * before);
            await until(() => !context.systems.network.numInflight);
            assert.isNull(loads.problem);
            assert.lengthOf(context.systems.spatial.getAllItems('user-roads'), 1);
          } finally {
            setSystemTime();
            spyError.mockRestore();
          }
        });

        it('asks about a box a little larger than the partition, in degrees', async () => {
          const ds = await setup({ extent: world });
          const params = new URL(_esri._partitionURL(ds, ds.layers[0], [35, 23, 6])).searchParams;
          const [minX, minY, maxX, maxY] = params.get('geometry').split(',').map(Number);
          assert.closeTo(minX, 16.775, 1e-6);
          assert.closeTo(minY, 40.8799, 1e-3);
          assert.closeTo(maxX, 22.6, 1e-6);
          assert.closeTo(maxY, 45.189, 1e-3);
          assert.strictEqual(params.get('inSR'), '4326');
          assert.strictEqual(params.get('outFields'), 'OBJECTID');
          assert.strictEqual(params.get('resultRecordCount'), '1');

          const edge = new URL(_esri._partitionURL(ds, ds.layers[0], [0, 23, 6])).searchParams.get('geometry');
          assert.match(edge, /^-180,/);
        });
      });

      it('keeps a dataset it has, replaces one whose layers are different, and leaves its own alone', () => {
        _esri.registerDataset(dataset());
        const ds = _esri._datasets.get('user-roads');
        _esri.registerDataset(dataset());
        assert.strictEqual(_esri._datasets.get('user-roads'), ds);
        _esri.registerDataset(dataset({ sourceLayers: [{ id: 8 }] }));
        assert.deepEqual([..._esri._datasets.get('user-roads').layerIDs], [8]);

        const id = '660457fac76344b195c555e0dff386ff';
        const own = _esri._datasets.get(id);
        _esri.registerDataset(dataset({ id: id }));
        _esri.removeDataset(id);
        assert.strictEqual(_esri._datasets.get(id), own);
        assert.lengthOf(_esri.getAvailableDatasets(), 198);   // (a registered dataset isn't one of the service's own)
      });

      it('forgets a dataset and its data', () => {
        _esri.registerDataset(dataset());
        const ds = _esri._datasets.get('user-roads');
        const layer = { id: 2, objectIdField: 'OBJECTID', _cache: { seenIDs: new Set(), usedKeys: new Set(), nextPage: new Map() } };
        _esri._gotTile(ds, layer, { type: 'FeatureCollection', features: [road({ OBJECTID: 1, OID: 'a' })] });
        assert.lengthOf(_esri.context.systems.spatial.getAllItems('user-roads'), 1);

        _esri.removeDataset('user-roads');
        assert.isFalse(_esri._datasets.has('user-roads'));
        assert.isEmpty(_esri.context.systems.spatial.getAllItems('user-roads'));
      });
    });

  });

});

