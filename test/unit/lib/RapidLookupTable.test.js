import { describe, it } from 'bun:test';
import { assert } from 'chai';
import * as Rapid from '../../../modules/headless.js';


describe('RapidLookupTable', () => {
  const table = new Rapid.RapidLookupTable('road_types', [
    ['3', { highway: 'footway', footway: 'sidewalk', surface: 'paved' }],
    ['true', { lit: 'yes' }],
    ['none', {}]
  ]);

  describe('keyOf', () => {
    const keyOf = Rapid.RapidLookupTable.keyOf;

    it('gives a value as text, trimmed', () => {
      assert.strictEqual(keyOf('3'), '3');
      assert.strictEqual(keyOf(' 3 '), '3');
    });

    it('gives a number or a boolean as its text', () => {
      assert.strictEqual(keyOf(3), '3');
      assert.strictEqual(keyOf(3n), '3');
      assert.strictEqual(keyOf(true), 'true');
    });

    it('gives none for a value that can\'t be a key', () => {
      assert.isUndefined(keyOf(null));
      assert.isUndefined(keyOf(['3']));
      assert.isUndefined(keyOf(''));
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
