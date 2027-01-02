import { afterEach, beforeAll, beforeEach, describe, it, mock, spyOn } from 'bun:test';
import { assert } from 'chai';
import * as Rapid from '../../../modules/headless.js';
import rapidConfig from '../../../data/rapid_config.json5';


describe('FilterSystem', () => {

  class MockEditSystem extends Rapid.MockSystem {
    get staging() {
      return { graph: new Rapid.Graph(this.context) };
    }
  }

  // Setup context..
  const context = new Rapid.MockContext();
  context.systems = {
    config:  new Rapid.ConfigSystem(context),
    editor:  new MockEditSystem(context),
    formulas: new Rapid.FormulaSystem(context),
    schema:  new Rapid.SchemaSystem(context)
  };

  beforeAll(() => {
    const schema = context.systems.schema;
    return schema.initAsync()
      .then(() => context.systems.config.merge(rapidConfig));
  });


  // Test construction and startup of the system..
  describe('lifecycle', () => {
    describe('constructor', () => {
      it('constructs a FilterSystem from a context', () => {
        const filters = new Rapid.FilterSystem(context);
        assert.instanceOf(filters, Rapid.FilterSystem);
        assert.strictEqual(filters.id, 'filters');
        assert.strictEqual(filters.context, context);
        assert.instanceOf(filters.requiredDependencies, Set);
        assert.instanceOf(filters.optionalDependencies, Set);
        assert.isTrue(filters.autoStart);
      });
    });

    describe('initAsync', () => {
      it('returns a promise to init', () => {
        const filters = new Rapid.FilterSystem(context);
        const prom = filters.initAsync();
        assert.instanceOf(prom, Promise);
        return prom
          .then(() => assert.isTrue(true));
      });

      it('rejects if a dependency is missing', () => {
        const filters = new Rapid.FilterSystem(context);
        filters.requiredDependencies.add('missing');
        const prom = filters.initAsync();
        assert.instanceOf(prom, Promise);
        return prom
          .then(() => assert.fail('Promise was fulfilled but should have been rejected'))
          .catch(err => assert.match(err, /cannot init/i));
      });
    });

    describe('startAsync', () => {
      it('returns a promise to start', () => {
        const filters = new Rapid.FilterSystem(context);
        const prom = filters.initAsync().then(() => filters.startAsync());
        assert.instanceOf(prom, Promise);
        return prom
          .then(() => assert.isTrue(filters.started));
      });
    });

    describe('resetAsync', () => {
      it('returns a promise to reset', () => {
        const filters = new Rapid.FilterSystem(context);
        const prom = filters.resetAsync();
        assert.instanceOf(prom, Promise);
        return prom
          .then(() => assert.isTrue(true));
      });
    });
  });


  // Test an already-constructed instance of the system..
  describe('methods', () => {
    const spyFilterChange = mock();
    let _filters;

    beforeAll(() => {
      _filters = new Rapid.FilterSystem(context);
      return _filters.initAsync()
        .then(() => _filters.startAsync())
        .then(() => _filters.on('filterchange', spyFilterChange));
    });


    it('gets keys', () => {
      const keys = _filters.keys;
      assert.deepEqual(keys, [
        'points',        'traffic_roads',
        'service_roads', 'paths',
        'buildings',     'building_parts',
        'indoor',        'landuse',
        'boundaries',    'water',
        'rail',          'pistes',
        'aerialways',    'power',
        'past_future',   'others'
      ]);
    });

    it('gets hidden filters', () => {
      _filters.enableAll();
      let hidden = _filters.hidden;
      assert.instanceOf(hidden, Set);
      assert.strictEqual(hidden.size, 0);

      _filters.disable('water');
      _filters.disable('power');
      hidden = _filters.hidden;
      assert.strictEqual(hidden.size, 2);
      assert.isTrue(hidden.has('water'));
      assert.isTrue(hidden.has('power'));

      _filters.enableAll();
    });

    it('disable', () => {
      _filters.enable('water');  // reset
      spyFilterChange.mockClear();

      _filters.disable('water');
      assert.isFalse(_filters.isEnabled('water'));
      assert.lengthOf(spyFilterChange.mock.calls, 1);   // filterchanged called once
    });

    it('disableAll', () => {
      _filters.enableAll();  // reset
      spyFilterChange.mockClear();

      _filters.disableAll();
      for (const k of _filters.keys) {
        assert.isFalse(_filters.isEnabled(k));
      }
      assert.lengthOf(spyFilterChange.mock.calls, 1);   // filterchanged called once
    });

    it('enable', () => {
      _filters.disable('water');  // reset
      spyFilterChange.mockClear();

      _filters.enable('water');
      assert.isTrue(_filters.isEnabled('water'));
      assert.lengthOf(spyFilterChange.mock.calls, 1);   // filterchanged called once
    });

    it('enableAll', () => {
      _filters.disableAll();  // reset
      spyFilterChange.mockClear();

      _filters.enableAll();
      for (const k of _filters.keys) {
        assert.isTrue(_filters.isEnabled(k));
      }
      assert.lengthOf(spyFilterChange.mock.calls, 1);   // filterchanged called once
    });

    describe('toggle', () => {
      it('toggles', () => {
        _filters.enable('water');  // reset
        spyFilterChange.mockClear();

        _filters.toggle('water');
        assert.isFalse(_filters.isEnabled('water'));

        _filters.toggle('water');
        assert.isTrue(_filters.isEnabled('water'));
        assert.lengthOf(spyFilterChange.mock.calls, 2);   // filterchanged called twice
      });
    });


    describe('cache management', () => {
      it('clearEntity clears cache for a single entity', () => {
        const graph = new Rapid.Graph(context, [
          new Rapid.OsmNode(context, { id: 'a', tags: { amenity: 'bar' }, version: 1 })
        ]);
        const entity = graph.entity('a');
        const geometry = entity.geometry(graph);

        // First call will populate cache
        _filters.getMatches(entity, graph, geometry);
        assert.isTrue(_filters._cache.has(entity));

        // Clear should remove from cache
        _filters.clearEntity(entity);
        assert.isFalse(_filters._cache.has(entity));
      });

      it('keeps a separate record for a new version of an entity', () => {
        const a = new Rapid.OsmWay(context, { id: 'a', tags: { highway: 'path' }, version: 1 });
        const a2 = a.update({ tags: { highway: 'residential' } });
        const graph = new Rapid.Graph(context, [a]);

        assert.deepEqual([..._filters.getMatches(a, graph, 'line')], ['paths']);
        assert.deepEqual([..._filters.getMatches(a2, graph, 'line')], ['traffic_roads']);
        assert.deepEqual([..._filters.getMatches(a, graph, 'line')], ['paths']);
      });
    });


    describe('remembering what is hidden', () => {
      // `isHidden` keeps its answer for an entity until the hidden filters change, or the entity is cleared.
      let a, b, path, graph;

      beforeEach(() => {
        _filters.enableAll();
        _filters.forceVisible([]);
        a = new Rapid.OsmNode(context, { id: 'a', version: 1 });
        b = new Rapid.OsmNode(context, { id: 'b', version: 1 });
        path = new Rapid.OsmWay(context, { id: 'path', nodes: ['a', 'b'], tags: { highway: 'path', power: 'line' }, version: 1 });
        graph = new Rapid.Graph(context, [a, b, path]);
      });

      it('answers again after the hidden filters change', () => {
        _filters.disable('points');   // something is hidden, but not this
        assert.isNull(_filters.isHidden(path, graph, 'line'));
        assert.isNull(_filters.isHidden(a, graph, 'vertex'));

        _filters.disable('power');    // matched 'paths' and 'power': either one hides it
        assert.strictEqual(_filters.isHidden(path, graph, 'line'), 'power');

        _filters.disable('paths');
        assert.strictEqual(_filters.isHidden(path, graph, 'line'), 'paths');
        assert.strictEqual(_filters.isHidden(a, graph, 'vertex'), 'paths');
        assert.strictEqual(_filters.isHidden(path, graph, 'line'), 'paths');   // asked twice, same answer

        _filters.enable('paths');
        assert.strictEqual(_filters.isHidden(path, graph, 'line'), 'power');
        _filters.enable('power');
        assert.isNull(_filters.isHidden(path, graph, 'line'));
        assert.isNull(_filters.isHidden(a, graph, 'vertex'));
      });

      it('answers again for the same hidden filters, toggled off and on', () => {
        _filters.disable('paths');
        _filters.disable('power');
        assert.strictEqual(_filters.isHidden(path, graph, 'line'), 'paths');

        _filters.enableAll();
        assert.isNull(_filters.isHidden(path, graph, 'line'));

        _filters.disable('paths');
        _filters.disable('power');
        assert.strictEqual(_filters.isHidden(path, graph, 'line'), 'paths');
      });

      it('forcing an entity visible wins over a remembered answer, and stops when it ends', () => {
        _filters.disable('paths');
        _filters.disable('power');
        assert.strictEqual(_filters.isHidden(path, graph, 'line'), 'paths');

        _filters.forceVisible(['path']);
        assert.isNull(_filters.isHidden(path, graph, 'line'));
        assert.isNull(_filters.isHidden(a, graph, 'vertex'));   // its only parent way is shown

        _filters.forceVisible([]);
        assert.strictEqual(_filters.isHidden(path, graph, 'line'), 'paths');
        assert.strictEqual(_filters.isHidden(a, graph, 'vertex'), 'paths');
      });

      it('answers again after the entity is cleared', () => {
        _filters.disable('paths');
        _filters.disable('power');
        assert.strictEqual(_filters.isHidden(path, graph, 'line'), 'paths');

        _filters.clearEntity(path);
        assert.isFalse(_filters._cache.has(path));
        assert.strictEqual(_filters.isHidden(path, graph, 'line'), 'paths');
      });

      it('filterScene gives the same result and counts each time', () => {
        _filters.disable('paths');
        _filters.disable('power');
        const road = new Rapid.OsmWay(context, { id: 'road', nodes: ['b', 'c'], tags: { highway: 'residential' }, version: 1 });
        const c = new Rapid.OsmNode(context, { id: 'c', tags: { highway: 'crossing' }, version: 1 });
        const graph2 = new Rapid.Graph(context, [a, b, c, path, road]);
        const all = [a, b, c, path, road];

        for (let i = 0; i < 3; i++) {
          const resultIDs = _filters.filterScene(all, graph2).map(entity => entity.id);
          assert.deepEqual(resultIDs, ['b', 'c', 'road']);   // `b` is shared with a road that's shown
          assert.strictEqual(_filters.getStats().paths.count, 1);   // the path (not `a`, an uninteresting vertex)
        }
      });
    });


    describe('ranges of levels and layers', () => {
      const node = (id, tags, version = 1) => new Rapid.OsmNode(context, { id: id, tags: tags, version: version });
      const way = (id, nodes, tags, version = 1) => new Rapid.OsmWay(context, { id: id, nodes: nodes, tags: tags, version: version });
      const shown = (entities) => {
        const graph = new Rapid.Graph(context, entities);
        return _filters.filterScene(entities, graph).map(entity => entity.id);
      };

      beforeEach(() => {
        _filters.enableAll();
        _filters.forceVisible([]);
        _filters.levelMode = 'combined';
        _filters.clearLevels();
      });

      afterEach(() => {
        _filters.levelMode = 'combined';
        _filters.clearLevels();
      });

      it('one range goes by level, or by layer without one', () => {
        const entities = [
          node('cafe', { amenity: 'cafe', level: '1' }), node('shop', { shop: 'yes', level: '0;1', layer: '3' }),
          node('sub', { shop: 'yes', level: '-1' }), node('tree', { natural: 'tree' }), node('up', { amenity: 'bench', layer: '1' })
        ];
        assert.lengthOf(shown(entities), 5);
        _filters.setLevelRange('height', { min: 1, max: 1 });
        assert.deepEqual(shown(entities), ['cafe', 'shop', 'up']);
        assert.strictEqual(_filters.levelCount, 2);
        _filters.setLevelRange('height', { min: null, max: 0 });
        assert.deepEqual(shown(entities), ['shop', 'sub', 'tree']);
        _filters.clearLevels();
        assert.lengthOf(shown(entities), 5);
        assert.strictEqual(_filters.levelCount, 0);
      });

      it('two ranges judge each feature by both, and one without a level by its layer only', () => {
        const entities = [node('cafe', { amenity: 'cafe', level: '1' }), node('tree', { natural: 'tree' }), node('deep', { amenity: 'bench', layer: '-1' })];
        _filters.levelMode = 'separate';
        _filters.setLevelRange('level', { min: 2, max: 2 });
        assert.deepEqual(shown(entities), ['tree', 'deep']);
        _filters.setLevelRange('layer', { min: 0, max: 0 });
        assert.deepEqual(shown(entities), ['tree']);
        _filters.setLevelRange('level', { min: null, max: null });
        assert.deepEqual(shown(entities), ['cafe', 'tree']);
      });

      it('hides with the filters: either one is enough', () => {
        const entities = [node('cafe', { amenity: 'cafe', level: '1' }), way('path', ['a', 'b'], { highway: 'path', level: '1' }), node('a', {}), node('b', {})];
        _filters.setLevelRange('height', { min: 1, max: 1 });
        assert.deepEqual(shown(entities), ['cafe', 'path', 'a', 'b']);
        _filters.disable('paths');
        assert.deepEqual(shown(entities), ['cafe']);
      });

      it('hides the vertices with their ways, except one with a level of its own', () => {
        const entities = [
          node('a', {}), node('b', { highway: 'elevator', level: '0-2' }), node('c', {}), node('d', { entrance: 'yes', level: '1' }),
          way('low', ['a', 'b', 'd'], { highway: 'footway' }), way('high', ['b', 'c'], { highway: 'footway', level: '2' })
        ];
        _filters.setLevelRange('height', { min: 2, max: 2 });
        assert.deepEqual(shown(entities), ['b', 'c', 'high']);
        _filters.setLevelRange('height', { min: 0, max: 0 });
        assert.deepEqual(shown(entities), ['a', 'b', 'low']);
      });

      it('keeps a building on the floors it has', () => {
        const entities = [
          way('tower', ['a', 'b', 'c', 'a'], { building: 'yes', 'building:levels': '9' }), way('shed', ['a', 'b', 'c', 'a'], { building: 'shed', 'building:levels': '1' }),
          way('unknown', ['a', 'b', 'c', 'a'], { building: 'yes' }), node('a', {}), node('b', {}), node('c', {})
        ];
        _filters.setLevelRange('height', { min: 5, max: 5 });
        assert.deepEqual(shown(entities), ['tower', 'unknown', 'a', 'b', 'c']);
        _filters.setLevelRange('height', { min: -1, max: -1 });
        assert.deepEqual(shown(entities), []);
      });

      it('hides the untagged outline of a multipolygon with it', () => {
        const outer = way('w', ['a', 'b', 'c', 'a'], {});
        const relation = new Rapid.OsmRelation(context, { id: 'r', version: 1, tags: { type: 'multipolygon', indoor: 'area', level: '2' }, members: [{ id: 'w', role: 'outer', type: 'way' }] });
        const nodes = Object.entries({ a: [0, 0], b: [0, 1], c: [1, 1] })
          .map(([id, loc]) => new Rapid.OsmNode(context, { id: id, loc: loc, version: 1 }));
        const entities = [...nodes, outer, relation];
        _filters.setLevelRange('height', { min: 2, max: 2 });
        assert.deepEqual(shown(entities), ['a', 'b', 'c', 'w', 'r']);
        _filters.setLevelRange('height', { min: 0, max: 0 });
        assert.deepEqual(shown(entities), []);
      });

      it('hides a new feature by its own tags only, and never a selected one', () => {
        const entities = [node('n-1', { amenity: 'cafe', level: '1' }, undefined), node('n-2', { amenity: 'cafe' }, undefined)]
          .map(entity => { delete entity.props.version; return entity; });
        _filters.setLevelRange('height', { min: 2, max: 2 });
        assert.deepEqual(shown(entities), ['n-2']);
        _filters.forceVisible(['n-1']);
        assert.deepEqual(shown(entities), ['n-1', 'n-2']);
      });

      it('setLevelRange moves the other end along if they cross', () => {
        _filters.setLevelRange('height', { min: 0, max: 2 });
        _filters.setLevelRange('height', { min: 4 });
        assert.deepEqual(_filters.getLevelRange('height'), { min: 4, max: 4 });
        _filters.setLevelRange('height', { max: 1 });
        assert.deepEqual(_filters.getLevelRange('height'), { min: 1, max: 1 });
        _filters.setLevelRange('height', { min: 3, max: -3 });
        assert.deepEqual(_filters.getLevelRange('height'), { min: -3, max: 3 });
      });

      it('stepLevelRange starts at 0, keeps the size of the range, and stops at fractions in the view', () => {
        const editor = context.systems.editor;
        editor.intersects = () => [node('m', { amenity: 'cafe', level: '0.5' })];

        _filters.stepLevelRange('height', -1);
        assert.deepEqual(_filters.getLevelRange('height'), { min: 0, max: 0 });
        _filters.stepLevelRange('height', 1);
        assert.deepEqual(_filters.getLevelRange('height'), { min: 0.5, max: 0.5 });
        _filters.stepLevelRange('height', 1);
        assert.deepEqual(_filters.getLevelRange('height'), { min: 1, max: 1 });

        _filters.setLevelRange('height', { min: 1, max: 3 });
        _filters.stepLevelRange('height', 1);
        assert.deepEqual(_filters.getLevelRange('height'), { min: 2, max: 4 });
        _filters.setLevelRange('height', { min: 2, max: null });
        _filters.stepLevelRange('height', -1);
        assert.deepEqual(_filters.getLevelRange('height'), { min: 1, max: null });
        delete editor.intersects;
      });

      it('newFeatureTags gives the level or layer that is shown, unless it is the ground', () => {
        assert.deepEqual(_filters.newFeatureTags(), {});
        _filters.setLevelRange('height', { min: 2, max: 2 });
        assert.deepEqual(_filters.newFeatureTags(), { level: '2' });
        _filters.setLevelRange('height', { min: 1, max: 2 });
        assert.deepEqual(_filters.newFeatureTags(), {});
        _filters.setLevelRange('height', { min: 0, max: 0 });
        assert.deepEqual(_filters.newFeatureTags(), {});
        _filters.levelMode = 'separate';
        _filters.setLevelRange('level', { min: null, max: null });
        _filters.setLevelRange('layer', { min: -1, max: -1 });
        assert.deepEqual(_filters.newFeatureTags(), { layer: '-1' });
      });

      it('changing the mode keeps the range that was set for levels', () => {
        _filters.setLevelRange('height', { min: 2, max: 3 });
        _filters.levelMode = 'separate';
        assert.deepEqual(_filters.activeLevelIDs, ['level']);
        assert.strictEqual(_filters.displayLevelRange('level'), '2 – 3');
        _filters.setLevelRange('layer', { min: -1 });
        assert.strictEqual(_filters.displayLevelRange('layer'), '≥ −1');
        _filters.levelMode = 'combined';
        assert.deepEqual(_filters.activeLevelIDs, ['height']);
        assert.deepEqual(_filters.getLevelRange('height'), { min: 2, max: 3 });
      });
    });


    describe('range of dates', () => {
      const node = (id, tags, version = 1) => new Rapid.OsmNode(context, { id: id, loc: [0, +id.length], tags: tags, version: version });
      const way = (id, nodes, tags) => new Rapid.OsmWay(context, { id: id, nodes: nodes, tags: tags, version: 1 });
      const shown = (entities) => {
        const graph = new Rapid.Graph(context, entities);
        return _filters.filterScene(entities, graph).map(entity => entity.id);
      };
      const reset = () => {
        _filters.enableAll();
        _filters.forceVisible([]);
        _filters.clearLevels();
        _filters.setDateRange({ min: null, max: null });
      };

      beforeEach(reset);
      afterEach(reset);

      it('shows what existed at some time in the range, and what has no dates', () => {
        const entities = [
          node('old', { shop: 'yes', start_date: '1850', end_date: '1920' }), node('long', { shop: 'yes', start_date: '1867-03-25', end_date: '1960-12-31' }),
          node('now', { shop: 'yes', start_date: '1990' }), node('undated', { shop: 'yes' }), node('odd', { shop: 'yes', start_date: '?' })
        ];
        assert.lengthOf(shown(entities), 5);
        _filters.setDateRange({ min: '1939-01-01', max: '1940-01-01' });
        assert.deepEqual(shown(entities), ['long', 'undated', 'odd']);
        assert.strictEqual(_filters.dateCount, 2);
        assert.strictEqual(_filters.levelCount, 0);
        _filters.setDateRange({ min: '1920', max: null });    // touching counts
        assert.deepEqual(shown(entities), ['old', 'long', 'now', 'undated', 'odd']);
        _filters.setDateRange({ min: null, max: '1860s' });
        assert.deepEqual(shown(entities), ['old', 'long', 'undated', 'odd']);
      });

      it('hides the vertices with their ways, except one with dates of its own', () => {
        const entities = [
          node('a', {}), node('bb', { railway: 'switch' }), node('ccc', { railway: 'station', start_date: '1990' }),
          way('rail', ['a', 'bb', 'ccc'], { railway: 'rail', end_date: '1960' })
        ];
        _filters.setDateRange({ min: '2000', max: '2000' });
        assert.deepEqual(shown(entities), ['ccc']);
        _filters.setDateRange({ min: '1950', max: '1950' });
        assert.deepEqual(shown(entities), ['a', 'bb', 'rail']);
      });

      it('hides the untagged ways of a boundary, if none of its boundaries are shown', () => {
        _filters.enableAll();
        const boundary = (id, end) => new Rapid.OsmRelation(context, {
          id: id, version: 1, tags: { type: 'boundary', boundary: 'administrative', end_date: end }, members: [{ id: 'w', role: 'outer', type: 'way' }]
        });
        const entities = [node('a', {}), node('bb', {}), way('w', ['a', 'bb'], {}), boundary('r1', '1900'), boundary('r2', '1950')];
        _filters.setDateRange({ min: '1920', max: '1920' });
        assert.deepEqual(shown(entities), ['a', 'bb', 'w', 'r2']);
        _filters.setDateRange({ min: '1990', max: '1990' });
        assert.deepEqual(shown(entities), []);
      });

      it('hides a new feature too, and never a selected one', () => {
        const entity = node('n-1', { shop: 'yes', end_date: '1900' }, undefined);
        delete entity.props.version;
        _filters.setDateRange({ min: '1950' });
        assert.deepEqual(shown([entity]), []);
        _filters.forceVisible(['n-1']);
        assert.deepEqual(shown([entity]), ['n-1']);
      });

      it('works together with a range of levels, and clearing one leaves the other', () => {
        const entities = [node('a', { shop: 'yes', level: '1', end_date: '1900' }), node('bb', { shop: 'yes', level: '1' }), node('ccc', { shop: 'yes' })];
        _filters.setLevelRange('height', { min: 1, max: 1 });
        _filters.setDateRange({ min: '1950' });
        assert.deepEqual(shown(entities), ['bb']);
        assert.deepEqual([_filters.levelCount, _filters.dateCount], [1, 1]);
        assert.deepEqual(_filters.newFeatureTags(), { level: '1' });
        _filters.clearLevels();
        assert.deepEqual(shown(entities), ['bb', 'ccc']);
        _filters.setDateRange({ min: '' });
        assert.lengthOf(shown(entities), 3);
      });

      it('setDateRange ignores what is not a date, and moves the other end along if they cross', () => {
        _filters.setDateRange({ min: ' 1939 ', max: '1945-05' });
        assert.deepEqual(_filters.dateRange, { min: '1939', max: '1945-05' });
        assert.strictEqual(_filters.displayDateRange(), '1939 – 1945-05');
        _filters.setDateRange({ min: 'soon' });
        assert.deepEqual(_filters.dateRange, { min: '1939', max: '1945-05' });
        _filters.setDateRange({ min: '1950' });
        assert.deepEqual(_filters.dateRange, { min: '1950', max: '1950' });
        assert.strictEqual(_filters.displayDateRange(), '1950');
        _filters.setDateRange({ max: '480 BC' });
        assert.deepEqual(_filters.dateRange, { min: '480 BC', max: '480 BC' });
        _filters.setDateRange({ min: '1950', max: '1940' });
        assert.deepEqual(_filters.dateRange, { min: '1940', max: '1950' });
      });
    });


    describe('isHiddenPreset', () => {
      it('returns null when no filters are hidden', () => {
        _filters.enableAll();
        const preset = {
          tags: { amenity: 'bar' },
          setTags: (tags) => ({ ...tags, amenity: 'bar' })
        };
        assert.isNull(_filters.isHiddenPreset(preset, 'point'));
      });

      it('returns null when preset has no tags', () => {
        _filters.disable('points');
        const preset = {
          setTags: (tags) => tags
        };
        assert.isNull(_filters.isHiddenPreset(preset, 'point'));
      });

      it('returns filterID when preset matches a hidden filter', () => {
        _filters.enableAll();
        _filters.disable('water');
        const preset = {
          tags: { natural: 'water' },
          setTags: (tags) => ({ ...tags, natural: 'water', area: 'yes' })
        };
        assert.strictEqual(_filters.isHiddenPreset(preset, 'area'), 'water');
      });

      it('returns null for a vertex, which the filters that come with Rapid don\'t hide', () => {
        _filters.enableAll();
        _filters.disable('power');
        const preset = {
          tags: { power: 'tower' },
          setTags: (tags) => ({ ...tags, power: 'tower' })
        };
        assert.isNull(_filters.isHiddenPreset(preset, 'vertex'));
        assert.strictEqual(_filters.isHiddenPreset(preset, 'point'), 'power');
        _filters.enable('power');
        _filters.disable('points');
        assert.strictEqual(_filters.isHiddenPreset(preset, 'point'), 'points');
        assert.isNull(_filters.isHiddenPreset(preset, 'vertex'));
      });

      it('returns null when preset matches an enabled filter', () => {
        _filters.enableAll();
        const preset = {
          tags: { highway: 'residential' },
          setTags: (tags) => ({ ...tags, highway: 'residential' })
        };
        assert.isNull(_filters.isHiddenPreset(preset, 'line'));
      });
    });


    describe('hasHiddenConnections', () => {
      it('returns false when no filters are hidden', () => {
        _filters.enableAll();
        const a = new Rapid.OsmNode(context, { id: 'a', version: 1 });
        const b = new Rapid.OsmNode(context, { id: 'b', version: 1 });
        const way = new Rapid.OsmWay(context, { id: 'w', nodes: [a.id, b.id], tags: { highway: 'residential' }, version: 1 });
        const graph = new Rapid.Graph(context, [a, b, way]);

        assert.isFalse(_filters.hasHiddenConnections(way, graph));
      });

      it('returns true when entity is connected to a hidden way', () => {
        const a = new Rapid.OsmNode(context, { id: 'a', version: 1 });
        const b = new Rapid.OsmNode(context, { id: 'b', version: 1 });
        const c = new Rapid.OsmNode(context, { id: 'c', version: 1 });
        const way1 = new Rapid.OsmWay(context, { id: 'w1', nodes: [a.id, b.id], tags: { highway: 'residential' }, version: 1 });
        const way2 = new Rapid.OsmWay(context, { id: 'w2', nodes: [b.id, c.id], tags: { highway: 'path' }, version: 1 });
        const graph = new Rapid.Graph(context, [a, b, c, way1, way2]);

        _filters.enableAll();
        _filters.disable('paths');

        // way1 should detect connection to hidden way2 (they share node b)
        assert.isTrue(_filters.hasHiddenConnections(way1, graph));
      });

      it('returns false for entities without nodes or connections', () => {
        const way = new Rapid.OsmWay(context, { id: 'w1', tags: { highway: 'residential' }, version: 1 });
        const graph = new Rapid.Graph(context, [way]);

        _filters.enableAll();
        _filters.disable('traffic_roads');

        // way has no connections, so should return false
        assert.isFalse(_filters.hasHiddenConnections(way, graph));
      });

      it('handles midpoint entities', () => {
        const a = new Rapid.OsmNode(context, { id: 'a', version: 1 });
        const b = new Rapid.OsmNode(context, { id: 'b', version: 1 });
        const way = new Rapid.OsmWay(context, { id: 'w', nodes: [a.id, b.id], tags: { highway: 'path' }, version: 1 });
        const graph = new Rapid.Graph(context, [a, b, way]);

        _filters.enableAll();
        _filters.disable('paths');

        const midpoint = { type: 'midpoint', edge: [a.id, b.id] };
        assert.isTrue(_filters.hasHiddenConnections(midpoint, graph));
      });
    });


    describe('filterScene', () => {
      it('returns all entities when no filters are hidden', () => {
        _filters.enableAll();
        const graph = new Rapid.Graph(context, [
          new Rapid.OsmNode(context, { id: 'point_bar', tags: { amenity: 'bar' }, version: 1 }),
          new Rapid.OsmNode(context, { id: 'point_dock', tags: { waterway: 'dock' }, version: 1 }),
          new Rapid.OsmWay(context, { id: 'motorway', tags: { highway: 'motorway' }, version: 1 })
        ]);
        const all = [...graph.base.entities.values()];

        const result = _filters.filterScene(all, graph);
        assert.strictEqual(result.length, 3);
        const stats = _filters.getStats();
        assert.strictEqual(stats.points.count, 0);
        assert.strictEqual(stats.water.count, 0);
        assert.strictEqual(stats.traffic_roads.count, 0);
      });

      it('filters out hidden features and counts them', () => {
        _filters.enableAll();
        _filters.disable('water');
        _filters.disable('power');
        _filters.disable('buildings');

        const graph = new Rapid.Graph(context, [
          new Rapid.OsmNode(context, { id: 'point_bar', tags: { amenity: 'bar' }, version: 1 }),
          new Rapid.OsmNode(context, { id: 'point_rail', tags: { railway: 'station' }, version: 1 }),
          new Rapid.OsmWay(context, { id: 'motorway', tags: { highway: 'motorway' }, version: 1 }),
          new Rapid.OsmWay(context, { id: 'building_yes', tags: { area: 'yes', building: 'yes' }, version: 1 }),
          new Rapid.OsmWay(context, { id: 'water', tags: { area: 'yes', natural: 'water' }, version: 1 }),
          new Rapid.OsmWay(context, { id: 'river', tags: { waterway: 'river' }, version: 1 }),
          new Rapid.OsmWay(context, { id: 'power_line', tags: { power: 'line' }, version: 1 }),
          new Rapid.OsmWay(context, { id: 'fence', tags: { barrier: 'fence' }, version: 1 })
        ]);
        const all = [...graph.base.entities.values()];

        const result = _filters.filterScene(all, graph);
        const stats = _filters.getStats();

        // Check that hidden features are counted
        assert.strictEqual(stats.water.count, 2);  // water way + river way
        assert.strictEqual(stats.power.count, 1);  // power_line
        assert.strictEqual(stats.buildings.count, 1);  // building_yes

        // Check that enabled filters have zero count
        assert.strictEqual(stats.points.count, 0);
        assert.strictEqual(stats.traffic_roads.count, 0);
        assert.strictEqual(stats.rail.count, 0);

        // Check that result doesn't include hidden features
        const resultIDs = result.map(e => e.id);
        assert.isTrue(resultIDs.includes('point_bar'));
        assert.isTrue(resultIDs.includes('point_rail'));
        assert.isFalse(resultIDs.includes('building_yes')); // hidden (buildings)
        assert.isFalse(resultIDs.includes('power_line')); // hidden (power)
        assert.isFalse(resultIDs.includes('water'));          // hidden (water)
        assert.isFalse(resultIDs.includes('river'));          // hidden (water)
        assert.isTrue(resultIDs.includes('motorway'));
        assert.isTrue(resultIDs.includes('fence'));
      });

      it('does not count uninteresting vertices', () => {
        _filters.enableAll();
        _filters.disable('paths');

        const a = new Rapid.OsmNode(context, { id: 'a', version: 1 });
        const b = new Rapid.OsmNode(context, { id: 'b', version: 1 });
        const path = new Rapid.OsmWay(context, { id: 'path', nodes: [a.id, b.id], tags: { highway: 'path' }, version: 1 });
        const graph = new Rapid.Graph(context, [a, b, path]);
        const all = [...graph.base.entities.values()];

        const result = _filters.filterScene(all, graph);
        const stats = _filters.getStats();

        // The path way should be counted
        assert.strictEqual(stats.paths.count, 1);

        // Vertices should not be included in result
        const resultIDs = result.map(e => e.id);
        assert.isFalse(resultIDs.includes('a'));
        assert.isFalse(resultIDs.includes('b'));
        assert.isFalse(resultIDs.includes('path'));
      });
    });


    describe('filterEntity', () => {
      afterEach(() => _filters.clearLevels());

      it('keeps the counts right as entities change, come and go after a pass', () => {
        _filters.enableAll();
        _filters.setLevelRange('height', { min: 1, max: 999 });

        const shop = new Rapid.OsmNode(context, { id: 'n1', loc: [0, 0], tags: { shop: 'yes', level: '1' }, version: 1 });
        const graph = new Rapid.Graph(context, [shop]);
        _filters.filterScene([shop], graph);
        assert.strictEqual(_filters.levelCount, 0);

        // Edited so that it's hidden
        const below = shop.update({ tags: { level: '0' } });
        const graph2 = new Rapid.Graph(graph).replace(below).commit();
        assert.strictEqual(_filters.filterEntity(below, graph2, 'point'), 'level_layer');
        assert.strictEqual(_filters.levelCount, 1);
        assert.isTrue(_filters.isHiddenInScene('n1'));

        // Asked again, it's still counted once
        _filters.filterEntity(below, graph2, 'point');
        assert.strictEqual(_filters.levelCount, 1);

        // Hidden by a filter now, instead of by the range
        _filters.clearLevels();
        _filters.disable('points');
        _filters.filterEntity(below, graph2, 'point');
        assert.strictEqual(_filters.levelCount, 0);
        assert.strictEqual(_filters.getStats().points.count, 1);
        assert.deepEqual(_filters.sceneHiddenIDs, ['n1']);

        // Undone
        _filters.enable('points');
        _filters.setLevelRange('height', { min: 1, max: 999 });
        assert.isNull(_filters.filterEntity(shop, graph, 'point'));
        assert.strictEqual(_filters.levelCount, 0);
        assert.strictEqual(_filters.getStats().points.count, 0);

        // Gone while it was hidden
        _filters.filterEntity(below, graph2, 'point');
        _filters.leaveScene('n1');
        _filters.leaveScene('n1');
        assert.strictEqual(_filters.levelCount, 0);
        assert.isFalse(_filters.isHiddenInScene('n1'));
      });
    });

    describe('matching', () => {
      const graph = new Rapid.Graph(context, [
        // Points
        new Rapid.OsmNode(context, { id: 'point_bar', tags: { amenity: 'bar' }, version: 1 }),
        new Rapid.OsmNode(context, { id: 'point_dock', tags: { waterway: 'dock' }, version: 1 }),
        new Rapid.OsmNode(context, { id: 'point_rail_station', tags: { railway: 'station' }, version: 1 }),
        new Rapid.OsmNode(context, { id: 'point_generator', tags: { power: 'generator' }, version: 1 }),
        new Rapid.OsmNode(context, { id: 'point_old_rail_station', tags: { railway: 'station', disused: 'yes' }, version: 1 }),

        // Traffic Roads
        new Rapid.OsmWay(context, { id: 'motorway', tags: { highway: 'motorway' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'motorway_link', tags: { highway: 'motorway_link' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'trunk', tags: { highway: 'trunk' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'trunk_link', tags: { highway: 'trunk_link' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'primary', tags: { highway: 'primary' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'primary_link', tags: { highway: 'primary_link' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'secondary', tags: { highway: 'secondary' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'secondary_link', tags: { highway: 'secondary_link' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'tertiary', tags: { highway: 'tertiary' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'tertiary_link', tags: { highway: 'tertiary_link' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'residential', tags: { highway: 'residential' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'unclassified', tags: { highway: 'unclassified' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'living_street', tags: { highway: 'living_street' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'road', tags: { highway: 'road' }, version: 1 }),

        // Service Roads
        new Rapid.OsmWay(context, { id: 'service', tags: { highway: 'service' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'track', tags: { highway: 'track' }, version: 1 }),

        // Paths
        new Rapid.OsmWay(context, { id: 'path', tags: { highway: 'path' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'footway', tags: { highway: 'footway' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'cycleway', tags: { highway: 'cycleway' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'bridleway', tags: { highway: 'bridleway' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'steps', tags: { highway: 'steps' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'pedestrian', tags: { highway: 'pedestrian' }, version: 1 }),

        // Buildings
        new Rapid.OsmWay(context, { id: 'building_yes', tags: { area: 'yes', amenity: 'school', building: 'yes' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'building_no', tags: { area: 'yes', amenity: 'school', building: 'no' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'building_part', tags: { 'building:part': 'yes' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'building_demolished', tags: { 'demolished:building': 'yes' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'garage1', tags: { area: 'yes', amenity: 'parking', parking: 'multi-storey' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'garage2', tags: { area: 'yes', amenity: 'parking', parking: 'sheds' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'garage3', tags: { area: 'yes', amenity: 'parking', parking: 'carports' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'garage4', tags: { area: 'yes', amenity: 'parking', parking: 'garage_boxes' }, version: 1 }),

        // Indoor
        new Rapid.OsmWay(context, { id: 'room', tags: { area: 'yes', indoor: 'room' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'indoor_area', tags: { area: 'yes', indoor: 'area' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'indoor_bar', tags: { area: 'yes', indoor: 'room', amenity: 'bar' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'corridor', tags: { highway: 'corridor', indoor: 'yes' }, version: 1 }),

        // Pistes
        new Rapid.OsmWay(context, { id: 'downhill_piste', tags: { 'piste:type': 'downhill' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'piste_track_combo', tags: { 'piste:type': 'alpine', highway: 'track' }, version: 1 }),

        // Aerialways
        new Rapid.OsmWay(context, { id: 'gondola', tags: { aerialway: 'gondola' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'zip_line', tags: { aerialway: 'zip_line' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'aerialway_platform', tags: { public_transport: 'platform', aerialway: 'yes' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'old_aerialway_station', tags: { area: 'yes', aerialway: 'station' }, version: 1 }),

        // Landuse
        new Rapid.OsmWay(context, { id: 'forest', tags: { area: 'yes', landuse: 'forest' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'scrub', tags: { area: 'yes', natural: 'scrub' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'industrial', tags: { area: 'yes', landuse: 'industrial' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'parkinglot', tags: { area: 'yes', amenity: 'parking', parking: 'surface' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'shelter', tags: { area: 'yes', amenity: 'shelter' }, version: 1 }),

        // Landuse Multipolygon
        new Rapid.OsmWay(context, { id: 'outer', version: 1 }),
        new Rapid.OsmWay(context, { id: 'inner1', version: 1 }),
        new Rapid.OsmWay(context, { id: 'inner2', tags: { barrier: 'fence' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'inner3', tags: { highway: 'residential' }, version: 1 }),
        new Rapid.OsmRelation(context, {
          id: 'retail',
          tags: { landuse: 'retail', type: 'multipolygon' },
          members: [
            { id: 'outer', role: 'outer', type: 'way' },
            { id: 'inner1', role: 'inner', type: 'way' },
            { id: 'inner2', role: 'inner', type: 'way' },
            { id: 'inner3', role: 'inner', type: 'way' }
          ],
          version: 1
        }),

        // Boundaries
        new Rapid.OsmWay(context, { id: 'boundary', tags: { boundary: 'administrative' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'boundary_road', tags: { boundary: 'administrative', highway: 'primary' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'boundary_member', version: 1 }),
        new Rapid.OsmWay(context, { id: 'boundary_member2', version: 1 }),

        // Boundary relations
        new Rapid.OsmRelation(context, {
          id: 'boundary_relation',
          tags: { type: 'boundary', boundary: 'administrative' },
          members: [
            { id: 'boundary_member' },
          ],
          version: 1
        }),
        new Rapid.OsmRelation(context, {
          id: 'boundary_relation2',
          tags: { type: 'boundary', boundary: 'administrative' },
          members: [
            // ways can be members of multiple boundary relations
            { id: 'boundary_member' },
            { id: 'boundary_member2' }
          ],
          version: 1
        }),

        // Water
        new Rapid.OsmWay(context, { id: 'water', tags: { area: 'yes', natural: 'water' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'coastline', tags: {natural: 'coastline' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'bay', tags: { area: 'yes', natural: 'bay' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'pond', tags: { area: 'yes', landuse: 'pond' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'basin', tags: { area: 'yes', landuse: 'basin' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'reservoir', tags: { area: 'yes', landuse: 'reservoir' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'salt_pond', tags: { area: 'yes', landuse: 'salt_pond' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'river', tags: { waterway: 'river' }, version: 1 }),

        // Rail
        new Rapid.OsmWay(context, { id: 'railway', tags: { railway: 'rail' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'rail_landuse', tags: { area: 'yes', landuse: 'railway' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'rail_disused', tags: { railway: 'disused' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'rail_streetcar', tags: { railway: 'tram', highway: 'residential' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'rail_trail', tags: { railway: 'disused', highway: 'cycleway' }, version: 1 }),

        // Power
        new Rapid.OsmWay(context, { id: 'power_line', tags: { power: 'line' }, version: 1 }),

        // Past/Future
        new Rapid.OsmWay(context, { id: 'motorway_construction', tags: { highway: 'construction', construction: 'motorway' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'cycleway_proposed', tags: { highway: 'proposed', proposed: 'cycleway' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'landuse_construction', tags: { area: 'yes', landuse: 'construction' }, version: 1 }),

        // Others
        new Rapid.OsmWay(context, { id: 'fence', tags: { barrier: 'fence' }, version: 1 }),
        new Rapid.OsmWay(context, { id: 'pipeline', tags: { man_made: 'pipeline' }, version: 1 }),

        // Site relation
        new Rapid.OsmRelation(context, {
          id: 'site',
          tags: { type: 'site' },
          members: [
            { id: 'fence', role: 'perimeter' },
            { id: 'building_yes' }
          ],
          version: 1
        })
      ]);


      function doMatch(filterID, entityIDs) {
        for (const entityID of entityIDs) {
          const entity = graph.entity(entityID);
          const geometry = entity.geometry(graph);
          const matches = _filters.getMatches(entity, graph, geometry);
          assert.isTrue(matches.has(filterID), `doMatch: ${entityID}`);
        }
      }

      function dontMatch(filterID, entityIDs) {
        for (const entityID of entityIDs) {
          const entity = graph.entity(entityID);
          const geometry = entity.geometry(graph);
          const matches = _filters.getMatches(entity, graph, geometry);
          assert.isFalse(matches.has(filterID), `dontMatch: ${entityID}`);
        }
      }


      it('matches points', () => {
        doMatch('points', [
          'point_bar', 'point_dock', 'point_rail_station',
          'point_generator', 'point_old_rail_station'
        ]);

        dontMatch('points', [
          'motorway', 'service', 'path', 'building_yes',
          'forest', 'boundary', 'boundary_member', 'water', 'railway', 'power_line',
          'motorway_construction', 'fence'
        ]);
      });


      it('matches traffic roads', () => {
        doMatch('traffic_roads', [
          'motorway', 'motorway_link', 'trunk', 'trunk_link',
          'primary', 'primary_link', 'secondary', 'secondary_link',
          'tertiary', 'tertiary_link', 'residential', 'living_street',
          'unclassified', 'road', 'boundary_road', 'inner3'
        ]);

        dontMatch('traffic_roads', [
          'point_bar', 'service', 'track', 'path', 'building_yes',
          'forest', 'boundary', 'boundary_member', 'water', 'railway', 'power_line',
          'motorway_construction', 'fence'
        ]);
      });


      it('matches service roads', () => {
        doMatch('service_roads', [
          'service', 'track', 'piste_track_combo'
        ]);

        dontMatch('service_roads', [
          'point_bar', 'motorway', 'unclassified', 'living_street', 'road',
          'path', 'building_yes', 'forest', 'boundary', 'boundary_member', 'water',
          'railway', 'power_line', 'motorway_construction', 'fence'
        ]);
      });


      it('matches paths', () => {
        doMatch('paths', [
          'path', 'footway', 'cycleway', 'bridleway',
          'steps', 'pedestrian', 'corridor'
        ]);

        dontMatch('paths', [
          'point_bar', 'motorway', 'service', 'building_yes',
          'forest', 'boundary', 'boundary_member', 'water', 'railway', 'power_line',
          'motorway_construction', 'fence'
        ]);
      });


      it('matches buildings', () => {
        doMatch('buildings', [
          'building_yes',
          'garage1', 'garage2', 'garage3', 'garage4'
        ]);

        dontMatch('buildings', [
          'building_no', 'building_demolished', 'point_bar', 'motorway', 'service', 'path',
          'forest', 'boundary', 'boundary_member', 'water', 'railway', 'power_line',
          'motorway_construction', 'fence'
        ]);
      });


      it('matches building_parts', () => {
        doMatch('building_parts', [
          'building_part'
        ]);

        dontMatch('building_parts', [
          'building_yes',
          'garage1', 'garage2', 'garage3', 'garage4',
          'building_no', 'building_demolished', 'point_bar', 'motorway', 'service', 'path',
          'forest', 'boundary', 'boundary_member', 'water', 'railway', 'power_line',
          'motorway_construction', 'fence'
        ]);
      });


      it('matches indoor', () => {
        doMatch('indoor', [
          'room', 'indoor_area', 'indoor_bar', 'corridor'
        ]);

        dontMatch('indoor', [
          'downhill_piste', 'piste_track_combo',
          'building_part', 'garage1', 'garage2', 'garage3', 'garage4',
          'building_no', 'point_bar', 'motorway', 'service', 'path', 'building_yes',
          'boundary', 'boundary_member', 'water', 'railway', 'power_line',
          'motorway_construction', 'fence',
          'inner3', 'forest', 'scrub', 'industrial', 'parkinglot', 'building_no',
          'rail_landuse', 'landuse_construction', 'retail',
          'outer', 'inner1', 'inner2'
        ]);
      });


      it('matches pistes', () => {
        doMatch('pistes', [
          'downhill_piste', 'piste_track_combo'
        ]);

        dontMatch('pistes', [
          'room', 'indoor_area', 'indoor_bar', 'corridor',
          'building_part', 'garage1', 'garage2', 'garage3', 'garage4',
          'building_no', 'point_bar', 'motorway', 'service', 'path', 'building_yes',
          'boundary', 'boundary_member', 'water', 'railway', 'power_line',
          'motorway_construction', 'fence',
          'inner3', 'forest', 'scrub', 'industrial', 'parkinglot', 'building_no',
          'rail_landuse', 'landuse_construction', 'retail',
          'outer', 'inner1', 'inner2'
        ]);
      });


      it('matches aerialways', () => {
        doMatch('aerialways', [
          'gondola', 'zip_line'
        ]);

        dontMatch('aerialways', [
          'aerialway_platform', 'old_aerialway_station',

          'downhill_piste', 'piste_track_combo',
          'room', 'indoor_area', 'indoor_bar', 'corridor',
          'building_part', 'garage1', 'garage2', 'garage3', 'garage4',
          'building_no', 'point_bar', 'motorway', 'service', 'path', 'building_yes',
          'boundary', 'boundary_member', 'water', 'railway', 'power_line',
          'motorway_construction', 'fence',
          'inner3', 'forest', 'scrub', 'industrial', 'parkinglot', 'building_no',
          'rail_landuse', 'landuse_construction', 'retail',
          'outer', 'inner1', 'inner2'
        ]);
      });


      it('matches landuse', () => {
        doMatch('landuse', [
          'forest', 'scrub', 'industrial', 'parkinglot', 'building_no',
          'rail_landuse', /*'landuse_construction',*/ 'retail',
          'outer', 'inner1', 'inner2'  // non-interesting members of landuse multipolygon
        ]);

        dontMatch('landuse', [
          'point_bar', 'motorway', 'service', 'path', 'building_yes',
          'boundary', 'boundary_member', 'water', 'railway', 'power_line',
          'motorway_construction', 'fence',
          'shelter',   // See also iD#11153, iD#11184
          'inner3'   // member of landuse multipolygon, but tagged as highway
        ]);
      });


      it('matches boundaries', () => {
        doMatch('boundaries', [
          'boundary',
          // match ways that are part of boundary relations - iD#5601
          'boundary_member', 'boundary_member2',
          // relations
          'boundary_relation', 'boundary_relation2'
        ]);

        dontMatch('boundaries', [
          'boundary_road',   // because boundary also used as highway - iD#4973
          'point_bar', 'motorway', 'service', 'path', 'building_yes',
          'forest', 'water', 'railway', 'power_line',
          'motorway_construction', 'fence'
        ]);
      });


      it('matches water', () => {
        doMatch('water', [
          'point_dock', 'water', 'coastline', 'bay', 'pond',
          'basin', 'reservoir', 'salt_pond', 'river'
        ]);

        dontMatch('water', [
          'point_bar', 'motorway', 'service', 'path', 'building_yes',
          'forest', 'boundary', 'boundary_member', 'railway', 'power_line',
          'motorway_construction', 'fence'
        ]);
      });


      it('matches rail', () => {
        doMatch('rail', [
          'point_rail_station', 'railway', 'rail_landuse'
        ]);

        dontMatch('rail', [
          'rail_streetcar', 'rail_trail',  // because rail also used as highway
          'rail_disused', 'point_old_rail_station', 'point_bar', 'motorway', 'service', 'path',
          'building_yes', 'forest', 'boundary', 'boundary_member', 'water', 'power_line',
          'motorway_construction', 'fence'
        ]);
      });


      it('matches power', () => {
        doMatch('power', [
          'point_generator', 'power_line'
        ]);

        dontMatch('power', [
          'point_bar', 'motorway', 'service', 'path', 'building_yes',
          'forest', 'boundary', 'boundary_member', 'water', 'railway',
          'motorway_construction', 'fence'
        ]);
      });


      it('matches past/future', () => {
        doMatch('past_future', [
          'building_demolished', 'point_old_rail_station', 'rail_disused',
          'motorway_construction', 'cycleway_proposed', 'landuse_construction'
        ]);

        dontMatch('past_future', [
          'rail_trail',  // because rail also used as highway
          'point_bar', 'motorway', 'service', 'path', 'building_yes',
          'forest', 'boundary', 'boundary_member', 'water', 'railway', 'power_line', 'fence'
        ]);
      });


      it('matches others', () => {
        doMatch('others', [
          'fence', 'pipeline'
        ]);

        dontMatch('others', [
          'point_bar', 'motorway', 'service', 'path', 'building_yes',
          'forest', 'boundary', 'boundary_member', 'water', 'railway', 'power_line',
          'motorway_construction', 'retail', 'outer', 'inner1', 'inner2', 'inner3'
        ]);
      });
    });


    describe('hiding', () => {
      it('hides child vertices on a hidden way', () => {
        const a = new Rapid.OsmNode(context, { id: 'a', version: 1 });
        const b = new Rapid.OsmNode(context, { id: 'b', version: 1 });
        const w = new Rapid.OsmWay(context, { id: 'w', nodes: [a.id, b.id], tags: { highway: 'path' }, version: 1 });
        const graph = new Rapid.Graph(context, [a, b, w]);
        const geometry = a.geometry(graph);

        _filters.disable('paths');
        assert.strictEqual(_filters.isHiddenVertex(a, graph, geometry), 'paths');
        assert.strictEqual(_filters.isHiddenVertex(b, graph, geometry), 'paths');
        assert.strictEqual(_filters.isHidden(a, graph, geometry), 'paths');
        assert.strictEqual(_filters.isHidden(b, graph, geometry), 'paths');
      });

      it('hides uninteresting (e.g. untagged or "other") member ways on a hidden multipolygon relation', () => {
        const outer = new Rapid.OsmWay(context, { id: 'outer', version: 1 });
        const inner1 = new Rapid.OsmWay(context, { id: 'inner1', tags: { barrier: 'fence' }, version: 1 });
        const inner2 = new Rapid.OsmWay(context, { id: 'inner2', version: 1 });
        const inner3 = new Rapid.OsmWay(context, { id: 'inner3', tags: { highway: 'residential' }, version: 1 });
        const r = new Rapid.OsmRelation(context, {
          id: 'r',
          tags: { type: 'multipolygon', natural: 'wood' },
          members: [
            { id: outer.id, role: 'outer', type: 'way' },
            { id: inner1.id, role: 'inner', type: 'way' },
            { id: inner2.id, role: 'inner', type: 'way' },
            { id: inner3.id, role: 'inner', type: 'way' }
          ],
          version: 1
        });
        const graph = new Rapid.Graph(context, [outer, inner1, inner2, inner3, r]);

        _filters.disable('landuse');
        assert.strictEqual(_filters.isHidden(outer, graph, outer.geometry(graph)), 'landuse');    // iD#2548
        assert.strictEqual(_filters.isHidden(inner1, graph, inner1.geometry(graph)), 'landuse');  // iD#2548
        assert.strictEqual(_filters.isHidden(inner2, graph, inner2.geometry(graph)), 'landuse');  // iD#2548
        assert.isNull(_filters.isHidden(inner3, graph, inner3.geometry(graph)));                  // iD#2887
      });

      it('hides only versioned entities', () => {
        const a = new Rapid.OsmNode(context, { id: 'a', version: 1 });
        const b = new Rapid.OsmNode(context, { id: 'b' });
        const graph = new Rapid.Graph(context, [a, b]);
        const ageo = a.geometry(graph);
        const bgeo = b.geometry(graph);

        _filters.disable('points');
        assert.strictEqual(_filters.isHidden(a, graph, ageo), 'points');
        assert.isNull(_filters.isHidden(b, graph, bgeo));
      });

      it('shows a hidden entity if forceVisible', () => {
        const a = new Rapid.OsmNode(context, { id: 'a', version: 1 });
        const graph = new Rapid.Graph(context, [a]);
        const ageo = a.geometry(graph);

        _filters.disable('points');
        _filters.forceVisible(['a']);
        assert.isNull(_filters.isHidden(a, graph, ageo));
      });

      it('tells the map which entities forceVisible shows, or lets be hidden again', () => {
        const n1 = new Rapid.OsmNode(context, { id: 'n1', version: 1 });
        const n2 = new Rapid.OsmNode(context, { id: 'n2', version: 1 });
        const w1 = new Rapid.OsmWay(context, { id: 'w1', version: 1, nodes: ['n1', 'n2'], tags: { highway: 'path' } });
        const p1 = new Rapid.OsmNode(context, { id: 'p1', version: 1 });
        const graph = new Rapid.Graph(context, [n1, n2, w1, p1]);
        const told = [];
        const systems = context.systems;
        context.systems = Object.assign({}, systems, {
          editor: { staging: { graph: graph } },
          gfx: {
            scene: { dataChanged: (layerID, dataIDs) => told.push([layerID, ...dataIDs].join(' ')) },
            requestFrame: () => told.push('frame'),
            immediateRedraw: () => told.push('redraw')
          }
        });

        try {
          _filters.disable('points');
          _filters.forceVisible([]);                // (start from nothing)
          told.length = 0;

          _filters.forceVisible(['w1']);            // a way brings its nodes
          assert.deepEqual(told, ['osm w1 n1 n2']);   // (the scene asks for the frame)

          told.length = 0;
          _filters.forceVisible(['w1']);            // the same again: nothing changed
          assert.deepEqual(told, []);

          _filters.forceVisible(['p1']);            // `w1` may be hidden again, `p1` is shown
          assert.deepEqual(told, ['osm w1 n1 n2 p1']);

          told.length = 0;
          _filters.forceVisible([]);
          assert.deepEqual(told, ['osm p1']);

          // With no filter hiding anything, it changes nothing on the map
          _filters.enableAll();
          told.length = 0;
          _filters.forceVisible(['w1']);
          _filters.forceVisible([]);
          assert.deepEqual(told.filter(what => what !== 'redraw'), []);
        } finally {
          context.systems = systems;
        }
      });
    });


    describe('_hashChanged', () => {
      // The url holds `curr` while it's being read
      function hashChanged(curr, prev) {
        context.systems.urlhash = { getParam: k => curr.get(k) };
        try {
          _filters._hashChanged(curr, prev);
        } finally {
          delete context.systems.urlhash;
        }
      }

      it('does nothing when disable_features param is unchanged', () => {
        _filters.enableAll();  // reset
        spyFilterChange.mockClear();

        const curr = new Map([['other', 'value']]);
        const prev = new Map([['other', 'value']]);
        hashChanged(curr, prev);
        assert.lengthOf(spyFilterChange.mock.calls, 0);   // No filterchange should occur
      });

      it('handles disable_features param set to a value', () => {
        _filters.enableAll();  // reset
        spyFilterChange.mockClear();

        // 'water' and 'rail' added to the list
        const curr = new Map([['disable_features', 'water,rail']]);
        const prev = new Map();
        hashChanged(curr, prev);
        assert.isFalse(_filters.isEnabled('water'));
        assert.isFalse(_filters.isEnabled('rail'));
        assert.lengthOf(spyFilterChange.mock.calls, 1);   // filterchange emitted
      });

      it('handles disable_features param set to empty string', () => {
        _filters.disable('water');
        _filters.disable('rail');
        spyFilterChange.mockClear();

        // 'water' and 'rail' removed from the list
        const curr = new Map([['disable_features', '']]);
        const prev = new Map([['disable_features', 'water,rail']]);
        hashChanged(curr, prev);
        assert.isTrue(_filters.isEnabled('water'));
        assert.isTrue(_filters.isEnabled('rail'));
        assert.lengthOf(spyFilterChange.mock.calls, 1);   // filterchange emitted
      });

      it('leaves the filters alone when the disable_features param goes away', () => {
        _filters.enableAll();  // reset
        _filters.disable('water');
        spyFilterChange.mockClear();

        const curr = new Map();
        const prev = new Map([['disable_features', 'water']]);
        hashChanged(curr, prev);
        assert.isFalse(_filters.isEnabled('water'));
        assert.lengthOf(spyFilterChange.mock.calls, 0);
      });

      it('doesn\'t apply a value that was dropped while the url was being read', () => {
        _filters.enableAll();  // reset
        spyFilterChange.mockClear();

        context.systems.urlhash = { getParam: () => undefined };   // dropped already
        try {
          _filters._hashChanged(new Map([['disable_features', 'water']]), new Map());
        } finally {
          delete context.systems.urlhash;
        }
        assert.isTrue(_filters.isEnabled('water'));
        assert.lengthOf(spyFilterChange.mock.calls, 0);
      });
    });

  });


  // Filters that the user wrote, as formulas (`design/filter-system.md` section 7).
  describe('the formulas in the config', () => {
    // A config of its own, so that these can change it.
    let config, ctx, filters;

    beforeEach(async () => {
      ctx = new Rapid.MockContext();
      config = new Rapid.ConfigSystem(ctx);
      ctx.systems = { config: config, editor: new MockEditSystem(ctx), formulas: new Rapid.FormulaSystem(ctx), schema: new Rapid.SchemaSystem(ctx) };
      await ctx.systems.schema.initAsync();
      await ctx.systems.formulas.initAsync();
      config.merge(rapidConfig);
      filters = new Rapid.FilterSystem(ctx);
      await filters.initAsync();
    });

    // What a feature with these tags matches, by itself
    const matched = (tags, geometry) => {
      const node = new Rapid.OsmNode(ctx, { id: 'n1', tags: tags, version: 1 });
      return [...filters.getMatches(node, new Rapid.Graph(ctx, [node]), geometry)];
    };

    it('has one for each filter but "Everything Else", and they can all be read', () => {
      const names = [...config.items('osm', 'formulas').keys()].filter(formulaID => formulaID.startsWith('filter_'));
      assert.sameMembers([...names.map(formulaID => formulaID.replace('filter_', '')), 'others'], filters.keys);
      for (const [filterID, filter] of filters._filters) {
        if (filterID === 'others') continue;
        assert.isNull(filter.formula.error, filterID);
      }
    });

    it('match no vertex, whatever its tags', () => {
      const TAGS = {
        'aerialway': 'pylon', 'amenity': 'parking', 'boundary': 'marker', 'building': 'entrance', 'building:part': 'yes',
        'disused:railway': 'signal', 'highway': 'residential', 'indoor': 'door', 'landuse': 'forest', 'leisure': 'park',
        'natural': 'water', 'piste:type': 'downhill', 'power': 'tower', 'railway': 'switch', 'waterway': 'weir'
      };
      for (const [key, value] of Object.entries(TAGS)) {
        for (const [filterID, filter] of filters._filters) {
          assert.isFalse(filter.formula.matches({ [key]: value }, 'vertex'), `${filterID} ${key}=${value}`);
        }
      }
    });

    it('take a value of "no" as if the tag weren\'t there', () => {
      const KEYS = ['aerialway', 'boundary', 'building', 'building:part', 'indoor', 'landuse', 'leisure', 'natural', 'piste:type', 'power', 'railway', 'waterway'];
      for (const key of KEYS) {
        assert.deepEqual(matched({ [key]: 'no' }, 'area'), ['others'], key);
      }
      assert.deepEqual(matched({ building: 'no', landuse: 'forest' }, 'area'), ['landuse']);
      assert.deepEqual(matched({ building: 'yes', landuse: 'forest' }, 'area'), ['buildings']);
      assert.deepEqual(matched({ boundary: 'administrative', waterway: 'no' }, 'line'), ['boundaries']);
      assert.deepEqual(matched({ boundary: 'administrative', waterway: 'river' }, 'line'), ['water']);
    });

    it('change with the config, and forget what they matched', () => {
      const node = new Rapid.OsmNode(ctx, { id: 'n1', tags: { power: 'line', highway: 'bridleway' }, version: 1 });
      const graph = new Rapid.Graph(ctx, [node]);
      assert.deepEqual([...filters.getMatches(node, graph, 'line')], ['paths', 'power']);

      config.merge({ assetID: 'test', scopes: [{
        scope: 'osm',
        variables: { path_highway_values: ['footway'] },
        formulas: { filter_power: ['geometry == "line"', '&& tags.power == "cable"'], filter_points: null }
      }]});
      assert.deepEqual([...filters.getMatches(node, graph, 'line')], ['others'], 'a new list, and a new formula');
      assert.deepEqual([...filters.getMatches(node, graph, 'point')], ['others']);
      assert.strictEqual(filters.getFilter('power').formula, 'geometry == "line"\n&& tags.power == "cable"');
      filters.clearEntity(node);
      assert.deepEqual([...filters.getMatches(node, graph, 'point')], ['others'], 'one that\'s gone matches nothing');
      assert.include(filters.keys, 'points', 'it stays in the list');
    });

    it('match nothing if they can\'t be read, and the others still work', () => {
      const spyError = spyOn(console, 'error').mockImplementation(() => {});
      try {
        config.merge({ assetID: 'test', scopes: [{ scope: 'osm', formulas: { filter_water: 'tags.waterway ==' } }] });
        assert.lengthOf(spyError.mock.calls, 1);
        assert.match(spyError.mock.calls[0][0], /water/);
      } finally {
        spyError.mockRestore();
      }
      assert.deepEqual(matched({ waterway: 'river' }, 'line'), ['others']);
      assert.deepEqual(matched({ railway: 'rail' }, 'line'), ['rail']);
    });

    it('leave what another filter matches out of the boundaries, which are off at first', async () => {
      await filters.startAsync();
      assert.deepEqual([...filters.hidden], ['boundaries']);
      const TAGS = [
        ['point', { boundary: 'marker' }],
        ['area', { boundary: 'protected_area', leisure: 'nature_reserve' }],
        ['area', { boundary: 'administrative', amenity: 'school' }],
        ['line', { boundary: 'administrative', highway: 'construction' }],
        ['line', { 'boundary': 'administrative', 'disused:railway': 'rail' }],
        ['line', { 'boundary': 'administrative', 'piste:type': 'nordic' }]
      ];
      for (const [geometry, tags] of TAGS) {
        assert.notInclude(matched(tags, geometry), 'boundaries', JSON.stringify(tags));
      }
      assert.deepEqual(matched({ boundary: 'administrative' }, 'line'), ['boundaries']);
      assert.deepEqual(matched({ type: 'boundary', boundary: 'protected_area', leisure: 'nature_reserve' }, 'relation'), ['boundaries'], 'no other filter matches it');
    });

    it('match nothing without a config, so everything is "Everything Else"', async () => {
      delete ctx.systems.config;
      ctx.systems.formulas = new Rapid.FormulaSystem(ctx);
      filters = new Rapid.FilterSystem(ctx);
      await filters.initAsync();
      assert.deepEqual(matched({ waterway: 'river' }, 'line'), ['others']);
    });
  });


  describe('custom filters', () => {
    const TREES = { id: 'custom-trees', name: 'Trees', formula: 'tags.natural == "tree"' };
    let ctx, database, filters;

    async function makeFilters() {
      const result = new Rapid.FilterSystem(ctx);
      await result.initAsync();
      await result.startAsync();
      return result;
    }

    function hiddenBy(tags, geometry = 'point') {
      const props = { id: 'x', tags: tags, version: 1 };
      if (geometry === 'point') {
        const node = new Rapid.OsmNode(ctx, props);
        return filters.isHidden(node, new Rapid.Graph(ctx, [node]), 'point');
      } else {
        const way = new Rapid.OsmWay(ctx, props);
        return filters.isHidden(way, new Rapid.Graph(ctx, [way]), geometry);
      }
    }

    beforeEach(async () => {
      ctx = new Rapid.MockContext();
      ctx.systems = {
        config:   context.systems.config,
        database: new Rapid.DatabaseSystem(ctx),
        editor:   new MockEditSystem(ctx),
        formulas: new Rapid.FormulaSystem(ctx),
        schema:   context.systems.schema
      };
      database = ctx.systems.database;
      await database.initAsync();
      await database.clear('filters');
      filters = await makeFilters();
      filters.enableAll();
    });

    it('hides everything it matches when it\'s off, whatever else the feature matched', async () => {
      await filters.saveFilterAsync(TREES);
      assert.isNull(hiddenBy({ natural: 'tree' }));

      filters.disable('custom-trees');
      assert.isTrue(filters.isEnabled('points'));
      assert.strictEqual(hiddenBy({ natural: 'tree' }), 'custom-trees');
      assert.isNull(hiddenBy({ amenity: 'bench' }));
    });

    it('is hidden by any other filter that matches it', async () => {
      await filters.saveFilterAsync(TREES);
      filters.disable('points');
      assert.isTrue(filters.isEnabled('custom-trees'));
      assert.strictEqual(hiddenBy({ natural: 'tree' }), 'points');
      assert.isNull(hiddenBy({ natural: 'tree_row' }, 'line'));
    });

    it('takes what it matches out of "Everything Else"', async () => {
      filters.disable('others');
      assert.strictEqual(hiddenBy({ barrier: 'fence' }, 'line'), 'others');
      await filters.saveFilterAsync({ id: 'fences', name: 'Fences', formula: 'tags.barrier == "fence"' });
      assert.isNull(hiddenBy({ barrier: 'fence' }, 'line'));
      assert.strictEqual(hiddenBy({ barrier: 'wall' }, 'line'), 'others');
    });

    it('hides what one filter hides, even if another custom filter shows it', async () => {
      await filters.saveFilterAsync(TREES);
      await filters.saveFilterAsync({ id: 'custom-named', name: 'Named', formula: 'tags.name != null', enabled: false });
      assert.strictEqual(hiddenBy({ natural: 'tree', name: 'General Sherman' }), 'custom-named');
    });

    it('hides by the same rule as the filters that come with Rapid', async () => {
      await filters.saveFilterAsync(TREES);
      filters.disable('power');
      assert.strictEqual(hiddenBy({ building: 'yes', power: 'substation' }, 'area'), 'power', 'though buildings are shown');
      assert.isNull(hiddenBy({ building: 'yes' }, 'area'));
      filters.disable('buildings');
      assert.strictEqual(hiddenBy({ building: 'yes', power: 'substation' }, 'area'), 'buildings');
      assert.isNull(hiddenBy({ barrier: 'fence' }, 'line'));
      filters.disable('others');
      assert.strictEqual(hiddenBy({ barrier: 'fence' }, 'line'), 'others');
    });

    it('reads the geometry, the schema\'s lists, and pastFuture()', async () => {
      await filters.saveFilterAsync({
        id: 'custom-a', name: 'A', enabled: false,
        formula: 'geometry == "line" && tags.highway in vars.path_highway_values && tags.surface == null'
      });
      assert.strictEqual(hiddenBy({ highway: 'footway' }, 'line'), 'custom-a');
      assert.isNull(hiddenBy({ highway: 'footway' }, 'area'));
      assert.isNull(hiddenBy({ highway: 'footway', surface: 'paved' }, 'line'));

      await filters.saveFilterAsync({ id: 'custom-a', formula: 'tags.construction == null && pastFuture(tags)' });
      assert.strictEqual(hiddenBy({ 'disused:shop': 'yes' }), 'custom-a');
      assert.isNull(hiddenBy({ shop: 'yes' }), 'a tag it names that isn\'t there isn\'t found');
    });

    it('matches nothing with a formula that can\'t be read, or that fails for the feature', async () => {
      await filters.saveFilterAsync({ id: 'custom-a', name: 'A', formula: 'tags.natural ==', enabled: false });
      assert.isNull(hiddenBy({ natural: 'tree' }));
      await filters.saveFilterAsync({ id: 'custom-a', formula: 'double(tags.width) > 2.0' });
      assert.isNull(hiddenBy({ natural: 'tree' }));
      assert.isNull(hiddenBy({ width: '3 m' }));
      assert.strictEqual(hiddenBy({ width: '3' }), 'custom-a');
    });

    it('forgets what was matched when a formula changes, or the filter is deleted', async () => {
      await filters.saveFilterAsync({ ...TREES, enabled: false });
      const node = new Rapid.OsmNode(ctx, { id: 'n', tags: { natural: 'tree' }, version: 1 });
      const graph = new Rapid.Graph(ctx, [node]);
      assert.strictEqual(filters.isHidden(node, graph, 'point'), 'custom-trees');

      await filters.saveFilterAsync({ id: 'custom-trees', formula: 'tags.amenity == "bench"' });
      assert.isNull(filters.isHidden(node, graph, 'point'));
      await filters.saveFilterAsync({ id: 'custom-trees', formula: TREES.formula });
      assert.strictEqual(filters.isHidden(node, graph, 'point'), 'custom-trees');

      await filters.deleteFilterAsync('custom-trees');
      assert.isNull(filters.isHidden(node, graph, 'point'));
      assert.notInclude(filters.keys, 'custom-trees');
      assert.isUndefined(await database.get('filters', 'custom-trees'));
    });

    it('matches again after the config changes', async () => {
      const config = new Rapid.ConfigSystem(ctx);
      const schema = new Rapid.SchemaSystem(ctx);
      ctx.systems.config = config;
      ctx.systems.schema = schema;
      ctx.systems.formulas = new Rapid.FormulaSystem(ctx);
      await schema.initAsync();
      await ctx.systems.formulas.initAsync();
      filters = await makeFilters();
      await filters.saveFilterAsync({ id: 'custom-a', name: 'A', formula: 'tags.highway in vars.path_highway_values', enabled: false });

      const way = new Rapid.OsmWay(ctx, { id: 'w', tags: { highway: 'footway' }, version: 1 });
      const graph = new Rapid.Graph(ctx, [way]);
      assert.isNull(filters.isHidden(way, graph, 'line'), 'no lists yet');
      assert.notInclude([...filters.getMatches(way, graph, 'line')], 'paths');

      config.merge(rapidConfig);
      assert.strictEqual(filters.isHidden(way, graph, 'line'), 'custom-a');
      assert.include([...filters.getMatches(way, graph, 'line')], 'paths');
    });

    it('hides a way\'s vertices, and the plain members of a relation, with it', async () => {
      await filters.saveFilterAsync({ id: 'custom-wood', name: 'Wood', formula: 'tags.natural == "wood"', enabled: false });
      const a = new Rapid.OsmNode(ctx, { id: 'a', loc: [0, 0], version: 1 });
      const b = new Rapid.OsmNode(ctx, { id: 'b', loc: [1, 0], version: 1 });
      const inner = new Rapid.OsmWay(ctx, { id: 'inner', nodes: ['a', 'b'], version: 1 });
      const r = new Rapid.OsmRelation(ctx, {
        id: 'r', version: 1, tags: { type: 'multipolygon', natural: 'wood' },
        members: [{ id: 'inner', role: 'inner', type: 'way' }]
      });
      const graph = new Rapid.Graph(ctx, [a, b, inner, r]);
      assert.strictEqual(filters.isHidden(inner, graph, 'line'), 'custom-wood');
      assert.strictEqual(filters.isHidden(a, graph, 'vertex'), 'custom-wood');
    });

    it('says whether a preset would be hidden', async () => {
      const preset = { tags: { natural: 'tree' }, setTags: () => ({ natural: 'tree' }) };
      await filters.saveFilterAsync({ ...TREES, enabled: false });
      assert.strictEqual(filters.isHiddenPreset(preset, 'point'), 'custom-trees');
      assert.strictEqual(filters.isHiddenPreset(preset, 'vertex'), 'custom-trees');

      filters.enable('custom-trees');
      assert.isNull(filters.isHiddenPreset(preset, 'point'));
      filters.disable('points');
      assert.strictEqual(filters.isHiddenPreset(preset, 'point'), 'points', 'any that\'s off hides it');
      assert.isNull(filters.isHiddenPreset(preset, 'vertex'));
      filters.disable('others');
      const fence = { tags: { barrier: 'fence' }, setTags: () => ({ barrier: 'fence' }) };
      assert.strictEqual(filters.isHiddenPreset(fence, 'line'), 'others');
      assert.isNull(filters.isHiddenPreset(fence, 'vertex'));

      const plainVertex = { tags: {}, setTags: () => ({}) };
      await filters.saveFilterAsync({ id: 'custom-all', formula: 'true', enabled: false });
      assert.strictEqual(filters.isHiddenPreset(preset, 'vertex'), 'custom-all');
      assert.isNull(filters.isHiddenPreset(plainVertex, 'vertex'), 'a vertex with no tags isn\'t tried');
    });


    describe('tagged vertices', () => {
      const CROSSINGS = { id: 'custom-crossings', name: 'Crossings', formula: 'geometry == "vertex" && tags.highway == "crossing"' };
      let crossing, plain, sourced, fresh, road, graph;

      beforeEach(() => {
        crossing = new Rapid.OsmNode(ctx, { id: 'crossing', loc: [0, 0], version: 1, tags: { highway: 'crossing' } });
        plain = new Rapid.OsmNode(ctx, { id: 'plain', loc: [1, 0], version: 1 });
        sourced = new Rapid.OsmNode(ctx, { id: 'sourced', loc: [2, 0], version: 1, tags: { source: 'survey' } });
        fresh = new Rapid.OsmNode(ctx, { id: 'fresh', loc: [3, 0], tags: { highway: 'crossing' } });   // (no version)
        road = new Rapid.OsmWay(ctx, {
          id: 'road', nodes: ['crossing', 'plain', 'sourced', 'fresh'], version: 1, tags: { highway: 'residential' }
        });
        graph = new Rapid.Graph(ctx, [crossing, plain, sourced, fresh, road]);
      });

      const hidden = node => filters.isHidden(node, graph, 'vertex');

      it('are hidden by a custom filter that\'s off, though their way is shown', async () => {
        await filters.saveFilterAsync(CROSSINGS);
        assert.isNull(hidden(crossing));

        filters.disable('custom-crossings');
        assert.strictEqual(hidden(crossing), 'custom-crossings');
        assert.isNull(hidden(plain));
        assert.isNull(hidden(fresh), 'the user just made it');
        assert.isNull(filters.isHidden(road, graph, 'line'));
        assert.isNull(filters.isHiddenWithWays(crossing, graph), 'its way is shown');
        assert.isFalse(filters.hasHiddenConnections(road, graph), 'the way can be edited');
        assert.isFalse(filters.hasHiddenConnections(crossing, graph));

        filters.forceVisible(['crossing']);
        assert.isNull(hidden(crossing));
      });

      it('are shown by a custom filter that\'s on, though their way is hidden', async () => {
        await filters.saveFilterAsync(CROSSINGS);
        filters.disableAll();
        filters.enable('custom-crossings');
        assert.isNull(hidden(crossing));
        assert.strictEqual(hidden(plain), 'traffic_roads');
        assert.strictEqual(filters.isHiddenWithWays(crossing, graph), 'traffic_roads');
        assert.isTrue(filters.hasHiddenConnections(crossing, graph), 'it can\'t be dragged');

        // ..unless another one that's off hides it
        await filters.saveFilterAsync({ id: 'custom-nodes', formula: 'geometry == "vertex"', enabled: false });
        assert.strictEqual(hidden(crossing), 'custom-nodes');
      });

      it('follow their ways when no custom filter matches them', async () => {
        await filters.saveFilterAsync({ ...CROSSINGS, formula: 'tags.barrier == "kerb"', enabled: false });
        assert.isNull(hidden(crossing));
        filters.disable('traffic_roads');
        assert.strictEqual(hidden(crossing), 'traffic_roads');
      });

      it('aren\'t matched by the built-in filters, and untagged ones aren\'t by any', async () => {
        await filters.saveFilterAsync({ id: 'custom-all', formula: 'true', enabled: false });
        assert.deepEqual([...filters.getMatches(crossing, graph, 'vertex')], ['custom-all']);
        assert.deepEqual([...filters.getMatches(plain, graph, 'vertex')], []);
        assert.deepEqual([...filters.getMatches(sourced, graph, 'vertex')], [], 'nothing interesting');
      });

      it('are counted under the filter that hides them', async () => {
        await filters.saveFilterAsync({ ...CROSSINGS, enabled: false });
        const shown = filters.filterScene([crossing, plain, sourced, fresh, road], graph);
        assert.deepEqual(shown.map(entity => entity.id), ['plain', 'sourced', 'fresh', 'road']);
        assert.strictEqual(filters.getStats()['custom-crossings'].count, 1);
      });
    });

    it('counts what it hides', async () => {
      await filters.saveFilterAsync({ ...TREES, enabled: false });
      const nodes = ['a', 'b', 'c'].map((id, i) => new Rapid.OsmNode(ctx, { id: id, version: 1, tags: { natural: i ? 'tree' : 'rock' } }));
      const shown = filters.filterScene(nodes, new Rapid.Graph(ctx, nodes));
      assert.deepEqual(shown.map(node => node.id), ['a']);
      assert.deepEqual(filters.getStats()['custom-trees'], { enabled: false, count: 2 });
    });

    it('keeps the filters, and whether each is on, for the next start', async () => {
      const treesID = await filters.saveFilterAsync({ name: 'Trees', description: 'Every tree', formula: TREES.formula, createdAt: 2 });
      await filters.saveFilterAsync({ id: 'custom-first', name: 'First', formula: 'true', createdAt: 1 });
      assert.strictEqual(treesID, 'trees');
      filters.disable(treesID);
      assert.isFalse((await database.get('filters', treesID)).enabled);

      const next = await makeFilters();
      assert.deepEqual(next.keys.slice(-4), ['past_future', 'custom-first', treesID, 'others']);
      assert.isTrue(next.isEnabled('custom-first'));
      assert.isFalse(next.isEnabled(treesID));
      assert.isTrue(next.hidden.has(treesID));
      assert.deepEqual(next.getFilter(treesID), {
        id: treesID, name: 'Trees', description: 'Every tree', formula: TREES.formula, enabled: false, isBuiltin: false, createdAt: 2
      });
      assert.strictEqual(next.displayName(treesID), 'Trees');
    });

    it('keeps its other properties when one is saved', async () => {
      await filters.saveFilterAsync({ ...TREES, description: 'Mine', enabled: false, createdAt: 5 });
      await filters.saveFilterAsync({ id: 'custom-trees', name: 'Every tree' });
      assert.deepEqual(filters.getFilter('custom-trees'), { ...TREES, name: 'Every tree', description: 'Mine', enabled: false, isBuiltin: false, createdAt: 5 });
    });

    it('is called by its formula if it has no name', async () => {
      const filterID = await filters.saveFilterAsync({ name: '', formula: TREES.formula });
      assert.strictEqual(filters.displayName(filterID), TREES.formula);
      assert.strictEqual(filters.getFilter(filterID).name, '');
    });

    it('isn\'t tried on a vertex with no tags, nor a relation that isn\'t a boundary', () => {
      const node = new Rapid.OsmNode(context, { id: 'n1', loc: [0, 0], tags: { highway: 'crossing' } });
      const plain = new Rapid.OsmNode(context, { id: 'n2', loc: [0, 0], tags: {} });
      const route = new Rapid.OsmRelation(context, { id: 'r1', tags: { type: 'route' } });
      const boundary = new Rapid.OsmRelation(context, { id: 'r2', tags: { type: 'boundary' } });
      assert.isTrue(filters.canMatch(node, 'point'));
      assert.isTrue(filters.canMatch(node, 'vertex'));
      assert.isTrue(filters.canMatch(plain, 'point'));
      assert.isFalse(filters.canMatch(plain, 'vertex'));
      assert.isFalse(filters.canMatch(route, 'relation'));
      assert.isTrue(filters.canMatch(boundary, 'relation'));
    });

    it('gets an ID from its name, that no other filter has', async () => {
      const add = name => filters.saveFilterAsync({ name: name, formula: 'true' });
      assert.strictEqual(await add('  Big trees! '), 'big_trees');
      assert.strictEqual(await add('Big Trees'), 'big_trees_2');
      assert.strictEqual(await add('Water'), 'water_2', 'one that comes with Rapid');
      assert.strictEqual(await add('Bäume & Büsche'), 'bäume_büsche');
      assert.strictEqual(await add('木'), '木');
      assert.strictEqual(await add('?!'), 'filter');

      await filters.deleteFilterAsync('rail');
      assert.strictEqual(await add('Rail'), 'rail_2', 'restoring the defaults needs `rail`');

      await filters.saveFilterAsync({ id: 'big_trees', name: 'Small trees' });
      assert.strictEqual(filters.displayName('big_trees'), 'Small trees', 'it keeps its ID');
    });

    it('isn\'t saved in the settings, and a link says nothing about it', async () => {
      const saved = [];
      const params = new Map();
      ctx.systems.settings = { get: () => undefined, set: (k, v) => saved.push(v) };
      ctx.systems.urlhash = { getParam: k => params.get(k), setParam: (k, v) => (v === null ? params.delete(k) : params.set(k, v)) };
      await filters.saveFilterAsync(TREES);
      params.set('disable_features', 'water');
      filters._hashChanged(params, new Map());
      assert.isFalse(filters.isEnabled('water'));

      filters.disable('custom-trees');
      assert.deepEqual(saved, []);
      assert.isTrue(params.has('disable_features'), 'the link still says which built-in filters are off');

      filters._hashChanged(new Map([['disable_features', 'water']]), new Map());
      assert.isFalse(filters.isEnabled('custom-trees'));

      filters.disable('rail');
      assert.deepEqual(saved, ['boundaries,rail']);
      assert.isFalse(params.has('disable_features'));
    });
  });


  describe('the filters that come with Rapid', () => {
    let ctx, database, filters, saved;

    async function makeFilters() {
      const result = new Rapid.FilterSystem(ctx);
      await result.initAsync();
      await result.startAsync();
      return result;
    }

    const matched = (tags, geometry) => {
      const node = new Rapid.OsmNode(ctx, { id: 'n1', tags: tags, version: 1 });
      return [...filters.getMatches(node, new Rapid.Graph(ctx, [node]), geometry)];
    };

    beforeEach(async () => {
      saved = undefined;
      ctx = new Rapid.MockContext();
      ctx.systems = {
        config:   context.systems.config,
        database: new Rapid.DatabaseSystem(ctx),
        editor:   new MockEditSystem(ctx),
        formulas: new Rapid.FormulaSystem(ctx),
        l10n:     { t: key => key.replace(/^filters\./, 'en ') },
        schema:   context.systems.schema,
        settings: { initAsync: () => Promise.resolve(), registerSync: () => {}, on: () => {}, get: () => saved, set: (k, v) => { saved = v; } }
      };
      database = ctx.systems.database;
      await database.initAsync();
      await database.clear('filters');
      filters = await makeFilters();
    });

    it('are put in the database the first time, as ones that the user didn\'t change', async () => {
      const records = await database.getAll('filters');
      assert.sameMembers(records.map(record => record.id), filters.keys);
      assert.lengthOf(records, 16);
      for (const record of records) {
        assert.deepInclude(record, { name: null, description: null, formula: null });
      }

      // One that's not there yet, of a new version of Rapid, is added later
      await database.delete('filters', 'pistes');
      filters = await makeFilters();
      assert.lengthOf(filters.keys, 16);
      assert.isObject(await database.get('filters', 'pistes'));
    });

    it('can be changed, and what isn\'t changed follows Rapid', async () => {
      const before = filters.getFilter('power');
      assert.deepInclude(before, { id: 'power', name: 'en power.description', description: 'en power.tooltip', enabled: true, isBuiltin: true });

      // As the Formula Editor does: it gives them all
      await filters.saveFilterAsync({ ...before, formula: 'tags.power == "line"' });
      assert.deepInclude(await database.get('filters', 'power'), { name: null, description: null, formula: 'tags.power == "line"' });
      assert.deepEqual(matched({ power: 'line' }, 'line'), ['power']);
      assert.deepEqual(matched({ power: 'substation' }, 'area'), ['others']);

      filters = await makeFilters();
      ctx.systems.l10n.t = key => key.replace(/^filters\./, 'fr ');
      assert.deepInclude(filters.getFilter('power'), { name: 'fr power.description', formula: 'tags.power == "line"' });
      assert.strictEqual(filters.keys.indexOf('power'), 13, 'it keeps its place');

      await filters.saveFilterAsync({ id: 'power', name: 'Wires', description: '', formula: before.formula });
      assert.deepInclude(await database.get('filters', 'power'), { name: 'Wires', description: '', formula: null });
      assert.strictEqual(filters.displayName('power'), 'Wires');
      assert.strictEqual(filters.getFilter('power').description, '');
    });

    it('can be deleted, and stay deleted', async () => {
      filters.disable('water');
      assert.deepEqual(matched({ waterway: 'river' }, 'line'), ['water']);
      await filters.deleteFilterAsync('water');
      assert.notInclude(filters.keys, 'water');
      assert.isNull(filters.getFilter('water'));
      assert.isFalse(filters.hidden.has('water'));
      assert.deepEqual(matched({ waterway: 'river' }, 'line'), ['others']);

      filters = await makeFilters();
      assert.lengthOf(filters.keys, 15);
      assert.notInclude(filters.keys, 'water');

      let error;
      await filters.saveFilterAsync({ id: 'water', formula: 'true' }).catch(err => { error = err; });
      assert.instanceOf(error, Error, 'restoring the defaults brings it back, nothing else');
      assert.notInclude(filters.keys, 'water');
    });

    it('leave what only they matched to "Everything Else", which can be deleted too', async () => {
      await filters.deleteFilterAsync('points');
      assert.deepEqual(matched({ amenity: 'bench' }, 'point'), ['others']);
      assert.deepEqual(matched({ highway: 'crossing' }, 'vertex'), [], 'it goes with its ways');

      await filters.deleteFilterAsync('others');
      assert.deepEqual(matched({ amenity: 'bench' }, 'point'), []);
      assert.deepEqual(matched({ barrier: 'fence' }, 'line'), []);
    });

    it('has no formula for "Everything Else"', async () => {
      assert.isNull(filters.getFilter('others').formula);
      await filters.saveFilterAsync({ id: 'others', name: 'The rest', formula: 'true' });
      assert.isNull(filters.getFilter('others').formula);
      assert.strictEqual(filters.displayName('others'), 'The rest');
      assert.deepEqual(matched({ waterway: 'river' }, 'line'), ['water']);
    });

    it('are as they were at first after restoring the defaults, and the user\'s own stay', async () => {
      const order = filters.keys;
      await filters.saveFilterAsync({ name: 'Trees', formula: 'tags.natural == "tree"', enabled: false });
      await filters.saveFilterAsync({ id: 'power', name: 'Wires', formula: 'tags.power == "line"' });
      await filters.deleteFilterAsync('water');
      await filters.deleteFilterAsync('others');
      filters.enable('boundaries');
      filters.disable('rail');

      await filters.restoreDefaultsAsync();
      for (let i = 0; i < 2; i++) {
        assert.deepEqual(filters.keys, [...order.slice(0, -1), 'trees', 'others']);
        assert.sameMembers([...filters.hidden], ['boundaries', 'trees']);
        assert.strictEqual(filters.displayName('power'), 'en power.description');
        assert.deepEqual(matched({ power: 'substation' }, 'area'), ['power']);
        assert.deepEqual(matched({ waterway: 'river' }, 'line'), ['water']);
        filters = await makeFilters();   // ..and after a reload
      }
      assert.strictEqual(saved, 'boundaries');
    });

    it('keep whether they\'re on in the settings, which sync', async () => {
      filters.disable('rail');
      assert.strictEqual(saved, 'boundaries,rail');
      assert.notProperty(await database.get('filters', 'rail'), 'enabled');
      await filters.saveFilterAsync({ id: 'rail', enabled: true });
      assert.strictEqual(saved, 'boundaries');
      assert.isTrue(filters.isEnabled('rail'));
    });
  });


  // What's matched for an entity can change when data arrives (a relation gains members) and when
  // it's edited, so the cache forgets it then (`EditSystem`'s `merge` and `stagingchange`).
  describe('the cache, when data arrives or is edited', () => {
    let ctx, editor, filters, n1, graph;
    beforeEach(async () => {
      ctx = new Rapid.MockContext();
      editor = new Rapid.MockSystem(ctx);
      ctx.systems = { editor: editor, formulas: new Rapid.FormulaSystem(ctx) };
      filters = new Rapid.FilterSystem(ctx);
      n1 = new Rapid.OsmNode(ctx, { id: 'n1', loc: [0, 0], tags: { amenity: 'bench' } });
      graph = new Rapid.Graph(ctx, [n1]);
      editor.staging = { graph: graph };
      await filters.initAsync();
      filters.getMatches(n1, graph, 'point');
      assert.isTrue(filters._cache.has(n1));
    });

    it('forgets what was matched for what arrived', () => {
      editor.emit('merge', new Set(['n1', 'n2']));   // (`n2` isn't in this graph: a deleted node, say)
      assert.isFalse(filters._cache.has(n1));
    });

    it('forgets what was matched for what an edit changed, without changing the entity', () => {
      const oldKey = n1.key;
      editor.emit('stagingchange', { complete: () => new Map([['n1', n1]]), didChange: {} });
      assert.isFalse(filters._cache.has(n1));
      assert.strictEqual(n1.key, oldKey);   // other graphs share the object, so it isn't touched
    });
  });


  describe('settings', () => {
    class MockUrlHashSystem extends Rapid.MockSystem {
      constructor(context, params = {}) {
        super(context);
        this.id = 'urlhash';
        this.params = new Map(Object.entries(params));
        this.initialHashParams = new Map(this.params);
      }
      hasParam(k) { return this.params.has(k); }
      getParam(k) { return this.params.get(k); }
      setParam(k, v) {
        if (v === null) {
          this.params.delete(k);
        } else {
          this.params.set(k, v);
        }
      }
    }

    // A FilterSystem started with real settings (holding `saved` as the disabled filters) and the given url params.
    function startFilters(saved, params) {
      const ctx = new Rapid.MockContext();
      ctx.systems = {
        editor:   new MockEditSystem(ctx),
        formulas: new Rapid.FormulaSystem(ctx),
        settings: new Rapid.SettingsSystem(ctx),
        storage:  new Rapid.StorageSystem(ctx),
        urlhash:  new MockUrlHashSystem(ctx, params)
      };
      const filters = new Rapid.FilterSystem(ctx);
      const settings = ctx.systems.settings;
      const urlhash = ctx.systems.urlhash;
      return settings.initAsync()
        .then(() => settings.set('filters.disabledFilters', saved))
        .then(() => filters.initAsync())
        .then(() => filters.startAsync())
        .then(() => ({ filters, settings, urlhash }));
    }

    function savedFilters(settings) {
      return settings.get('filters.disabledFilters').split(',').filter(Boolean);
    }

    it('takes the disabled filters a sync brings, so the next toggle keeps them', () => {
      let settings;
      return startFilters('boundaries')
        .then(result => {
          const filters = result.filters;
          settings = result.settings;

          // Another browser hid `buildings`, and a sync brings it here
          settings.set('filters.disabledFilters', 'boundaries,buildings');
          assert.isFalse(filters.isEnabled('buildings'));

          filters.toggle('points');
          assert.sameMembers(savedFilters(settings), ['boundaries', 'buildings', 'points']);
        })
        .finally(() => settings?.unset('filters.disabledFilters'));
    });

    it('applies a link\'s disable_features without saving it, until the user changes a filter', () => {
      let settings;
      return startFilters('boundaries', { disable_features: 'water' })
        .then(result => {
          const filters = result.filters;
          const urlhash = result.urlhash;
          settings = result.settings;

          assert.isFalse(filters.isEnabled('water'));
          assert.isTrue(filters.isEnabled('boundaries'));
          assert.deepEqual(savedFilters(settings), ['boundaries']);
          assert.strictEqual(urlhash.getParam('disable_features'), 'water');   // left as the link had it

          // The link wins over a sync while it's in the url
          settings.set('filters.disabledFilters', 'boundaries,rail');
          assert.isTrue(filters.isEnabled('rail'));

          // A change the user makes is saved, but only that change, and the link's filters leave the url
          filters.toggle('points');
          assert.sameMembers(savedFilters(settings), ['boundaries', 'rail', 'points']);
          assert.isFalse(urlhash.hasParam('disable_features'));
          assert.isFalse(filters.isEnabled('water'));   // still shown as the link had it

          // Saving a filter again doesn't bring back the saved ones over the link's
          filters.toggle('paths');
          assert.isFalse(filters.isEnabled('water'));

          // From then on, a sync is taken (another browser showed rail)
          settings.set('filters.disabledFilters', 'boundaries,points,paths');
          assert.isTrue(filters.isEnabled('water'));
          assert.isTrue(filters.isEnabled('rail'));
        })
        .finally(() => settings?.unset('filters.disabledFilters'));
    });

    it('doesn\'t write the filters to the url, and ignores filters in it that don\'t exist', () => {
      let settings;
      return startFilters('boundaries', { disable_features: 'water,bogus' })
        .then(result => {
          const filters = result.filters;
          const urlhash = result.urlhash;
          settings = result.settings;

          filters.toggle('points');
          filters.toggle('points');   // back as the link had it, but the link's filters left the url
          assert.isFalse(urlhash.hasParam('disable_features'));
          return startFilters('boundaries');
        })
        .then(result => {
          result.filters.toggle('rail');
          assert.isFalse(result.urlhash.hasParam('disable_features'));
        })
        .finally(() => settings?.unset('filters.disabledFilters'));
    });

    it('saves an empty list when the user shows every filter', () => {
      let settings;
      return startFilters('boundaries')
        .then(result => {
          settings = result.settings;
          result.filters.enableAll();
          assert.strictEqual(settings.get('filters.disabledFilters'), '');
        })
        .finally(() => settings?.unset('filters.disabledFilters'));
    });
  });

});
