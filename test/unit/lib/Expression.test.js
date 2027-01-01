import { describe, it } from 'bun:test';
import { assert } from 'chai';
import * as Rapid from '../../../modules/headless.js';


describe('Expression', () => {

  describe('constructor', () => {
    it('parses an expression, and lists the fields it reads from `source`', () => {
      const expr = new Rapid.Expression('source.class == "footway" && source.subclass in ["sidewalk", "crossing"] ? source["addr:street"] : source.name');
      assert.isNull(expr.error);
      assert.deepEqual(expr.reads.source, ['addr:street', 'class', 'name', 'subclass']);
      assert.strictEqual(expr.wholeMaps.size, 0);
    });

    it('leaves out the variables that a comprehension or cel.bind() makes', () => {
      assert.deepEqual(new Rapid.Expression('source.sources.filter(s, s.dataset == "OpenStreetMap").map(s, s.record_id)').reads.source, ['sources']);
      const expr = new Rapid.Expression('cel.bind(n, source.name, {"name": n})');
      assert.isNull(expr.error);
      assert.deepEqual(expr.reads.source, ['name']);
    });

    it('lists only the first key of a path', () => {
      const expr = new Rapid.Expression('source.names.primary + " " + string(source.addresses[0].postcode)');
      assert.deepEqual(expr.reads.source, ['addresses', 'names']);
    });

    it('knows when it reads a map as a whole', () => {
      assert.deepEqual([...new Rapid.Expression('source').wholeMaps], ['source']);
      assert.deepEqual([...new Rapid.Expression('"x" in source && source.y == "1"').wholeMaps], ['source']);
      assert.deepEqual(new Rapid.Expression('"x" in source && source.y == "1"').reads.source, ['y']);
    });

    it('keeps why an expression couldn\'t be parsed', () => {
      const expr = new Rapid.Expression('source.height >');
      assert.isString(expr.error);
      assert.deepEqual(expr.reads.source, []);
      assert.throws(() => expr.evaluate({ source: { height: 3 } }));
    });

    it('takes a name by itself that stands for nothing as an error, and says how to write it', () => {
      const expr = new Rapid.Expression('SURFACE == "paved"');
      assert.deepEqual(expr.names, ['SURFACE']);
      assert.match(expr.error, /source\.SURFACE/);
      assert.throws(() => expr.evaluate({ source: { SURFACE: 'paved' } }));

      assert.match(new Rapid.Expression('{name: source.names.primary}').error, /\{"name": …\}/, 'a key not in quotes');
      assert.match(new Rapid.Expression('candidate.highway', Rapid.Expression.environment({ maps: ['source'] })).error, /Unknown name candidate/, 'a map this step doesn\'t have');
      assert.isNull(new Rapid.Expression('type(source.x) == string').error, 'the names of types');
    });
  });


  describe('evaluate', () => {
    it('reads the fields from `source`, by name or in brackets', () => {
      const source = { SURFACE: 'paved', 'addr:street': 'Main St', type: 'a', in: 'b' };
      assert.strictEqual(new Rapid.Expression('source.SURFACE').evaluate({ source: source }), 'paved');
      assert.strictEqual(new Rapid.Expression('source["addr:street"]').evaluate({ source: source }), 'Main St');
      assert.strictEqual(new Rapid.Expression('source.type').evaluate({ source: source }), 'a');
      assert.strictEqual(new Rapid.Expression('source["in"]').evaluate({ source: source }), 'b');
      assert.isTrue(new Rapid.Expression('"SURFACE" in source').evaluate({ source: source }));
      assert.deepEqual({ ...new Rapid.Expression('source').evaluate({ source: source }) }, source);
    });

    it('reads JSON text as what it holds, so a path can go into it', () => {
      const source = { names: '{"primary":"Pike Place Market","common":{"en":"Market"}}', phones: '["+1 206 555 0100","+1 206 555 0101"]', note: '[draft' };
      const evaluate = text => new Rapid.Expression(text).evaluate({ source: source });
      assert.strictEqual(evaluate('source.names.primary'), 'Pike Place Market');
      assert.strictEqual(evaluate('source.names.common.en'), 'Market');
      assert.strictEqual(evaluate('source.phones.join(";")'), '+1 206 555 0100;+1 206 555 0101');
      assert.strictEqual(evaluate('source.note'), '[draft', 'not JSON: the text as it is');
    });

    it('can give a group of tags, mixing strings and numbers', () => {
      const result = new Rapid.Expression('source.road_type == "3" ? {"highway": "footway", "footway": "sidewalk", "lanes": 1} : {}').evaluate({ source: { road_type: '3' } });
      assert.deepEqual({ ...result }, { highway: 'footway', footway: 'sidewalk', lanes: 1n });
    });

    it('gives a field the feature doesn\'t have as null, without changing its values', () => {
      const source = {};
      assert.isNull(new Rapid.Expression('source.height').evaluate({ source: source }));
      assert.isTrue(new Rapid.Expression('source.foot != "no" && source["addr:street"] == null').evaluate({ source: source }));
      assert.isFalse(new Rapid.Expression('"height" in source').evaluate({ source: source }), 'reading it as a whole, it isn\'t there');
      assert.deepEqual(source, {});
      assert.throws(() => new Rapid.Expression('double(source.height) > 2.0').evaluate({ source: {} }), /overload/);
      assert.throws(() => new Rapid.Expression('source.names.primary').evaluate({ source: { names: '{}' } }), /No such key/);
    });

    it('doesn\'t count a field the feature doesn\'t have as one of the map\'s keys', () => {
      const evaluate = (text, tags) => new Rapid.Expression(text, Rapid.Expression.environment({ maps: ['tags'] })).evaluate({ tags: tags });
      const tags = { building: 'yes' };
      assert.isFalse(evaluate('tags["building:levels"] == null && tags.exists(k, k.startsWith("building:"))', tags));
      assert.isTrue(evaluate('tags["building:levels"] == null && size(tags) == 1', tags));
      assert.isTrue(evaluate('tags["building:levels"] == null && tags.exists(k, k.startsWith("building:"))', { 'building:part': 'yes' }));
      assert.deepEqual(tags, { building: 'yes' });
    });

    it('has `has()` mean that a value is there, and isn\'t null or empty', () => {
      const has = (text, source) => new Rapid.Expression(text).evaluate({ source: source });
      assert.isTrue(has('has(source.Width)', { Width: 3 }));
      assert.isTrue(has('has(source.Width)', { Width: 0 }));
      assert.isFalse(has('has(source.Width)', { Width: '' }));
      assert.isFalse(has('has(source.Width)', { Width: null }));
      assert.isFalse(has('has(source.Width)', {}));
      assert.isFalse(has('has(source.names.primary)', { names: '{"primary": null}' }));
      assert.isTrue(has('has(source.names.primary)', { names: '{"primary": "Market"}' }));
      assert.isFalse(has('has(source.names.primary)', { names: '{}' }));
      assert.isFalse(has('[1, 2].exists(x, has(source.Width))', {}), 'inside a macro too');

      // A key that can't be in a path goes in brackets, and so can an item's place in a list
      assert.isTrue(has('has(source["addr:street"])', { 'addr:street': 'Main St' }));
      assert.isFalse(has('has(source["addr:street"])', { 'addr:street': '' }));
      assert.isFalse(has('has(source["addr:street"])', {}));
      assert.isTrue(has('has(source.names[0])', { names: '["Market"]' }));
      assert.isFalse(has('has(source.names[1])', { names: '["Market"]' }));
      assert.deepEqual(new Rapid.Expression('has(source["addr:street"])').reads.source, ['addr:street']);

      // So it can guard a value that a function can't take when it's null
      const width = 'has(source.Width) ? dyn(round(double(source.Width))) : null';
      assert.isNull(has(width, { Width: null }));
      assert.isNull(has(width, {}));
      assert.isNull(has(width, { Width: '' }));
      assert.strictEqual(has(width, { Width: '4.6' }), 5);
    });

    it('is an error to give `has()` something other than a field or a tag', () => {
      for (const text of ['has(source)', 'has("Width")', 'has(double(source.Width))', 'has(1)']) {
        assert.match(new Rapid.Expression(text).error, /has\(source\.name\)/, text);
      }
    });

    it('has Rapid\'s `round()`', () => {
      assert.strictEqual(new Rapid.Expression('round(double(source.height), 1)').evaluate({ source: { height: '12.345' } }), 12.3);
      assert.strictEqual(new Rapid.Expression('round(source.height)').evaluate({ source: { height: 12.5 } }), 13);
      assert.strictEqual(new Rapid.Expression('round(3, 1)').evaluate({}), 3n);
    });
  });


  describe('lookup tables', () => {
    const ROAD_TYPES = new Map([['3', { highway: 'footway', footway: 'sidewalk' }], ['5', { highway: 'path' }]]);
    const environment = Rapid.Expression.environment({ tables: () => new Map([['road_types', ROAD_TYPES], ['odd-name', new Map()]]) });

    it('reads the tables from `tables`, and lookup() gives a table\'s tags for a value, found by its text', () => {
      const lookup = (text, source) => new Rapid.Expression(text, environment).evaluate({ source: source });
      assert.deepEqual({ ...lookup('lookup(tables.road_types, source.road_type)', { road_type: 3 }) }, { highway: 'footway', footway: 'sidewalk' }, 'the number 3 finds "3"');
      assert.deepEqual({ ...lookup('lookup(tables.road_types, source.road_type)', { road_type: ' 5 ' }) }, { highway: 'path' }, 'trimmed');
      assert.deepEqual({ ...lookup('lookup(tables.road_types, source.road_type)', { road_type: '9' }) }, {}, 'none for a value the table doesn\'t have');
      assert.deepEqual({ ...lookup('lookup(tables.road_types, source.road_type, {"highway": "road"})', { road_type: '9' }) }, { highway: 'road' }, 'or the tags that come third');
      assert.isTrue(lookup('source.road_type in tables.road_types', { road_type: '5' }), 'a table is a map');
      assert.deepEqual({ ...lookup('lookup({"a": {"k": "v"}}, source.x)', { x: 'a' }) }, { k: 'v' }, 'a map written in the expression is a table too');
    });

    it('reads the tables as they are when it\'s evaluated, so a table can change after it\'s parsed', () => {
      let rows = new Map([['a', { k: 'one' }]]);
      const env = Rapid.Expression.environment({ tables: () => new Map([['t', rows]]) });
      const expr = new Rapid.Expression('lookup(tables.t, source.x)', env);
      assert.deepEqual({ ...expr.evaluate({ source: { x: 'a' } }) }, { k: 'one' });
      rows = new Map([['a', { k: 'two' }]]);
      assert.deepEqual({ ...expr.evaluate({ source: { x: 'a' } }) }, { k: 'two' });
    });

    it('says when a table it names isn\'t there', () => {
      const expr = new Rapid.Expression('lookup(tables.nope, source.x)', environment);
      assert.isNull(expr.error);
      assert.throws(() => expr.evaluate({ source: { x: '1' } }), /There is no table "nope"/);
    });

    it('lists the tables it names by a constant name, and what it looks up in each', () => {
      const expr = new Rapid.Expression('lookup(tables.building, source.subtype + "/" + source.class).size() > 0 ? lookup(tables["odd-name"], source.x) : (source.y in tables.road_types ? lookup(tables[source.name_of_table], source.x) : {})', environment);
      assert.isNull(expr.error);
      assert.deepEqual(expr.lookups, [
        { table: 'building', value: 'source.subtype + "/" + source.class' },
        { table: 'odd-name', value: 'source.x' }
      ]);
      assert.deepEqual(expr.tables, ['building', 'odd-name', 'road_types']);
    });

    it('says how to write a table whose name is in quotes', () => {
      assert.match(new Rapid.Expression('lookup("road_types", source.x)', environment).error, /^Write the table as tables\.road_types: lookup\(tables\.road_types, …\)$/);
      assert.match(new Rapid.Expression('lookup("odd-name", source.x)', environment).error, /tables\["odd-name"\]/);
    });

    it('names a table by a path if CEL allows it, else in brackets', () => {
      assert.strictEqual(Rapid.Expression.tableReference('road_types'), 'tables.road_types');
      assert.strictEqual(Rapid.Expression.tableReference('odd-name'), 'tables["odd-name"]');
    });

    it('an environment has the tables and variables it was made with, or none', () => {
      assert.strictEqual(environment.tables().get('road_types'), ROAD_TYPES);
      assert.strictEqual(Rapid.Expression.environment({}).tables().size, 0);
      assert.deepEqual(Rapid.Expression.environment({ vars: { a: ['b'] } }).vars, { a: ['b'] });
    });
  });


  describe('vars', () => {
    const VARS = { path_highway_values: ['path', 'footway'], 'odd-name': ['x'] };

    it('reads the variables from `vars`, the same for every feature', () => {
      const environment = Rapid.Expression.environment({ vars: VARS });
      const expr = new Rapid.Expression('source.highway in vars.path_highway_values && "x" in vars["odd-name"]', environment);
      assert.isNull(expr.error);
      assert.deepEqual(expr.names, [], '`vars` isn\'t an unknown name');
      assert.isTrue(expr.evaluate({ source: { highway: 'footway' } }));
      assert.isFalse(expr.evaluate({ source: { highway: 'service' } }));
    });

    it('has `vars` in every environment it makes, empty if it isn\'t given any', () => {
      const environment = Rapid.Expression.environment({});
      const expr = new Rapid.Expression('size(vars) == 0', environment);
      assert.isNull(expr.error);
      assert.isTrue(expr.evaluate({}));
    });

    it('says to write a variable in `vars`', () => {
      const environment = Rapid.Expression.environment({ vars: VARS });
      assert.match(new Rapid.Expression('source.highway in path_highway_values', environment).error, /write vars\.path_highway_values$/);
      assert.match(new Rapid.Expression('source.highway in odd', environment).error, /write source\.odd$/, 'a name that isn\'t a variable');
    });

    it('says when there\'s no such variable', () => {
      const environment = Rapid.Expression.environment({ vars: VARS });
      for (const text of ['source.highway in vars.path_values', 'source.highway in vars["path_values"]', 'has(vars.path_values)']) {
        assert.strictEqual(new Rapid.Expression(text, environment).error, 'There is no variable "path_values"', text);
      }
      assert.isNull(new Rapid.Expression('vars[source.x] == 1', environment).error, 'a name that isn\'t known until it\'s evaluated');
    });

    it('reads a variable that holds anything JSON can', () => {
      const vars = {
        is_on: true, limit: 5, name: 'x', mixed: ['a', 1, null], speeds: { residential: 25, none: null },
        roads: [{ id: 'a', tags: { highway: 'path' } }]
      };
      const environment = Rapid.Expression.environment({ vars: vars });
      const evaluate = text => new Rapid.Expression(text, environment).evaluate({ source: { highway: 'residential' } });
      assert.isTrue(evaluate('vars.is_on && vars.limit > 3 && vars.name == "x"'));
      assert.isTrue(evaluate('"a" in vars.mixed && 1 in vars.mixed && null in vars.mixed'));
      assert.isTrue(evaluate('source.highway in vars.speeds && vars.speeds[source.highway] == 25'));
      assert.isTrue(evaluate('vars.speeds.none == null'));
      assert.isTrue(evaluate('vars.roads.exists(road, road.tags.highway == "path")'));
      assert.throws(() => evaluate('vars.speeds.nope'), /No such key/);
    });

    it('doesn\'t count `vars` as a map that a part reads', () => {
      const environment = Rapid.Expression.environment({ maps: ['source', 'tags', 'candidate'], vars: VARS });
      const expr = new Rapid.Expression('candidate.highway in vars.path_highway_values && same(tags.highway, candidate.highway)', environment);
      assert.deepEqual(expr.conjuncts().map(part => [...part.reads]), [['candidate'], ['tags', 'candidate']]);
    });

    it('names a variable by a path if CEL allows it, else in brackets', () => {
      assert.strictEqual(Rapid.Expression.variableReference('path_highway_values'), 'vars.path_highway_values');
      assert.strictEqual(Rapid.Expression.variableReference('odd-name'), 'vars["odd-name"]');
    });

    it('colors `vars` as a map', () => {
      const kinds = Rapid.Expression.tokens('candidate.highway in vars.path_highway_values').filter(t => t.kind !== 'space').map(t => `${t.kind}:${t.text}`);
      assert.includeMembers(kinds, ['map:candidate', 'map:vars', 'field:path_highway_values']);
    });
  });


  describe('several maps', () => {
    const ALL = Rapid.Expression.environment({ maps: ['source', 'tags', 'candidate'] });

    it('reads each map it\'s given, a key that isn\'t there being null', () => {
      const expr = new Rapid.Expression('tags.highway == candidate.highway && candidate["addr:street"] == null && source.WIDTH == "2"', ALL);
      assert.isNull(expr.error);
      assert.deepEqual(expr.reads, { source: ['WIDTH'], tags: ['highway'], candidate: ['addr:street', 'highway'] });
      assert.isTrue(expr.evaluate({ source: { WIDTH: '2' }, tags: { highway: 'a' }, candidate: { highway: 'a' } }));
      assert.isFalse(expr.evaluate({ tags: { highway: 'a' }, candidate: { highway: 'a' } }), 'a map it isn\'t given has nothing');
    });

    it('has same(), which needs both values, and takes a list for any of its items', () => {
      const tags = v => (v === undefined) ? {} : { k: v };
      const same = (a, b) => new Rapid.Expression('same(tags.k, candidate.k)', ALL).evaluate({ tags: tags(a), candidate: tags(b) });
      assert.isTrue(same('footway', 'footway'));
      assert.isFalse(same('footway', 'path'));
      assert.isTrue(same('11', '9;11;13'));
      assert.isFalse(same(undefined, undefined));
      assert.isFalse(same('', ''));
    });

    it('splits into its top-level &&s, and says which maps each reads', () => {
      const expr = new Rapid.Expression('tags.a == "x" && (candidate.b || candidate.c) && same(tags.d, candidate.d) && source.e != null && true', ALL);
      assert.deepEqual(expr.conjuncts().map(part => [part.text, [...part.reads]]), [
        ['tags.a == "x"', ['tags']],
        ['candidate.b || candidate.c', ['candidate']],
        ['same(tags.d, candidate.d)', ['tags', 'candidate']],
        ['source.e != null', ['source']],
        ['true', []]
      ]);
    });

    it('splits into its top-level ||s', () => {
      const parts = text => new Rapid.Expression(text, ALL).disjuncts().map(part => part.text);
      assert.deepEqual(parts('tags.a == "x" || (candidate.b && candidate.c) || !(tags.d || tags.e)'), ['tags.a == "x"', 'candidate.b && candidate.c', '!(tags.d || tags.e)']);
      assert.deepEqual(parts('(tags.a || tags.b) || tags.c'), ['tags.a', 'tags.b', 'tags.c']);
      assert.deepEqual(parts('(tags.a || tags.b) && tags.c'), ['(tags.a || tags.b) && tags.c']);
      assert.deepEqual(parts('tags.a =='), []);
    });

    it('gives each part with its own brackets, so that it can be parsed by itself', () => {
      const parts = text => new Rapid.Expression(text, ALL).conjuncts().map(part => part.text);
      assert.deepEqual(parts('tags.a == "x" && !(candidate.b == "y")'), ['tags.a == "x"', '!(candidate.b == "y")']);
      assert.deepEqual(parts('((tags.a) || (tags.b)) && !(!(candidate.c))'), ['(tags.a) || (tags.b)', '!(!(candidate.c))']);
      assert.deepEqual(parts('(tags.a).size() > 1 && (tags.b) in [(candidate.c)]'), ['(tags.a).size() > 1', '(tags.b) in [(candidate.c)]']);
      assert.deepEqual(parts('tags.a == ")" && !("(" == candidate.b)'), ['tags.a == ")"', '!("(" == candidate.b)']);
      assert.deepEqual(parts('!( tags.a == "x" // why\n ) && candidate.b'), ['!( tags.a == "x" // why\n )', 'candidate.b']);

      for (const text of parts('tags.a == "x" && !(candidate.b in ["y", "z"]) && (!has(candidate.c) || (candidate.c) != "no")')) {
        assert.isNull(new Rapid.Expression(text, ALL).error, text);
      }
    });
  });


  describe('yes or no', () => {
    const environment = Rapid.Expression.environment({ maps: ['tags'] });
    const make = text => new Rapid.Expression(text, environment);

    it('holds() is true only if it gives true', () => {
      assert.isTrue(make('tags.highway == "path"').holds({ tags: { highway: 'path' } }));
      assert.isFalse(make('tags.highway == "path"').holds({ tags: { highway: 'road' } }));
      assert.isFalse(make('tags.highway').holds({ tags: { highway: 'path' } }), 'it gives something else');
      assert.isFalse(make('double(tags.width) > 2.0').holds({ tags: { width: '3 m' } }), 'it fails');
      assert.isFalse(make('tags.highway ==').holds({ tags: { highway: 'path' } }), 'it couldn\'t be parsed');
    });

    it('test() says what it gives, and which of its parts hold', () => {
      assert.deepEqual(make('tags.a == "x" && tags.b == "y"').test({ tags: { a: 'x' } }), {
        value: false, error: null, parts: [{ text: 'tags.a == "x"', holds: true }, { text: 'tags.b == "y"', holds: false }]
      });
      assert.deepEqual(make('tags.a').test({ tags: { a: 'x' } }), { value: 'x', error: null, parts: [] });
    });

    it('test() says why it fails, but a part that fails doesn\'t always fail the whole', () => {
      const failed = make('tags.a == "x" && double(tags.width) > 2.0').test({ tags: { a: 'x', width: '3 m' } });
      assert.isNull(failed.value);
      assert.match(failed.error, /double/);
      assert.deepEqual(failed.parts.map(part => part.holds), [true, false]);

      const no = make('tags.a == "x" && double(tags.width) > 2.0').test({ tags: { a: 'z', width: '3 m' } });
      assert.isFalse(no.value);
      assert.isNull(no.error);

      const unread = make('tags.a ==').test({ tags: { a: 'x' } });
      assert.isString(unread.error);
      assert.deepEqual(unread.parts, []);
    });
  });


  describe('plain values', () => {
    const FILTER = Rapid.Expression.environment({ maps: ['tags'], plainValues: ['geometry'] });

    it('reads `geometry` by its name, beside the maps', () => {
      const expr = new Rapid.Expression('geometry == "point" && tags.natural == "tree"', FILTER);
      assert.isNull(expr.error);
      assert.deepEqual(expr.names, []);
      assert.deepEqual(expr.reads.tags, ['natural']);
      assert.isTrue(expr.evaluate({ tags: { natural: 'tree' }, geometry: 'point' }));
      assert.isFalse(expr.evaluate({ tags: { natural: 'tree' }, geometry: 'area' }));
      assert.isFalse(expr.evaluate({ tags: { natural: 'tree' } }), 'null if it isn\'t given');
    });

    it('takes `geometry` as an error where there is none', () => {
      assert.match(new Rapid.Expression('geometry == "point"', Rapid.Expression.environment({ maps: ['tags'] })).error, /Unknown name geometry/);
      assert.throws(() => new Rapid.Expression('geometry == "point"').evaluate({ geometry: 'point' }));
    });

    it('still reads a tag or a field named geometry', () => {
      const expr = new Rapid.Expression('tags.geometry == "x" && geometry == "area"', FILTER);
      assert.deepEqual(expr.reads.tags, ['geometry']);
      assert.isTrue(expr.evaluate({ tags: { geometry: 'x' }, geometry: 'area' }));
    });

    it('gives each part of a formula so that it can be parsed by itself', () => {
      const parts = new Rapid.Expression('geometry == "area" && !(tags.building != null)', FILTER).conjuncts();
      assert.deepEqual(parts.map(part => [part.text, [...part.reads]]), [
        ['geometry == "area"', []],
        ['!(tags.building != null)', ['tags']]
      ]);
      for (const part of parts) {
        assert.isNull(new Rapid.Expression(part.text, FILTER).error, part.text);
      }
    });

    it('colors `geometry` as a name to read, but not a field named geometry', () => {
      const kinds = Rapid.Expression.tokens('geometry == source.geometry').filter(t => t.kind !== 'space').map(t => `${t.kind}:${t.text}`);
      assert.deepEqual(kinds, ['map:geometry', 'operator:==', 'map:source', 'punctuation:.', 'field:geometry']);
    });
  });


  describe('functions', () => {
    it('is handed the tags, without the keys that the feature doesn\'t have', () => {
      const seen = [];
      const environment = Rapid.Expression.environment({
        maps: ['tags'],
        functions: {
          'pastFuture(map): bool': tags => {
            seen.push(Object.keys(tags));
            return Object.keys(tags).includes('construction');
          }
        }
      });
      const expr = new Rapid.Expression('tags.construction == null && !pastFuture(tags)', environment);
      assert.isNull(expr.error);
      assert.isTrue(expr.evaluate({ tags: { building: 'yes' } }));
      assert.deepEqual(seen, [['building']]);
    });

    it('is an error in an environment that doesn\'t have it', () => {
      const expr = new Rapid.Expression('pastFuture(tags)', Rapid.Expression.environment({ maps: ['tags'] }));
      assert.throws(() => expr.evaluate({ tags: {} }));
    });
  });


  describe('renameTables', () => {
    it('renames a table where an expression names it', () => {
      const rename = (text, newID = 'new_name') => Rapid.Expression.renameTables(text, 'old', newID);
      assert.strictEqual(rename('lookup(tables.old, source.a)'), 'lookup(tables.new_name, source.a)');
      assert.strictEqual(rename('lookup( tables.old , source.a, lookup(tables["old"], source.b, {"k": "old"}))'), 'lookup( tables.new_name , source.a, lookup(tables.new_name, source.b, {"k": "old"}))');
      assert.strictEqual(rename('lookup(tables.older, source.old) // lookup(tables.old, x)'), 'lookup(tables.older, source.old) // lookup(tables.old, x)', 'another table, a field, a comment');
      assert.strictEqual(rename('{"old": source.tables, "v": "tables.old"}'), '{"old": source.tables, "v": "tables.old"}', 'a key, a field, and a string');
      assert.strictEqual(rename('lookup(tables.old, source.a'), 'lookup(tables.new_name, source.a', 'a rule that isn\'t finished');
      assert.strictEqual(rename('lookup(tables.old, source.a)', 'new-name'), 'lookup(tables["new-name"], source.a)', 'a name that needs brackets');
    });
  });


  describe('tokens', () => {
    it('splits any text into pieces, saying what each is', () => {
      const text = '{"width": has(source.Width) ? dyn(round(source["W d"])) : null, // note\n "n": tags.highway in ["a"] && 2.5 > 1}';
      const tokens = Rapid.Expression.tokens(text);
      assert.strictEqual(tokens.map(t => t.text).join(''), text, 'the pieces are the text');

      const kinds = tokens.filter(t => t.kind !== 'space').map(t => `${t.kind}:${t.text}`);
      assert.includeMembers(kinds, [
        'key:"width"', 'key:"n"', 'function:has', 'function:dyn', 'function:round', 'map:source', 'map:tags',
        'field:Width', 'field:"W d"', 'field:highway', 'constant:null', 'keyword:in', 'string:"a"',
        'number:2.5', 'operator:?', 'operator:&&', 'comment:// note', 'punctuation:{'
      ]);
    });

    it('works on text that isn\'t a whole expression yet', () => {
      const text = '{"name": source.name.lowerAscii( + "unclosed';
      const tokens = Rapid.Expression.tokens(text);
      assert.strictEqual(tokens.map(t => t.text).join(''), text);
      assert.deepEqual(tokens.at(-1), { text: '"unclosed', kind: 'string' });
      assert.deepEqual(Rapid.Expression.tokens(''), []);
    });
  });

  describe('fieldReference', () => {
    it('names a field by a path if CEL allows it, else in brackets', () => {
      assert.strictEqual(Rapid.Expression.fieldReference('SURFACE'), 'source.SURFACE');
      assert.strictEqual(Rapid.Expression.fieldReference('road_type'), 'source.road_type');
      assert.strictEqual(Rapid.Expression.fieldReference('type'), 'source.type', 'a CEL type\'s name');
      assert.strictEqual(Rapid.Expression.fieldReference('addr:street'), 'source["addr:street"]');
      assert.strictEqual(Rapid.Expression.fieldReference('2nd'), 'source["2nd"]');
      assert.strictEqual(Rapid.Expression.fieldReference('in'), 'source["in"]', 'a reserved word');
      assert.strictEqual(Rapid.Expression.fieldReference('say "hi"'), 'source["say \\"hi\\""]');
      assert.strictEqual(Rapid.Expression.fieldReference('highway', 'candidate'), 'candidate.highway');
    });

    it('gives an expression that gives the field\'s value', () => {
      const source = { type: 'a', in: 'b', 'addr:street': 'c', 'say "hi"': 'd', list: 'e' };
      for (const [k, v] of Object.entries(source)) {
        assert.strictEqual(new Rapid.Expression(Rapid.Expression.fieldReference(k)).evaluate({ source: source }), v, k);
      }
    });
  });


  describe('sourceValues', () => {
    it('is made once for each source object', () => {
      const source = { a: '1' };
      assert.strictEqual(Rapid.Expression.sourceValues(source), Rapid.Expression.sourceValues(source));
      assert.strictEqual(Rapid.Expression.sourceValues(source), source, 'no JSON: the same object');
      const json = { a: '{"b": 1}' };
      assert.deepEqual(Rapid.Expression.sourceValues(json), { a: { b: 1 } });
      assert.deepEqual(json, { a: '{"b": 1}' });
    });
  });
});
