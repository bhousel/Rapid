import { beforeEach, describe, it } from 'bun:test';
import { assert } from 'chai';
import { readFileSync } from 'node:fs';
import JSON5 from 'json5';
import * as Rapid from '../../../modules/headless.js';


const osmRulesets = JSON5.parse(readFileSync(new URL('../../../data/osm_rulesets.json5', import.meta.url), 'utf8'));


describe('FormulaSystem', () => {
  let context, formulas, schema, changes, merges;

  const merge = props => schema.merge({ assetID: `test_${merges++}`, scopes: [{ scope: 'osm', ...props }] });
  const evaluate = (kind, text, values) => new Rapid.Expression(text, formulas.environment(kind)).evaluate(values);

  beforeEach(async () => {
    context = new Rapid.MockContext();
    schema = context.systems.schema = new Rapid.SchemaSystem(context);
    formulas = context.systems.formulas = new Rapid.FormulaSystem(context);
    schema.requestedAssetIDs = '';
    await schema.initAsync();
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
      assert.deepEqual(alone.lists, {});
      assert.isTrue(new Rapid.Expression('tags.a == "b"', alone.environment('filter')).evaluate({ tags: { a: 'b' } }));
      assert.isFalse(alone.isPastFuture({ highway: 'construction' }));
      assert.deepEqual(alone.workerData(['t']), { lists: {}, tables: {} });
    });
  });


  describe('environment', () => {
    it('lets each kind of formula read its own names', () => {
      const READS = {
        clean:     ['source.a'],
        transform: ['source.a'],
        match:     ['source.a', 'tags.a', 'candidate.a'],
        filter:    ['tags.a', 'geometry']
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

    it('has the lookup tables as they are now, except for filters', () => {
      const before = formulas.environment('clean');
      const rows = new Map([['1', { highway: 'path' }]]);
      context.systems.rapid = { tableRows: new Map([['types', rows]]) };

      assert.strictEqual(formulas.environment('clean'), before, 'nothing has to be parsed again');
      for (const kind of ['clean', 'transform', 'match']) {
        assert.deepEqual(evaluate(kind, 'lookup(tables.types, source.t)', { source: { t: '1' } }), { highway: 'path' }, kind);
      }
      assert.strictEqual(formulas.environment('filter').tables().size, 0);
    });

    it('is the same object until a list changes', () => {
      merge({ variables: { path_highway_values: ['path'] } });
      const before = formulas.environment('filter');
      assert.strictEqual(formulas.environment('filter'), before);

      merge({ presets: { 'highway/path': { name: 'Path', geometry: ['line'], tags: { highway: 'path' } } } });
      assert.strictEqual(formulas.environment('filter'), before, 'a preset doesn\'t matter');

      merge({ variables: { path_highway_values: ['path', 'footway'] } });
      assert.notStrictEqual(formulas.environment('filter'), before);
      assert.isTrue(evaluate('filter', 'tags.highway in lists.path_highway_values', { tags: { highway: 'footway' } }));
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


  describe('lists', () => {
    it('gives the osm scope\'s lists of values, by their names, the same object until one changes', () => {
      merge({ variables: { path_highway_values: ['path', 'footway'], one_value: 'x' } });
      const lists = formulas.lists;
      assert.deepEqual(lists, { path_highway_values: ['path', 'footway'] }, 'a variable that isn\'t a list isn\'t one');
      assert.strictEqual(formulas.lists, lists);

      merge({ variables: { minor_highway_values: ['service'] } });
      assert.deepEqual(formulas.lists, { path_highway_values: ['path', 'footway'], minor_highway_values: ['service'] });
    });
  });


  describe('workerData', () => {
    it('gives the lists, and the tables that are asked for, in plain JSON types', () => {
      merge({ variables: { path_highway_values: ['path'] } });
      const table = new Rapid.RapidLookupTable('types', [['1', { highway: 'path' }]]);
      context.systems.rapid = { tables: new Map([['types', table], ['other', table]]) };

      const data = formulas.workerData(['types', 'nope']);
      assert.deepEqual(data, { lists: { path_highway_values: ['path'] }, tables: { types: { 1: { highway: 'path' } } } });
      assert.deepEqual(structuredClone(data), data);
    });
  });


  describe('isPastFuture', () => {
    beforeEach(() => schema.merge(osmRulesets));

    it('is true for a lifecycle prefix as a key, a value, or a key\'s prefix', () => {
      assert.isTrue(formulas.isPastFuture({ construction: 'yes' }));
      assert.isTrue(formulas.isPastFuture({ highway: 'construction' }));
      assert.isTrue(formulas.isPastFuture({ 'disused:railway': 'rail' }));
      assert.isFalse(formulas.isPastFuture({ railway: 'rail' }));
    });

    it('is false for a road that\'s in use', () => {
      assert.isFalse(formulas.isPastFuture({ highway: 'residential', construction: 'minor' }));
    });

    it('is what `pastFuture()` gives, in a filter and in a match rule', () => {
      for (const kind of ['filter', 'match']) {
        assert.isTrue(evaluate(kind, 'pastFuture(tags)', { tags: { highway: 'construction' } }), kind);
        assert.isFalse(evaluate(kind, 'tags.construction == null && pastFuture(tags)', { tags: { highway: 'path' } }), `${kind}: a key it doesn't have`);
      }
    });
  });


  describe('formulachange', () => {
    it('is emitted when a list or a formula in the schema changes, and not for presets', () => {
      merge({ variables: { path_highway_values: ['path'] } });
      assert.strictEqual(changes, 1);

      merge({ filters: { paths: { formula: 'tags.highway == "path"' } } });
      assert.strictEqual(changes, 2);

      merge({ presets: { 'highway/path': { name: 'Path', geometry: ['line'], tags: { highway: 'path' } } } });
      merge({ variables: { path_highway_values: ['path'] } });
      assert.strictEqual(changes, 2, 'nothing that formulas read is different');
    });

    it('is emitted when someone read the change first', () => {
      merge({});
      changes = 0;
      schema.off('schemachange', formulas._schemaChanged);
      schema.on('schemachange', () => formulas.lists);
      schema.on('schemachange', formulas._schemaChanged);

      merge({ variables: { path_highway_values: ['path'] } });
      assert.strictEqual(changes, 1);
    });

    it('waits for the schema to load, and keeps the lists until then', async () => {
      const asset = { assetID: 'test', scopes: [{ scope: 'osm', variables: { path_highway_values: ['path'] } }] };
      schema.merge(asset);
      const lists = formulas.lists;
      const environment = formulas.environment('filter');
      changes = 0;

      let finish;
      context.systems.assets = { loadAssetAsync: () => new Promise(resolve => { finish = resolve; }) };
      schema.requestedAssetIDs = 'test';
      const loading = schema.loadSchemaAssetsAsync();
      assert.isTrue(schema.isLoading);
      assert.strictEqual(schema.getScope('osm').variables.size, 0, 'the schema is empty');
      assert.strictEqual(formulas.lists, lists);
      assert.strictEqual(formulas.environment('filter'), environment);
      assert.strictEqual(changes, 0);

      finish(asset);
      await loading;
      assert.isFalse(schema.isLoading);
      assert.strictEqual(changes, 1, 'once, though the lists are the same');
      assert.strictEqual(formulas.environment('filter'), environment);
    });
  });
});
