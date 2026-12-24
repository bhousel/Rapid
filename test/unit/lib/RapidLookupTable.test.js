import { describe, it } from 'bun:test';
import { assert } from 'chai';
import * as Rapid from '../../../modules/headless.js';


describe('RapidLookupTable', () => {
  const table = new Rapid.RapidLookupTable('road_types', [
    ['3', { highway: 'footway', footway: 'sidewalk', surface: 'paved' }],
    ['true', { lit: 'yes' }],
    ['none', {}]
  ]);

  describe('lookup', () => {
    it('gives the tags for a value', () => {
      assert.deepEqual(table.lookup('3'), { highway: 'footway', footway: 'sidewalk', surface: 'paved' });
      assert.deepEqual(table.lookup(' 3 '), table.lookup('3'), 'the value trimmed');
    });

    it('finds a number or a boolean by its text', () => {
      assert.deepEqual(table.lookup(3), table.lookup('3'));
      assert.deepEqual(table.lookup(3n), table.lookup('3'));
      assert.deepEqual(table.lookup(true), { lit: 'yes' });
    });

    it('gives no tags for a value it doesn\'t have, or one that can\'t be a key', () => {
      assert.deepEqual(table.lookup('4'), {});
      assert.deepEqual(table.lookup('none'), {});
      assert.deepEqual(table.lookup(null), {});
      assert.deepEqual(table.lookup(['3']), {});
      assert.deepEqual(table.lookup(''), {});
    });
  });

  describe('toJSON / fromJSON', () => {
    it('round-trips', () => {
      const json = table.toJSON();
      assert.deepEqual(json, { id: 'road_types', rows: { 3: { highway: 'footway', footway: 'sidewalk', surface: 'paved' }, true: { lit: 'yes' }, none: {} } });
      assert.deepEqual(Rapid.RapidLookupTable.fromJSON(json).toJSON(), json);
    });

    it('leaves out what isn\'t a value with tags', () => {
      const t = Rapid.RapidLookupTable.fromJSON({ id: 't', rows: { a: { k: 'v', n: 1, '': 'x' }, b: 'nope', c: null } });
      assert.deepEqual(t.toJSON(), { id: 't', rows: { a: { k: 'v' } } });
    });

    it('needs an ID', () => {
      assert.isNull(Rapid.RapidLookupTable.fromJSON({ rows: {} }));
      assert.isNull(Rapid.RapidLookupTable.fromJSON(null));
    });
  });
});
