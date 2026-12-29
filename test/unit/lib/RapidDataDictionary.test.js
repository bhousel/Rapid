import { describe, it } from 'bun:test';
import { assert } from 'chai';
import * as Rapid from '../../../modules/headless.js';


describe('RapidDataDictionary', () => {
  const context = new Rapid.MockContext();
  context.systems.formulas = new Rapid.FormulaSystem(context);

  function dictionary(transforms) {
    const dict = new Rapid.RapidDataDictionary(context);
    dict.transforms = transforms;
    return dict;
  }


  describe('applyTransforms', () => {
    it('gives the tags of the map that a row\'s expression gives', () => {
      const dict = dictionary([
        { order: 0, formula: '{"surface": source.SURFACE}' },
        { order: 1, formula: '{"highway": "footway"}' },
        { order: 2, formula: '{"width": string(round(double(source.width_ft) * 0.3048, 1))}' }
      ]);
      assert.deepEqual(dict.applyTransforms({ SURFACE: 'paved', width_ft: '5', OBJECTID: 7 }), { surface: 'paved', highway: 'footway', width: '1.5' });
    });

    it('gives tags only where a condition is true', () => {
      const dict = dictionary([
        { order: 0, formula: 'source.road_type == "3" ? {"highway": "footway", "footway": "sidewalk", "surface": "paved"} : {}' }
      ]);
      assert.deepEqual(dict.applyTransforms({ road_type: '3' }), { highway: 'footway', footway: 'sidewalk', surface: 'paved' });
      assert.deepEqual(dict.applyTransforms({ road_type: '1' }), {});
    });

    it('applies the rows in order: a later row overrides an earlier one', () => {
      const dict = dictionary([
        { order: 1, formula: '{"highway": "service"}' },
        { order: 0, formula: '{"highway": "footway", "surface": "paved"}' }
      ]);
      assert.deepEqual(dict.applyTransforms({}), { highway: 'service', surface: 'paved' });
    });

    it('takes away a tag that a row gives null or "", if an earlier row gave it', () => {
      const dict = dictionary([
        { order: 0, formula: 'source' },
        { order: 1, formula: '{"COST": null}' },
        { order: 2, formula: '{"highway": "footway", "surface": "paved"}' },
        { order: 3, formula: 'source.TYPE == "sw" ? {"surface": ""} : {}' }
      ]);
      assert.deepEqual(dict.applyTransforms({ COST: 31200, CARD: '1', TYPE: 'sw' }), { CARD: '1', TYPE: 'sw', highway: 'footway' });
      assert.deepEqual(dict.applyTransforms({ COST: 31200, TYPE: 'cr' }), { TYPE: 'cr', highway: 'footway', surface: 'paved' });
    });

    it('takes nothing away for a feature without a field that the row reads', () => {
      const dict = dictionary([
        { order: 0, formula: '{"name": source.name}' },
        { order: 1, formula: '{"name": source.alt_name, "ref": source.ref}' }
      ]);
      assert.deepEqual(dict.applyTransforms({ name: 'Main', ref: 'A' }), { name: 'Main', ref: 'A' }, 'no alt_name: the earlier name stays');
      assert.deepEqual(dict.applyTransforms({ name: 'Main', alt_name: null, ref: 'A' }), { ref: 'A' }, 'alt_name is there, and null');
    });

    it('gives no tag where an expression fails or gives nothing', () => {
      const dict = dictionary([
        { order: 0, formula: '{"name": source.name}' },
        { order: 1, formula: '{"height": height >}' },
        { order: 2, formula: '{"ref": source.ref}' },
        { order: 3, formula: '{"note": source.note}' },
        { order: 4, formula: '{"name": source.names.primary, "ref": "A"}' }
      ]);
      assert.deepEqual(dict.applyTransforms({ ref: '  ', note: null, names: {} }), {}, 'a map whose value fails gives none of its tags');
    });

    it('makes numbers, booleans and lists into tag values', () => {
      const dict = dictionary([
        { order: 0, formula: '{"building:levels": source.levels}' },
        { order: 1, formula: '{"n": size(source.name)}' },
        { order: 2, formula: '{"lit": source.is_lit}' },
        { order: 3, formula: '{"phone": source.phones}' }
      ]);
      const tags = dict.applyTransforms({ levels: 3, name: 'abc', is_lit: false, phones: '["1", "2"]' });
      assert.deepEqual(tags, { 'building:levels': '3', n: '3', lit: 'no', phone: '1;2' });
    });

    it('copies every field with a row whose formula is `source`, and a later row can take one away', () => {
      const dict = dictionary([
        { order: 0, formula: 'source' },
        { order: 1, formula: '{"footway": source.TYPE == "sw" ? "sidewalk" : "crossing", "TYPE": null}' }
      ]);
      const tags = dict.applyTransforms({ TYPE: 'sw', surface: 'paved', width: 1.5, empty: '', list: '["a","b"]', group: '{"a":1}' });
      assert.deepEqual(tags, { surface: 'paved', width: '1.5', list: 'a;b', footway: 'sidewalk' });
      assert.isTrue(Rapid.RapidDataDictionary.isCopy(dict.transforms[0]));
      assert.isFalse(Rapid.RapidDataDictionary.isCopy(dict.transforms[1]));
    });

    it('doesn\'t change the source values', () => {
      const source = { a: '1', b: '[1]' };
      dictionary([{ order: 0, formula: 'source' }, { order: 1, formula: '{"c": source.c}' }]).applyTransforms(source);
      assert.deepEqual(source, { a: '1', b: '[1]' });
    });
  });


  describe('applyRow', () => {
    it('says why a row gave nothing', () => {
      const dict = dictionary([]);
      assert.strictEqual(dict.applyRow({ order: 0, formula: '{"height": source.height}' }, {}).missing, 'height');
      assert.strictEqual(dict.applyRow({ order: 0, formula: '{"name": source.names.primary}' }, { names: '{}' }).missing, 'primary');
      assert.match(dict.applyRow({ order: 0, formula: '{"height": source.height + 1}' }, { height: 'x' }).error, /overload/);
      assert.match(dict.applyRow({ order: 0, formula: '"b"' }, {}).error, /not a map/);
      assert.deepEqual(dict.applyRow({ order: 0, formula: 'source.x == "1" ? {"a": "b"} : {}' }, { x: '2' }), { tags: {} }, 'no tags, and that\'s not an error');
      assert.deepEqual(dict.applyRow({ order: 0, formula: '{"a": "b"}' }, {}), { tags: { a: 'b' } });
    });

    it('lists the tags a row takes away', () => {
      const dict = dictionary([]);
      assert.deepEqual(dict.applyRow({ order: 0, formula: '{"a": null, "b": " ", "c": "d", "e": {}}' }, {}), { tags: { c: 'd' }, removes: ['a', 'b'] });
      assert.deepEqual(dict.applyRow({ order: 0, formula: '{"a": source.x}' }, {}), { tags: {}, missing: 'x' });
    });
  });


  describe('keysOf', () => {
    it('lists the keys of the tags a row can give', () => {
      const roadTypes = new Rapid.RapidLookupTable('road_types', [['3', { highway: 'footway', footway: 'sidewalk' }], ['5', { surface: 'paved' }]]);
      const dict = dictionary([]);
      dict.tableOverrides = new Map([['road_types', roadTypes]]);
      assert.deepEqual(dict.keysOf({ order: 0, formula: '{"surface": source.SURFACE}' }), ['surface']);
      assert.deepEqual(dict.keysOf({ order: 0, formula: 'source.x ? {"bridge": "yes"} : {"layer": "0"}' }), ['bridge', 'layer']);
      assert.deepEqual(dict.keysOf({ order: 0, formula: 'lookup(tables.road_types, source.road_type, {"highway": "road"})' }), ['footway', 'highway', 'surface']);
      assert.deepEqual(dict.keysOf({ order: 0, formula: '{"surface": lookup(tables.road_types, source.road_type)["surface"]}' }), ['surface'], 'not a table it only reads from');
      assert.deepEqual(dict.keysOf({ order: 0, formula: 'source' }), []);
    });
  });


  describe('vars', () => {
    it('reads the schema\'s variables, as `vars`, and parses its rows again when they change', () => {
      const ctx = new Rapid.MockContext();
      const schema = ctx.systems.schema = new Rapid.SchemaSystem(ctx);
      ctx.systems.formulas = new Rapid.FormulaSystem(ctx);
      const setPaths = values => schema.merge({ assetID: `test_${values}`, scopes: [{ scope: 'osm', variables: { path_highway_values: values } }] });
      setPaths(['path', 'footway']);
      const dict = new Rapid.RapidDataDictionary(ctx);
      dict.transforms = [{ order: 0, formula: 'source.highway in vars.path_highway_values ? {"foot": "designated"} : {}' }];
      assert.deepEqual(dict.applyTransforms({ highway: 'footway' }), { foot: 'designated' });
      assert.deepEqual(dict.applyTransforms({ highway: 'service' }), {});

      setPaths(['service']);
      assert.deepEqual(dict.applyTransforms({ highway: 'service' }), { foot: 'designated' });
    });
  });


  describe('lookup tables', () => {
    const roadTypes = new Rapid.RapidLookupTable('road_types', [
      ['3', { highway: 'footway', footway: 'sidewalk', surface: 'paved' }],
      ['5', { highway: 'footway', footway: 'crossing' }]
    ]);

    it('gives a group of tags from a table, for a value of a field', () => {
      const dict = dictionary([{ order: 0, formula: 'lookup(tables.road_types, source.road_type)' }]);
      dict.tableOverrides = new Map([['road_types', roadTypes]]);
      assert.deepEqual(dict.applyTransforms({ road_type: 3 }), { highway: 'footway', footway: 'sidewalk', surface: 'paved' });
      assert.deepEqual(dict.applyTransforms({ road_type: '5' }), { highway: 'footway', footway: 'crossing' });
      assert.deepEqual(dict.applyTransforms({ road_type: '9' }), {}, 'a value the table doesn\'t have');
    });

    it('finds the table in RapidSystem\'s tables', () => {
      const ctx = new Rapid.MockContext();
      ctx.systems.formulas = new Rapid.FormulaSystem(ctx);
      ctx.systems.rapid = { get tableRows() { return new Map([...this.tables].map(([id, table]) => [id, table.rows])); }, tables: new Map([['road_types', roadTypes]]) };
      const dict = new Rapid.RapidDataDictionary(ctx);
      dict.transforms = [{ order: 0, formula: '{"footway": lookup(tables.road_types, source.road_type)["footway"]}' }];
      assert.deepEqual(dict.applyTransforms({ road_type: '5' }), { footway: 'crossing' });
    });

    it('gives the tags that come third for a value the table doesn\'t have', () => {
      const dict = dictionary([{ order: 0, formula: 'lookup(tables.road_types, source.road_type, {"highway": "road"})' }]);
      dict.tableOverrides = new Map([['road_types', roadTypes]]);
      assert.deepEqual(dict.applyTransforms({ road_type: '5' }), { highway: 'footway', footway: 'crossing' });
      assert.deepEqual(dict.applyTransforms({ road_type: '9' }), { highway: 'road' });
      assert.deepEqual(dict.applyTransforms({}), { highway: 'road' }, 'nor one it can\'t have (no road_type)');
    });

    it('says when there\'s no such table', () => {
      const dict = dictionary([]);
      assert.match(dict.applyRow({ order: 0, formula: 'lookup(tables.nope, source.x)' }, { x: '1' }).error, /no table "nope"/);
    });

    it('lists the tables the rows use', () => {
      const dict = dictionary([
        { order: 0, formula: 'lookup(tables.road_types, source.road_type)' },
        { order: 1, formula: '{"surface": lookup(tables.surfaces, source.SURF)["surface"]}' },
        { order: 2, formula: 'source' }
      ]);
      assert.deepEqual([...dict.tablesUsed()], ['road_types', 'surfaces']);
    });
  });


  describe('toJSON / fromJSON', () => {
    it('round-trips', () => {
      const dict = dictionary([
        { order: 0, formula: 'source' },
        { order: 1, formula: '{"surface": source.SURFACE}' },
        { order: 2, formula: '{"highway": "footway"}' }
      ]);
      dict.idField = 'OBJECTID';
      const json = dict.toJSON();
      assert.deepEqual(json, {
        transforms: [{ order: 0, formula: 'source' }, { order: 1, formula: '{"surface": source.SURFACE}' }, { order: 2, formula: '{"highway": "footway"}' }],
        idField: 'OBJECTID'
      });
      assert.deepEqual(Rapid.RapidDataDictionary.fromJSON(context, json).toJSON(), json);
    });

    it('reads a mapping from before rows were expressions', () => {
      const dict = Rapid.RapidDataDictionary.fromJSON(context, {
        transforms: [
          { order: 0, function: 'ignore', source: 'OBJECTID', isID: true },
          { order: 1, function: 'copy', source: 'SURFACE', target: 'surface' },
          { order: 2, function: 'copy', source: 'addr:street', target: 'addr:street' },
          { order: 3, function: 'copy', source: 'name' },
          { order: 4, function: 'constant', target: 'highway', params: 'foot "way"' },
          { order: 5, function: 'copy', source: '*', target: '*' }
        ]
      });
      assert.deepEqual(dict.transforms, [
        { order: 1, formula: '{"surface": source.SURFACE}' },
        { order: 2, formula: '{"addr:street": source["addr:street"]}' },
        { order: 3, formula: '{"name": source.name}' },
        { order: 4, formula: '{"highway": "foot \\"way\\""}' },
        { order: 5, formula: 'source' }
      ]);
      assert.strictEqual(dict.idField, 'OBJECTID');
      assert.deepEqual(dict.applyTransforms({ OBJECTID: 1, SURFACE: 'paved', 'addr:street': 'Main St', name: 'A', other: 'x' }),
        { surface: 'paved', 'addr:street': 'Main St', name: 'A', highway: 'foot "way"', OBJECTID: '1', SURFACE: 'paved', other: 'x' });
    });

    it('skips rows that aren\'t rows', () => {
      const dict = Rapid.RapidDataDictionary.fromJSON(context, { transforms: [null, 'x', { formula: 'a' }, { order: 0, function: 'copy' }, { order: 1, function: 'constant', target: 'a' }] });
      assert.deepEqual(dict.transforms, []);
    });
  });
});
