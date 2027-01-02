import { describe, it, setSystemTime, spyOn } from 'bun:test';
import { assert } from 'chai';
import * as Rapid from '../../../modules/headless.js';


describe('RapidDataset', () => {
  const context = new Rapid.MockContext();
  context.systems = {
    assets:  new Rapid.AssetSystem(context),
    formulas: new Rapid.FormulaSystem(context),
    network: new Rapid.NetworkSystem(context),
    rapid:   new Rapid.RapidSystem(context),
    spatial: new Rapid.SpatialSystem(context)
  };


  it('constructs a RapidDataset object with minimal props', () => {
    const props = {
      id: 'test-dataset'
    };

    const result = new Rapid.RapidDataset(context, props);

    assert.equal(result.id, 'test-dataset');
    assert.equal(result.serviceID, '');
    assert.isFalse(result.conflated);
  });

  it('constructs a RapidDataset with full props', () => {
    const props = {
      id: 'full-dataset',
      serviceID: 'esri',
      conflated: true,
      color: '#ff0000',
      dataUsed: ['imagery'],
      label: 'Test Dataset',
      description: 'A test dataset',
      categories: new Set(['buildings'])
    };

    const result = new Rapid.RapidDataset(context, props);

    assert.equal(result.id, 'full-dataset');
    assert.equal(result.serviceID, 'esri');
    assert.isTrue(result.conflated);
    assert.equal(result.color, '#ff0000');
    assert.deepEqual(result.dataUsed, ['imagery']);
    assert.equal(result.label, 'Test Dataset');
    assert.equal(result.description, 'A test dataset');
    assert.isTrue(result.categories.has('buildings'));
  });

  it('saves which of a server\'s layers it comes from', () => {
    const sourceLayers = [{ id: 2, name: 'Primary Roads' }, { id: 8, name: 'Local Roads' }];
    const ds = new Rapid.RapidDataset(context, { id: 'roads', custom: true, serviceID: 'esri', sourceUrl: 'https://example.com/MapServer', sourceLayers });
    const copy = Rapid.RapidDataset.fromJSON(context, JSON.parse(JSON.stringify(ds.toJSON())));
    assert.deepEqual(copy.sourceLayers, sourceLayers);
    assert.deepEqual(new Rapid.RapidDataset(context, { id: 'file' }).sourceLayers, []);
  });

  it('uses provided thumbnailUrl', () => {
    const props = {
      id: 'thumbnail-test',
      thumbnailUrl: 'https://example.com/thumb.png'
    };

    const result = new Rapid.RapidDataset(context, props);
    assert.equal(result.thumbnailUrl, 'https://example.com/thumb.png');
  });

  it('returns label from getLabel', () => {
    const props = {
      id: 'label-test',
      label: 'My Label'
    };

    const result = new Rapid.RapidDataset(context, props);
    assert.equal(result.getLabel(), 'My Label');
  });

  it('returns description from getDescription', () => {
    const props = {
      id: 'desc-test',
      description: 'My Description'
    };

    const result = new Rapid.RapidDataset(context, props);
    assert.equal(result.getDescription(), 'My Description');
  });

  describe('toJSON', () => {
    it('writes real JSON types, and leaves out runtime state', () => {
      const ds = new Rapid.RapidDataset(context, { id: 'bool-test', conflated: true, custom: true, filtered: true });
      ds.dictionary = Rapid.RapidDataDictionary.fromJSON(context, { idField: 'a', transforms: [{ order: 0, formula: '{"a": source.a}' }] });
      const json = ds.toJSON();

      assert.strictEqual(json.conflated, true);
      assert.strictEqual(json.hidden, false);
      assert.notProperty(json, 'custom');
      assert.notProperty(json, 'filtered');
      assert.deepEqual(json.dictionary, { transforms: [{ order: 0, formula: '{"a": source.a}' }], idField: 'a' });
    });

    it('fills in conflation settings that a definition leaves out: no rules, and lines that join', () => {
      const ds = new Rapid.RapidDataset(context, { id: 'conflation-test', conflation: { showMatched: true } });
      assert.isTrue(ds.conflation.showMatched);
      assert.deepEqual(ds.conflation.rules, []);
      assert.isTrue(ds.conflation.joinEnds);
    });

    it('keeps the conflation settings it came with, apart from the current ones', () => {
      const rules = Rapid.matchRulesFor('roads');
      const ds = new Rapid.RapidDataset(context, { id: 'conflation-test', conflation: { rules: rules } });
      ds.conflation.rules[0].sameDist = 99;
      assert.deepEqual(ds.defaultConflation.rules, rules);
      assert.notProperty(ds.toJSON(), 'defaultConflation');

      // What a custom dataset is made from is what the user saved, not something to return to.
      const custom = new Rapid.RapidDataset(context, { id: 'custom-test', custom: true, conflation: { rules: rules } });
      assert.deepEqual(custom.conflation.rules, rules);
      assert.deepEqual(custom.defaultConflation.rules, []);
    });

    it('includes a copy of the conflation settings', () => {
      const ds = new Rapid.RapidDataset(context, { id: 'conflation-test' });
      ds.conflation.showMatched = true;
      ds.conflation.rules = Rapid.matchRulesFor('footways');
      ds.conflation.rules[0].sameDist = 5;
      const json = ds.toJSON();

      assert.isTrue(json.conflation.showMatched);
      assert.strictEqual(json.conflation.rules[0].sameDist, 5);
      json.conflation.rules[0].sameDist = 99;
      assert.strictEqual(ds.conflation.rules[0].sameDist, 5);   // a copy
    });

    it('says what manages the dataset, if it isn\'t the user', () => {
      const managedBy = props => new Rapid.RapidDataset(context, { id: 'test', ...props }).managedBy;
      assert.strictEqual(managedBy({ serviceID: 'esri' }), 'esri');
      assert.strictEqual(managedBy({ assetID: 'rapid_datasets', serviceID: 'esri' }), 'rapid_datasets');
      assert.strictEqual(managedBy({ assetID: 'rapid_datasets' }), 'rapid_datasets');
      assert.isNull(managedBy({ custom: true }));
      assert.isNull(managedBy({ custom: true, serviceID: 'esri' }));   // the user's own server
    });

    it('includes the clean settings, and a definition that leaves them out gets the defaults', () => {
      const ds = new Rapid.RapidDataset(context, { id: 'clean-test', clean: { minLineMeters: 0.5 } });
      assert.deepEqual(ds.clean, { mergeMeters: 0.1, minLineMeters: 0.5, minAreaMeters: 0.04, leaveOut: [], cutByStretch: false });
      const restored = Rapid.RapidDataset.fromJSON(context, ds.toJSON());
      assert.deepEqual(restored.clean, ds.clean);
      assert.deepEqual(new Rapid.RapidDataset(context, { id: 'no-clean' }).clean, { mergeMeters: 0.1, minLineMeters: 0.2, minAreaMeters: 0.04, leaveOut: [], cutByStretch: false });
    });
  });

  describe('fromJSON', () => {
    it('keeps whether a definition enables the dataset, unless it\'s the user\'s own', () => {
      const ds = new Rapid.RapidDataset(context, { id: 'a', enabled: true });
      assert.isTrue(ds.enabledByDefault);
      assert.isTrue(ds.toJSON().enabled);
      assert.isFalse(new Rapid.RapidDataset(context, { id: 'a', enabled: true, custom: true }).enabledByDefault);
      assert.notProperty(new Rapid.RapidDataset(context, { id: 'a' }).toJSON(), 'enabled');
    });

    it('round-trips a dataset through toJSON/fromJSON preserving types', () => {
      const original = new Rapid.RapidDataset(context, {
        id: 'roundtrip-test',
        color: '#ff0000',
        conflated: true,
        featured: false
      });
      original.conflation.showMatched = true;

      const restored = Rapid.RapidDataset.fromJSON(context, original.toJSON());

      assert.equal(restored.id, 'roundtrip-test');
      assert.equal(restored.color, '#ff0000');
      assert.isTrue(restored.conflated);
      assert.isFalse(restored.featured);
      assert.deepEqual(restored.conflation, original.conflation);
    });

    it('accepts real JSON types, as in asset files', () => {
      const json = {
        id: 'asset-test',
        conflated: true,
        hidden: false,
        idField: 'OBJECTID',
        dictionary: { transforms: [{ order: 1, formula: '{"highway": source.highway}' }] }
      };
      const ds = Rapid.RapidDataset.fromJSON(context, json);

      assert.isTrue(ds.conflated);
      assert.isFalse(ds.hidden);
      assert.deepEqual(ds.dictionary.transforms, [
        { order: 1, formula: '{"highway": source.highway}' }
      ]);
      assert.strictEqual(ds.idField, 'OBJECTID');
    });

    it('does not modify the object it is given', () => {
      const json = { id: 'keep-test', dictionary: { transforms: [{ order: 0, formula: '{"a": source.a}' }] } };
      Rapid.RapidDataset.fromJSON(context, json);
      assert.property(json, 'dictionary');
    });
  });

  describe('feature ids', () => {
    // A line feature with the given properties, `x` meters east of an arbitrary origin.
    function line(x, properties) {
      const lon = 10 + x * 0.00001;
      return { type: 'Feature', properties: properties, geometry: { type: 'LineString', coordinates: [[lon, 40], [lon, 40.001]] } };
    }

    // Loads features into the dataset, the way it loads a data file, and returns the loaded data.
    async function load(ds, features) {
      const spatial = context.systems.spatial;
      spatial.clearCache(ds.spatialID);
      await ds._gotData({ type: 'FeatureCollection', features: features }, '.geojson');
      return loaded(ds);
    }

    // The data in the dataset's cache
    function loaded(ds) {
      const all = { minX: -Infinity, minY: -Infinity, maxX: Infinity, maxY: Infinity };
      return context.systems.spatial.getItemsAtBox(ds.spatialID, all).map(item => item.contents);
    }

    // The data ID of the loaded data with the given `name` property.
    function idOf(data, name) {
      return data.find(d => d.properties.name === name)?.dataID;
    }

    it('idField is the dataset\'s own, before the one the data mapping\'s source named', () => {
      const ds = new Rapid.RapidDataset(context, { id: 'own', idField: 'OBJECTID' });
      ds.dictionary = Rapid.RapidDataDictionary.fromJSON(context, { idField: 'GID', transforms: [{ order: 0, formula: '{"ref": source.GID}' }] });
      assert.strictEqual(ds.idField, 'OBJECTID');
      assert.strictEqual(ds.toJSON().idField, 'OBJECTID');
    });

    it('fromJSON keeps the data mapping\'s `idField` as the dataset\'s own, so changing the mapping can\'t change it', () => {
      const ds = Rapid.RapidDataset.fromJSON(context, {
        id: 'named',
        dictionary: { idField: 'GID' }
      });
      assert.strictEqual(ds.idField, 'GID');
      ds.dictionary = null;
      assert.strictEqual(ds.idField, 'GID');
      assert.strictEqual(ds.toJSON().idField, 'GID');
      assert.strictEqual(Rapid.RapidDataset.fromJSON(context, ds.toJSON()).idField, 'GID');
    });

    it('a dataset that\'s being added picks its ID field from its data', async () => {
      const ds = new Rapid.RapidDataset(context, { id: 'picked' });
      context.systems.spatial.clearCache(ds.spatialID);
      const features = [line(0, { name: 'a', ObjectID: 7, id: 1 }), line(10, { name: 'b', ObjectID: 8, id: 1 })];
      await ds._gotData({ type: 'FeatureCollection', features: features }, '.geojson', undefined, { detectIDField: true });
      assert.strictEqual(ds.idField, 'ObjectID');
      assert.strictEqual(idOf(loaded(ds), 'a'), 'picked:7');
    });

    it('idField is the one the data mapping\'s source named, if any', () => {
      const ds = new Rapid.RapidDataset(context, { id: 'idfield' });
      assert.isUndefined(ds.idField);
      ds.dictionary = Rapid.RapidDataDictionary.fromJSON(context, { transforms: [{ order: 0, formula: 'source' }] });
      assert.isUndefined(ds.idField);
      ds.dictionary = Rapid.RapidDataDictionary.fromJSON(context, { idField: 'GID', transforms: [{ order: 0, formula: '{"ref": source.GID}' }] });
      assert.strictEqual(ds.idField, 'GID');
    });

    it('uses the ID field\'s value, so ids survive changes to the data', async () => {
      const ds = new Rapid.RapidDataset(context, { id: 'keyed' });
      ds.dictionary = Rapid.RapidDataDictionary.fromJSON(context, { idField: 'GID', transforms: [{ order: 0, formula: '{"ref": source.GID}' }] });
      const data = await load(ds, [line(0, { name: 'a', GID: 7 }), line(10, { name: 'b', GID: 'x-8' })]);
      assert.strictEqual(idOf(data, 'a'), 'keyed:7');
      assert.strictEqual(idOf(data, 'b'), 'keyed:x-8');
    });

    it('replaces `:` and `,` in the ID field\'s value', async () => {
      const ds = new Rapid.RapidDataset(context, { id: 'punct' });
      ds.dictionary = Rapid.RapidDataDictionary.fromJSON(context, { idField: 'GID', transforms: [{ order: 0, formula: '{"ref": source.GID}' }] });
      const data = await load(ds, [line(0, { name: 'a', GID: 'x:1,2' })]);
      assert.strictEqual(idOf(data, 'a'), 'punct:x_1_2');
    });

    it('the data can be found by its data ID', async () => {
      const ds = new Rapid.RapidDataset(context, { id: 'found' });
      const data = await load(ds, [line(0, { name: 'a' })]);
      const d = data[0];
      assert.strictEqual(d.props.spatialID, 'found');
      assert.strictEqual(context.systems.spatial.getData(d.dataID), d);
    });

    it('without an ID field, hashes the feature, so the same data always gets the same ids, in any order', async () => {
      const ds = new Rapid.RapidDataset(context, { id: 'hashed' });
      const first = await load(ds, [line(0, { name: 'a', width: 2 }), line(10, { name: 'b' })]);
      assert.match(idOf(first, 'a'), /^hashed:[0-9a-z]+$/);
      assert.notStrictEqual(idOf(first, 'a'), idOf(first, 'b'));

      const again = await load(ds, [line(10, { name: 'b' }), line(0, { width: 2, name: 'a' })]);
      assert.strictEqual(idOf(again, 'a'), idOf(first, 'a'));
      assert.strictEqual(idOf(again, 'b'), idOf(first, 'b'));
    });

    it('gives each feature its own id when ID values repeat, or features are identical', async () => {
      const ds = new Rapid.RapidDataset(context, { id: 'dupes' });
      ds.dictionary = Rapid.RapidDataDictionary.fromJSON(context, { idField: 'GID', transforms: [{ order: 0, formula: '{"ref": source.GID}' }] });
      const data = await load(ds, [
        line(0, { name: 'a', GID: 7 }),
        line(10, { name: 'b', GID: 7 }),    // same GID, different feature
        line(20, { name: 'c' }),            // no GID, so hashed
        line(20, { name: 'c' })             // identical to the one before
      ]);
      const ids = data.map(d => d.dataID);
      assert.lengthOf(ids, 4);
      assert.lengthOf(new Set(ids), 4);
      assert.include(ids, 'dupes:7');
    });

    it('numbers the parts of a multi-part feature, and only those', async () => {
      const ds = new Rapid.RapidDataset(context, { id: 'multi' });
      ds.dictionary = Rapid.RapidDataDictionary.fromJSON(context, { idField: 'GID', transforms: [{ order: 0, formula: '{"ref": source.GID}' }] });
      const multi = {
        type: 'Feature',
        properties: { GID: 'm1' },
        geometry: { type: 'MultiLineString', coordinates: [[[10, 40], [10, 40.001]], [[10.001, 40], [10.001, 40.001]]] }
      };
      const ids = (await load(ds, [multi])).map(d => d.dataID).sort();
      assert.deepEqual(ids, ['multi:m1:0', 'multi:m1:1']);
    });

    it('cleans each feature as it\'s loaded, without changing its id', async () => {
      const ds = new Rapid.RapidDataset(context, { id: 'cleaned' });
      const jog = { type: 'Feature', properties: { name: 'jog' }, geometry: { type: 'LineString', coordinates: [[10, 40], [10, 40.001], [10.0000001, 40.001], [10, 40.002]] } };
      const short = { type: 'Feature', properties: { name: 'short' }, geometry: { type: 'LineString', coordinates: [[10.01, 40], [10.01, 40.000001]] } };

      ds.clean = Rapid.cleanSettings({ mergeMeters: 0 });
      const raw = await load(ds, [jog, short]);
      assert.lengthOf(raw.find(d => d.properties.name === 'jog').asGeoJSON().geometry.coordinates, 4);

      ds.clean = Rapid.cleanSettings({ mergeMeters: 0.1, minLineMeters: 1 });
      const cleaned = await load(ds, [jog, short]);
      assert.lengthOf(cleaned, 1);   // the short line is left out
      assert.lengthOf(cleaned[0].asGeoJSON().geometry.coordinates, 3);   // the 1 cm jog is merged
      assert.strictEqual(idOf(cleaned, 'jog'), idOf(raw, 'jog'));
    });

    it('leaves out the features that a condition of Clean is true for, and the others keep their ids', async () => {
      const ds = new Rapid.RapidDataset(context, { id: 'leaving' });
      const features = [line(0, { name: 'a', status: 'retired' }), line(10, { name: 'b', status: 'active' }), line(20, { name: 'c' })];
      const all = await load(ds, features);

      ds.clean = Rapid.cleanSettings({ leaveOut: ['source.status == "retired"', 'source.name == "nope"'] });
      const kept = await load(ds, features);
      assert.deepEqual(kept.map(d => d.properties.name).sort(), ['b', 'c']);
      assert.strictEqual(idOf(kept, 'b'), idOf(all, 'b'));
      assert.strictEqual(idOf(kept, 'c'), idOf(all, 'c'));

      // The features it left out are kept by their properties, without their shapes, for the Clean step to try rules on
      assert.deepEqual(ds.excludedFeatures.map(d => d.properties.name), ['a']);
      assert.strictEqual(ds.excludedFeatures[0].dataID, idOf(all, 'a'));
      assert.isNull(ds.excludedFeatures[0].asGeoJSON().geometry);

      ds.clean = Rapid.cleanSettings();
      await load(ds, features);
      assert.lengthOf(ds.excludedFeatures, 0, 'a new load starts over');
    });

    it('cuts a line where the values of a field for stretches of it change, and names each piece by its stretch', async () => {
      const ds = new Rapid.RapidDataset(context, { id: 'cut', idField: 'GID' });
      ds.clean = Rapid.cleanSettings({ cutByStretch: true });
      const rules = [{ value: 'sidewalk', between: [0, 0.4] }, { value: 'crosswalk', between: [0.4, 1] }];
      const data = await load(ds, [line(0, { GID: 'g1', subclass_rules: rules })]);
      assert.deepEqual(data.map(d => d.dataID).sort(), ['cut:g1@0-0.4', 'cut:g1@0.4-1']);
      assert.deepEqual(JSON.parse(data.find(d => d.id === 'g1@0-0.4').properties.subclass_rules), [{ value: 'sidewalk' }]);
    });

    it('a part keeps its number when another part is left out', async () => {
      const ds = new Rapid.RapidDataset(context, { id: 'parts' });
      ds.clean = Rapid.cleanSettings({ minLineMeters: 1 });
      ds.dictionary = Rapid.RapidDataDictionary.fromJSON(context, { idField: 'GID', transforms: [{ order: 0, formula: '{"ref": source.GID}' }] });
      const multi = {
        type: 'Feature',
        properties: { GID: 'm1' },
        geometry: { type: 'MultiLineString', coordinates: [[[10, 40], [10, 40.000001]], [[10.001, 40], [10.001, 40.001]]] }
      };
      assert.deepEqual((await load(ds, [multi])).map(d => d.dataID), ['parts:m1:1']);
    });

    describe('with a scheduler', () => {
      // Runs each task in a task of its own, as the scheduler would in a later tick
      const scheduler = {
        schedule: fn => new Promise(resolve => {
          setTimeout(() => { fn(); resolve(); }, 0);
        }),
        timeRemaining: () => 0
      };
      const lines = Array.from({ length: 300 }, (_, i) => line(i, { name: `l${i}`, GID: i }));
      const fc = { type: 'FeatureCollection', features: lines };

      function makeDataset(id) {
        const ds = new Rapid.RapidDataset(context, { id: id });
        ds.dictionary = Rapid.RapidDataDictionary.fromJSON(context, { idField: 'GID', transforms: [{ order: 0, formula: '{"ref": source.GID}' }] });
        return ds;
      }

      it('makes the features as the scheduler has time, saying how far it has got', async () => {
        context.systems.scheduler = scheduler;
        try {
          const ds = makeDataset('sliced');
          const progress = [];
          await ds._gotData(fc, '.geojson', undefined, { onProgress: p => progress.push(p) });

          assert.lengthOf(loaded(ds), 300);
          assert.strictEqual(context.systems.spatial.getData('sliced:7').properties.name, 'l7');
          assert.deepEqual(progress[0], { stage: 'load', done: 0, total: 300, fraction: 0 });
          assert.deepEqual(progress.at(-1), { stage: 'load', done: 300, total: 300, fraction: 1 });
          const done = progress.map(p => p.done);
          assert.deepEqual(done, done.toSorted((a, b) => a - b));
        } finally {
          delete context.systems.scheduler;
        }
      });

      it('stops, and says so, when the load is cancelled or another one starts', async () => {
        context.systems.scheduler = scheduler;
        try {
          const ds = makeDataset('stopped');
          const loading = ds._gotData(fc, '.geojson');
          ds.cancelLoad();
          try {
            await loading;
            assert.fail('Promise was fulfilled but should have been rejected');
          } catch (err) {
            assert.strictEqual(err.name, 'AbortError');
          }
          assert.lengthOf(loaded(ds), 0);   // (its first slice hadn't run yet)

          // A load for an older generation stops before it makes anything
          try {
            await ds._gotData(fc, '.geojson', 0);
            assert.fail('Promise was fulfilled but should have been rejected');
          } catch (err) {
            assert.strictEqual(err.name, 'AbortError');
          }
          assert.lengthOf(loaded(ds), 0);
        } finally {
          delete context.systems.scheduler;
        }
      });
    });
  });


  describe('what a loaded feature keeps', () => {
    it('keeps its coordinates once, in its geometry, and gives its GeoJSON back whole', async () => {
      const ds = new Rapid.RapidDataset(context, { id: 'kept' });
      context.systems.spatial.clearCache(ds.spatialID);
      const feature = { type: 'Feature', properties: { name: 'a', kind: 'shed' }, geometry: { type: 'LineString', coordinates: [[10, 40], [10, 40.001]] } };
      await ds._gotData({ type: 'FeatureCollection', features: [feature] }, '.geojson');

      const d = context.systems.spatial.getAllItems(ds.spatialID)[0];
      assert.isNull(d.props.geojson.geometry);
      assert.deepEqual(d.properties, { name: 'a', kind: 'shed' });
      assert.deepEqual(d.asGeoJSON().geometry, feature.geometry);
      assert.deepEqual(d.geoms.parts[0].orig.coords, feature.geometry.coordinates);

      // A copy keeps its shape
      const copy = d.update({ selected: true });
      assert.strictEqual(copy.geoms, d.geoms);
      assert.deepEqual(copy.asGeoJSON().geometry, feature.geometry);
    });

    it('keeps property values as they were, when it shares a string for one that repeats', async () => {
      // (Which string a value is can't be told apart in JavaScript; the memory it saves was measured.)
      const ds = new Rapid.RapidDataset(context, { id: 'shared' });
      context.systems.spatial.clearCache(ds.spatialID);
      // (Parsed, as a file is: each value is a string of its own.)
      const text = JSON.stringify({ type: 'FeatureCollection', features: [0, 1].map(i => ({ type: 'Feature', properties: { id: i, kind: 'Residential' }, geometry: { type: 'Point', coordinates: [10 + i * 1e-4, 40] } })) });
      await ds._gotData(text, '.geojson');
      const data = context.systems.spatial.getAllItems(ds.spatialID);
      assert.lengthOf(data, 2);
      assert.strictEqual(data[0].properties.kind, 'Residential');
      assert.strictEqual(data[1].properties.kind, 'Residential');
    });
  });


  describe('loading where the map is', () => {
    const fc = { type: 'FeatureCollection', features: [
      { type: 'Feature', properties: { OBJECTID: 1 }, geometry: { type: 'Point', coordinates: [-75.28, 40.24] } },
      { type: 'Feature', properties: { OBJECTID: 2 }, geometry: { type: 'Point', coordinates: [-75.27, 40.25] } }
    ]};
    const lansdale = new Rapid.Extent([-75.3, 40.2], [-75.2, 40.3]);
    const albany = new Rapid.Extent([-123.2, 44.6], [-123.0, 44.7]);

    // A dataset whose file is in a stand-in `DatabaseSystem`
    function makeDataset(id, props = {}) {
      context.systems.database = {
        getFileAsync: () => Promise.resolve({ blob: new Blob([JSON.stringify(fc)]), extension: '.geojson', type: 'application/geo+json', size: 1 })
      };
      return new Rapid.RapidDataset(context, { id: id, sourceFileID: 'f1', idField: 'OBJECTID', ...props });
    }
    const settle = async ds => {
      for (let i = 0; i < 50 && ds.loadState === 'loading'; i++) {
        await new Promise(resolve => { setTimeout(resolve, 0); });
      }
    };

    it('loads a dataset whose extent the view reaches, or whose extent isn\'t known, once', async () => {
      try {
        const known = makeDataset('known', { extent: [[-75.29, 40.23], [-75.26, 40.26]] });
        known.loadIfInView(albany);
        assert.strictEqual(known.loadState, 'none');   // it's somewhere else

        known.loadIfInView(lansdale);
        assert.strictEqual(known.loadState, 'loading');
        await settle(known);
        assert.strictEqual(known.loadState, 'loaded');
        assert.lengthOf(context.systems.spatial.getAllItems(known.spatialID), 2);

        const unknown = makeDataset('unknown');
        unknown.loadIfInView(albany);
        await settle(unknown);
        assert.strictEqual(unknown.loadState, 'loaded');
        assert.deepEqual(unknown.extent.min, [-75.28, 40.24]);   // now it's known
        assert.deepEqual(unknown.toJSON().extent, [[-75.28, 40.24], [-75.27, 40.25]]);
      } finally {
        delete context.systems.database;
      }
    });

    it('keeps the extent and the feature count it learns with a custom dataset\'s saved definition', async () => {
      const rapid = context.systems.rapid;
      const saved = [];
      const save = rapid.saveDatasetSettings;
      rapid.saveDatasetSettings = ds => { const json = ds.toJSON(); saved.push([json.extent, json.featureCount]); return Promise.resolve(); };
      try {
        const ds = makeDataset('mine', { custom: true });
        rapid.catalog.set(ds.id, ds);
        ds.loadIfInView(lansdale);
        await settle(ds);
        assert.deepEqual(saved, [[[[-75.28, 40.24], [-75.27, 40.25]], 2]]);

        await ds.setupCustomDatasetAsync();   // the same again: nothing to save
        assert.lengthOf(saved, 1);

        const again = Rapid.RapidDataset.fromJSON(context, ds.toJSON());
        assert.isOk(again.extent.equals(ds.extent));
        assert.strictEqual(again.featureCount, 2);

        // One that was saved before datasets had a count saves it with the next load
        delete ds.featureCount;
        ds._savedCount = undefined;
        await ds.setupCustomDatasetAsync();
        assert.lengthOf(saved, 2);
      } finally {
        rapid.saveDatasetSettings = save;
        rapid.catalog.delete('mine');
        delete context.systems.database;
      }
    });

    it('is small if it\'s known to have few features, and Rapid loads it whole', async () => {
      try {
        const ds = makeDataset('few');
        assert.isFalse(ds.isSmall, 'not known until it loads');
        ds.loadIfInView(lansdale);
        await settle(ds);
        assert.strictEqual(ds.featureCount, 2);
        assert.isTrue(ds.isSmall);
      } finally {
        delete context.systems.database;
      }
      const make = props => new Rapid.RapidDataset(context, { id: 'x', sourceUrl: 'https://example.com/x.geojson', ...props });
      assert.isTrue(make({ featureCount: 20000 }).isSmall);
      assert.isFalse(make({ featureCount: 20001 }).isSmall);
      assert.isFalse(make({ featureCount: 5, serviceID: 'esri' }).isSmall, 'only what was in view is loaded');
    });

    it('tries a url that failed again later, a few times, but not a file', async () => {
      const spyError = spyOn(console, 'error').mockImplementation(() => {});
      let now = Date.now();
      try {
        const ds = new Rapid.RapidDataset(context, { id: 'down', sourceUrl: 'https://example.com/down.geojson' });
        let tries = 0;
        ds._streamAsync = () => { tries++; return Promise.reject(new Error('503')); };
        ds.loadIfInView(lansdale);
        await settle(ds);
        assert.strictEqual(ds.loadState, 'failed');
        assert.strictEqual(ds.loadProblem, 'retrying');
        ds.loadIfInView(lansdale);
        assert.strictEqual(tries, 1, 'not yet');

        for (let i = 0; i < 10; i++) {
          now += 120001;
          setSystemTime(new Date(now));
          ds.loadIfInView(lansdale);
          await settle(ds);
        }
        assert.strictEqual(tries, 6);
        assert.strictEqual(ds.loadProblem, 'failed');

        ds._streamAsync = () => Promise.resolve();
        await ds.setupCustomDatasetAsync();   // the user loads it again
        assert.isNull(ds.loadProblem);

        const file = makeDataset('gone');
        context.systems.database = { getFileAsync: () => Promise.resolve(undefined) };
        file.loadIfInView(lansdale);
        await settle(file);
        assert.strictEqual(file.loadProblem, 'failed');
      } finally {
        setSystemTime();
        spyError.mockRestore();
        delete context.systems.database;
      }
    });

    it('says what\'s wrong with a service\'s dataset, as the service knows it', () => {
      const ds = new Rapid.RapidDataset(context, { id: 'svc', serviceID: 'esri' });
      const services = context.services;
      try {
        context.services = {};
        assert.isNull(ds.loadProblem);
        context.services = { esri: { getLoads: id => (id === 'svc') ? { problem: 'retrying' } : undefined } };
        assert.strictEqual(ds.loadProblem, 'retrying');
      } finally {
        context.services = services;
      }
    });

    it('leaves a service\'s dataset to the service', () => {
      const ds = new Rapid.RapidDataset(context, { id: 'svc', serviceID: 'esri' });
      ds.loadIfInView(lansdale);
      assert.strictEqual(ds.loadState, 'none');
    });
  });


  describe('reading a GeoJSON file as a stream', () => {
    // (No WorkerSystem here: the stream's listeners run on the main thread.)
    const point = i => ({ type: 'Feature', properties: { OBJECTID: i, name: `p${i}` }, geometry: { type: 'Point', coordinates: [10 + i * 1e-4, 40] } });
    const blobOf = obj => new Blob([JSON.stringify(obj)], { type: 'application/geo+json' });

    it('makes every feature, a batch at a time, saying how much of the file it has read', async () => {
      const ds = new Rapid.RapidDataset(context, { id: 'streamed' });
      context.systems.spatial.clearCache(ds.spatialID);
      const fc = { type: 'FeatureCollection', features: Array.from({ length: 1700 }, (_, i) => point(i)) };
      const progress = [];
      await ds._streamAsync({ blob: blobOf(fc) }, ds._loadGeneration, { detectIDField: true, onProgress: p => progress.push(p) });

      const data = context.systems.spatial.getAllItems(ds.spatialID);
      assert.lengthOf(data, 1700);
      assert.strictEqual(ds.idField, 'OBJECTID');
      assert.strictEqual(context.systems.spatial.getData('streamed:1234').properties.name, 'p1234');
      assert.strictEqual(progress.at(-1).done, 1700);
      assert.strictEqual(progress.at(-1).fraction, 1);
      const fractions = progress.map(p => p.fraction);
      assert.deepEqual(fractions, fractions.toSorted((a, b) => a - b));
    });

    it('makes a file that isn\'t a FeatureCollection as it is', async () => {
      const ds = new Rapid.RapidDataset(context, { id: 'lone' });
      context.systems.spatial.clearCache(ds.spatialID);
      await ds._streamAsync({ blob: blobOf(point(7)) }, ds._loadGeneration);
      assert.lengthOf(context.systems.spatial.getAllItems(ds.spatialID), 1);
    });

    it('stops when the load is cancelled', async () => {
      const ds = new Rapid.RapidDataset(context, { id: 'stopped-stream' });
      context.systems.spatial.clearCache(ds.spatialID);
      const fc = { type: 'FeatureCollection', features: Array.from({ length: 1700 }, (_, i) => point(i)) };
      const loading = ds._streamAsync({ blob: blobOf(fc) }, ds._loadGeneration);
      ds.cancelLoad();
      try {
        await loading;
        assert.fail('Promise was fulfilled but should have been rejected');
      } catch (err) {
        assert.strictEqual(err.name, 'AbortError');
      }
      assert.isBelow(context.systems.spatial.getAllItems(ds.spatialID).length, 1700);
    });
  });


  describe('detectIDField', () => {
    const feature = properties => ({ type: 'Feature', properties: properties, geometry: { type: 'Point', coordinates: [0, 0] } });

    it('picks the first of the usual ID names, as the data spells it', () => {
      const features = [feature({ id: 'x', OBJECTID: 1, name: 'a' }), feature({ id: 'y', OBJECTID: 2, name: 'b' })];
      assert.strictEqual(Rapid.detectIDField(features), 'OBJECTID');
    });

    it('skips a name whose values repeat or are missing, for the next one', () => {
      assert.strictEqual(Rapid.detectIDField([feature({ OBJECTID: 1, fid: 'a' }), feature({ OBJECTID: 1, fid: 'b' })]), 'fid');
      assert.strictEqual(Rapid.detectIDField([feature({ OBJECTID: 1, fid: 'a' }), feature({ fid: 'b' })]), 'fid');
      assert.strictEqual(Rapid.detectIDField([feature({ OBJECTID: '', fid: 'a' }), feature({ OBJECTID: 2, fid: 'b' })]), 'fid');
    });

    it('only considers the usual names', () => {
      assert.isUndefined(Rapid.detectIDField([feature({ name: 'a', address: '1 Main' }), feature({ name: 'b', address: '2 Main' })]));
      assert.isUndefined(Rapid.detectIDField([]));
    });
  });


  describe('setupCustomDatasetAsync', () => {
    it('rejects for a dataset whose data comes from a service', () => {
      const ds = new Rapid.RapidDataset(context, { id: 'svc', serviceID: 'mapwithai' });
      return ds.setupCustomDatasetAsync()
        .then(() => assert.fail('Promise was fulfilled but should have been rejected'))
        .catch(err => assert.match(err.message, /not a custom source/i));
    });

    it('accepts a dataset without a serviceID, even if the user did not add it', () => {
      const ds = new Rapid.RapidDataset(context, { id: 'asset', assetID: 'my_datasets' });
      return ds.setupCustomDatasetAsync()
        .then(() => assert.fail('Promise was fulfilled but should have been rejected'))
        .catch(err => assert.match(err.message, /no source url or file/i));   // got past the service check
    });
  });
});
