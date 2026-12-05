import { describe, it } from 'bun:test';
import { assert } from 'chai';
import * as Rapid from '../../../../modules/headless.js';


describe('GeoJSONStreamSplitter', () => {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  // Splits `text`, in chunks that end at the given byte offsets, and returns the features it found.
  function split(text, cuts = [], batchSize = Infinity) {
    const bytes = encoder.encode(text);
    const splitter = new Rapid.GeoJSONStreamSplitter();
    const features = [];
    let start = 0;
    for (const end of [...cuts, bytes.length]) {
      splitter.push(bytes.subarray(start, end));
      start = end;
      for (let batch = splitter.takeBatch(batchSize); batch; batch = splitter.takeBatch(batchSize)) {
        const parsed = JSON.parse(decoder.decode(batch.bytes));
        assert.lengthOf(parsed, batch.count);
        features.push(...parsed);
      }
    }
    return { splitter, features };
  }

  const point = (id, extra = {}) => ({ type: 'Feature', id, properties: { name: `p${id}`, ...extra }, geometry: { type: 'Point', coordinates: [id, -id] } });


  it('gives back the features of a FeatureCollection', () => {
    const fc = { type: 'FeatureCollection', features: [point(1), point(2), point(3)] };
    const { splitter, features } = split(JSON.stringify(fc));
    assert.deepEqual(features, fc.features);
    assert.isTrue(splitter.isFeatureCollection);
    assert.isTrue(splitter.isDone);
    assert.strictEqual(splitter.count, 3);
    assert.isNull(splitter.wholeBytes());
  });

  it('gives back the same features wherever the chunks are cut', () => {
    // Strings with quotes, backslashes, brackets and multi-byte characters; a key `features` deeper
    // in; other members before and after the array; and a BOM.
    const tricky = point(1, {
      note: 'a "quoted" {brace} [bracket] \\ back\\\\slash \\"',
      features: [1, 2, 3],
      name: 'Zürich 東京 🚲',
      nested: { features: { a: [[1, 2], [3, 4]] } }
    });
    const fc = { type: 'FeatureCollection', name: 'test "features"', bbox: [0, 0, 1, 1], features: [tricky, point(2), point(3)], crs: { type: 'name' } };
    const text = '﻿' + JSON.stringify(fc, null, 1);
    const length = encoder.encode(text).length;
    for (let cut = 1; cut < length; cut++) {
      const { features } = split(text, [cut]);
      assert.deepEqual(features, fc.features, `cut at byte ${cut}`);
    }
    // and in many small chunks
    const cuts = Array.from({ length: Math.floor(length / 3) }, (_, i) => (i + 1) * 3);
    assert.deepEqual(split(text, cuts).features, fc.features);
  });

  it('finds `features` only at the top level, after a key of that name deeper in', () => {
    const text = '{"properties":{"features":[{"not":"this"}]},"features":[{"type":"Feature","id":1}]}';
    assert.deepEqual(split(text).features, [{ type: 'Feature', id: 1 }]);
  });

  it('gives back batches of the size asked for', () => {
    const fc = { type: 'FeatureCollection', features: [point(1), point(2), point(3), point(4), point(5)] };
    const bytes = encoder.encode(JSON.stringify(fc));
    const splitter = new Rapid.GeoJSONStreamSplitter();
    splitter.push(bytes);
    assert.strictEqual(splitter.numReady, 5);
    assert.strictEqual(splitter.takeBatch(2).count, 2);
    assert.strictEqual(splitter.takeBatch(2).count, 2);
    assert.strictEqual(splitter.takeBatch(2).count, 1);
    assert.isNull(splitter.takeBatch(2));
  });

  it('handles an empty features array, and skips what isn\'t a feature object', () => {
    assert.deepEqual(split('{"type":"FeatureCollection","features":[]}').features, []);
    assert.deepEqual(split('{"features":[null,{"id":1},[2],3,{"id":4}]}').features, [{ id: 1 }, { id: 4 }]);
  });

  it('keeps a file that isn\'t a FeatureCollection whole', () => {
    const feature = JSON.stringify(point(1));
    const { splitter, features } = split(feature, [5, 17]);
    assert.isEmpty(features);
    assert.isFalse(splitter.isFeatureCollection);
    assert.deepEqual(JSON.parse(decoder.decode(splitter.wholeBytes())), point(1));
  });
});
