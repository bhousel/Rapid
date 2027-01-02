import { afterAll, afterEach, beforeAll, beforeEach, describe, it, mock, spyOn } from 'bun:test';
import fetchMock from 'fetch-mock';
import { assert } from 'chai';
import { DOMParser } from '@xmldom/xmldom';
import * as Rapid from '../../../modules/headless.js';
import * as sample from './RapidSystem.sample.js';


describe('RapidSystem', () => {

  const _currParams = new Map();

  class MockUrlHashSystem extends Rapid.MockSystem {
    constructor(context) {
      super(context);
      this.id = 'urlhash';
    }
    get initialHashParams() { return _currParams; }
    hasParam(k) { return _currParams.has(k); }
    getParam(k) { return _currParams.get(k); }
    setParam(k, v) {
      if (typeof k !== 'string') return;
      if (v === undefined || v === null || v === 'undefined' || v === 'null') {
        _currParams.delete(k);
      } else {
        _currParams.set(k, v);
      }
    }
  }

  // Setup context..
  const context = new Rapid.MockContext();
  context.systems = {
    formulas: new Rapid.FormulaSystem(context),
    network:  new Rapid.NetworkSystem(context),
    settings: new Rapid.SettingsSystem(context),
    spatial:  new Rapid.SpatialSystem(context),
    storage:  new Rapid.StorageSystem(context),
    urlhash:  new MockUrlHashSystem(context)
  };

  // Setup fetchMock..
  beforeAll(() => {
    fetchMock
      .mockGlobal()
      .sticky(/trees\.geojson/, sample.data10);
  });

  afterAll(() => {
    fetchMock.hardReset({ includeSticky: true });
  });

  beforeEach(() => {
    fetchMock.removeRoutes().clearHistory();
  });


  // Test construction and startup of the system..
  describe('lifecycle', () => {
    describe('constructor', () => {
      it('constructs a RapidSystem from a context', () => {
        const rapid = new Rapid.RapidSystem(context);
        assert.instanceOf(rapid, Rapid.RapidSystem);
        assert.strictEqual(rapid.id, 'rapid');
        assert.strictEqual(rapid.context, context);
        assert.instanceOf(rapid.requiredDependencies, Set);
        assert.instanceOf(rapid.optionalDependencies, Set);
        assert.isTrue(rapid.autoStart);
      });
    });

    describe('initAsync', () => {
      it('returns a promise to init', () => {
        const rapid = new Rapid.RapidSystem(context);
        const prom = rapid.initAsync();
        assert.instanceOf(prom, Promise);
        return prom
          .then(() => assert.isTrue(true));
      });

      it('rejects if a dependency is missing', () => {
        const rapid = new Rapid.RapidSystem(context);
        rapid.requiredDependencies.add('missing');
        const prom = rapid.initAsync();
        assert.instanceOf(prom, Promise);
        return prom
          .then(() => assert.fail('Promise was fulfilled but should have been rejected'))
          .catch(err => assert.match(err, /cannot init/i));
      });
    });

    describe('startAsync', () => {
      it('returns a promise to start', () => {
        const rapid = new Rapid.RapidSystem(context);
        const prom = rapid.initAsync().then(() => rapid.startAsync());
        assert.instanceOf(prom, Promise);
        return prom
          .then(() => assert.isTrue(rapid.started));
      });
    });

    describe('resetAsync', () => {
      it('returns a promise to reset', () => {
        const rapid = new Rapid.RapidSystem(context);
        const prom = rapid.resetAsync();
        assert.instanceOf(prom, Promise);
        return prom
          .then(() => assert.isTrue(true));
      });
    });
  });


  // Test an already-constructed instance of the system..
  describe('methods', () => {
    const spyDatasetChange = mock();
    let _rapid;

    beforeAll(() => {
      _rapid = new Rapid.RapidSystem(context);
      context.systems.rapid = _rapid;

      return _rapid.initAsync()
        .then(() => _rapid.on('datasetchange', spyDatasetChange))
        .then(() => _rapid.startAsync())
        .then(() => {
          // load sample datasets into the catalog
          const toLoad = [
            new Rapid.RapidDataset(context, sample.msBuildings),
            new Rapid.RapidDataset(context, sample.overturePlaces),
          ];
          for (const dataset of toLoad) {
            _rapid.catalog.set(dataset.id, dataset);
            for (const category of dataset.categories) {
              _rapid.categories.add(category);
            }
          }
        });
    });


    it('has a catalog of datasets', () => {
      assert.instanceOf(_rapid.catalog, Map);
      assert.lengthOf(_rapid.catalog, 2);
      assert.hasAllKeys(_rapid.catalog, ['msBuildings', 'overture-places']);
    });

    it('has a set of categories', () => {
      assert.instanceOf(_rapid.categories, Set);
      assert.lengthOf(_rapid.categories, 5);
      assert.hasAllKeys(_rapid.categories, ['microsoft', 'buildings', 'overture', 'places', 'featured']);
    });

    it('has addedDatasetIDs and enabledDatasetIDs sets, default empty', () => {
      assert.instanceOf(_rapid.addedDatasetIDs, Set);
      assert.instanceOf(_rapid.enabledDatasetIDs, Set);
      assert.isEmpty(_rapid.addedDatasetIDs);
      assert.isEmpty(_rapid.enabledDatasetIDs);
    });

    it('has a datasets Map, defaults empty', () => {
      assert.instanceOf(_rapid.datasets, Map);
      assert.isEmpty(_rapid.datasets);
    });

    it('has acceptIDs and ignoreIDs sets, default empty', () => {
      assert.instanceOf(_rapid.acceptIDs, Set);
      assert.instanceOf(_rapid.ignoreIDs, Set);
      assert.isEmpty(_rapid.acceptIDs);
      assert.isEmpty(_rapid.ignoreIDs);
    });

    it('gets colors', () => {
      const colors = _rapid.colors;
      assert.isArray(colors);
      assert.isTrue(colors.length > 0);
      assert.strictEqual(colors[0], '#ff0000');  // red
    });

    describe('isTaskRectangular', () => {
      it('initializes with null taskExtent', () => {
        assert.isNull(_rapid.taskExtent);
        assert.isFalse(_rapid.isTaskRectangular());
      });
    });

    describe('hadPoweruser', () => {
      it('gets value of _hadPoweruser internal variable', () => {
        _rapid._hadPoweruser = true;
        assert.isTrue(_rapid.hadPoweruser());
        _rapid._hadPoweruser = false;
        assert.isFalse(_rapid.hadPoweruser());
      });
    });

    describe('isPoweruser', () => {
      it('gets current poweruser state from urlhash', () => {
        _currParams.set('poweruser', 'true');
        assert.isTrue(_rapid.isPoweruser());
        _currParams.set('poweruser', '');
        assert.isFalse(_rapid.isPoweruser());
        _currParams.delete('poweruser');
      });
    });

    describe('isPoweruserFeatureEnabled', () => {
      const settings = context.systems.settings;

      afterEach(() => {
        _currParams.delete('poweruser');
        settings.unset('poweruser.tagnosticRoadCombine');
      });

      it('is true for a feature that is turned on, while poweruser mode is on', () => {
        _currParams.set('poweruser', 'true');
        settings.set('poweruser.tagnosticRoadCombine', 'true');
        assert.isTrue(_rapid.isPoweruserFeatureEnabled('tagnosticRoadCombine'));
      });

      it('is false while poweruser mode is off, whatever the setting says', () => {
        settings.set('poweruser.tagnosticRoadCombine', 'true');
        assert.isFalse(_rapid.isPoweruserFeatureEnabled('tagnosticRoadCombine'));
      });

      it('is false for a feature that is turned off', () => {
        _currParams.set('poweruser', 'true');
        settings.set('poweruser.tagnosticRoadCombine', 'false');
        assert.isFalse(_rapid.isPoweruserFeatureEnabled('tagnosticRoadCombine'));
        assert.isFalse(_rapid.isPoweruserFeatureEnabled('showAutoFix'));   // never set
      });
    });


    describe('dataset management', () => {
      beforeEach(() => {
        spyDatasetChange.mockClear();
        _rapid.addedDatasetIDs.clear();
        _rapid.enabledDatasetIDs.clear();
      });

      afterEach(() => {
        spyDatasetChange.mockClear();
        _rapid.addedDatasetIDs.clear();
        _rapid.enabledDatasetIDs.clear();
      });

      describe('addDatasets', () => {
        it('addDatasets adds a single dataset to the addedDatasetIDs set only', () => {
          _rapid.addDatasets('msBuildings');

          assert.hasAllKeys(_rapid.datasets, ['msBuildings'], `added datasets appear in 'datasets' Map`);
          assert.hasAllKeys(_rapid.addedDatasetIDs, ['msBuildings'], `added to addedDatasetIDs`);
          assert.isEmpty(_rapid.enabledDatasetIDs, `does not affect enabledDatasetIDs`);
          assert.lengthOf(spyDatasetChange.mock.calls, 1, `'datasetchange' emitted once`);
        });

        it('addDatasets adds multiple datasets to the addedDatasetIDs set only', () => {
          _rapid.addDatasets(['msBuildings', 'overture-places']);

          assert.hasAllKeys(_rapid.datasets, ['msBuildings', 'overture-places'], `added datasets appear in 'datasets' Map`);
          assert.hasAllKeys(_rapid.addedDatasetIDs, ['msBuildings', 'overture-places'], `added to addedDatasetIDs`);
          assert.isEmpty(_rapid.enabledDatasetIDs, `does not affect enabledDatasetIDs`);
          assert.lengthOf(spyDatasetChange.mock.calls, 1, `'datasetchange' emitted once`);
        });
      });

      describe('enableDatasets', () => {
        it('enableDatasets adds a single dataset to both addedDatasetIDs and enabledDatasetIDs sets', () => {
          _rapid.enableDatasets('msBuildings');

          assert.hasAllKeys(_rapid.datasets, ['msBuildings'], `added datasets appear in 'datasets' Map`);
          assert.hasAllKeys(_rapid.addedDatasetIDs, ['msBuildings'], `added to addedDatasetIDs`);
          assert.hasAllKeys(_rapid.enabledDatasetIDs, ['msBuildings'], `added to enabledDatasetIDs`);
          assert.lengthOf(spyDatasetChange.mock.calls, 1, `'datasetchange' emitted once`);
        });

        it('enableDatasets adds multiple datasets to both addedDatasetIDs and enabledDatasetIDs sets', () => {
          _rapid.enableDatasets(['msBuildings', 'overture-places']);

          assert.hasAllKeys(_rapid.datasets, ['msBuildings', 'overture-places'], `added datasets appear in 'datasets' Map`);
          assert.hasAllKeys(_rapid.addedDatasetIDs, ['msBuildings', 'overture-places'], `added to addedDatasetIDs`);
          assert.hasAllKeys(_rapid.enabledDatasetIDs, ['msBuildings', 'overture-places'], `added to enabledDatasetIDs`);
          assert.lengthOf(spyDatasetChange.mock.calls, 1, `'datasetchange' emitted once`);
        });
      });

      describe('removeDatasets', () => {
        it('removeDatasets removes a single dataset from both addedDatasetIDs and enabledDatasetIDs sets', () => {
          _rapid.addedDatasetIDs.add('msBuildings').add('overture-places');
          _rapid.enabledDatasetIDs.add('msBuildings').add('overture-places');
          _rapid.removeDatasets('msBuildings');

          assert.hasAllKeys(_rapid.datasets, ['overture-places'], `removed datasets do not appear in 'datasets' Map`);
          assert.hasAllKeys(_rapid.addedDatasetIDs, ['overture-places'], `removed from addedDatasetIDs`);
          assert.hasAllKeys(_rapid.enabledDatasetIDs, ['overture-places'], `removed from enabledDatasetIDs`);
          assert.lengthOf(spyDatasetChange.mock.calls, 1, `'datasetchange' emitted once`);
        });

        it('removeDatasets removes multiple datasets from both addedDatasetIDs and enabledDatasetIDs sets', () => {
          _rapid.addedDatasetIDs.add('msBuildings').add('overture-places');
          _rapid.enabledDatasetIDs.add('msBuildings').add('overture-places');
          _rapid.removeDatasets(['msBuildings', 'overture-places']);

          assert.isEmpty(_rapid.datasets, `removed datasets do not appear in 'datasets' Map`);
          assert.isEmpty(_rapid.addedDatasetIDs, `removed from addedDatasetIDs`);
          assert.isEmpty(_rapid.enabledDatasetIDs, `removed from enabledDatasetIDs`);
          assert.lengthOf(spyDatasetChange.mock.calls, 1, `'datasetchange' emitted once`);
        });
      });

      describe('disableDatasets', () => {
        it('disableDatasets removes a single dataset from the enabledDatasetIDs set only', () => {
          _rapid.addedDatasetIDs.add('msBuildings').add('overture-places');
          _rapid.enabledDatasetIDs.add('msBuildings').add('overture-places');
          _rapid.disableDatasets('msBuildings');

          assert.hasAllKeys(_rapid.datasets, ['msBuildings', 'overture-places'], `disabled datasets still appear in 'datasets' Map`);
          assert.hasAllKeys(_rapid.addedDatasetIDs, ['msBuildings', 'overture-places'], `does not affect addedDatasetIDs`);
          assert.hasAllKeys(_rapid.enabledDatasetIDs, ['overture-places'], `removed from enabledDatasetIDs`);
          assert.lengthOf(spyDatasetChange.mock.calls, 1, `'datasetchange' emitted once`);
        });

        it('disableDatasets removes multiple datasets from both addedDatasetIDs and enabledDatasetIDs sets', () => {
          _rapid.addedDatasetIDs.add('msBuildings').add('overture-places');
          _rapid.enabledDatasetIDs.add('msBuildings').add('overture-places');
          _rapid.disableDatasets(['msBuildings', 'overture-places']);

          assert.hasAllKeys(_rapid.datasets, ['msBuildings', 'overture-places'], `disabled datasets still appear in 'datasets' Map`);
          assert.hasAllKeys(_rapid.addedDatasetIDs, ['msBuildings', 'overture-places'], `does not affect addedDatasetIDs`);
          assert.isEmpty(_rapid.enabledDatasetIDs, `removed from enabledDatasetIDs`);
          assert.lengthOf(spyDatasetChange.mock.calls, 1, `'datasetchange' emitted once`);
        });
      });

      describe('toggleDatasets', () => {
        it('toggles enabled state for a single dataset', () => {
          // Start with MS Buildings added/enabled only
          _rapid.addedDatasetIDs.add('msBuildings');
          _rapid.enabledDatasetIDs.add('msBuildings');
          // Toggle both (in two calls)
          _rapid.toggleDatasets('msBuildings');
          _rapid.toggleDatasets('overture-places');

          assert.hasAllKeys(_rapid.datasets, ['msBuildings', 'overture-places'], `disabled datasets still appear in 'datasets' Map`);
          assert.hasAllKeys(_rapid.addedDatasetIDs, ['msBuildings', 'overture-places'], `disabled datasets still appear in addedDatasetIDs`);
          assert.hasAllKeys(_rapid.enabledDatasetIDs, ['overture-places'], `both datasets enabled state has toggled`);
          assert.lengthOf(spyDatasetChange.mock.calls, 2, `'datasetchange' emitted twice`);
        });

        it('toggles enabled state for multiple datasets', () => {
          // Start with MS Buildings added/enabled only
          _rapid.addedDatasetIDs.add('msBuildings');
          _rapid.enabledDatasetIDs.add('msBuildings');
          // Toggle both (in a single call)
          _rapid.toggleDatasets(['msBuildings', 'overture-places']);

          assert.hasAllKeys(_rapid.datasets, ['msBuildings', 'overture-places'], `disabled datasets still appear in 'datasets' Map`);
          assert.hasAllKeys(_rapid.addedDatasetIDs, ['msBuildings', 'overture-places'], `disabled datasets still appear in addedDatasetIDs`);
          assert.hasAllKeys(_rapid.enabledDatasetIDs, ['overture-places'], `both datasets enabled state has toggled`);
          assert.lengthOf(spyDatasetChange.mock.calls, 1, `'datasetchange' emitted once`);
        });
      });
    });


    describe('task extent', () => {
      it('setTaskExtentByGpxData sets task extent from GPX with points', () => {
        const parser = new DOMParser();
        const gpxDom = parser.parseFromString(sample.gpxWithPoints, 'text/xml');

        _rapid.setTaskExtentByGpxData(gpxDom);

        const extent = _rapid.taskExtent;
        assert.isNotNull(extent);
        assert.approximately(extent.min[0], -118.2437, 0.0001);
        assert.approximately(extent.min[1], 34.0522, 0.0001);
        assert.approximately(extent.max[0], -74.0060, 0.0001);
        assert.approximately(extent.max[1], 40.7128, 0.0001);
      });

      it('setTaskExtentByGpxData detects rectangular bounds', () => {
        const parser = new DOMParser();
        const gpxDom = parser.parseFromString(sample.gpxRectangularBounds, 'text/xml');

        _rapid.setTaskExtentByGpxData(gpxDom);

        assert.isTrue(_rapid.isTaskRectangular());
      });

      it('setTaskExtentByGpxData detects non-rectangular bounds', () => {
        const parser = new DOMParser();
        const gpxDom = parser.parseFromString(sample.gpxNonRectangularBounds, 'text/xml');

        _rapid.setTaskExtentByGpxData(gpxDom);

        assert.isFalse(_rapid.isTaskRectangular());
      });
    });


    describe('resetAsync', () => {
      it('clears acceptIDs and ignoreIDs', () => {
        _rapid.acceptIDs.add('test-accept-1');
        _rapid.acceptIDs.add('test-accept-2');
        _rapid.ignoreIDs.add('test-ignore-1');

        assert.strictEqual(_rapid.acceptIDs.size, 2);
        assert.strictEqual(_rapid.ignoreIDs.size, 1);

        return _rapid.resetAsync().then(() => {
          assert.strictEqual(_rapid.acceptIDs.size, 0);
          assert.strictEqual(_rapid.ignoreIDs.size, 0);
        });
      });
    });


    describe('actedRanges', () => {
      // Replays an edit history the way `EditSystem` reports it after an edit.
      function replay(editProps) {
        context.systems.editor = { history: [{ props: {} }, ...editProps.map(props => ({ props }))], index: editProps.length };
        _rapid._stablechange();
        delete context.systems.editor;
      }

      afterEach(() => _rapid.resetAsync());

      it('is empty for a line the user has not acted on', () => {
        replay([]);
        assert.deepEqual(_rapid.actedRanges('test:k1'), []);
      });

      // The Rapid layer keeps its features while only the view moves, so it's told
      it('asks the Rapid layer for a redraw when what the user accepted or ignored changes', () => {
        const redrawn = [];
        context.systems.gfx = { immediateRedraw: layerID => redrawn.push(layerID) };
        replay([{ type: 'rapid_accept_feature', acceptIDs: ['test:k1'] }]);
        assert.deepEqual(redrawn, ['rapid']);

        replay([{ type: 'rapid_accept_feature', acceptIDs: ['test:k1'] }, {}]);   // another edit, nothing new accepted
        assert.deepEqual(redrawn, ['rapid']);

        replay([]);    // undone
        assert.deepEqual(redrawn, ['rapid', 'rapid']);
        delete context.systems.gfx;
      });

      it('gathers accepted and ignored pieces of a line from the edit history, sorted and merged', () => {
        replay([
          { type: 'rapid_accept_feature', acceptIDs: ['test.pieces:k1@0.6-1'] },
          { type: 'rapid_ignore_feature', ignoreID: 'test.pieces:k1@0-0.25' },
          { type: 'rapid_accept_feature', acceptIDs: ['test.pieces:k1@0.2-0.4', 'test.pieces:k2@0-0.5'] }
        ]);
        assert.deepEqual(_rapid.actedRanges('test:k1'), [[0, 0.4], [0.6, 1]]);
        assert.deepEqual(_rapid.actedRanges('test:k2'), [[0, 0.5]]);
      });

      it('a whole feature that was accepted or ignored covers all of it', () => {
        replay([{ type: 'rapid_ignore_feature', ignoreID: 'test:k1' }]);
        assert.deepEqual(_rapid.actedRanges('test:k1'), [[0, 1]]);
      });

      it('a line whose pieces cover all of it counts as accepted or ignored', () => {
        replay([
          { type: 'rapid_accept_feature', acceptIDs: ['test.pieces:k1@0-1'] },   // trimmed to its joins
          { type: 'rapid_accept_feature', acceptIDs: ['test.pieces:k2@0-0.5'] },
          { type: 'rapid_ignore_feature', ignoreID: 'test.pieces:k2@0.5-1' },
          { type: 'rapid_accept_feature', acceptIDs: ['test.pieces:k3@0-0.5'] }
        ]);
        assert.isTrue(_rapid.isAcceptedOrIgnored('test:k1'));
        assert.isTrue(_rapid.isAcceptedOrIgnored('test:k2'));
        assert.isFalse(_rapid.isAcceptedOrIgnored('test:k3'));
      });

      it('matches a bare ID from an older backup to a MapWithAI feature with that local ID', () => {
        replay([
          { type: 'rapid_accept_feature', acceptIDs: ['w-1000000000', 'n-1000000001'] },
          { type: 'rapid_ignore_feature', ignoreID: 'w-1000000002' }
        ]);
        assert.isTrue(_rapid.isAcceptedOrIgnored('msBuildings:w-1000000000'));
        assert.isTrue(_rapid.isAcceptedOrIgnored('msBuildings:n-1000000001'));
        assert.isTrue(_rapid.isAcceptedOrIgnored('msBuildings:w-1000000002'));
        assert.isFalse(_rapid.isAcceptedOrIgnored('msBuildings:w-1000000003'));
        assert.isFalse(_rapid.isAcceptedOrIgnored('overture-places:w-1000000000'));   // not MapWithAI
        assert.deepEqual(_rapid.actedRanges('w-1000000000'), []);
      });

      it('resetAsync clears them', () => {
        replay([{ type: 'rapid_ignore_feature', ignoreID: 'test:k1' }]);
        return _rapid.resetAsync()
          .then(() => assert.deepEqual(_rapid.actedRanges('test:k1'), []));
      });
    });


    describe('saveDatasetSettings / loadDatasetSettings', () => {
      const storage = context.systems.storage;

      function cleanStorage() {
        for (const key of storage.keys()) {
          if (key.startsWith('rapid.settings.')) {
            storage.removeItem(key);
          }
        }
      }

      beforeEach(() => cleanStorage());
      afterEach(() => cleanStorage());

      // Test that a custom dataset survives a save -> load round-trip with its types intact
      // (e.g. `conflated` stays a boolean). There's no DatabaseSystem here, so it's kept for the session.
      it('round-trips a custom dataset through save/load preserving types', () => {
        const custom = new Rapid.RapidDataset(context, sample.customDataset);
        _rapid.catalog.set(custom.id, custom);

        _rapid.saveDatasetSettings(custom);

        // Simulate a fresh load: drop it from the catalog so `_loadDatasetSettings` reconstructs it.
        _rapid.catalog.delete(custom.id);
        _rapid._loadDatasetSettings();

        const restored = _rapid.catalog.get('my-custom');
        assert.instanceOf(restored, Rapid.RapidDataset);
        assert.strictEqual(restored.custom, true);
        assert.strictEqual(restored.conflated, true);
        assert.strictEqual(restored.color, '#00ff00');
        assert.strictEqual(restored.sourceUrl, 'https://example.com/data/trees.geojson');
        assert.strictEqual(restored.label, 'Custom Data');
        assert.strictEqual(restored.description, 'My Custom Dataset');
      });
    });
  });


  // These get their own RapidSystem instances, since merging makes the catalog again.
  describe('datasets from the config', () => {
    const storage = context.systems.storage;

    let config;

    // A RapidSystem with its own ConfigSystem, which gets its files from here, by their assetID (no files by default)
    function makeRapid(served = {}) {
      context.systems.assets = {
        id: 'assets',
        bundles: {},
        sources: served,
        initAsync: () => Promise.resolve(),
        registerAsset: () => {},
        registerBundleAsset: () => {},
        getFileURL: (path) => path,
        loadAssetAsync: (assetID) => served[assetID] ? Promise.resolve(served[assetID]) : Promise.reject(new Error(`unknown asset ${assetID}`))
      };
      config = context.systems.config = new Rapid.ConfigSystem(context);
      config.defaultAssetIDs = new Set(served.rapid_datasets ? ['rapid_datasets'] : []);
      const rapid = new Rapid.RapidSystem(context);
      context.systems.rapid = rapid;
      return rapid;
    }

    async function startRapid(served) {
      const rapid = makeRapid(served);
      await rapid.initAsync();
      await rapid.startAsync();
      return rapid;
    }

    // Starts with a service that provides the given datasets
    async function startRapidWith(provided, before = () => {}) {
      context.services.mapwithai = { startAsync: () => Promise.resolve(), getAvailableDatasets: () => provided };
      const rapid = makeRapid();
      await rapid.initAsync();
      before();
      await rapid.startAsync();
      return rapid;
    }

    const input = (assetID, datasets, scope = '*') => ({ assetID, scopes: [{ scope, datasets }] });
    const settle = () => new Promise(resolve => { setTimeout(resolve, 0); });

    const sidewalks = {
      assetID: 'my_datasets',
      scopes: [{
        scope: '*',
        datasets: {
          'my-sidewalks': {
            label: 'My Sidewalks',
            categories: ['footways'],
            sourceUrl: 'https://example.com/data/trees.geojson',
            extent: [[9, -1], [11, 1]],
            dictionary: { transforms: [{ order: 0, formula: '{"highway": source.highway}' }] }
          }
        }
      }]
    };

    const origWarn = console.warn;
    const spyWarn = mock();

    beforeEach(() => {
      _currParams.clear();
      spyWarn.mockClear();
      console.warn = spyWarn;
      for (const key of storage.keys()) {
        if (key.startsWith('rapid.settings.')) storage.removeItem(key);
      }
    });

    afterEach(() => {
      console.warn = origWarn;
      delete context.systems.assets;
      delete context.systems.config;
      context.services = {};
      _currParams.clear();
    });

    it('makes datasets from the config\'s', async () => {
      const rapid = await startRapid();
      config.merge(sidewalks);
      const ds = rapid.catalog.get('my-sidewalks');
      assert.instanceOf(ds, Rapid.RapidDataset);
      assert.strictEqual(ds.label, 'My Sidewalks');
      assert.strictEqual(ds.assetID, 'my_datasets');
      assert.strictEqual(ds.managedBy, 'my_datasets');
      assert.isFalse(ds.custom);       // the user didn't add it, so they can't edit or delete it
      assert.deepEqual([...ds.extent.min, ...ds.extent.max], [9, -1, 11, 1]);
      assert.strictEqual(ds.dictionary.transforms[0].order, 0);
      assert.isTrue(rapid.categories.has('footways'));

      config.remove('my_datasets');
      assert.isEmpty(rapid.catalog);
      assert.isEmpty(rapid.categories);
    });

    it('keeps a dataset with a serviceID as a service dataset', async () => {
      const rapid = await startRapid();
      config.merge(input('svc', { 'my-roads': { serviceID: 'mapwithai', label: 'Roads' } }));
      assert.isFalse(rapid.catalog.get('my-roads').custom);
    });

    it('replaces and removes the services\' datasets, and brings them back', async () => {
      const buildings = new Rapid.RapidDataset(context, sample.msBuildings);
      const places = new Rapid.RapidDataset(context, sample.overturePlaces);
      const edits = input('edits', {
        'msBuildings': { label: 'Renamed', serviceID: 'mapwithai' },
        'overture-*': null
      });
      // (it doesn't matter that the config file is there before the services are)
      const rapid = await startRapidWith([buildings, places], () => config.merge(edits));
      assert.hasAllKeys(rapid.catalog, ['msBuildings']);
      assert.strictEqual(rapid.catalog.get('msBuildings').label, 'Renamed');
      assert.strictEqual(rapid.catalog.get('msBuildings').managedBy, 'edits');

      config.remove('edits');
      assert.strictEqual(rapid.catalog.get('msBuildings'), buildings);
      assert.strictEqual(rapid.catalog.get('overture-places'), places);
      assert.strictEqual(buildings.managedBy, buildings.serviceID);
    });

    it('goes on top of the services\' datasets with Rapid\'s own files too', async () => {
      const buildings = new Rapid.RapidDataset(context, sample.msBuildings);
      context.services.mapwithai = { startAsync: () => Promise.resolve(), getAvailableDatasets: () => [buildings] };
      const rapid = await startRapid({ rapid_datasets: input('rapid_datasets', { msBuildings: { label: 'Rapid\'s' } }) });
      assert.strictEqual(rapid.catalog.get('msBuildings').label, 'Rapid\'s');
    });

    it('never removes the walkthrough\'s dataset', async () => {
      const intro = new Rapid.RapidDataset(context, { id: 'rapid_intro_graph', serviceID: 'mapwithai', hidden: true });
      const buildings = new Rapid.RapidDataset(context, sample.msBuildings);
      const rapid = await startRapidWith([intro, buildings]);
      config.merge(input('edits', { '*': null }));
      assert.deepEqual([...rapid.catalog.values()], [intro]);
    });

    it('has the services\' datasets without a ConfigSystem', async () => {
      const buildings = new Rapid.RapidDataset(context, sample.msBuildings);
      context.services.mapwithai = { startAsync: () => Promise.resolve(), getAvailableDatasets: () => [buildings] };
      const rapid = makeRapid();
      delete context.systems.config;
      await rapid.initAsync();
      await rapid.startAsync();
      assert.strictEqual(rapid.catalog.get('msBuildings'), buildings);
    });

    it('keeps the same instance for a dataset until its own item changes, and then forgets its data', async () => {
      const spatial = context.systems.spatial;
      const rapid = await startRapid();
      config.merge(sidewalks);
      rapid.enableDatasets('my-sidewalks');
      const before = rapid.catalog.get('my-sidewalks');
      await before.setupCustomDatasetAsync();
      assert.strictEqual(before.loadState, 'loaded');
      assert.isNotEmpty(spatial.getAllItems('my-sidewalks'));

      const changes = [];
      rapid.on('datasetchange', replacedIDs => changes.push([...replacedIDs]));
      config.merge(input('other', { 'other-ds': { label: 'Other' } }));
      assert.strictEqual(rapid.catalog.get('my-sidewalks'), before);
      assert.isNotEmpty(spatial.getAllItems('my-sidewalks'));

      config.merge(input('other', { 'my-sidewalks': { label: 'Newer' } }));
      assert.strictEqual(rapid.catalog.get('my-sidewalks').label, 'Newer');
      assert.isEmpty(spatial.getAllItems('my-sidewalks'));
      assert.hasAllKeys(rapid.enabledDatasetIDs, ['my-sidewalks']);

      config.remove('other');
      assert.strictEqual(rapid.catalog.get('my-sidewalks'), before);
      assert.strictEqual(before.loadState, 'none');   // (so the map loads it again)
      assert.deepEqual(changes, [[], ['my-sidewalks', 'other-ds'], ['my-sidewalks']]);
    });

    it('tells the service when a dataset of its is replaced', async () => {
      const buildings = new Rapid.RapidDataset(context, sample.msBuildings);
      const rapid = await startRapidWith([buildings]);
      const removeDataset = context.services.mapwithai.removeDataset = mock();
      rapid.enableDatasets('msBuildings');
      assert.strictEqual(removeDataset.mock.calls.length, 0);
      config.merge(input('edits', { msBuildings: { label: 'Mine', sourceUrl: 'https://example.com/data/trees.geojson' } }));
      assert.deepEqual(removeDataset.mock.calls, [['msBuildings']]);
    });

    it('keeps the custom datasets that the user added when the config changes', async () => {
      const rapid = await startRapid();
      const mine = new Rapid.RapidDataset(context, sample.customDataset);
      rapid.catalog.set(mine.id, mine);
      config.merge(sidewalks);
      assert.strictEqual(rapid.catalog.get('my-custom'), mine);
    });

    it('skips datasets that can\'t be used, with one warning for each', async () => {
      const bad = {
        text: 'hello', list: [], label: { label: 5 }, url: { sourceUrl: {} }, categories: { categories: 5 }, layers: { sourceLayers: 'x' }
      };
      const rapid = await startRapid();
      config.merge(input('bad', { ...bad, good: { label: 'Good' } }));
      assert.hasAllKeys(rapid.catalog, ['good']);
      assert.strictEqual(spyWarn.mock.calls.length, Object.keys(bad).length);
      assert.match(spyWarn.mock.calls[0][0], /skipping dataset 'text' of 'bad'/);

      config.merge(input('other', { other: { label: 'Other' } }));
      assert.strictEqual(spyWarn.mock.calls.length, Object.keys(bad).length);
    });

    it('only uses the `*` scope, and warns about datasets in another', async () => {
      const rapid = await startRapid();
      config.merge(input('mine', { a: { label: 'A' } }, 'osm'));
      config.merge(input('other', { b: { label: 'B' } }));
      assert.hasAllKeys(rapid.catalog, ['b']);
      assert.strictEqual(spyWarn.mock.calls.length, 1);
      assert.match(spyWarn.mock.calls[0][0], /'a' of 'mine'.*'\*' scope/);
    });

    it('enables the datasets listed in `dataset_ids`, including ones from the link\'s config file', async () => {
      _currParams.set('config', 'my_datasets');
      _currParams.set('dataset_ids', 'my-sidewalks');
      const rapid = await startRapid({ my_datasets: sidewalks });
      assert.hasAllKeys(rapid.enabledDatasetIDs, ['my-sidewalks']);
      assert.strictEqual(_currParams.get('dataset_ids'), 'my-sidewalks');
    });

    // The datasets are saved in settings, and a link's `dataset_ids` overrides that until they change.
    // The datasets are never written to the url.
    describe('url and settings', () => {
      const settings = context.systems.settings;
      const twoDatasets = {
        assetID: 'my_datasets',
        scopes: [{
          scope: '*',
          datasets: {
            'my-sidewalks': { label: 'My Sidewalks', sourceUrl: 'https://example.com/data/trees.geojson', extent: [[9, -1], [11, 1]] },
            'my-trees': { label: 'My Trees', sourceUrl: 'https://example.com/data/trees.geojson', extent: [[9, -1], [11, 1]] }
          }
        }]
      };

      // Starts with the given url
      function startWithUrl(params = {}) {
        _currParams.set('config', 'my_datasets');
        for (const [k, v] of Object.entries(params)) _currParams.set(k, v);
        return startRapid({ my_datasets: twoDatasets });
      }

      beforeEach(() => {
        settings.unset('rapid.addedDatasetIDs');
        settings.unset('rapid.enabledDatasetIDs');
        settings.unset('rapid.chosenDatasetIDs');
      });

      it('saves only the datasets the user changes, without writing them to the url', async () => {
        const rapid = await startWithUrl();
        assert.isEmpty(rapid.addedDatasetIDs);   // the defaults aren't in this catalog
        assert.isUndefined(settings.get('rapid.addedDatasetIDs'));   // nothing saved at startup

        rapid.enableDatasets('my-trees');
        assert.deepEqual(settings.get('rapid.addedDatasetIDs'), ['fbRoads', 'overture-buildings', 'overture-places', 'my-trees']);
        assert.deepEqual(settings.get('rapid.enabledDatasetIDs'), ['my-trees']);
        assert.isFalse(_currParams.has('dataset_ids'));
      });

      it('shows a link\'s datasets instead, without saving them, and drops `dataset_ids` once they change', async () => {
        settings.set('rapid.addedDatasetIDs', ['my-trees']);
        settings.set('rapid.enabledDatasetIDs', ['my-trees']);
        const rapid = await startWithUrl({ dataset_ids: 'my-sidewalks' });
        assert.hasAllKeys(rapid.enabledDatasetIDs, ['my-sidewalks']);
        assert.deepEqual(settings.get('rapid.enabledDatasetIDs'), ['my-trees']);
        assert.strictEqual(_currParams.get('dataset_ids'), 'my-sidewalks');

        rapid.disableDatasets('my-sidewalks');
        assert.isFalse(_currParams.has('dataset_ids'));
        assert.deepEqual(settings.get('rapid.addedDatasetIDs'), ['my-trees']);
        assert.deepEqual(settings.get('rapid.enabledDatasetIDs'), ['my-trees']);
        assert.isEmpty(rapid.enabledDatasetIDs);   // my-trees isn't brought back
      });

      it('ignores datasets in `dataset_ids` that aren\'t in the catalog', async () => {
        const rapid = await startWithUrl({ dataset_ids: 'my-sidewalks,nope' });
        rapid.addDatasets('my-trees');   // enabled datasets still match
        assert.strictEqual(_currParams.get('dataset_ids'), 'my-sidewalks,nope');
      });

      it('follows datasets the user puts in the url, and leaves them alone when it goes away', async () => {
        const rapid = await startWithUrl();
        _currParams.set('dataset_ids', 'my-trees');
        rapid._hashChanged(new Map(_currParams), new Map());
        await settle();
        assert.hasAllKeys(rapid.enabledDatasetIDs, ['my-trees']);
        assert.isUndefined(settings.get('rapid.enabledDatasetIDs'));

        _currParams.delete('dataset_ids');
        rapid._hashChanged(new Map(_currParams), new Map([['dataset_ids', 'my-trees']]));
        await settle();
        assert.hasAllKeys(rapid.enabledDatasetIDs, ['my-trees']);
      });

      it('shows a dataset that the url names once the config has it, without saving it', async () => {
        settings.set('rapid.addedDatasetIDs', ['my-trees']);
        settings.set('rapid.enabledDatasetIDs', ['my-trees']);
        const rapid = await startRapid();
        config.merge(twoDatasets);
        assert.hasAllKeys(rapid.enabledDatasetIDs, ['my-trees']);   // saved, and now it's there
        config.remove('my_datasets');
        assert.isEmpty(rapid.enabledDatasetIDs);

        // The link names one whose file is still loading
        _currParams.set('dataset_ids', 'my-sidewalks');
        rapid._hashChanged(new Map(_currParams), new Map());
        await settle();
        assert.isEmpty(rapid.enabledDatasetIDs);

        config.merge(twoDatasets);
        assert.hasAllKeys(rapid.addedDatasetIDs, ['my-sidewalks']);
        assert.hasAllKeys(rapid.enabledDatasetIDs, ['my-sidewalks']);
        assert.strictEqual(_currParams.get('dataset_ids'), 'my-sidewalks');
        assert.deepEqual(settings.get('rapid.addedDatasetIDs'), ['my-trees']);
        assert.deepEqual(settings.get('rapid.enabledDatasetIDs'), ['my-trees']);
      });

      it('leaves the datasets the user turned off alone when the config changes', async () => {
        settings.set('rapid.addedDatasetIDs', ['my-trees']);
        settings.set('rapid.enabledDatasetIDs', ['my-trees']);
        const rapid = await startWithUrl({ dataset_ids: 'my-sidewalks' });
        rapid.disableDatasets('my-sidewalks');
        config.merge(input('other', { 'my-sidewalks': { label: 'Newer' }, 'my-trees': { label: 'Newer' } }));
        assert.isEmpty(rapid.enabledDatasetIDs);
      });

      describe('a dataset that the config enables', () => {
        const city = input('city', { paths: { label: 'Paths', enabled: true }, trees: { label: 'Trees' } });
        const saved = () => ['added', 'enabled', 'chosen'].map(which => settings.get(`rapid.${which}DatasetIDs`));

        // Starts with the config file in the link, as a new session does
        function startCity(params = {}) {
          _currParams.clear();
          _currParams.set('config', 'city');
          for (const [k, v] of Object.entries(params)) _currParams.set(k, v);
          return startRapid({ city });
        }

        it('is on the menu and checked at startup, without being saved', async () => {
          settings.set('rapid.addedDatasetIDs', ['trees']);
          const rapid = await startCity();
          assert.deepEqual([...rapid.addedDatasetIDs], ['trees', 'paths']);
          assert.deepEqual([...rapid.enabledDatasetIDs], ['paths']);
          assert.deepEqual(saved(), [['trees'], undefined, undefined]);

          // Changing another dataset doesn't save this one
          rapid.enableDatasets('trees');
          assert.deepEqual(saved(), [['trees'], ['trees'], undefined]);
        });

        it('is checked when an app merges it, before startup or after', async () => {
          const before = makeRapid();
          await before.initAsync();
          config.merge(city);
          await before.startAsync();
          assert.deepEqual([...before.enabledDatasetIDs], ['paths']);

          const after = await startRapid();
          config.merge(input('other', { paths: { label: 'Paths' } }));
          assert.isEmpty(after.enabledDatasetIDs);
          config.merge(input('other', { paths: { label: 'Paths', enabled: true } }));   // (the dataset was there already)
          assert.deepEqual([...after.enabledDatasetIDs], ['paths']);
          assert.deepEqual(saved(), [undefined, undefined, undefined]);
        });

        it('stays off once the user unchecks it, and on the menu', async () => {
          settings.set('rapid.addedDatasetIDs', []);
          (await startCity()).disableDatasets('paths');
          assert.deepEqual(saved(), [['paths'], [], ['paths']]);

          const rapid = await startCity();
          assert.deepEqual([...rapid.addedDatasetIDs], ['paths']);
          assert.isEmpty(rapid.enabledDatasetIDs);

          rapid.enableDatasets('paths');
          assert.deepEqual([...(await startCity()).enabledDatasetIDs], ['paths']);
        });

        it('stays off the menu once the user removes it', async () => {
          settings.set('rapid.addedDatasetIDs', ['trees']);
          (await startCity()).removeDatasets('paths');
          assert.deepEqual(saved(), [['trees'], [], ['paths']]);
          const rapid = await startCity();
          assert.deepEqual([...rapid.addedDatasetIDs], ['trees']);

          config.merge(input('other', { paths: { label: 'Newer', enabled: true } }));
          assert.deepEqual([...rapid.addedDatasetIDs], ['trees']);
        });

        it('gives way to the link\'s `dataset_ids`', async () => {
          const rapid = await startCity({ dataset_ids: 'trees' });
          assert.deepEqual([...rapid.addedDatasetIDs], ['trees']);
          assert.deepEqual([...rapid.enabledDatasetIDs], ['trees']);
        });
      });

      it('shows only the walkthrough\'s dataset while that runs', async () => {
        settings.set('rapid.enabledDatasetIDs', ['my-trees']);
        const rapid = await startRapid();
        context.inIntro = true;
        try {
          config.merge(twoDatasets);
          assert.isTrue(rapid.catalog.has('my-trees'));
          assert.isEmpty(rapid.enabledDatasetIDs);
        } finally {
          context.inIntro = false;
        }
      });
    });

    it('doesn\'t load a config dataset\'s data when it\'s added: the map does, where it shows it', async () => {
      const rapid = await startRapid();
      config.merge(sidewalks);
      const ds = rapid.catalog.get('my-sidewalks');
      ds.setupCustomDatasetAsync = mock(() => Promise.resolve());

      rapid.addDatasets('my-sidewalks');
      rapid.enableDatasets('my-sidewalks');
      assert.strictEqual(ds.setupCustomDatasetAsync.mock.calls.length, 0);   // (see `RapidDataset.loadIfInView`)
    });

    it('keeps the saved definition of a user dataset whose datasetID the config also uses', async () => {
      const rapid = await startRapid();
      const mine = new Rapid.RapidDataset(context, { id: 'my-sidewalks', custom: true, label: 'Mine' });
      rapid.catalog.set(mine.id, mine);
      await rapid.saveDatasetSettings(mine);   // no DatabaseSystem here, so it's kept for the session

      config.merge(sidewalks);       // the asset's `my-sidewalks` wins while it's loaded..
      rapid._loadDatasetSettings();
      assert.strictEqual(rapid.catalog.get('my-sidewalks').assetID, 'my_datasets');
      assert.isDefined(rapid._datasetRecords.get('my-sidewalks').dataset);   // ..but the user's definition is kept

      // Changing the asset's dataset keeps the user's own definition too
      const asset = rapid.catalog.get('my-sidewalks');
      asset.color = '#123456';
      await rapid.saveDatasetSettings(asset);
      const record = rapid._datasetRecords.get('my-sidewalks');
      assert.isDefined(record.dataset);
      assert.strictEqual(record.changes.color, '#123456');
    });

    it('saves the changes to a config dataset, not its definition', async () => {
      const rapid = await startRapid();
      config.merge(sidewalks);
      const ds = rapid.catalog.get('my-sidewalks');
      ds.color = '#123456';
      ds.conflated = true;
      await rapid.saveDatasetSettings(ds);

      const record = rapid._datasetRecords.get('my-sidewalks');
      assert.isUndefined(record.dataset);
      assert.deepInclude(record.changes, { color: '#123456', conflated: true });
      assert.deepEqual(record.changes.conflation, ds.conflation);
    });

    it('applies the user\'s changes to how a config dataset is cleaned, but not to how its lines are split', async () => {
      const rapid = await startRapid();
      config.merge(sidewalks);
      const ds = rapid.catalog.get('my-sidewalks');
      ds.clean = Rapid.cleanSettings({ minLineMeters: 5, leaveOut: ['source.a == "b"'], cutByStretch: true });
      await rapid.saveDatasetSettings(ds);

      ds.clean = Rapid.cleanSettings();
      rapid._loadDatasetSettings();
      assert.deepEqual(ds.clean, Rapid.cleanSettings({ minLineMeters: 5, leaveOut: ['source.a == "b"'], cutByStretch: false }));
    });
  });


  // The custom datasets that the user added are kept in the DatabaseSystem `datasets` store.
  describe('custom datasets', () => {
    const settings = context.systems.settings;
    let database;

    // A RapidSystem whose custom datasets don't fetch their data.
    function makeRapid() {
      const rapid = new Rapid.RapidSystem(context);
      context.systems.rapid = rapid;
      return rapid;
    }

    beforeEach(async () => {
      database = new Rapid.DatabaseSystem(context);
      context.systems.database = database;
      await database.initAsync();
      await database.clear('datasets');
      settings.unset('rapid');
    });

    afterEach(() => {
      delete context.systems.database;
      settings.unset('rapid');
    });

    it('saves a custom dataset, with its conflation settings, in the datasets store', async () => {
      const rapid = makeRapid();
      await rapid.initAsync();

      const ds = new Rapid.RapidDataset(context, sample.customDataset);
      ds.conflation.showMatched = true;
      ds.conflation.rules = Rapid.matchRulesFor('footways');
      ds.conflation.rules[0].sameDist = 5;
      rapid.catalog.set(ds.id, ds);
      await rapid.saveDatasetSettings(ds);

      const record = await database.get('datasets', 'my-custom');
      assert.strictEqual(record.id, 'my-custom');
      assert.isNumber(record.updatedAt);
      assert.strictEqual(record.dataset.conflated, true);   // a real boolean
      assert.isTrue(record.dataset.conflation.showMatched);
      assert.strictEqual(record.dataset.conflation.rules[0].sameDist, 5);
      assert.isUndefined(record.changes);
    });

    it('creates the saved custom datasets at startup', async () => {
      const saved = new Rapid.RapidDataset(context, sample.customDataset);
      saved.conflation.showMatched = true;
      await database.put('datasets', { id: 'my-custom', updatedAt: 1, dataset: saved.toJSON() });

      const rapid = makeRapid();
      await rapid.initAsync();
      await rapid.startAsync();

      const ds = rapid.catalog.get('my-custom');
      assert.instanceOf(ds, Rapid.RapidDataset);
      assert.isTrue(ds.custom);
      assert.isTrue(ds.conflated);
      assert.strictEqual(ds.color, '#00ff00');
      assert.isTrue(ds.conflation.showMatched);
    });

    it('saves the changes to a dataset from a service, and applies them at startup', async () => {
      const rapid = makeRapid();
      await rapid.initAsync();
      const svc = new Rapid.RapidDataset(context, sample.msBuildings);
      rapid.catalog.set(svc.id, svc);

      svc.color = '#123456';
      svc.conflated = true;
      svc.conflation.rules = Rapid.matchRulesFor('buildings');
      svc.conflation.rules[0].sameDist = 7;
      await rapid.saveDatasetSettings(svc);

      const record = await database.get('datasets', 'msBuildings');
      assert.isUndefined(record.dataset);
      assert.deepInclude(record.changes, { color: '#123456', conflated: true });
      assert.strictEqual(record.changes.conflation.rules[0].sameDist, 7);

      // A new session, where the service provides a fresh `msBuildings`
      const next = makeRapid();
      await next.initAsync();
      next._serviceDatasets = [new Rapid.RapidDataset(context, sample.msBuildings)];
      next._makeCatalog();
      next._loadDatasetSettings();

      const ds = next.catalog.get('msBuildings');
      assert.strictEqual(ds.color, '#123456');
      assert.isTrue(ds.conflated);
      assert.strictEqual(ds.conflation.rules[0].sameDist, 7);
      assert.deepEqual(ds.defaultConflation.rules, [], 'what the service gave it, not what was saved');
      assert.isFalse(ds.custom);
    });

    it('keeps the changes to a dataset that is not in the catalog now', async () => {
      await database.put('datasets', { id: 'not-loaded', updatedAt: 1, changes: { color: '#123456' } });

      const rapid = makeRapid();
      await rapid.initAsync();
      await rapid.startAsync();

      assert.isFalse(rapid.catalog.has('not-loaded'));
      assert.isDefined(await database.get('datasets', 'not-loaded'));
    });

    it('deletes a custom dataset: its record, and its place in the catalog and the menu', async () => {
      const rapid = makeRapid();
      await rapid.initAsync();

      const ds = new Rapid.RapidDataset(context, sample.customDataset);
      rapid.catalog.set(ds.id, ds);
      rapid.enableDatasets(ds.id);
      await rapid.saveDatasetSettings(ds);
      await rapid.deleteCustomDatasetAsync(ds.id);

      assert.isFalse(rapid.catalog.has('my-custom'));
      assert.isFalse(rapid.addedDatasetIDs.has('my-custom'));
      assert.isUndefined(await database.get('datasets', 'my-custom'));
    });

    it('tells the service about a custom dataset on a server, and when it\'s deleted', async () => {
      const registered = new Set();
      context.services = { esri: { registerDataset: ds => registered.add(ds.id), removeDataset: id => registered.delete(id) } };
      try {
        const rapid = makeRapid();
        await rapid.initAsync();
        const ds = new Rapid.RapidDataset(context, { id: 'user-roads', custom: true, serviceID: 'esri', sourceUrl: 'https://example.com/MapServer' });
        rapid.catalog.set(ds.id, ds);
        rapid.enableDatasets(ds.id);
        assert.isTrue(registered.has('user-roads'));
        assert.isNull(ds.dictionary);   // (the user makes the data mapping)

        await rapid.deleteCustomDatasetAsync(ds.id);
        assert.isFalse(registered.has('user-roads'));
      } finally {
        context.services = {};
      }
    });

    it('does not delete a dataset that the user did not add', async () => {
      const rapid = makeRapid();
      const ds = new Rapid.RapidDataset(context, sample.msBuildings);
      rapid.catalog.set(ds.id, ds);
      await rapid.deleteCustomDatasetAsync(ds.id);
      assert.isTrue(rapid.catalog.has('msBuildings'));
    });
  });


  // The lookup tables that data mappings use are kept in the DatabaseSystem `tables` store.
  describe('lookup tables', () => {
    let config, database;

    beforeEach(async () => {
      config = context.systems.config = new Rapid.ConfigSystem(context);   // (no files: there's no AssetSystem)
      database = new Rapid.DatabaseSystem(context);
      context.systems.database = database;
      await database.initAsync();
      await database.clear('tables');
    });

    afterEach(() => {
      delete context.systems.config;
      delete context.systems.database;
    });

    it('saves a table, tells who listens, and reads it back at startup', async () => {
      const rapid = new Rapid.RapidSystem(context);
      await rapid.initAsync();
      const changed = [];
      rapid.on('tablechange', tableID => changed.push(tableID));

      const table = new Rapid.RapidLookupTable('road_types', [['3', { highway: 'footway', footway: 'sidewalk' }]]);
      await rapid.saveTableAsync(table);
      assert.strictEqual(rapid.tables.get('road_types'), table);
      assert.deepEqual(changed, ['road_types']);

      const record = await database.get('tables', 'road_types');
      assert.deepEqual(record.rows, { 3: { highway: 'footway', footway: 'sidewalk' } });
      assert.isNumber(record.updatedAt);

      const next = new Rapid.RapidSystem(context);
      await next.initAsync();
      assert.deepEqual(next.tables.get('road_types').rows.get('3'), { highway: 'footway', footway: 'sidewalk' });
    });

    it('has the config\'s tables, which a user\'s table of the same ID takes the place of', async () => {
      const rapid = new Rapid.RapidSystem(context);
      await rapid.initAsync();
      config.merge({ assetID: 'test_tables', scopes: [{ scope: '*', tables: {
        'road_types': { rows: { 3: { highway: 'footway' } } },
        'other': { rows: {} }
      } }] });
      config.merge({ assetID: 'test_tables2', scopes: [{ scope: '*', tables: { 'other': null } }] });
      assert.deepEqual([...rapid.tables.keys()], ['road_types'], 'a later file can delete one');
      assert.deepEqual(rapid.tables.get('road_types').rows.get('3'), { highway: 'footway' });
      assert.isFalse(rapid.isUserTable('road_types'));

      await rapid.saveTableAsync(new Rapid.RapidLookupTable('road_types', [['3', { highway: 'path' }]]));
      assert.deepEqual(rapid.tables.get('road_types').rows.get('3'), { highway: 'path' });
      assert.isTrue(rapid.isUserTable('road_types'));

      await rapid.deleteTableAsync('road_types');
      assert.deepEqual(rapid.tables.get('road_types').rows.get('3'), { highway: 'footway' }, 'Rapid\'s own again');
    });

    it('tells who listens which of the config\'s tables changed', async () => {
      const tables = (assetID, tables) => ({ assetID, scopes: [{ scope: '*', tables }] });
      const rapid = new Rapid.RapidSystem(context);
      await rapid.initAsync();
      await rapid.startAsync();
      await rapid.saveTableAsync(new Rapid.RapidLookupTable('mine', [['3', { highway: 'path' }]]));
      const changed = [];
      rapid.on('tablechange', tableID => changed.push(tableID));

      config.merge(tables('first', { a: { rows: {} }, b: { rows: {} }, mine: { rows: {} } }));
      assert.deepEqual(changed.splice(0), ['a', 'b'], 'the user\'s own counts over the config\'s');
      config.merge(tables('second', { b: { rows: {} } }));
      assert.deepEqual(changed.splice(0), ['b']);
      config.remove('first');
      assert.deepEqual(changed.splice(0), ['a']);
    });

    it('skips a table that can\'t be used', async () => {
      const spyWarn = spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const rapid = new Rapid.RapidSystem(context);
        await rapid.initAsync();
        config.merge({ assetID: 'bad', scopes: [{ scope: '*', tables: { text: 'x', none: {}, good: { rows: {} } } }] });
        assert.deepEqual([...rapid.tables.keys()], ['good']);
        assert.strictEqual(spyWarn.mock.calls.length, 2);
      } finally {
        spyWarn.mockRestore();
      }
    });

    it('deletes a table', async () => {
      const rapid = new Rapid.RapidSystem(context);
      await rapid.initAsync();
      await rapid.saveTableAsync(new Rapid.RapidLookupTable('t'));
      const changed = [];
      rapid.on('tablechange', tableID => changed.push(tableID));

      await rapid.deleteTableAsync('t');
      assert.isFalse(rapid.tables.has('t'));
      assert.isUndefined(await database.get('tables', 't'));
      assert.deepEqual(changed, ['t']);

      await rapid.deleteTableAsync('t');
      assert.deepEqual(changed, ['t'], 'nothing to delete the second time');
    });

    it('renames a table of the user\'s, in the rules of the user\'s datasets too', async () => {
      const rapid = new Rapid.RapidSystem(context);
      await rapid.initAsync();
      config.merge({ assetID: 'test_tables', scopes: [{ scope: '*', tables: { 'rapids_own': { rows: { 3: { highway: 'footway' } } } } }] });
      await rapid.saveTableAsync(new Rapid.RapidLookupTable('road_types', [['3', { highway: 'path' }]]));

      const dictionaryOf = rows => {
        const dict = new Rapid.RapidDataDictionary(context);
        dict.transforms = rows.map((value, i) => ({ order: i, formula: value }));
        return dict;
      };
      const mine = new Rapid.RapidDataset(context, { id: 'my-sidewalks', custom: true, label: 'Mine' });
      mine.dictionary = dictionaryOf(['source', 'lookup( tables.road_types, source.kind )', 'lookup(tables.other, source.kind)']);
      const service = new Rapid.RapidDataset(context, { id: 'a-service', label: 'Service' });
      service.dictionary = dictionaryOf(['lookup(tables.road_types, source.kind)']);
      rapid.catalog.set(mine.id, mine);
      rapid.catalog.set(service.id, service);

      const changed = [];
      rapid.on('tablechange', tableID => changed.push(tableID));
      await rapid.renameTableAsync('road_types', 'path_types');

      assert.isFalse(rapid.tables.has('road_types'));
      assert.deepEqual(rapid.tables.get('path_types').rows.get('3'), { highway: 'path' });
      assert.isTrue(rapid.isUserTable('path_types'));
      assert.isUndefined(await database.get('tables', 'road_types'));
      assert.deepEqual((await database.get('tables', 'path_types')).rows, { 3: { highway: 'path' } });
      assert.sameMembers(changed, ['road_types', 'path_types']);

      assert.deepEqual(mine.dictionary.transforms.map(row => row.formula), ['source', 'lookup( tables.path_types, source.kind )', 'lookup(tables.other, source.kind)']);
      assert.deepEqual((await database.get('datasets', 'my-sidewalks')).dataset.dictionary.transforms.map(row => row.formula), mine.dictionary.transforms.map(row => row.formula), 'and saved');
      assert.deepEqual(service.dictionary.transforms.map(row => row.formula), ['lookup(tables.road_types, source.kind)'], 'a service\'s mapping stays as it is');

      // Not to an ID that another table has, Rapid's own too; and only a table of the user's
      await rapid.renameTableAsync('path_types', 'rapids_own');
      assert.isTrue(rapid.isUserTable('path_types'));
      assert.isFalse(rapid.isUserTable('rapids_own'));
      await rapid.renameTableAsync('rapids_own', 'mine_now');
      assert.isFalse(rapid.tables.has('mine_now'));
    });
  });

});
