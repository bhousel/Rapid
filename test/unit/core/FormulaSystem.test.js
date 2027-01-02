import { beforeEach, describe, it, spyOn } from 'bun:test';
import { assert } from 'chai';
import { readFileSync } from 'node:fs';
import JSON5 from 'json5';
import * as Rapid from '../../../modules/headless.js';


const rapidConfig = JSON5.parse(readFileSync(new URL('../../../data/rapid_config.json5', import.meta.url), 'utf8'));


describe('FormulaSystem', () => {
  let config, context, formulas, changes, merges;

  const merge = props => config.merge({ assetID: `test_${merges++}`, scopes: [{ scope: 'osm', ...props }] });
  const evaluate = (kind, text, values) => new Rapid.Expression(text, formulas.environment(kind)).evaluate(values);

  beforeEach(async () => {
    context = new Rapid.MockContext();
    config = context.systems.config = new Rapid.ConfigSystem(context);
    formulas = context.systems.formulas = new Rapid.FormulaSystem(context);
    await config.loadedAsync();
    await formulas.initAsync();
    changes = merges = 0;
    formulas.on('formulachange', () => { changes++; });
  });


  describe('constructor', () => {
    it('constructs a FormulaSystem from a context', () => {
      assert.instanceOf(formulas, Rapid.FormulaSystem);
      assert.strictEqual(formulas.id, 'formulas');
      assert.strictEqual(formulas.context, context);
    });

    it('works with no other system', async () => {
      const ctx = new Rapid.MockContext();
      const alone = ctx.systems.formulas = new Rapid.FormulaSystem(ctx);
      await alone.initAsync();
      assert.deepEqual(alone.vars, {});
      assert.isTrue(new Rapid.Expression('tags.a == "b"', alone.environment('tags')).evaluate({ tags: { a: 'b' } }));
      assert.isFalse(alone.isPastFuture({ highway: 'construction' }));
      assert.deepEqual(alone.workerData(['t']), { vars: {}, tables: {} });
    });
  });


  describe('environment', () => {
    it('lets each kind of formula read its own names', () => {
      const READS = {
        clean:     ['source.a'],
        transform: ['source.a'],
        match:     ['source.a', 'tags.a', 'candidate.a'],
        tags:      ['tags.a', 'geometry']
      };
      const all = new Set(Object.values(READS).flat());
      for (const [kind, reads] of Object.entries(READS)) {
        for (const text of all) {
          const error = new Rapid.Expression(text, formulas.environment(kind)).error;
          if (reads.includes(text)) {
            assert.isNull(error, `${kind} reads ${text}`);
          } else {
            assert.match(error, /Unknown name/, `${kind} doesn't read ${text}`);
          }
        }
      }
    });

    it('has the lookup tables as they are now, except for the kind `tags`', () => {
      const before = formulas.environment('clean');
      const rows = new Map([['1', { highway: 'path' }]]);
      context.systems.rapid = { tableRows: new Map([['types', rows]]) };

      assert.strictEqual(formulas.environment('clean'), before, 'nothing has to be parsed again');
      for (const kind of ['clean', 'transform', 'match']) {
        assert.deepEqual(evaluate(kind, 'lookup(tables.types, source.t)', { source: { t: '1' } }), { highway: 'path' }, kind);
      }
      assert.strictEqual(formulas.environment('tags').tables().size, 0);
    });

    it('is the same object until a variable changes', () => {
      merge({ variables: { path_highway_values: ['path'] } });
      const before = formulas.environment('tags');
      assert.strictEqual(formulas.environment('tags'), before);

      merge({ presets: { 'highway/path': { name: 'Path', geometry: ['line'], tags: { highway: 'path' } } } });
      assert.strictEqual(formulas.environment('tags'), before, 'a preset doesn\'t matter');

      merge({ variables: { path_highway_values: ['path', 'footway'] } });
      assert.notStrictEqual(formulas.environment('tags'), before);
      assert.isTrue(evaluate('tags', 'tags.highway in vars.path_highway_values', { tags: { highway: 'footway' } }));
    });
  });


  describe('registerFunction', () => {
    it('adds a function that formulas can call, and makes the environments again', () => {
      const before = formulas.environment('match');
      const fn = (a, b) => a.x === b.x;
      formulas.registerFunction('sameX(map, map): bool', fn);

      const environment = formulas.environment('match');
      assert.notStrictEqual(environment, before);
      assert.isTrue(evaluate('match', 'sameX(tags, candidate)', { tags: { x: '1' }, candidate: { x: '1' } }));

      formulas.registerFunction('sameX(map, map): bool', fn);
      assert.strictEqual(formulas.environment('match'), environment, 'adding it again changes nothing');
    });

    it('doesn\'t add it to exclude rules, since a worker that evaluates them doesn\'t have it', () => {
      formulas.registerFunction('isOdd(map): bool', () => true);
      assert.isTrue(evaluate('transform', 'isOdd(source)', { source: {} }));
      assert.throws(() => evaluate('clean', 'isOdd(source)', { source: {} }));
      assert.throws(() => evaluate('clean', 'pastFuture(source)', { source: {} }));
    });
  });


  describe('vars', () => {
    it('gives what the variables hold, by their names, the same object until one changes', () => {
      merge({ variables: { path_highway_values: ['path', 'footway'], limit: 5, speeds: { residential: 25 } } });
      const vars = formulas.vars;
      assert.deepEqual(vars, { path_highway_values: ['path', 'footway'], limit: 5, speeds: { residential: 25 } });

      merge({ variables: { limit: 5 } });
      assert.strictEqual(formulas.vars, vars, 'the same value again');

      merge({ variables: { limit: null, is_on: true } });
      assert.deepEqual(formulas.vars, { path_highway_values: ['path', 'footway'], speeds: { residential: 25 }, is_on: true });
    });

    it('counts a later file\'s over an earlier one\'s, and then `osm` over `*`', () => {
      const variables = (a, b) => ({ scopes: [{ scope: 'osm', variables: a }, { scope: '*', variables: b }] });
      config.merge({ assetID: 'a', ...variables({ a: 'first', b: 'first', c: 'first' }, { a: 'first *', b: 'first *', d: 'first *' }) });
      assert.deepEqual(formulas.vars, { a: 'first', b: 'first', c: 'first', d: 'first *' });

      config.merge({ assetID: 'b', ...variables({ a: 'second' }, { a: 'second *', b: 'second *', d: 'second *' }) });
      assert.deepEqual(formulas.vars, { a: 'second', b: 'first', c: 'first', d: 'second *' });
      assert.strictEqual(formulas.variables.get('a').value, 'second');
      assert.isTrue(evaluate('tags', 'tags.x == vars.a', { tags: { x: 'second' } }));
    });
  });


  describe('workerData', () => {
    it('gives the variables, and the tables that are asked for, in plain JSON types', () => {
      merge({ variables: { path_highway_values: ['path'] } });
      const table = new Rapid.RapidLookupTable('types', [['1', { highway: 'path' }]]);
      context.systems.rapid = { tables: new Map([['types', table], ['other', table]]) };

      const data = formulas.workerData(['types', 'nope']);
      assert.deepEqual(data, { vars: { path_highway_values: ['path'] }, tables: { types: { 1: { highway: 'path' } } } });
      assert.deepEqual(structuredClone(data), data);
    });
  });


  describe('get', () => {
    it('gives the config\'s formulas by name, the same object until one changes', () => {
      merge({ variables: { path_highway_values: ['path'] }, formulas: { my_path: 'tags.highway in vars.path_highway_values' } });
      const path = formulas.get('my_path');
      assert.instanceOf(path, Rapid.TagFormula);
      assert.isTrue(path.matches({ highway: 'path' }));
      assert.isFalse(path.matches({ highway: 'footway' }));
      assert.isUndefined(formulas.get('nope'));

      merge({ presets: { 'highway/path': { name: 'Path', geometry: ['line'], tags: { highway: 'path' } } } });
      assert.strictEqual(formulas.get('my_path'), path, 'a preset doesn\'t matter');

      merge({ variables: { path_highway_values: ['footway'] } });
      assert.isTrue(formulas.get('my_path').matches({ highway: 'footway' }), 'the variable changed');

      merge({ formulas: { my_path: 'tags.highway == "steps"' } });
      assert.isTrue(formulas.get('my_path').matches({ highway: 'steps' }), 'the formula changed');

      merge({ formulas: { my_path: null } });
      assert.isUndefined(formulas.get('my_path'));
    });

    it('counts one in the `osm` scope over one in `*`', () => {
      config.merge({ assetID: 'a', scopes: [{ scope: '*', formulas: { a: 'true', b: 'true' } }, { scope: 'osm', formulas: { a: 'false' } }] });
      assert.isFalse(formulas.get('a').matches({}));
      assert.isTrue(formulas.get('b').matches({}));
    });

    it('says once why a formula can\'t be read, and that one matches nothing', () => {
      const spyError = spyOn(console, 'error').mockImplementation(() => {});
      try {
        merge({ formulas: { bad: 'tags.highway in vars.nope' } });
        assert.isFalse(formulas.get('bad').matches({ highway: 'path' }));
        assert.isFalse(formulas.get('bad').matches({ highway: 'path' }));
        assert.lengthOf(spyError.mock.calls, 1);
        assert.match(spyError.mock.calls[0][0], /bad.*nope/);
      } finally {
        spyError.mockRestore();
      }
    });

    it('has a function that was registered after a formula was read', () => {
      const spyError = spyOn(console, 'error').mockImplementation(() => {});
      try {
        merge({ formulas: { long_name: 'tags.name != null && isLong(tags.name)' } });
        formulas.get('long_name').matches({ name: 'abcdef' });
      } finally {
        spyError.mockRestore();
      }
      formulas.registerFunction('isLong(string): bool', name => name.length > 5);
      assert.isTrue(formulas.get('long_name').matches({ name: 'abcdef' }));
    });

    it('can read every formula in `rapid_config.json5`', () => {
      config.merge(rapidConfig);
      const formulaIDs = Object.keys(rapidConfig.scopes[0].formulas);
      assert.isAbove(formulaIDs.length, 20);
      for (const formulaID of formulaIDs) {
        assert.isNull(formulas.get(formulaID).error, formulaID);
      }
    });
  });


  describe('the formulas in rapid_config', () => {
    beforeEach(() => config.merge(rapidConfig));

    const CASES = {
      road_highway: {
        yes: [{ highway: 'residential' }, { highway: 'service' }],
        no: [{ highway: 'footway' }, { highway: 'construction' }, {}]
      },
      crossing_way: {
        yes: [{ highway: 'footway', footway: 'crossing' }, { highway: 'path', path: 'crossing' }],
        no: [{ highway: 'footway' }, { highway: 'footway', cycleway: 'crossing' }, { highway: 'crossing' }, { footway: 'crossing' }, {}]
      },
      building: {
        yes: [{ building: 'yes' }, { building: 'house', shop: 'yes' }],
        no: [{ building: 'no' }, { building: 'construction' }, { 'building:part': 'yes' }, {}]
      },
      entrance: {
        yes: [{ entrance: 'yes' }, { entrance: 'main' }, { amenity: 'parking_entrance' }],
        no: [{ entrance: 'no' }, { amenity: 'parking' }, {}]
      },
      surface_paved: {
        yes: [{ surface: 'asphalt' }, { tracktype: 'grade1' }, { surface: 'asphalt', tracktype: 'grade2' }],
        no: [{ surface: 'gravel' }, { surface: 'gravel', tracktype: 'grade1' }, { tracktype: 'grade2' }, {}]
      }
    };

    it('each matches what it should', () => {
      for (const [formulaID, { yes, no }] of Object.entries(CASES)) {
        const formula = formulas.get(formulaID);
        for (const tags of yes) assert.isTrue(formula.matches(tags), `${formulaID} ${JSON.stringify(tags)}`);
        for (const tags of no) assert.isFalse(formula.matches(tags), `${formulaID} ${JSON.stringify(tags)}`);
      }
    });
  });


  describe('lifecycleOf', () => {
    it('says how a tag tells of the past or the future', () => {
      config.merge(rapidConfig);
      assert.strictEqual(formulas.lifecycleOf('disused', 'yes'), 'key');
      assert.strictEqual(formulas.lifecycleOf('railway', 'abandoned'), 'value');
      assert.strictEqual(formulas.lifecycleOf('disused:railway', 'rail'), 'prefix');
      assert.isNull(formulas.lifecycleOf('railway', 'rail'));
      assert.isNull(formulas.lifecycleOf('addr:street', 'Main St'));
      assert.isNull(formulas.lifecycleOf('disused:railway', undefined), 'no such tag');
    });

    it('is null for a tag that says it isn\'t so', () => {
      config.merge(rapidConfig);
      assert.isNull(formulas.lifecycleOf('disused', 'no'));
      assert.isNull(formulas.lifecycleOf('disused:railway', 'no'));
    });

    it('is null if there are no words for it', () => {
      assert.isNull(formulas.lifecycleOf('disused', 'yes'));
    });
  });


  describe('removeLifecyclePrefix', () => {
    beforeEach(() => config.merge(rapidConfig));

    it('removes a lifecycle prefix from a tag key', () => {
      assert.strictEqual(formulas.removeLifecyclePrefix('was:natural'), 'natural');
      assert.strictEqual(formulas.removeLifecyclePrefix('disused:railway'), 'railway');
    });

    it('handles keys with multiple colons', () => {
      assert.strictEqual(formulas.removeLifecyclePrefix('construction:seamark:type'), 'seamark:type');
    });

    it('ignores unrecognized lifecycle prefixes', () => {
      assert.strictEqual(formulas.removeLifecyclePrefix('ex:leisure'), 'ex:leisure');
    });

    it('returns keys without colons unchanged', () => {
      assert.strictEqual(formulas.removeLifecyclePrefix('highway'), 'highway');
      assert.strictEqual(formulas.removeLifecyclePrefix('disused'), 'disused');
    });
  });


  describe('isPastFuture', () => {
    beforeEach(() => config.merge(rapidConfig));

    it('is true for a lifecycle word as a key, a value, or a key\'s prefix', () => {
      assert.isTrue(formulas.isPastFuture({ construction: 'yes' }));
      assert.isTrue(formulas.isPastFuture({ highway: 'construction' }));
      assert.isTrue(formulas.isPastFuture({ 'disused:railway': 'rail' }));
      assert.isFalse(formulas.isPastFuture({ railway: 'rail' }));
    });

    it('is false for a lifecycle word whose value is `no`, unless another tag says so', () => {
      assert.isFalse(formulas.isPastFuture({ building: 'yes', disused: 'no' }));
      assert.isFalse(formulas.isPastFuture({ building: 'yes', 'abandoned:building': 'no' }));
      assert.isTrue(formulas.isPastFuture({ railway: 'abandoned', disused: 'no' }));
    });

    it('is false for a road that\'s in use', () => {
      assert.isFalse(formulas.isPastFuture({ highway: 'residential', construction: 'minor' }));
    });

    it('is what `pastFuture()` gives, in a filter and in a match rule', () => {
      for (const kind of ['tags', 'match']) {
        assert.isTrue(evaluate(kind, 'pastFuture(tags)', { tags: { highway: 'construction' } }), kind);
        assert.isFalse(evaluate(kind, 'tags.construction == null && pastFuture(tags)', { tags: { highway: 'path' } }), `${kind}: a key it doesn't have`);
      }
    });
  });


  describe('formulachange', () => {
    it('is emitted when a variable or a formula changes, and not for presets or styles', () => {
      merge({ variables: { path_highway_values: ['path'] } });
      assert.strictEqual(changes, 1);

      merge({ formulas: { filter_paths: 'tags.highway == "path"' } });
      assert.strictEqual(changes, 2);

      merge({ presets: { 'highway/path': { name: 'Path', geometry: ['line'], tags: { highway: 'path' } } } });
      merge({ styles: { my_style: { stroke: { width: 3 } } } });
      merge({ variables: { path_highway_values: ['path'] } });
      assert.strictEqual(changes, 2, 'nothing that formulas read is different');
    });

    it('is emitted when someone read the change first', () => {
      config.off('configchange', formulas._configChanged);
      config.on('configchange', () => formulas.vars);
      config.on('configchange', formulas._configChanged);

      merge({ variables: { path_highway_values: ['path'] } });
      assert.strictEqual(changes, 1);
    });
  });
});
