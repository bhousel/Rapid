import { afterAll, afterEach, beforeAll, beforeEach, describe, it, mock, spyOn } from 'bun:test';
import { assert } from 'chai';
import * as Rapid from '../../../modules/headless.js';
import * as sample from './SchemaSystem.sample.js';


describe('SchemaSystem', () => {
  // Setup context..
  const context = new Rapid.MockContext();
  context.systems = {
    assets:    new Rapid.AssetSystem(context),
    config:    new Rapid.ConfigSystem(context),
    l10n:      new Rapid.LocalizationSystem(context),
    locations: new Rapid.LocationSystem(context),
    network:   new Rapid.NetworkSystem(context),
    urlhash:   new Rapid.UrlHashSystem(context)
  };

  // Setup mock asset data that ConfigSystem attempts to load at init time.
  const assets = context.systems.assets;
  assets._loaded.id_tagging_schema = { assetID: 'id_tagging_schema' };
  assets._loaded.rapid_config = { assetID: 'rapid_config' };
  assets._loaded.rapid_schema = { assetID: 'rapid_schema' };
  assets._loaded.rapid_style = { assetID: 'rapid_style' };

  // Setup mock asset data that LocalizationSystem attempts to load during initAsync.
  assets._loaded.languages = { languages: { en: { nativeName: 'English' } } };
  assets._loaded.locales = { locales: { en: { rtl: false } } };
  assets._loaded.territory_languages = { territoryLanguages: { us: ['en'] } };
  assets._loaded.l10n_core_en = { en: {} };
  assets._loaded.l10n_tagging_en = { en: {} };
  assets._loaded.l10n_imagery_en = { en: {} };
  assets._loaded.l10n_community_en = { en: {} };


  // Makes a SchemaSystem with a config of its own, with some inputs merged
  async function schemaWith(...inputs) {
    const ctx = new Rapid.MockContext();
    const config = new Rapid.ConfigSystem(ctx);
    const schema = new Rapid.SchemaSystem(ctx);
    ctx.systems = { ...context.systems, config, schema };
    await schema.initAsync();
    for (const input of inputs) {
      config.merge(input);
    }
    return schema;
  }


  // Test construction and startup of the system..
  describe('lifecycle', () => {
    describe('constructor', () => {
      it('constructs a SchemaSystem from a context', () => {
        const schema = new Rapid.SchemaSystem(context);
        assert.instanceOf(schema, Rapid.SchemaSystem);
        assert.strictEqual(schema.id, 'schema');
        assert.strictEqual(schema.context, context);
        assert.instanceOf(schema.requiredDependencies, Set);
        assert.instanceOf(schema.optionalDependencies, Set);
        assert.isTrue(schema.autoStart);
      });
    });

    describe('initAsync', () => {
      it('returns a promise to init', () => {
        const schema = new Rapid.SchemaSystem(context);
        const prom = schema.initAsync();
        assert.instanceOf(prom, Promise);
        return prom
          .then(() => assert.isTrue(true));
      });

      it('rejects if a dependency is missing', () => {
        const schema = new Rapid.SchemaSystem(context);
        schema.requiredDependencies.add('missing');
        const prom = schema.initAsync();
        assert.instanceOf(prom, Promise);
        return prom
          .then(() => assert.fail('Promise was fulfilled but should have been rejected'))
          .catch(err => assert.match(err, /cannot init/i));
      });

      it('sets addablePresetIDs, if present in the urlhash', () => {
        const urlhash = context.systems.urlhash;
        urlhash.initialHashParams.set('presets', 'one,two,three');

        const schema = new Rapid.SchemaSystem(context);
        const prom = schema.initAsync();
        assert.instanceOf(prom, Promise);
        return prom
          .then(() => {
            assert.deepEqual(schema.addablePresetIDs, new Set(['one', 'two', 'three']));
          })
          .finally(() => {
            urlhash.initialHashParams.delete('presets');
          });
      });

      it('inits without a ConfigSystem, with just the fallback presets', () => {
        const orig = context.systems.config;
        delete context.systems.config;

        const schema = new Rapid.SchemaSystem(context);
        const prom = schema.initAsync();
        assert.instanceOf(prom, Promise);
        return prom
          .then(() => assert.hasAllKeys(schema.getScope('*').presets, ['point', 'line', 'area', 'relation']))
          .finally(() => context.systems.config = orig);  // restore
      });
    });

    describe('startAsync', () => {
      it('returns a promise to start', () => {
        const schema = new Rapid.SchemaSystem(context);
        const prom = schema.initAsync().then(() => schema.startAsync());
        assert.instanceOf(prom, Promise);
        return prom
          .then(() => assert.isTrue(schema.started));
      });
    });

    describe('resetAsync', () => {
      it('returns a promise to reset', () => {
        const schema = new Rapid.SchemaSystem(context);
        const prom = schema.resetAsync();
        assert.instanceOf(prom, Promise);
        return prom
          .then(() => assert.isTrue(true));
      });
    });
  });


  // Test an already-constructed instance of the system..
  // The tests in here need to run serially, because we rely on being able to
  // merge multiple preset schemas into the SchemaSystem and then matching against them.
  describe.serial('methods', () => {
    const config = context.systems.config;
    const spySchemaChange = mock();
    let _schema;

    /** Replaces everything that was merged */
    function setConfig(...inputs) {
      for (const assetID of merged) config.remove(assetID);
      merged.clear();
      for (const input of inputs) merge(input);
      _schema._recentIDs = [];
    }

    const merged = new Set();
    function merge(input) {
      config.merge(input);
      merged.add(input.assetID);
    }

    beforeAll(() => {
      _schema = new Rapid.SchemaSystem(context);
      context.systems.schema = _schema;
      return _schema.initAsync()
        .then(() => _schema.startAsync())
        .then(() => _schema.on('schemachange', spySchemaChange));
    });

    describe('properties', () => {
      it('geometryTypes', () => {
        assert.deepEqual(_schema.geometryTypes, new Set(['point', 'vertex', 'line', 'area', 'relation']));
      });

      it('fieldTypes', () => {
        assert.instanceOf(_schema.fieldTypes, Set);
        // It might seem silly to test the field types this way, but if this list changes,
        // things in the user interface may break.  Do not add a new field type without
        // also adding a user interface component to support that field type.
        assert.hasAllKeys(_schema.fieldTypes, [
          'access', 'address', 'check', 'combo', 'cycleway', 'defaultCheck', 'email',
          'identifier', 'lanes', 'localized', 'roadspeed', 'roadheight', 'manyCombo',
          'multiCombo', 'networkCombo', 'number', 'onewayCheck', 'radio', 'restrictions',
          'semiCombo', 'structureRadio', 'tel', 'text', 'textarea', 'typeCombo', 'url',
          'wikidata', 'wikipedia'
        ]);
      });

      it('presets', () => {
        assert.instanceOf(_schema.getScope('osm').presets, Map);
      });

      it('fields', () => {
        assert.instanceOf(_schema.getScope('osm').fields, Map);
      });

      it('categories', () => {
        assert.instanceOf(_schema.getScope('osm').categories, Map);
      });

      it('universal', () => {
        assert.instanceOf(_schema.getScope('osm').universal, Map);
      });

      it('defaults', () => {
        assert.instanceOf(_schema.getScope('osm').defaults, Map);
        assert.hasAllKeys(_schema.getScope('osm').defaults, ['point', 'vertex', 'line', 'area', 'relation']);
      });

      it('matchIndex', () => {
        assert.instanceOf(_schema.getScope('osm').matchIndex, Map);
        assert.hasAllKeys(_schema.getScope('osm').matchIndex, ['point', 'vertex', 'line', 'area', 'relation']);
      });
    });


    describe('configchange', () => {
      describe('merge add', () => {
        const orig = console.warn;

        beforeAll(() => {
          console.warn = () => {};   // temporarily silence the warning
          spySchemaChange.mockClear();  // reset call count
          context.systems.locations.mergeCustomGeoJSON(sample.surfCityNJ);
          merge(sample.addSurfData);
        });

        afterAll(() => {
          console.warn = orig;  // restore console.warn
        });

        it('emits schemachange after merging', () => {
          assert.lengthOf(spySchemaChange.mock.calls, 1);   // schemachange emitted once
        });

        describe('fields', () => {
          it('adds a new field', () => {
            const surfField = _schema.getScope('osm').fields.get('surf/type');
            assert.instanceOf(surfField, Rapid.Field);
            assert.deepInclude(surfField.props, {
              assetID: 'add-surf-data',
              id: 'surf/type',
              label: 'Surf Type',
              key: 'surf:type',
              type: 'combo'
            });
          });

          it('ignores unrecognized field types', () => {
            assert.isUndefined(_schema.getScope('osm').fields.get('weather'));
          });
        });

        describe('presets', () => {
          it('adds a new preset', () => {
            const surfPreset = _schema.getScope('osm').presets.get('amenity/shop/surf');
            assert.instanceOf(surfPreset, Rapid.Preset);
            assert.deepInclude(surfPreset.props, {
              assetID: 'add-surf-data',
              id: 'amenity/shop/surf',
              name: 'Surf Shop'
            });
          });

          it('rewrites icon names from iD- to rapid-', () => {
            const surfPreset = _schema.getScope('osm').presets.get('amenity/shop/surf');
            assert.deepEqual(surfPreset.props.icon, 'rapid-surfing');
          });

          it('references merged fields', () => {
            const surfPreset = _schema.getScope('osm').presets.get('amenity/shop/surf');
            const fields = surfPreset.fields();
            const scope = _schema.getScope('osm');
            assert.deepEqual(fields, [ scope.fields.get('name'), scope.fields.get('surf/type') ]);
          });

          it('references merged morefields', () => {
            const surfPreset = _schema.getScope('osm').presets.get('amenity/shop/surf');
            const fields = surfPreset.moreFields();
            const scope = _schema.getScope('osm');
            assert.deepEqual(fields, [ scope.fields.get('board/type') ]);
          });
        });

        describe('categories', () => {
          it('adds a new category', () => {
            const surfCategory = _schema.getScope('osm').categories.get('category-surfing');
            assert.instanceOf(surfCategory, Rapid.Category);
            assert.deepInclude(surfCategory.props, {
              assetID: 'add-surf-data',
              id: 'category-surfing',
              name: 'Surf Features'
            });
          });

          it('rewrites icon names from iD- to rapid-', () => {
            const surfCategory = _schema.getScope('osm').categories.get('category-surfing');
            assert.deepEqual(surfCategory.props.icon, 'rapid-surfing');
          });

          it('references merged presets, ignores unknown presets', () => {
            const surfCategory = _schema.getScope('osm').categories.get('category-surfing');
            const presets = surfCategory.presets;
            assert.deepEqual(presets, [ _schema.getScope('osm').presets.get('amenity/shop/surf') ]);
          });
        });

        describe('defaults', () => {
          it('adds itemIDs to the specified Sets', () => {
            const expected = ['amenity/shop/surf', 'club/surf'];
            assert.containsAllKeys(_schema.getScope('osm').defaults.get('point'), expected);
            assert.containsAllKeys(_schema.getScope('osm').defaults.get('area'), expected);
          });
          it('ignores invalid geometry types', () => {
            assert.isUndefined(_schema.getScope('osm').defaults.get('dummy'));
          });
        });

        describe('locations', () => {
          it('resolved custom locations on fields', () => {
            const surfField = _schema.getScope('osm').fields.get('surf/type');
            assert.deepEqual(surfField.props.locationSetID, '+[surf-city-nj.geojson]');
          });

          it('resolved custom locations on presets', () => {
            const surfPreset = _schema.getScope('osm').presets.get('amenity/shop/surf');
            assert.deepEqual(surfPreset.props.locationSetID, '+[surf-city-nj.geojson]');
          });

          it('resolved custom locations on fields', () => {
            const surfCategory = _schema.getScope('osm').categories.get('category-surfing');
            assert.deepEqual(surfCategory.props.locationSetID, '+[surf-city-nj.geojson]');
          });
        });
      });


      describe('merge update', () => {
        beforeAll(() => {
          spySchemaChange.mockClear();  // reset call count
          context.systems.locations.mergeCustomGeoJSON(sample.surfCityNC);
          merge(sample.updateSurfData);
        });

        it('emits schemachange after merging', () => {
          assert.lengthOf(spySchemaChange.mock.calls, 1);   // schemachange emitted once
        });

        describe('fields', () => {
          it('updates an existing field', () => {
            const surfField = _schema.getScope('osm').fields.get('surf/type');
            assert.instanceOf(surfField, Rapid.Field);
            assert.deepInclude(surfField.props, {
              assetID: 'update-surf-data',  // new assetID
              id: 'surf/type',
              label: 'Surfing Type',  // new name
              key: 'surf:type',
              type: 'combo'
            });
          });
        });

        describe('presets', () => {
          it('updates an existing preset', () => {
            const surfPreset = _schema.getScope('osm').presets.get('amenity/shop/surf');
            assert.instanceOf(surfPreset, Rapid.Preset);
            assert.deepInclude(surfPreset.props, {
              assetID: 'update-surf-data',  // new assetID
              id: 'amenity/shop/surf',
              name: 'Surfing Shop'   // new name
            });
          });
        });

        describe('categories', () => {
          it('updates an existing category', () => {
            const scope = _schema.getScope('osm');
            const surfCategory = scope.categories.get('category-surfing');
            assert.instanceOf(surfCategory, Rapid.Category);
            assert.deepInclude(surfCategory.props, {
              assetID: 'update-surf-data',   // new assetID
              id: 'category-surfing',
              name: 'Surfing Features'  // new name
            });
          });

          it('references merged presets, ignores unknown presets', () => {
            const scope = _schema.getScope('osm');
            const surfCategory = scope.categories.get('category-surfing');
            const presets = surfCategory.presets;
            assert.deepEqual(presets, [
              scope.presets.get('amenity/shop/surf'),
              scope.presets.get('club/surf')   // newly added
            ]);
          });
        });

        describe('locations', () => {
          it('resolved custom locations on fields', () => {
            const surfField = _schema.getScope('osm').fields.get('surf/type');
            assert.deepEqual(surfField.props.locationSetID, '+[surf-city-nc.geojson,surf-city-nj.geojson]');
          });

          it('resolved custom locations on presets', () => {
            const surfPreset = _schema.getScope('osm').presets.get('amenity/shop/surf');
            assert.deepEqual(surfPreset.props.locationSetID, '+[surf-city-nc.geojson,surf-city-nj.geojson]');
          });

          it('resolved custom locations on fields', () => {
            const surfCategory = _schema.getScope('osm').categories.get('category-surfing');
            assert.deepEqual(surfCategory.props.locationSetID, '+[surf-city-nc.geojson,surf-city-nj.geojson]');
          });
        });
      });

      describe('merge delete', () => {
        beforeAll(() => {
          spySchemaChange.mockClear();  // reset call count
          merge(sample.deleteSurfData);
        });

        it('emits schemachange after merging', () => {
          assert.lengthOf(spySchemaChange.mock.calls, 1);   // schemachange emitted once
        });

        describe('fields', () => {
          it('deletes an existing fieldID', () => {
            assert.isUndefined(_schema.getScope('osm').fields.get('board/type'));
          });

          it(`deletes wildcard fieldIDs containing '?'`, () => {
            assert.isUndefined(_schema.getScope('osm').fields.get('field/foo1'));
            assert.isUndefined(_schema.getScope('osm').fields.get('field/foo2'));
          });

          it(`deletes wildcard fieldIDs containing '*'`, () => {
            assert.isUndefined(_schema.getScope('osm').fields.get('field/ban'));
            assert.isUndefined(_schema.getScope('osm').fields.get('field/bun'));
          });
        });

        describe('presets', () => {
          it('deletes an existing presetID', () => {
            assert.isUndefined(_schema.getScope('osm').presets.get('club/surf'));
          });

          it(`deletes wildcard presetIDs containing '?'`, () => {
            assert.isUndefined(_schema.getScope('osm').presets.get('preset/foo1'));
            assert.isUndefined(_schema.getScope('osm').presets.get('preset/foo2'));
          });

          it(`deletes wildcard presetIDs containing '*'`, () => {
            assert.isUndefined(_schema.getScope('osm').presets.get('preset/ban'));
            assert.isUndefined(_schema.getScope('osm').presets.get('preset/bun'));
          });
        });

        describe('categories', () => {
          it('deletes an existing categoryID', () => {
            assert.isUndefined(_schema.getScope('osm').categories.get('category-shopping'));
          });

          it(`deletes wildcard categoryIDs containing '?'`, () => {
            assert.isUndefined(_schema.getScope('osm').categories.get('category-foo1'));
            assert.isUndefined(_schema.getScope('osm').categories.get('category-foo2'));
          });

          it(`deletes wildcard categoryIDs containing '*'`, () => {
            assert.isUndefined(_schema.getScope('osm').categories.get('category-ban'));
            assert.isUndefined(_schema.getScope('osm').categories.get('category-bun'));
          });
        });
      });


      describe('merge formulas', () => {
        let count = 0;
        const mergeFormulas = (props) => merge({ assetID: `formula-data-${++count}`, scopes: [{ scope: 'osm', formulas: props }] });

        it('says that what counts as an area changed, for the formulas about that', () => {
          const before = _schema.areaGeneration;
          mergeFormulas({ surface_paved: 'tags.surface == "asphalt"' });
          assert.strictEqual(_schema.areaGeneration, before);
          mergeFormulas({ areakeys_force_true: 'tags.highway == "elevator"' });
          assert.strictEqual(_schema.areaGeneration, before + 1);
          mergeFormulas({ surface_paved: null, areakeys_force_true: null });
        });
      });
    });   // configchange


    describe('updatedAsync', () => {
      const makeInput = () => ({
        assetID: 'many',
        scopes: [{
          scope: 'osm',
          fields: { kind: { key: 'kind', type: 'combo' } },
          presets: Object.assign(
            { point: { name: 'Not the fallback', tags: {} }, 'barrier/old*': null },
            Object.fromEntries(Array.from({ length: 600 }, (_, i) => [
              `barrier/b${i}`, { name: `B${i}`, icon: 'iD-fence', tags: { barrier: `b${i}` }, geometry: ['line'], locationSet: { include: ['us'] } }
            ]))
          )
        }]
      });
      const old = { assetID: 'old', assetVersion: '1', scopes: [{ scope: 'osm', presets: { 'barrier/old1': { name: 'Old', tags: { barrier: 'old' }, geometry: ['line'] } } }] };
      let scheduler, schema, changes;
      const mergeInto = (system, input) => system.context.systems.config.merge(input);

      /** What's in the schema, in order */
      const contents = system => [...system.getScope('osm').presets].map(([id, preset]) => [id, preset.props]);

      beforeEach(async () => {
        scheduler = context.systems.scheduler = new Rapid.SchedulerSystem(context);
        schema = await schemaWith(old);
        await schema.startAsync();
        await runTasks();   // the search index
        changes = 0;
        schema.on('schemachange', () => changes++);
      });

      afterEach(() => {
        scheduler.cancelAllIdleTasks();
        delete context.systems.scheduler;
      });

      /** Runs the idle tasks one at a time, and those that they queue, until there are none */
      const runTasks = async onTask => {
        while (scheduler._idleQueue.length) {
          const task = scheduler._idleQueue.shift();
          onTask?.();
          try {
            task.fn();
            task.resolve();
          } catch (err) {
            task.reject(err);
          }
          await new Promise(resolve => { setImmediate(resolve); });
        }
      };

      it('gives the same schema as if it was all there at startup', async () => {
        const expected = await schemaWith(old, makeInput());   // (it isn't started)
        await runTasks();

        mergeInto(schema, makeInput());
        const done = schema.updatedAsync();
        await runTasks();
        await done;
        assert.isAtLeast(contents(schema).length, 600);
        assert.deepEqual(contents(schema), contents(expected));
        assert.isFalse(schema.getScope('osm').presets.has('barrier/old1'));
        assert.strictEqual(schema.getScope('osm').presets.get('barrier/b599').props.locationSetID, '+[Q30]');
        assert.isTrue(schema.getScope('osm').fields.has('kind'));
      });

      it('makes the presets over several tasks, and adds them all in the last one', async () => {
        const now = performance.now;
        let time = 0;
        let tasks = 0;
        performance.now = () => (time += 100);   // each batch takes longer than a slice
        try {
          mergeInto(schema, makeInput());
          const done = schema.updatedAsync();
          await runTasks(() => {
            if (changes) return;   // it's merged, this is the search index
            tasks++;
            assert.isFalse(schema.getScope('osm').presets.has('barrier/b0'));
            assert.isTrue(schema.getScope('osm').presets.has('barrier/old1'));
          });
          await done;
        } finally {
          performance.now = now;
        }
        assert.strictEqual(tasks, 4);     // 3 batches, and the change
        assert.strictEqual(changes, 1);
        assert.isTrue(schema.getScope('osm').presets.has('barrier/b599'));
      });

      it('is there at once without a scheduler, or for a small change', async () => {
        mergeInto(schema, { assetID: 'small', scopes: [{ scope: 'osm', presets: { small: { name: 'Small', tags: { a: 'b' }, geometry: ['line'] } } }] });
        assert.strictEqual(changes, 1);
        assert.isTrue(schema.getScope('osm').presets.has('small'));

        delete context.systems.scheduler;
        delete schema.context.systems.scheduler;
        mergeInto(schema, makeInput());
        assert.strictEqual(changes, 2);
        assert.isTrue(schema.getScope('osm').presets.has('barrier/b599'));
        await schema.updatedAsync();
      });

      it('counts what is in the config now, when it changes while the presets are being made', async () => {
        mergeInto(schema, makeInput());
        const done = schema.updatedAsync();
        const input = makeInput();
        input.scopes[0].presets['barrier/b0'].name = 'Newer';
        mergeInto(schema, input);
        await runTasks();
        await done;
        assert.strictEqual(changes, 1, 'the older one stopped');
        assert.strictEqual(schema.getScope('osm').presets.get('barrier/b0').props.name, 'Newer');
        assert.isTrue(schema.getScope('osm').presets.has('barrier/b599'));

        mergeInto(schema, { ...makeInput(), assetVersion: '2' });
        schema.context.systems.config.remove('many');
        await runTasks();
        await schema.updatedAsync();
        assert.sameMembers([...schema.getScope('osm').presets.keys()], ['barrier/old1']);
      });
    });


    describe('what it makes', () => {
      const preset = name => ({ name: name, tags: { shop: name }, geometry: ['point'] });
      const input = (assetID, props) => ({ assetID: assetID, scopes: [{ scope: 'osm', ...props }] });

      it('keeps what was made from an item that did not change', async () => {
        const schema = await schemaWith(input('a', { presets: { one: preset('one'), two: preset('two') } }));
        const { config } = schema.context.systems;
        const scope = schema.getScope('osm');
        const one = scope.presets.get('one');
        const two = scope.presets.get('two');
        config.merge(input('b', { presets: { two: preset('other') } }));
        assert.strictEqual(schema.getScope('osm'), scope, 'and the scope stays the same object');
        assert.strictEqual(scope.presets.get('one'), one);
        assert.strictEqual(scope.presets.get('two').props.name, 'other');
        config.remove('b');
        assert.strictEqual(scope.presets.get('two'), two);
      });

      it('skips an item that can\'t be used, with a warning', async () => {
        const spyWarn = spyOn(console, 'warn').mockImplementation(() => {});
        try {
          const schema = await schemaWith(input('a', {
            presets: {
              icon: { ...preset('a'), icon: 5 },
              name: { ...preset('a'), name: 5 },
              tags: { ...preset('a'), tags: 'shop=a' },
              terms: { ...preset('a'), terms: 'a,b' },
              good: preset('good')
            },
            categories: { members: { name: 'A', members: 'good' } }
          }));
          const skipped = spyWarn.mock.calls.map(([message]) => message);
          assert.lengthOf(skipped, 5);
          for (const key of ['icon', 'name', 'tags', 'terms', 'members']) {
            assert.isTrue(skipped.some(message => message.includes(`"${key}"`)), key);
          }
          assert.sameMembers([...schema.getScope('osm').presets.keys()], ['good']);
          assert.strictEqual(schema.getScope('osm').categories.size, 0);
        } finally {
          spyWarn.mockRestore();
        }
      });

      it('leaves the input as it was', async () => {
        const data = input('a', { presets: { address: { ...preset('a'), icon: 'iD-a', locationSet: { include: ['us'] } } } });
        const before = structuredClone(data);
        const schema = await schemaWith(data);
        assert.strictEqual(schema.getScope('osm').presets.get('address').props.icon, 'maki-circle-stroked');
        assert.deepEqual(data, before);
      });

      it('can\'t replace or remove the fallback presets', async () => {
        const schema = await schemaWith({ assetID: 'a', scopes: [{ scope: '*', presets: { point: preset('mine'), area: null, other: preset('other') } }] });
        const common = schema.getScope('*');
        assert.hasAllKeys(common.presets, ['point', 'line', 'area', 'relation', 'other']);
        assert.strictEqual(common.presets.get('point').props.name, 'Point');
      });

      it('replaces a list of defaults, and a tag to discard can be removed', async () => {
        const schema = await schemaWith(
          input('a', { defaults: { point: ['a', 'point', 'b'], line: ['c'] }, discarded: { created_by: true, source: true } }),
          input('b', { defaults: { point: ['d'], line: null }, discarded: { source: null } })
        );
        const scope = schema.getScope('osm');
        assert.deepEqual([...scope.defaults.get('point')], ['d']);
        assert.deepEqual([...scope.defaults.get('line')], []);
        assert.deepEqual(scope.discarded, { created_by: true });
      });
    });


    describe('getScope collections', () => {
      it('gets a preset by its presetID from scope.presets', () => {
        const result = _schema.getScope('osm').presets.get('amenity/shop/surf');
        assert.instanceOf(result, Rapid.Preset);
        assert.deepEqual(result.id, 'amenity/shop/surf');
      });

      it('gets a category by its categoryID from scope.categories', () => {
        const result = _schema.getScope('osm').categories.get('category-surfing');
        assert.instanceOf(result, Rapid.Category);
        assert.deepEqual(result.id, 'category-surfing');
      });

      it('returns undefined for unknown IDs', () => {
        assert.isUndefined(_schema.getScope('osm').presets.get('invalid'));
        assert.isUndefined(_schema.getScope('osm').categories.get('invalid'));
      });

      it('gets a field by its fieldID from scope.fields', () => {
        const result = _schema.getScope('osm').fields.get('surf/type');
        assert.instanceOf(result, Rapid.Field);
        assert.deepEqual(result.id, 'surf/type');
      });

      it('returns undefined for unknown fieldID', () => {
        assert.isUndefined(_schema.getScope('osm').fields.get('invalid'));
      });
    });


    describe('search', () => {
      beforeAll(() => {
        setConfig(sample.searchData);   // instead of the surf data
      });

      it('returns nothing if no query', () => {
        assert.deepEqual(_schema.search(), []);
      });

      it('returns nothing if no geometries', () => {
        assert.deepEqual(_schema.search('resid'), []);
      });

      it('scores exact primary match above fuzzy primary match', () => {
        const results = _schema.search('park', ['area']);
        // console.log(`\nsearch for 'park'`);
        // console.log(results);
        assert.lengthOf(results, 2);

        assert.strictEqual(results[0].id, 'leisure/park');   // "Park"
        assert.deepEqual(results[0].terms, ['park']);
        assert.deepEqual(results[0].match.park, ['primary']);
        assert.isAbove(results[0].score, 50);   // exact primary match has high score

        assert.strictEqual(results[1].id, 'amenity/parking');  // "Parking"
        assert.deepEqual(results[1].terms, ['parking']);
        assert.deepEqual(results[1].match.parking, ['primary']);
        assert.isBelow(results[1].score, 10);   // fuzzy match has low score
      });

      it('scores exact alternate match above fuzzy primary match', () => {
        const results = _schema.search('sand', ['point']);
        // console.log(`\nsearch for 'sand'`);
        // console.log(results);
        assert.lengthOf(results, 2);

        assert.strictEqual(results[0].id, 'amenity/shop/surf');   // "Surf Shop"
        assert.deepEqual(results[0].terms, ['sand']);
        assert.deepEqual(results[0].match.sand, ['alternate']);
        assert.isBelow(results[0].score, 50);   // exact alternate match has medium score
        assert.isAbove(results[0].score, 10);

        assert.strictEqual(results[1].id, 'amenity/grit_bin');  // "Sandpit"
        assert.deepEqual(results[1].terms, ['sandpit']);
        assert.deepEqual(results[1].match.sandpit, ['primary']);
        assert.isBelow(results[1].score, 10);   // fuzzy match has low score
      });

      it('returns alternate matches in correct order', () => {
        const results = _schema.search('gri', 'point');
        // console.log(`\nsearch for 'gri'`);
        // console.log(results);
        assert.lengthOf(results, 3);

        assert.strictEqual(results[0].id, 'amenity/bbq');
        assert.deepEqual(results[0].terms, ['grill']);
        assert.deepEqual(results[0].match.grill, ['primary']);

        assert.strictEqual(results[1].id, 'amenity/grit_bin');
        assert.deepEqual(results[1].terms, ['grit']);
        assert.deepEqual(results[1].match.grit, ['alternate']);

        assert.strictEqual(results[2].id, 'leisure/pitch/american_football');
        assert.deepEqual(results[2].terms, ['gridiron']);
        assert.deepEqual(results[2].match.gridiron, ['alternate']);
      });

      it('preserves diacritics in the query, allowing for exact diacritic matches', () => {
        const results = _schema.search('ğṝȁ', 'area');
        // console.log(`\nsearch for 'ğṝȁ'`);
        // console.log(results);
        assert.lengthOf(results, 1);

        assert.strictEqual(results[0].id, 'landuse/grass2');
        assert.deepEqual(results[0].terms, ['ğṝȁß']);
        assert.deepEqual(results[0].match.ğṝȁß, ['primary']);
      });

      it('matches diacritic-folded terms as alternate matches', () => {
        const results = _schema.search('grass', 'area');
        // console.log(`\nsearch for 'grass'`);
        // console.log(results);
        assert.lengthOf(results, 3);

        assert.strictEqual(results[0].id, 'landuse/grass1');    // name: "Grass"
        assert.deepEqual(results[0].terms, ['grass']);
        assert.deepEqual(results[0].match.grass, ['primary']);
        assert.isAbove(results[0].score, 50);       // exact match has high score

        assert.strictEqual(results[1].id, 'landuse/grass2');    // name: "Ğṝȁß"
        assert.deepEqual(results[1].terms, ['grass']);
        assert.deepEqual(results[1].match.grass, ['alternate']);
        assert.isBelow(results[1].score, 50);

        assert.strictEqual(results[2].id, 'leisure/park');    // name: "Park", terms includes "grass"
        assert.deepEqual(results[2].terms, ['grass']);
        assert.deepEqual(results[2].match.grass, ['alternate']);
        assert.isBelow(results[2].score, 50);
      });

      it('filtered results must be valid for geometries requested', () => {
        const results = _schema.search('sand', ['point', 'area']);
        // console.log(`\nsearch for 'sand'`);
        // console.log(results);
        assert.lengthOf(results, 1);
        // no "Grit Bin" - it only supports "point" and not "area"

        assert.strictEqual(results[0].id, 'amenity/shop/surf');
        assert.deepEqual(results[0].terms, ['sand']);
        assert.deepEqual(results[0].match.sand, ['alternate']);
      });

      it('filtered results must be valid at location requested', () => {
        const results = _schema.search('sand', ['point'], [-75.1638, 39.9526]);
        // console.log(`\nsearch for 'sand'`);
        // console.log(results);
        assert.lengthOf(results, 1);
        // no "Surf Shop" - it is not supported at the given location

        assert.strictEqual(results[0].id, 'amenity/grit_bin');  // "Sandpit"
        assert.deepEqual(results[0].terms, ['sandpit']);
        assert.deepEqual(results[0].match.sandpit, ['primary']);
      });


      it('excludes presets with searchable: false', () => {
        const results = _schema.search('excluded', 'point');
        // console.log(`\nsearch for 'excluded'`);
        // console.log(results);
        assert.isEmpty(results);
      });

      it('builds the search index if it isn\'t ready', () => {
        const scope = _schema.getScope('osm');
        scope.searchIndexes.clear();
        scope.currSearchIndex = null;
        scope.searchBuild = null;

        const results = _schema.search('park', ['area']);
        assert.strictEqual(results[0].id, 'leisure/park');
        assert.instanceOf(scope.currSearchIndex, Object);
        assert.isNull(scope.searchBuild);
      });

    });  // search


    describe('getFallback', () => {
      it('gets the fallback point Preset', () => {
        const result = _schema.getFallback('point');
        assert.instanceOf(result, Rapid.Preset);
        assert.deepEqual(result.id, 'point');
        assert.isTrue(result.isFallback());
      });

      it('returns the fallback point Preset for vertex', () => {
        const result = _schema.getFallback('vertex');
        assert.instanceOf(result, Rapid.Preset);
        assert.deepEqual(result.id, 'point');
        assert.isTrue(result.isFallback());
      });

      it('gets the fallback line Preset', () => {
        const result = _schema.getFallback('line');
        assert.instanceOf(result, Rapid.Preset);
        assert.deepEqual(result.id, 'line');
        assert.isTrue(result.isFallback());
      });

      it('gets the fallback area Preset', () => {
        const result = _schema.getFallback('area');
        assert.instanceOf(result, Rapid.Preset);
        assert.deepEqual(result.id, 'area');
        assert.isTrue(result.isFallback());
      });

      it('gets the fallback relation Preset', () => {
        const result = _schema.getFallback('relation');
        assert.instanceOf(result, Rapid.Preset);
        assert.deepEqual(result.id, 'relation');
        assert.isTrue(result.isFallback());
      });

      it('returns undefined for unrecognized geometry type values', () => {
        assert.isUndefined(_schema.getFallback('fake'));
      });
    });


    describe('setMostRecent', () => {
      beforeAll(() => {
        setConfig(sample.searchData);  // use the sample search data
        _schema._recentIDs = null;
      });

      it('ignores invalid preset parameter', () => {
        assert.doesNotThrow(() => _schema.setMostRecent());
        assert.isNull(_schema._recentIDs);
      });

      it('ignores unsearchable presets', () => {
        const excluded = _schema.getScope('osm').presets.get('amenity/excluded');
        _schema.setMostRecent(excluded);
        assert.isNull(_schema._recentIDs);
      });

      it('adds searchable presets in reverse order', () => {
        const scope = _schema.getScope('osm');
        const sandpit = scope.presets.get('amenity/grit_bin');
        const surfing = scope.presets.get('amenity/shop/surf');
        _schema.setMostRecent(sandpit);
        _schema.setMostRecent(surfing);
        assert.deepEqual(_schema._recentIDs, ['amenity/shop/surf', 'amenity/grit_bin']);
      });

      it('removes seen duplicates', () => {
        const sandpit = _schema.getScope('osm').presets.get('amenity/grit_bin');
        _schema.setMostRecent(sandpit);   // Prepend "Sandpit" back to the beginning of the list
        assert.deepEqual(_schema._recentIDs, ['amenity/grit_bin', 'amenity/shop/surf']);
      });
    });


    describe('getRecents', () => {
      beforeAll(() => {
        setConfig(sample.searchData);  // use the sample search data
        _schema._recentIDs = null;
      });

      it('if no recentIDs, returns an empty array', () => {
        const result = _schema.getRecents();
        assert.deepEqual(result, []);
        assert.deepEqual(_schema._recentIDs, []);
      });

      it('converts recognized recentIDs to Presets', () => {
        const scope = _schema.getScope('osm');
        const sandpit = scope.presets.get('amenity/grit_bin');
        const surfing = scope.presets.get('amenity/shop/surf');
        _schema._recentIDs = [surfing.id, sandpit.id];
        const result = _schema.getRecents();
        assert.deepEqual(result, [surfing, sandpit]);
      });

      it('ignores unrecognized recentIDs', () => {
        _schema._recentIDs = ['amenity/fake'];
        const result = _schema.getRecents();
        assert.deepEqual(result, []);
      });
    });


    describe('getDefaults', () => {
      beforeAll(() => {
        setConfig(sample.searchData);  // use the sample search data
      });

      it('if no geometry, returns an empty array', () => {
        const result = _schema.getDefaults();
        assert.deepEqual(result, []);
      });

      it('no recents and no defaults, returns only the fallback preset', () => {
        const scope = _schema.getScope('osm');
        _schema._recentIDs = [];
        scope.defaults.set('point', []);
        _schema.addablePresetIDs = null;

        const point = _schema.getFallback('point');

        const result = _schema.getDefaults('point');
        assert.deepEqual(result, [point]);
      });

      it('has recents but no defaults, returns recents and fallback preset', () => {
        const scope = _schema.getScope('osm');
        _schema._recentIDs = ['amenity/grit_bin', 'amenity/shop/surf'];
        scope.defaults.set('point', []);
        _schema.addablePresetIDs = null;

        const sandpit = scope.presets.get('amenity/grit_bin');
        const surfing = scope.presets.get('amenity/shop/surf');
        const point = _schema.getFallback('point');

        const result = _schema.getDefaults('point');
        assert.deepEqual(result, [sandpit, surfing, point]);
      });

      it('has defaults but no recents, returns defaults and fallback preset', () => {
        const scope = _schema.getScope('osm');
        _schema._recentIDs = [];
        scope.defaults.set('point', ['amenity/bbq']);
        _schema.addablePresetIDs = null;

        const bbq = scope.presets.get('amenity/bbq');
        const point = _schema.getFallback('point');

        const result = _schema.getDefaults('point');
        assert.deepEqual(result, [bbq, point]);
      });

      it('has recents and defaults, returns recents, then defaults, then fallback preset', () => {
        const scope = _schema.getScope('osm');
        _schema._recentIDs = ['amenity/grit_bin', 'amenity/shop/surf'];
        scope.defaults.set('point', ['amenity/bbq']);
        _schema.addablePresetIDs = null;

        const sandpit = scope.presets.get('amenity/grit_bin');
        const surfing = scope.presets.get('amenity/shop/surf');
        const bbq = scope.presets.get('amenity/bbq');
        const point = _schema.getFallback('point');

        const result = _schema.getDefaults('point');
        assert.deepEqual(result, [sandpit, surfing, bbq, point]);
      });

      it('optionally uses the addablePresetIDs instead of the defaults', () => {
        const scope = _schema.getScope('osm');
        _schema._recentIDs = ['amenity/grit_bin', 'amenity/shop/surf'];
        scope.defaults.set('point', ['amenity/bbq']);
        _schema.addablePresetIDs = new Set(['amenity/parking']);

        const sandpit = scope.presets.get('amenity/grit_bin');
        const surfing = scope.presets.get('amenity/shop/surf');
        const parking = scope.presets.get('amenity/parking');
        const point = _schema.getFallback('point');

        const result = _schema.getDefaults('point');
        assert.deepEqual(result, [sandpit, surfing, parking, point]);
      });

      it('optionally skips the recents', () => {
        const scope = _schema.getScope('osm');
        _schema._recentIDs = ['amenity/grit_bin', 'amenity/shop/surf'];
        scope.defaults.set('point', ['amenity/bbq']);
        _schema.addablePresetIDs = new Set(['amenity/parking']);

        const parking = scope.presets.get('amenity/parking');
        const point = _schema.getFallback('point');

        const result = _schema.getDefaults('point', false  /* no recents */);
        assert.deepEqual(result, [parking, point]);
      });

      it('optionally filters by location, if location provided', () => {
        const scope = _schema.getScope('osm');
        _schema._recentIDs = ['amenity/grit_bin', 'amenity/shop/surf'];
        scope.defaults.set('point', ['amenity/bbq']);
        _schema.addablePresetIDs = null;

        const sandpit = scope.presets.get('amenity/grit_bin');
        const bbq = scope.presets.get('amenity/bbq');
        const point = _schema.getFallback('point');

        const result = _schema.getDefaults('point', true, [-75.1638, 39.9526]);
        assert.deepEqual(result, [sandpit, bbq, point]);
        // no "Surf Shop" - it is not supported at the given location
      });
    });


    describe('areaGeneration', () => {
      it('changes when what counts as an area changes, and not for other schema changes', () => {
        setConfig();
        const before = _schema.areaGeneration;
        merge({ assetID: 'a1', scopes: [{ scope: 'osm', presets: {
          building: { tags: { building: '*' }, geometry: ['area'], name: 'Building' }
        }}]});
        const after = _schema.areaGeneration;
        assert.isAbove(after, before);

        merge({ assetID: 'a2', scopes: [{ scope: 'osm', presets: {
          cafe: { tags: { amenity: 'cafe' }, geometry: ['point'], name: 'Cafe' }
        }}]});
        assert.strictEqual(_schema.areaGeneration, after);
      });
    });


    describe('_localeChanged', () => {
      let field, preset, category;
      let fieldSpy, presetSpy, categorySpy;

      beforeAll(() => {
        field = new Rapid.Field(context, { id: 'wikidata', type: 'wikidata', key: 'wikidata', universal: true });
        preset = new Rapid.Preset(context, { id: 'residential', geometry: ['line'], tags: { highway: 'residential' } });
        category = new Rapid.Category(context, { id: 'roads', members: ['residential'] });

        fieldSpy = spyOn(field, 'setLocale');
        presetSpy = spyOn(preset, 'setLocale');
        categorySpy = spyOn(category, 'setLocale');

        _schema.getScope('osm').fields.set(field.id, field);
        _schema.getScope('osm').presets.set(preset.id, preset);
        _schema.getScope('osm').categories.set(category.id, category);
      });

      it(`defaults to en-US, calls 'setLocale' on Fields, Presets, Categories`, () => {
        fieldSpy.mockClear();
        presetSpy.mockClear();
        categorySpy.mockClear();

        _schema._currLocaleCode = null;
        _schema._localeChanged();

        assert.strictEqual(_schema._currLocaleCode, 'en-US');

        assert.lengthOf(fieldSpy.mock.calls, 1);     // setLocale called once
        assert.lengthOf(presetSpy.mock.calls, 1);    // setLocale called once
        assert.lengthOf(categorySpy.mock.calls, 1);  // setLocale called once

        assert.deepEqual(fieldSpy.mock.lastCall, ['en-US']);
        assert.deepEqual(presetSpy.mock.lastCall, ['en-US']);
        assert.deepEqual(categorySpy.mock.lastCall, ['en-US']);
      });

      it(`accepts a localeCode, calls 'setLocale' on Fields, Presets, Categories`, () => {
        fieldSpy.mockClear();
        presetSpy.mockClear();
        categorySpy.mockClear();

        _schema._currLocaleCode = null;
        _schema._localeChanged('de');

        assert.strictEqual(_schema._currLocaleCode, 'de');

        assert.lengthOf(fieldSpy.mock.calls, 1);     // setLocale called once
        assert.lengthOf(presetSpy.mock.calls, 1);    // setLocale called once
        assert.lengthOf(categorySpy.mock.calls, 1);  // setLocale called once

        assert.deepEqual(fieldSpy.mock.lastCall, ['de']);
        assert.deepEqual(presetSpy.mock.lastCall, ['de']);
        assert.deepEqual(categorySpy.mock.lastCall, ['de']);
      });
    });


    describe('_prepareSearchIndex', () => {
      it(`defaults to 'en-US', creates a search index`, () => {
        _schema.getScope('osm').searchIndexes.clear();
        _schema.getScope('osm').currSearchIndex = null;
        _schema._currLocaleCode = null;

        _schema._prepareSearchIndex();

        assert.strictEqual(_schema._currLocaleCode, 'en-US');
        const index = _schema.getScope('osm').searchIndexes.get('en-US');
        assert.strictEqual(index.constructor.name, 'MiniSearch');
        assert.strictEqual(_schema.getScope('osm').currSearchIndex, index);
      });

      it(`reuses an existing search index when changing locales`, () => {
        _schema.getScope('osm').searchIndexes.clear();
        _schema.getScope('osm').currSearchIndex = null;

        _schema._currLocaleCode = 'en-US';
        _schema._prepareSearchIndex();

        assert.strictEqual(_schema._currLocaleCode, 'en-US');
        const index1 = _schema.getScope('osm').currSearchIndex;

        _schema._currLocaleCode = 'de';
        _schema._prepareSearchIndex();

        assert.strictEqual(_schema._currLocaleCode, 'de');
        const index2 = _schema.getScope('osm').currSearchIndex;

        _schema._currLocaleCode = 'en-US';
        _schema._prepareSearchIndex();
        const index3 = _schema.getScope('osm').currSearchIndex;

        assert.notStrictEqual(index1, index2);
        assert.strictEqual(index1, index3);
      });
    });


    describe('_finishSearchIndex', () => {
      it(`builds the search index now, if it isn't ready`, () => {
        const scope = _schema.getScope('osm');
        scope.searchIndexes.clear();
        scope.currSearchIndex = null;
        scope.searchBuild = null;
        _schema._currLocaleCode = null;

        const index = _schema._finishSearchIndex(scope);

        assert.strictEqual(_schema._currLocaleCode, 'en-US');
        assert.strictEqual(index.constructor.name, 'MiniSearch');
        assert.isAbove(index.documentCount, 0);
        assert.strictEqual(scope.currSearchIndex, index);
        assert.strictEqual(scope.searchIndexes.get('en-US'), index);
      });

      it(`finishes a search index that's partly built`, () => {
        const scope = _schema.getScope('osm');
        scope.searchIndexes.clear();
        scope.currSearchIndex = null;
        _schema._currLocaleCode = 'en-US';
        _schema._prepareSearchIndexBuild(scope, 'en-US');
        const build = scope.searchBuild;
        build.index.add(build.items[build.next++]);   // one of them is in already

        const index = _schema._finishSearchIndex(scope);
        assert.strictEqual(index, build.index);
        assert.strictEqual(index.documentCount, build.items.length);
        assert.isNull(scope.searchBuild);
      });
    });


    describe('search index, with a scheduler', () => {
      // Runs each task in a task of its own, as the scheduler would in a later tick
      const scheduler = {
        schedule: fn => new Promise(resolve => {
          setTimeout(() => { fn(); resolve(); }, 0);
        }),
        timeRemaining: () => 0
      };

      it('is built in idle tasks, and used once it\'s complete', async () => {
        context.systems.scheduler = scheduler;
        try {
          const scope = _schema.getScope('osm');
          scope.searchIndexes.clear();
          scope.currSearchIndex = null;
          scope.searchBuild = null;
          _schema._currLocaleCode = 'en-US';

          _schema._prepareSearchIndex();
          assert.isNull(scope.currSearchIndex);   // not yet
          const build = scope.searchBuild;
          assert.isOk(build);

          for (let i = 0; i < 100 && scope.searchBuild; i++) {
            await new Promise(resolve => {
              setTimeout(resolve, 0);
            });
          }
          assert.isNull(scope.searchBuild);
          assert.strictEqual(scope.currSearchIndex, build.index);
          assert.strictEqual(build.index.documentCount, build.items.length);
        } finally {
          delete context.systems.scheduler;
        }
      });

      it('a newer build replaces one that isn\'t done', () => {
        context.systems.scheduler = scheduler;
        try {
          const scope = _schema.getScope('osm');
          scope.searchIndexes.clear();
          scope.currSearchIndex = null;
          scope.searchBuild = null;

          _schema._currLocaleCode = 'en-US';
          _schema._prepareSearchIndex();
          const first = scope.searchBuild;
          _schema._prepareSearchIndex();
          assert.strictEqual(scope.searchBuild, first);   // same locale: it carries on

          _schema._currLocaleCode = 'de';
          _schema._prepareSearchIndex();
          assert.notStrictEqual(scope.searchBuild, first);
          assert.strictEqual(scope.searchBuild.localeCode, 'de');

          _schema._finishSearchIndex(scope);   // (leave it done, for the tests after this one)
        } finally {
          _schema._currLocaleCode = 'en-US';
          delete context.systems.scheduler;
        }
      });
    });


    describe('_rebuildIndexes', () => {
      let field, preset, category;
      let fieldSpy, presetSpy, categorySpy;

      beforeAll(() => {
        field = new Rapid.Field(context, { id: 'wikidata', type: 'wikidata', key: 'wikidata', universal: true });
        preset = new Rapid.Preset(context, { id: 'residential', geometry: ['line'], tags: { highway: 'residential' } });
        category = new Rapid.Category(context, { id: 'roads', members: ['residential'] });

        fieldSpy = spyOn(field, 'reset');
        presetSpy = spyOn(preset, 'reset');
        categorySpy = spyOn(category, 'reset');

        _schema.getScope('osm').fields.set(field.id, field);
        _schema.getScope('osm').presets.set(preset.id, preset);
        _schema.getScope('osm').categories.set(category.id, category);

        _schema._rebuildIndexes();
      });

      it(`calls 'reset' on Fields, Presets, and Categories`, () => {
        assert.lengthOf(fieldSpy.mock.calls, 1);     // reset called once
        assert.lengthOf(presetSpy.mock.calls, 1);    // reset called once
        assert.lengthOf(categorySpy.mock.calls, 1);  // reset called once
      });

      it('updates the universal field cache', () => {
        assert.strictEqual(_schema.getScope('osm').universal.get('wikidata'), field);
      });
    });


    describe('without any config', () => {
      beforeAll(() => {
        setConfig({ assetID: 'one', scopes: [{
          scope: 'osm',
          fields: { f: { key: 'f', type: 'text', universal: true } },
          presets: { a: { name: 'A', tags: { a: 'b' }, geometry: ['point'] } },
          categories: { c: { name: 'C', members: ['a'] } }
        }] });
        spySchemaChange.mockClear();  // reset call count
        setConfig();
      });

      it('resets fields', () => {
        assert.instanceOf(_schema.getScope('osm').fields, Map);
        assert.isEmpty(_schema.getScope('osm').fields);
      });

      it('resets presets', () => {
        assert.instanceOf(_schema.getScope('osm').presets, Map);
        assert.isEmpty(_schema.getScope('osm').presets);
      });

      it('creates common scope with fallback presets', () => {
        assert.instanceOf(_schema.getScope('*').presets, Map);
        assert.hasAllKeys(_schema.getScope('*').presets, ['point', 'line', 'area', 'relation']);
      });

      it('resets categories', () => {
        assert.instanceOf(_schema.getScope('osm').categories, Map);
        assert.isEmpty(_schema.getScope('osm').categories);
      });

      it('resets universal', () => {
        assert.instanceOf(_schema.getScope('osm').universal, Map);
        assert.isEmpty(_schema.getScope('osm').universal);
      });

      it('resets defaults', () => {
        assert.instanceOf(_schema.getScope('osm').defaults, Map);
        assert.hasAllKeys(_schema.getScope('osm').defaults, ['point', 'vertex', 'line', 'area', 'relation']);
      });

      it('resets matchIndex', () => {
        assert.instanceOf(_schema.getScope('osm').matchIndex, Map);
        assert.hasAllKeys(_schema.getScope('osm').matchIndex, ['point', 'vertex', 'line', 'area', 'relation']);
      });

      it('emits schemachange', () => {
        assert.lengthOf(spySchemaChange.mock.calls, 1);
      });
    });

  });  // methods


  describe('match', () => {
    const testPresets = {
      assetID: 'match-test-1',
      scopes: [{
        scope: 'osm',
        presets: {
          residential: { tags: { highway: 'residential' }, geometry: ['line'] },
          park: { tags: { leisure: 'park' }, geometry: ['point', 'area'] }
        }
      }]
    };

    it('returns a collection containing presets matching a geometry and tags', () => {
      return schemaWith(testPresets).then(schema => {
        const way = new Rapid.OsmWay(context, { tags: { highway: 'residential' } });
        const graph = new Rapid.Graph(context, [way]);
        assert.strictEqual(schema.match(way, graph).id, 'residential');
      });
    });

    it('returns the appropriate fallback preset when no tags match', () => {
      return schemaWith(testPresets).then(schema => {
        const point = new Rapid.OsmNode(context);
        const line = new Rapid.OsmWay(context, { tags: { foo: 'bar' } });
        const graph = new Rapid.Graph(context, [point, line]);
        assert.strictEqual(schema.match(point, graph).id, 'point');
        assert.strictEqual(schema.match(line, graph).id, 'line');
      });
    });

    it('matches vertices on a line as points', () => {
      return schemaWith(testPresets).then(schema => {
        const point = new Rapid.OsmNode(context, { tags: { leisure: 'park' } });
        const line = new Rapid.OsmWay(context, { nodes: [point.id], tags: { 'highway': 'residential' } });
        const graph = new Rapid.Graph(context, [point, line]);
        assert.strictEqual(schema.match(point, graph).id, 'point');
      });
    });

    it('matches vertices on an addr:interpolation line as points', () => {
      return schemaWith(testPresets).then(schema => {
        const point = new Rapid.OsmNode(context, { tags: { leisure: 'park' } });
        const line = new Rapid.OsmWay(context, { nodes: [point.id], tags: { 'addr:interpolation': 'even' } });
        const graph = new Rapid.Graph(context, [point, line]);
        assert.strictEqual(schema.match(point, graph).id, 'park');
      });
    });
  });   // match


  describe('areaKeys', () => {
    const testPresets = {
      assetID: 'areakeys-test',
      scopes: [{
        scope: 'osm',
        presets: {
          'amenity/fuel/shell': { tags: { 'amenity': 'fuel' }, geometry: ['point', 'area'], suggestion: true },
          'highway/foo': { tags: { 'highway': 'foo' }, geometry: ['area'] },
          'leisure/track': { tags: { 'leisure': 'track' }, geometry: ['line', 'area'] },
          'natural': { tags: { 'natural': '*' }, geometry: ['point', 'vertex', 'area'] },
          'natural/peak': { tags: { 'natural': 'peak' }, geometry: ['point', 'vertex'] },
          'natural/tree_row': { tags: { 'natural': 'tree_row' }, geometry: ['line'] },
          'natural/wood': { tags: { 'natural': 'wood' }, geometry: ['point', 'area'] }
        }
      }]
    };

    it('includes keys for presets with area geometry', () => {
      return schemaWith(testPresets).then(schema => {
        assert.containsAllKeys(schema.areaKeys(), ['natural']);
      });
    });

    it('discards key-values for presets with a line geometry', () => {
      return schemaWith(testPresets).then(schema => {
        assert.containsAllKeys(schema.areaKeys().natural, ['tree_row']);
        assert.isTrue(schema.areaKeys().natural.tree_row);
      });
    });

    it('discards key-values for presets with both area and line geometry', () => {
      return schemaWith(testPresets).then(schema => {
        assert.containsAllKeys(schema.areaKeys().leisure, ['track']);
      });
    });

    it('does not discard key-values for presets with neither area nor line geometry', () => {
      return schemaWith(testPresets).then(schema => {
        assert.doesNotHaveAllKeys(schema.areaKeys().natural, ['peak']);
      });
    });

    it('does not discard generic \'*\' key-values', () => {
      return schemaWith(testPresets).then(schema => {
        assert.doesNotHaveAllKeys(schema.areaKeys().natural, ['natural']);
      });
    });

    it('ignores keys like \'highway\' that are assumed to be lines', () => {
      return schemaWith(testPresets).then(schema => {
        assert.doesNotHaveAllKeys(schema.areaKeys(), ['highway']);
      });
    });

    it('ignores suggestion presets', () => {
      return schemaWith(testPresets).then(schema => {
        assert.doesNotHaveAllKeys(schema.areaKeys(), ['amenity']);
      });
    });
  });


  describe('match', () => {
    const testPresets = {
      assetID: 'match-test-2',
      scopes: [{
        scope: 'osm',
        presets: {
          building: {
            name: 'Building',
            tags: { building: 'yes' },
            geometry: ['area']
          },
          'type/multipolygon': {
            name: 'Multipolygon',
            geometry: ['area', 'relation'],
            tags: { 'type': 'multipolygon' },
            searchable: false,
            matchScore: 0.1
          },
          address: {
            name: 'Address',
            geometry: ['point', 'vertex', 'area'],
            tags: { 'addr:*': '*' },
            matchScore: 0.15
          },
          'highway/pedestrian_area': {
            name: 'Pedestrian Area',
            geometry: ['area'],
            tags: { highway: 'pedestrian', area: 'yes' }
          }
        }
      }]
    };

    it('prefers building to multipolygon', () => {
      return schemaWith(testPresets).then(schema => {
        const relation = new Rapid.OsmRelation(context, { tags: { type: 'multipolygon', building: 'yes' } });
        const graph = new Rapid.Graph(context, [relation]);
        const match = schema.match(relation, graph);
        assert.strictEqual(match.id, 'building');
      });
    });

    it('prefers building to address', () => {
      return schemaWith(testPresets).then(schema => {
        const way = new Rapid.OsmWay(context, { tags: { area: 'yes', building: 'yes', 'addr:housenumber': '1234' } });
        const graph = new Rapid.Graph(context, [way]);
        const match = schema.match(way, graph);
        assert.strictEqual(match.id, 'building');
      });
    });

    it('prefers pedestrian to area', () => {
      return schemaWith(testPresets).then(schema => {
        const way = new Rapid.OsmWay(context, { tags: { area: 'yes', highway: 'pedestrian' } });
        const graph = new Rapid.Graph(context, [way]);
        const match = schema.match(way, graph);
        assert.strictEqual(match.id, 'highway/pedestrian_area');
      });
    });
  });


  describe('allowsVertex', () => {
    const testPresets = {
      assetID: 'allowsVertex-test',
      scopes: [{
        scope: 'osm',
        presets: {
          'highway/traffic_signals': { tags: { highway: 'traffic_signals' }, geometry: ['vertex'] },
          'amenity/cafe': { tags: { amenity: 'cafe' }, geometry: ['point', 'area'] },
          'natural/tree': { tags: { natural: 'tree' }, geometry: ['point'] }
        }
      }]
    };

    it('returns false for non-node entities', () => {
      return schemaWith(testPresets).then(schema => {
        const way = new Rapid.OsmWay(context, { tags: { highway: 'residential' } });
        const graph = new Rapid.Graph(context, [way]);
        assert.isFalse(schema.allowsVertex(way, graph));
      });
    });

    it('returns true for nodes with no tags', () => {
      return schemaWith(testPresets).then(schema => {
        const node = new Rapid.OsmNode(context);
        const graph = new Rapid.Graph(context, [node]);
        assert.isTrue(schema.allowsVertex(node, graph));
      });
    });

    it('returns true for nodes on an addr:interpolation line', () => {
      return schemaWith(testPresets).then(schema => {
        const node = new Rapid.OsmNode(context, { tags: { natural: 'tree' } });
        const line = new Rapid.OsmWay(context, { nodes: [node.id], tags: { 'addr:interpolation': 'even' } });
        const graph = new Rapid.Graph(context, [node, line]);
        assert.isTrue(schema.allowsVertex(node, graph));
      });
    });

    it('returns true for nodes matching a vertex preset', () => {
      return schemaWith(testPresets).then(schema => {
        const node = new Rapid.OsmNode(context, { tags: { highway: 'traffic_signals' } });
        const line = new Rapid.OsmWay(context, { nodes: [node.id], tags: { highway: 'residential' } });
        const graph = new Rapid.Graph(context, [node, line]);
        assert.isTrue(schema.allowsVertex(node, graph));
      });
    });

    it('returns false for nodes matching only a point preset', () => {
      return schemaWith(testPresets).then(schema => {
        const node = new Rapid.OsmNode(context, { tags: { natural: 'tree' } });
        const line = new Rapid.OsmWay(context, { nodes: [node.id], tags: { highway: 'residential' } });
        const graph = new Rapid.Graph(context, [node, line]);
        assert.isFalse(schema.allowsVertex(node, graph));
      });
    });

    it('returns true for nodes with unrecognized tags (fallback)', () => {
      return schemaWith(testPresets).then(schema => {
        const node = new Rapid.OsmNode(context, { tags: { foo: 'bar' } });
        const line = new Rapid.OsmWay(context, { nodes: [node.id], tags: { highway: 'residential' } });
        const graph = new Rapid.Graph(context, [node, line]);
        assert.isTrue(schema.allowsVertex(node, graph));
      });
    });
  });


  describe('matchTags', () => {
    let _schema;
    const NEW_YORK = [-74, 40.7];
    const PARIS = [2.35, 48.85];

    beforeAll(async () => {
      _schema = await schemaWith({
        assetID: 'test_match_locations',
        scopes: [{
          scope: 'osm',
          presets: {
            park: { tags: { leisure: 'park' }, geometry: ['point'] },
            shop: { tags: { shop: '*' }, geometry: ['point'] },
            'shop/deli_us': { tags: { shop: 'deli' }, geometry: ['point'], locationSet: { include: ['us'] } }
          }
        }]
      });
    });

    it('matches a preset that is for a location only there', () => {
      assert.strictEqual(_schema.matchTags({ shop: 'deli' }, 'point', NEW_YORK).id, 'shop/deli_us');
      assert.strictEqual(_schema.matchTags({ shop: 'deli' }, 'point', PARIS).id, 'shop');
      assert.strictEqual(_schema.matchTags({ shop: 'deli' }, 'point').id, 'shop/deli_us', 'anywhere, without a location');
    });

    it('looks up the location only when a preset that matches the tags is for a location', () => {
      const locations = context.systems.locations;
      const locationSetsAt = locations.locationSetsAt;
      let lookups = 0;
      locations.locationSetsAt = loc => { lookups++; return locationSetsAt.call(locations, loc); };
      try {
        assert.strictEqual(_schema.matchTags({ leisure: 'park' }, 'point', NEW_YORK).id, 'park');
        assert.strictEqual(_schema.matchTags({ shop: 'bakery' }, 'point', NEW_YORK).id, 'shop');
        assert.strictEqual(lookups, 0);
        assert.strictEqual(_schema.matchTags({ shop: 'deli' }, 'point', NEW_YORK).id, 'shop/deli_us');
        assert.strictEqual(lookups, 1);
      } finally {
        locations.locationSetsAt = locationSetsAt;
      }
    });
  });


  describe('matchTags, with many presets that share a tag', () => {
    let _schema;
    const presets = { bank: { tags: { amenity: 'bank' }, geometry: ['point'] } };
    for (let i = 0; i < 50; i++) {
      presets[`bank/brand${i}`] = { tags: { amenity: 'bank', 'brand:wikidata': `Q${i}` }, geometry: ['point'], matchScore: 2 };
    }

    beforeAll(async () => {
      _schema = await schemaWith({ assetID: 'test_match_brands', scopes: [{ scope: 'osm', presets: presets }] });
    });

    // Counts the presets that a match scores
    function scored(tags) {
      const matchScore = Rapid.Preset.prototype.matchScore;
      let count = 0;
      Rapid.Preset.prototype.matchScore = function(...args) { count++; return matchScore.apply(this, args); };
      try {
        return [_schema.matchTags(tags, 'point')?.id ?? null, count];
      } finally {
        Rapid.Preset.prototype.matchScore = matchScore;
      }
    }

    it('files each preset under the tag that the fewest presets have', () => {
      const keyIndex = _schema.getScope('osm').matchIndex.get('point');
      assert.deepEqual(keyIndex.get('amenity').get('bank').map(preset => preset.id), ['bank']);
      assert.deepEqual(keyIndex.get('brand:wikidata').get('Q7').map(preset => preset.id), ['bank/brand7']);
    });

    it('scores only the presets that a feature can match', () => {
      assert.deepEqual(scored({ amenity: 'bank', name: 'A Bank' }), ['bank', 1]);
      assert.deepEqual(scored({ amenity: 'bank', 'brand:wikidata': 'Q7' }), ['bank/brand7', 2]);
      assert.deepEqual(scored({ 'brand:wikidata': 'Q7' }), ['point', 1], 'the brand alone matches nothing');
    });
  });


  describe('matchTags, between presets that score the same', () => {
    // The presets, in this order, matched against the tags, in theirs
    async function match(presets, tags) {
      for (const preset of Object.values(presets)) preset.geometry = ['point'];
      const schema = await schemaWith({ assetID: 'test_match_ties', scopes: [{ scope: 'osm', presets: presets }] });
      return schema.matchTags(tags, 'point').id;
    }

    it('chooses the preset that has the feature\'s first tag', async () => {
      const presets = () => ({ a: { tags: { amenity: 'cafe' } }, b: { tags: { shop: 'bakery' } } });
      assert.strictEqual(await match(presets(), { amenity: 'cafe', shop: 'bakery' }), 'a');
      assert.strictEqual(await match(presets(), { shop: 'bakery', amenity: 'cafe' }), 'b');
    });

    it('chooses the preset that has that tag\'s value over one that takes any value', async () => {
      // (`shop=*` scores half, so it scores on two tags here)
      const presets = () => ({ any: { tags: { shop: '*', organic: 'only' }, matchScore: 1 }, bakery: { tags: { shop: 'bakery' }, matchScore: 1.5 } });
      assert.strictEqual(await match(presets(), { shop: 'bakery', organic: 'only' }), 'bakery');
    });

    it('chooses the first of the presets, where the tags don\'t say', async () => {
      const first = { tags: { amenity: 'cafe' } };
      const second = { tags: { amenity: 'cafe' }, addTags: { amenity: 'cafe', cuisine: 'coffee_shop' } };
      assert.strictEqual(await match({ first: { ...first }, second: { ...second } }, { amenity: 'cafe' }), 'first');
      assert.strictEqual(await match({ second: { ...second }, first: { ...first } }, { amenity: 'cafe' }), 'second');
    });

    it('chooses by the tags, however the presets are filed', async () => {
      // `b` is filed under its rarer tag, the feature's second: `a` still comes first, by the feature's first
      const presets = { a: { tags: { amenity: 'cafe' }, matchScore: 2 }, b: { tags: { amenity: 'cafe', diet: 'x' } }, c: { tags: { amenity: 'cafe', diet: 'y' } } };
      assert.strictEqual(await match(presets, { amenity: 'cafe', diet: 'x' }), 'a');
    });
  });


  describe('getDeprecatedTags', () => {
    const deprecated = [
      { old: { highway: 'no' } },
      { old: { amenity: 'toilet' }, replace: { amenity: 'toilets' } },
      { old: { speedlimit: '*' }, replace: { maxspeed: '$1' } },
      { old: { man_made: 'water_tank' }, replace: { man_made: 'storage_tank', content: 'water' } },
      { old: { amenity: 'gambling', gambling: 'casino' }, replace: { amenity: 'casino' } }
    ];

    let _schema;

    beforeAll(async () => {
      _schema = await schemaWith({
        assetID: 'test_deprecated',
        scopes: [{ scope: 'osm', deprecated: Object.fromEntries(deprecated.map((rule, i) => [`rule${i}`, rule])) }]
      });
    });

    it('returns the rules that match in their own order, whichever tag comes first', () => {
      const tags = { gambling: 'casino', speedlimit: '50', amenity: 'gambling', highway: 'no' };
      assert.deepEqual(_schema.getDeprecatedTags(tags), [deprecated[0], deprecated[2], deprecated[4]]);
    });

    it('needs every old tag of a rule', () => {
      assert.deepEqual(_schema.getDeprecatedTags({ gambling: 'casino' }), []);
      assert.deepEqual(_schema.getDeprecatedTags({ amenity: 'gambling' }), []);
    });

    it('finds a rule by one of several values of a tag, and a rule for any value', () => {
      assert.deepEqual(_schema.getDeprecatedTags({ highway: 'primary;no' }), [deprecated[0]]);
      assert.deepEqual(_schema.getDeprecatedTags({ highway: 'no;' }), [], 'one value, after all');
      assert.deepEqual(_schema.getDeprecatedTags({ speedlimit: '30;50' }), [deprecated[2]]);
    });

    it('adds, replaces and removes rules by their key', async () => {
      const rules = deprecated => ({ assetID: `test_${Object.keys(deprecated)}`, scopes: [{ scope: 'osm', deprecated }] });
      const schema = await schemaWith(rules({ 'highway=no': { old: { highway: 'no' } } }));
      const config = schema.context.systems.config;
      const tags = { highway: 'no', amenity: 'toilet' };
      assert.lengthOf(schema.getDeprecatedTags(tags), 1);
      config.merge(rules({ 'amenity=toilet': { old: { amenity: 'toilet' } }, 'empty': { old: {} } }));
      assert.deepEqual(schema.getDeprecatedTags(tags), [{ old: { highway: 'no' } }, { old: { amenity: 'toilet' } }, { old: {} }]);
      config.merge(rules({ 'highway=*': null }));
      assert.deepEqual(schema.getDeprecatedTags(tags), [{ old: { amenity: 'toilet' } }, { old: {} }]);
    });

    it('returns none if entity has no tags', () => {
      assert.deepEqual(_schema.getDeprecatedTags({}), []);
    });

    it('returns none when no tags are deprecated', () => {
      assert.deepEqual(_schema.getDeprecatedTags({ amenity: 'toilets' }), []);
    });

    it('returns 1:0 replacement', () => {
      const tags = { highway: 'no' };
      const expected = [{ old: { highway: 'no' }}];
      assert.deepEqual(_schema.getDeprecatedTags(tags), expected);
    });

    it('returns 1:1 replacement', () => {
      const tags = { amenity: 'toilet' };
      const expected = [{ old: { amenity: 'toilet' }, replace: { amenity: 'toilets' } }];
      assert.deepEqual(_schema.getDeprecatedTags(tags), expected);
    });

    it('returns 1:1 wildcard', () => {
      const tags = { speedlimit: '50' };
      const expected = [{ old: { speedlimit: '*' }, replace: { maxspeed: '$1' } }];
      assert.deepEqual(_schema.getDeprecatedTags(tags), expected);
    });

    it('returns 1:2 total replacement', () => {
      const tags = { man_made: 'water_tank' };
      const expected = [{ old: { man_made: 'water_tank' }, replace: { man_made: 'storage_tank', content: 'water' } }];
      assert.deepEqual(_schema.getDeprecatedTags(tags), expected);
    });

    it('returns 1:2 partial replacement', () => {
      const tags = { man_made: 'water_tank', content: 'water' };
      const expected = [{ old: { man_made: 'water_tank' }, replace: { man_made: 'storage_tank', content: 'water' } }];
      assert.deepEqual(_schema.getDeprecatedTags(tags), expected);
    });

    it('returns 2:1 replacement', () => {
      const tags = { amenity: 'gambling', gambling: 'casino' };
      const expected = [{ old: { amenity: 'gambling', gambling: 'casino' }, replace: { amenity: 'casino' } }];
      assert.deepEqual(_schema.getDeprecatedTags(tags), expected);
    });
  });

});
