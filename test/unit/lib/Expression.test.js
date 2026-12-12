import { describe, it } from 'bun:test';
import { assert } from 'chai';
import * as Rapid from '../../../modules/headless.js';


describe('Expression', () => {

  describe('constructor', () => {
    it('parses an expression, and lists the fields it names', () => {
      const expr = new Rapid.Expression('class == "footway" && subclass in ["sidewalk", "crossing"] ? fields["addr:street"] : name');
      assert.isNull(expr.error);
      assert.deepEqual(expr.fields, ['addr:street', 'class', 'name', 'subclass']);
    });

    it('leaves out the variables that a comprehension makes', () => {
      const expr = new Rapid.Expression('sources.filter(s, s.dataset == "OpenStreetMap").map(s, s.record_id)');
      assert.deepEqual(expr.fields, ['sources']);
    });

    it('lists only the first field of a path', () => {
      const expr = new Rapid.Expression('names.primary + " " + string(addresses[0].postcode)');
      assert.deepEqual(expr.fields, ['addresses', 'names']);
    });

    it('keeps why an expression couldn\'t be parsed', () => {
      const expr = new Rapid.Expression('height >');
      assert.isString(expr.error);
      assert.deepEqual(expr.fields, []);
      assert.throws(() => expr.evaluate({ height: 3 }));
    });
  });


  describe('evaluate', () => {
    it('gives fields as variables, and all of them as `fields`', () => {
      const source = { SURFACE: 'paved', 'addr:street': 'Main St' };
      assert.strictEqual(new Rapid.Expression('SURFACE').evaluate(source), 'paved');
      assert.strictEqual(new Rapid.Expression('fields["addr:street"]').evaluate(source), 'Main St');
      assert.isTrue(new Rapid.Expression('"SURFACE" in fields').evaluate(source));
    });

    it('reads JSON text as what it holds, so a path can go into it', () => {
      const source = { names: '{"primary":"Pike Place Market","common":{"en":"Market"}}', phones: '["+1 206 555 0100","+1 206 555 0101"]', note: '[draft' };
      assert.strictEqual(new Rapid.Expression('names.primary').evaluate(source), 'Pike Place Market');
      assert.strictEqual(new Rapid.Expression('names.common.en').evaluate(source), 'Market');
      assert.strictEqual(new Rapid.Expression('phones.join(";")').evaluate(source), '+1 206 555 0100;+1 206 555 0101');
      assert.strictEqual(new Rapid.Expression('note').evaluate(source), '[draft', 'not JSON: the text as it is');
    });

    it('can give a group of tags, mixing strings and numbers', () => {
      const result = new Rapid.Expression('road_type == "3" ? {"highway": "footway", "footway": "sidewalk", "lanes": 1} : {}').evaluate({ road_type: '3' });
      assert.deepEqual({ ...result }, { highway: 'footway', footway: 'sidewalk', lanes: 1n });
    });

    it('gives a field the feature doesn\'t have as null', () => {
      assert.isNull(new Rapid.Expression('height').evaluate({}));
      assert.isTrue(new Rapid.Expression('foot != "no" && fields["addr:street"] == null').evaluate({}));
      assert.throws(() => new Rapid.Expression('double(height) > 2.0').evaluate({}), /overload/);
      assert.throws(() => new Rapid.Expression('names.primary').evaluate({ names: '{}' }), /No such key/);
    });

    it('has Rapid\'s `round()`', () => {
      assert.strictEqual(new Rapid.Expression('round(double(height), 1)').evaluate({ height: '12.345' }), 12.3);
      assert.strictEqual(new Rapid.Expression('round(height)').evaluate({ height: 12.5 }), 13);
      assert.strictEqual(new Rapid.Expression('round(3, 1)').evaluate({}), 3n);
    });
  });


  describe('lookups', () => {
    it('lists the tables it uses by a constant name, and what it looks up in each', () => {
      const expr = new Rapid.Expression('lookup("building", subtype + "/" + class).size() > 0 ? lookup("building", subtype + "/" + class) : lookup(name_of_table, x)');
      assert.deepEqual(expr.lookups, [
        { table: 'building', value: 'subtype + "/" + class' },
        { table: 'building', value: 'subtype + "/" + class' }
      ]);
      assert.deepEqual(expr.tables, ['building']);
    });

    it('needs an environment with the tables', () => {
      assert.throws(() => new Rapid.Expression('lookup("t", x)').evaluate({ x: '1' }));

      const environment = Rapid.Expression.environment({ lookup: (table, value) => ({ table: table, value: String(value) }) });
      assert.deepEqual({ ...new Rapid.Expression('lookup("t", x)', { environment: environment }).evaluate({ x: 1 }) }, { table: 't', value: '1' });
    });
  });


  describe('pair', () => {
    it('reads two features\' tags as `source` and `target`, a tag that isn\'t there being null', () => {
      const expr = new Rapid.Expression('source.highway == target.highway && target["addr:street"] == null && x', { map: 'pair' });
      assert.deepEqual(expr.sides, { source: ['highway'], target: ['addr:street', 'highway'] });
      assert.deepEqual(expr.fields, ['x'], 'a name by itself stands for nothing');
      assert.isTrue(expr.evaluate({ source: { highway: 'a' }, target: { highway: 'a' }, x: true }));
    });

    it('has same(), which needs both values, and takes a list for any of its items', () => {
      const tags = v => (v === undefined) ? {} : { k: v };
      const same = (a, b) => new Rapid.Expression('same(source.k, target.k)', { map: 'pair' }).evaluate({ source: tags(a), target: tags(b) });
      assert.isTrue(same('footway', 'footway'));
      assert.isFalse(same('footway', 'path'));
      assert.isTrue(same('11', '9;11;13'));
      assert.isFalse(same(undefined, undefined));
      assert.isFalse(same('', ''));
    });

    it('splits into its top-level &&s, and says which features each reads', () => {
      const expr = new Rapid.Expression('source.a == "x" && (target.b || target.c) && same(source.d, target.d) && true', { map: 'pair' });
      assert.deepEqual(expr.conjuncts().map(part => [part.text, [...part.reads]]), [
        ['source.a == "x"', ['source']],
        ['target.b || target.c', ['target']],
        ['same(source.d, target.d)', ['source', 'target']],
        ['true', []]
      ]);
    });

    it('writes a condition on one feature\'s tags as one on a side', () => {
      const environment = Rapid.Expression.environment({ constants: new Map([['path_values', ['path']]]) });
      const expr = new Rapid.Expression('highway in path_values && tags["addr:street"] != null && list.exists(x, x == foot)', { environment: environment, map: 'tags' });
      assert.strictEqual(expr.onSide('target'), 'target.highway in path_values && target["addr:street"] != null && target.list.exists(x, x == target.foot)');
    });
  });


  describe('keys', () => {
    it('lists the quoted keys of the maps it can give', () => {
      const expr = new Rapid.Expression('x ? {"bridge": "yes", "layer": "1"} : cel.bind(n, name, {"name": n})');
      assert.deepEqual(expr.keys, ['bridge', 'layer', 'name']);
      assert.deepEqual(expr.unquotedKeys, []);
    });

    it('leaves out the keys of a map it only reads from', () => {
      assert.deepEqual(new Rapid.Expression('{"surface": {"p": "paved"}[SURFACE]}').keys, ['surface']);
    });

    it('lists the tables whose tags it gives, and the tags it gives for a value they don\'t have', () => {
      const expr = new Rapid.Expression('lookup("a", x, lookup("b", y, {"building": "yes"}))');
      assert.deepEqual(expr.tablesGiven, ['a', 'b']);
      assert.deepEqual(expr.keys, ['building']);
      assert.deepEqual(new Rapid.Expression('{"surface": lookup("s", x)["surface"]}').tablesGiven, []);
    });

    it('lists the keys written as a name, which CEL reads as a field', () => {
      const expr = new Rapid.Expression('{name: names.primary, "ref": ref}');
      assert.deepEqual(expr.keys, ['ref']);
      assert.deepEqual(expr.unquotedKeys, ['name']);
    });
  });


  describe('fieldReference', () => {
    it('names a field by itself if CEL allows it, else as an entry of `fields`', () => {
      assert.strictEqual(Rapid.Expression.fieldReference('SURFACE'), 'SURFACE');
      assert.strictEqual(Rapid.Expression.fieldReference('road_type'), 'road_type');
      assert.strictEqual(Rapid.Expression.fieldReference('addr:street'), 'fields["addr:street"]');
      assert.strictEqual(Rapid.Expression.fieldReference('2nd'), 'fields["2nd"]');
      assert.strictEqual(Rapid.Expression.fieldReference('type'), 'fields["type"]', 'a CEL type\'s name');
      assert.strictEqual(Rapid.Expression.fieldReference('in'), 'fields["in"]', 'a reserved word');
      assert.strictEqual(Rapid.Expression.fieldReference('say "hi"'), 'fields["say \\"hi\\""]');
    });

    it('gives an expression that gives the field\'s value', () => {
      const source = { type: 'a', in: 'b', 'addr:street': 'c', 'say "hi"': 'd', list: 'e' };
      for (const [k, v] of Object.entries(source)) {
        assert.strictEqual(new Rapid.Expression(Rapid.Expression.fieldReference(k)).evaluate(source), v, k);
      }
    });
  });


  describe('activation', () => {
    it('is made once for each source object', () => {
      const source = { a: '1' };
      assert.strictEqual(Rapid.Expression.activation(source), Rapid.Expression.activation(source));
      assert.notStrictEqual(Rapid.Expression.activation(source), Rapid.Expression.activation({ a: '1' }));
    });
  });
});
