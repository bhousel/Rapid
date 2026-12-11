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
    it('gives a row\'s target tag the value of its expression', () => {
      const dict = dictionary([
        { order: 0, value: 'SURFACE', target: 'surface' },
        { order: 1, value: '"footway"', target: 'highway' },
        { order: 2, value: 'string(round(double(width_ft) * 0.3048, 1))', target: 'width' }
      ]);
      assert.deepEqual(dict.applyTransforms({ SURFACE: 'paved', width_ft: '5', OBJECTID: 7 }), { surface: 'paved', highway: 'footway', width: '1.5' });
    });

    it('gives a group of tags from a row without a target', () => {
      const dict = dictionary([
        { order: 0, value: 'road_type == "3" ? {"highway": "footway", "footway": "sidewalk", "surface": "paved"} : {}' }
      ]);
      assert.deepEqual(dict.applyTransforms({ road_type: '3' }), { highway: 'footway', footway: 'sidewalk', surface: 'paved' });
      assert.deepEqual(dict.applyTransforms({ road_type: '1' }), {});
    });

    it('applies the rows in order: a later row overrides an earlier one', () => {
      const dict = dictionary([
        { order: 1, value: '"service"', target: 'highway' },
        { order: 0, value: '{"highway": "footway", "surface": "paved"}' }
      ]);
      assert.deepEqual(dict.applyTransforms({}), { highway: 'service', surface: 'paved' });
    });

    it('gives no tag where an expression fails or gives nothing', () => {
      const dict = dictionary([
        { order: 0, value: 'name', target: 'name' },
        { order: 1, value: 'height >', target: 'height' },
        { order: 2, value: 'ref', target: 'ref' },
        { order: 3, value: 'note', target: 'note' }
      ]);
      assert.deepEqual(dict.applyTransforms({ ref: '  ', note: null }), {});
    });

    it('makes numbers, booleans and lists into tag values', () => {
      const dict = dictionary([
        { order: 0, value: 'levels', target: 'building:levels' },
        { order: 1, value: 'size(name)', target: 'n' },
        { order: 2, value: 'is_lit', target: 'lit' },
        { order: 3, value: 'phones', target: 'phone' }
      ]);
      const tags = dict.applyTransforms({ levels: 3, name: 'abc', is_lit: false, phones: '["1", "2"]' });
      assert.deepEqual(tags, { 'building:levels': '3', n: '3', lit: 'no', phone: '1;2' });
    });

    it('copies, with a `copyAll` row, every field that no other row reads', () => {
      const dict = dictionary([
        { order: 0, copyAll: true },
        { order: 1, value: 'TYPE == "sw" ? "sidewalk" : "crossing"', target: 'footway' }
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
      assert.strictEqual(dict.applyRow({ order: 0, value: 'height', target: 'height' }, {}).missing, 'height');
      assert.strictEqual(dict.applyRow({ order: 0, value: 'names.primary', target: 'name' }, { names: '{}' }).missing, 'primary');
      assert.match(dict.applyRow({ order: 0, value: 'height + 1', target: 'height' }, { height: 'x' }).error, /overload/);
      assert.match(dict.applyRow({ order: 0, value: '{"a": "b"}', target: 'x' }, {}).error, /group/);
      assert.match(dict.applyRow({ order: 0, value: '"b"' }, {}).error, /no target/);
      assert.isUndefined(dict.applyRow({ order: 0, value: '"b"', target: 'a' }, {}).error);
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
      dict.transforms = [{ order: 0, value: 'lookup("road_types", road_type)["footway"]', target: 'footway' }];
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
        { order: 1, value: 'lookup("surfaces", SURF)["surface"]', target: 'surface' },
        { order: 2, copyAll: true }
      ]);
      assert.deepEqual([...dict.tablesUsed()], ['road_types', 'surfaces']);
    });
  });


  describe('fieldsRead', () => {
    it('lists the fields that the rows read', () => {
      const dict = dictionary([
        { order: 0, copyAll: true },
        { order: 1, value: 'SURFACE', target: 'surface' },
        { order: 2, value: 'lookup_ok ? fields["addr:street"] : ""', target: 'addr:street' }
      ]);
      assert.deepEqual([...dict.fieldsRead()].sort(), ['SURFACE', 'addr:street', 'lookup_ok']);
      assert.deepEqual([...dict.fieldsRead(dict.transforms[1])].sort(), ['addr:street', 'lookup_ok']);
    });
  });


  describe('toJSON / fromJSON', () => {
    it('round-trips', () => {
      const dict = dictionary([
        { order: 0, copyAll: true },
        { order: 1, value: 'SURFACE', target: 'surface' },
        { order: 2, value: '{"highway": "footway"}' }
      ]);
      dict.idField = 'OBJECTID';
      const json = dict.toJSON();
      assert.deepEqual(json, {
        transforms: [{ order: 0, copyAll: true }, { order: 1, value: 'SURFACE', target: 'surface' }, { order: 2, value: '{"highway": "footway"}' }],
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
        { order: 1, value: 'SURFACE', target: 'surface' },
        { order: 2, value: 'fields["addr:street"]', target: 'addr:street' },
        { order: 3, value: 'name', target: 'name' },
        { order: 4, value: '"foot \\"way\\""', target: 'highway' },
        { order: 5, copyAll: true }
      ]);
      assert.strictEqual(dict.idField, 'OBJECTID');
      assert.deepEqual(dict.applyTransforms({ OBJECTID: 1, SURFACE: 'paved', 'addr:street': 'Main St', name: 'A', other: 'x' }),
        { surface: 'paved', 'addr:street': 'Main St', name: 'A', highway: 'foot "way"', OBJECTID: '1', other: 'x' });
    });

    it('skips rows that aren\'t rows', () => {
      const dict = Rapid.RapidDataDictionary.fromJSON(context, { transforms: [null, 'x', { value: 'a' }, { order: 0, function: 'copy' }, { order: 1, function: 'constant', target: 'a' }] });
      assert.deepEqual(dict.transforms, []);
    });
  });
});
