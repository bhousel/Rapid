import { describe, it } from 'bun:test';
import { assert } from 'chai';
import * as Rapid from '../../../modules/headless.js';


describe('RapidDataDictionary', () => {
  const context = new Rapid.MockContext();

  function dictionary(transforms) {
    const dict = new Rapid.RapidDataDictionary(context);
    dict.transforms = transforms;
    return dict;
  }


  describe('applyTransforms', () => {
    it('gives the tags of the map that a row\'s expression gives', () => {
      const dict = dictionary([
        { order: 0, value: '{"surface": SURFACE}' },
        { order: 1, value: '{"highway": "footway"}' },
        { order: 2, value: '{"width": string(round(double(width_ft) * 0.3048, 1))}' }
      ]);
      assert.deepEqual(dict.applyTransforms({ SURFACE: 'paved', width_ft: '5', OBJECTID: 7 }), { surface: 'paved', highway: 'footway', width: '1.5' });
    });

    it('gives tags only where a condition is true', () => {
      const dict = dictionary([
        { order: 0, value: 'road_type == "3" ? {"highway": "footway", "footway": "sidewalk", "surface": "paved"} : {}' }
      ]);
      assert.deepEqual(dict.applyTransforms({ road_type: '3' }), { highway: 'footway', footway: 'sidewalk', surface: 'paved' });
      assert.deepEqual(dict.applyTransforms({ road_type: '1' }), {});
    });

    it('applies the rows in order: a later row overrides an earlier one', () => {
      const dict = dictionary([
        { order: 1, value: '{"highway": "service"}' },
        { order: 0, value: '{"highway": "footway", "surface": "paved"}' }
      ]);
      assert.deepEqual(dict.applyTransforms({}), { highway: 'service', surface: 'paved' });
    });

    it('takes away a tag that a row gives null or "", if an earlier row gave it', () => {
      const dict = dictionary([
        { order: 0, copyAll: true },
        { order: 1, value: '{"COST": null}' },
        { order: 2, value: '{"highway": "footway", "surface": "paved"}' },
        { order: 3, value: 'TYPE == "sw" ? {"surface": ""} : {}' }
      ]);
      assert.deepEqual(dict.applyTransforms({ COST: 31200, CARD: '1', TYPE: 'sw' }), { CARD: '1', highway: 'footway' });
      assert.deepEqual(dict.applyTransforms({ COST: 31200, TYPE: 'cr' }), { highway: 'footway', surface: 'paved' });
    });

    it('takes nothing away for a feature without a field that the row reads', () => {
      const dict = dictionary([
        { order: 0, value: '{"name": name}' },
        { order: 1, value: '{"name": alt_name, "ref": ref}' }
      ]);
      assert.deepEqual(dict.applyTransforms({ name: 'Main', ref: 'A' }), { name: 'Main', ref: 'A' }, 'no alt_name: the earlier name stays');
      assert.deepEqual(dict.applyTransforms({ name: 'Main', alt_name: null, ref: 'A' }), { ref: 'A' }, 'alt_name is there, and null');
    });

    it('gives no tag where an expression fails or gives nothing', () => {
      const dict = dictionary([
        { order: 0, value: '{"name": name}' },
        { order: 1, value: '{"height": height >}' },
        { order: 2, value: '{"ref": ref}' },
        { order: 3, value: '{"note": note}' },
        { order: 4, value: '{"name": names.primary, "ref": "A"}' }
      ]);
      assert.deepEqual(dict.applyTransforms({ ref: '  ', note: null, names: {} }), {}, 'a map whose value fails gives none of its tags');
    });

    it('makes numbers, booleans and lists into tag values', () => {
      const dict = dictionary([
        { order: 0, value: '{"building:levels": levels}' },
        { order: 1, value: '{"n": size(name)}' },
        { order: 2, value: '{"lit": is_lit}' },
        { order: 3, value: '{"phone": phones}' }
      ]);
      const tags = dict.applyTransforms({ levels: 3, name: 'abc', is_lit: false, phones: '["1", "2"]' });
      assert.deepEqual(tags, { 'building:levels': '3', n: '3', lit: 'no', phone: '1;2' });
    });

    it('copies, with a `copyAll` row, every field that no other row reads', () => {
      const dict = dictionary([
        { order: 0, copyAll: true },
        { order: 1, value: '{"footway": TYPE == "sw" ? "sidewalk" : "crossing"}' }
      ]);
      const tags = dict.applyTransforms({ TYPE: 'sw', surface: 'paved', width: 1.5, empty: '' });
      assert.deepEqual(tags, { surface: 'paved', width: '1.5', footway: 'sidewalk' });
    });

    it('doesn\'t change the source values', () => {
      const source = { a: '1' };
      dictionary([{ order: 0, copyAll: true }]).applyTransforms(source);
      assert.deepEqual(source, { a: '1' });
    });
  });


  describe('applyRow', () => {
    it('says why a row gave nothing', () => {
      const dict = dictionary([]);
      assert.strictEqual(dict.applyRow({ order: 0, value: '{"height": height}' }, {}).missing, 'height');
      assert.strictEqual(dict.applyRow({ order: 0, value: '{"name": names.primary}' }, { names: '{}' }).missing, 'primary');
      assert.match(dict.applyRow({ order: 0, value: '{"height": height + 1}' }, { height: 'x' }).error, /overload/);
      assert.match(dict.applyRow({ order: 0, value: '"b"' }, {}).error, /not a map/);
      assert.deepEqual(dict.applyRow({ order: 0, value: 'x == "1" ? {"a": "b"} : {}' }, { x: '2' }), { tags: {} }, 'no tags, and that\'s not an error');
      assert.deepEqual(dict.applyRow({ order: 0, value: '{"a": "b"}' }, {}), { tags: { a: 'b' } });
    });

    it('lists the tags a row takes away', () => {
      const dict = dictionary([]);
      assert.deepEqual(dict.applyRow({ order: 0, value: '{"a": null, "b": " ", "c": "d", "e": {}}' }, {}), { tags: { c: 'd' }, removes: ['a', 'b'] });
      assert.deepEqual(dict.applyRow({ order: 0, value: '{"a": x}' }, {}), { tags: {}, missing: 'x' });
    });
  });


  describe('keysOf', () => {
    it('lists the keys of the tags a row can give', () => {
      const roadTypes = new Rapid.RapidLookupTable('road_types', [['3', { highway: 'footway', footway: 'sidewalk' }], ['5', { surface: 'paved' }]]);
      const dict = dictionary([]);
      dict.tableOverrides = new Map([['road_types', roadTypes]]);
      assert.deepEqual(dict.keysOf({ order: 0, value: '{"surface": SURFACE}' }), ['surface']);
      assert.deepEqual(dict.keysOf({ order: 0, value: 'x ? {"bridge": "yes"} : {"layer": "0"}' }), ['bridge', 'layer']);
      assert.deepEqual(dict.keysOf({ order: 0, value: 'lookup("road_types", road_type, {"highway": "road"})' }), ['footway', 'highway', 'surface']);
      assert.deepEqual(dict.keysOf({ order: 0, value: '{"surface": lookup("road_types", road_type)["surface"]}' }), ['surface'], 'not a table it only reads from');
      assert.deepEqual(dict.keysOf({ order: 0, copyAll: true }), []);
    });
  });


  describe('lookup tables', () => {
    const roadTypes = new Rapid.RapidLookupTable('road_types', [
      ['3', { highway: 'footway', footway: 'sidewalk', surface: 'paved' }],
      ['5', { highway: 'footway', footway: 'crossing' }]
    ]);

    it('gives a group of tags from a table, for a value of a field', () => {
      const dict = dictionary([{ order: 0, value: 'lookup("road_types", road_type)' }]);
      dict.tableOverrides = new Map([['road_types', roadTypes]]);
      assert.deepEqual(dict.applyTransforms({ road_type: 3 }), { highway: 'footway', footway: 'sidewalk', surface: 'paved' });
      assert.deepEqual(dict.applyTransforms({ road_type: '5' }), { highway: 'footway', footway: 'crossing' });
      assert.deepEqual(dict.applyTransforms({ road_type: '9' }), {}, 'a value the table doesn\'t have');
    });

    it('finds the table in RapidSystem\'s tables', () => {
      const ctx = new Rapid.MockContext();
      ctx.systems.rapid = { tables: new Map([['road_types', roadTypes]]) };
      const dict = new Rapid.RapidDataDictionary(ctx);
      dict.transforms = [{ order: 0, value: '{"footway": lookup("road_types", road_type)["footway"]}' }];
      assert.deepEqual(dict.applyTransforms({ road_type: '5' }), { footway: 'crossing' });
    });

    it('gives the tags that come third for a value the table doesn\'t have', () => {
      const dict = dictionary([{ order: 0, value: 'lookup("road_types", road_type, {"highway": "road"})' }]);
      dict.tableOverrides = new Map([['road_types', roadTypes]]);
      assert.deepEqual(dict.applyTransforms({ road_type: '5' }), { highway: 'footway', footway: 'crossing' });
      assert.deepEqual(dict.applyTransforms({ road_type: '9' }), { highway: 'road' });
      assert.deepEqual(dict.applyTransforms({}), { highway: 'road' }, 'nor one it can\'t have (no road_type)');
    });

    it('says when there\'s no such table', () => {
      const dict = dictionary([]);
      assert.match(dict.applyRow({ order: 0, value: 'lookup("nope", x)' }, { x: '1' }).error, /no table "nope"/);
    });

    it('lists the tables the rows use', () => {
      const dict = dictionary([
        { order: 0, value: 'lookup("road_types", road_type)' },
        { order: 1, value: '{"surface": lookup("surfaces", SURF)["surface"]}' },
        { order: 2, copyAll: true }
      ]);
      assert.deepEqual([...dict.tablesUsed()], ['road_types', 'surfaces']);
    });
  });


  describe('fieldsRead', () => {
    it('lists the fields that the rows read', () => {
      const dict = dictionary([
        { order: 0, copyAll: true },
        { order: 1, value: '{"surface": SURFACE}' },
        { order: 2, value: '{"addr:street": lookup_ok ? fields["addr:street"] : ""}' }
      ]);
      assert.deepEqual([...dict.fieldsRead()].sort(), ['SURFACE', 'addr:street', 'lookup_ok']);
      assert.deepEqual([...dict.fieldsRead(dict.transforms[1])].sort(), ['addr:street', 'lookup_ok']);
    });
  });


  describe('toJSON / fromJSON', () => {
    it('round-trips', () => {
      const dict = dictionary([
        { order: 0, copyAll: true },
        { order: 1, value: '{"surface": SURFACE}' },
        { order: 2, value: '{"highway": "footway"}' }
      ]);
      dict.idField = 'OBJECTID';
      const json = dict.toJSON();
      assert.deepEqual(json, {
        transforms: [{ order: 0, copyAll: true }, { order: 1, value: '{"surface": SURFACE}' }, { order: 2, value: '{"highway": "footway"}' }],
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
        { order: 1, value: '{"surface": SURFACE}' },
        { order: 2, value: '{"addr:street": fields["addr:street"]}' },
        { order: 3, value: '{"name": name}' },
        { order: 4, value: '{"highway": "foot \\"way\\""}' },
        { order: 5, copyAll: true }
      ]);
      assert.strictEqual(dict.idField, 'OBJECTID');
      assert.deepEqual(dict.applyTransforms({ OBJECTID: 1, SURFACE: 'paved', 'addr:street': 'Main St', name: 'A', other: 'x' }),
        { surface: 'paved', 'addr:street': 'Main St', name: 'A', highway: 'foot "way"', OBJECTID: '1', other: 'x' });
    });

    it('reads a row with a target tag as a map of that one tag', () => {
      const dict = Rapid.RapidDataDictionary.fromJSON(context, {
        transforms: [
          { order: 0, value: 'names.primary', target: 'name' },
          { order: 1, value: 'x ? "yes" : ""', target: 'bridge' },
          { order: 2, value: '{"highway": "footway"}' }
        ]
      });
      assert.deepEqual(dict.transforms, [
        { order: 0, value: '{"name": names.primary}' },
        { order: 1, value: '{"bridge": x ? "yes" : ""}' },
        { order: 2, value: '{"highway": "footway"}' }
      ]);
      assert.deepEqual(dict.applyTransforms({ names: { primary: 'Main St' }, x: true }), { name: 'Main St', bridge: 'yes', highway: 'footway' });
    });

    it('skips rows that aren\'t rows', () => {
      const dict = Rapid.RapidDataDictionary.fromJSON(context, { transforms: [null, 'x', { value: 'a' }, { order: 0, function: 'copy' }, { order: 1, function: 'constant', target: 'a' }] });
      assert.deepEqual(dict.transforms, []);
    });
  });
});
