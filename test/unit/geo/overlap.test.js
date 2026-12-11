import { describe, it } from 'bun:test';
import { assert } from 'chai';
import * as Rapid from '../../../modules/headless.js';


// A square ring, from a corner and a size, in world units (around a place in the world, so the
// numbers are as big as real world coordinates).
const X0 = 8854640;
const Y0 = 6351490;
function square(x, y, size) {
  return [[X0 + x, Y0 + y], [X0 + x + size, Y0 + y], [X0 + x + size, Y0 + y + size], [X0 + x, Y0 + y + size], [X0 + x, Y0 + y]];
}


describe('geomAreaOverlap', () => {
  it('measures two areas and what is in both', () => {
    const result = Rapid.geomAreaOverlap([[square(0, 0, 10)]], [[square(5, 5, 10)]]);
    assert.closeTo(result.areaA, 100, 1e-6);
    assert.closeTo(result.areaB, 100, 1e-6);
    assert.closeTo(result.intersection, 25, 1e-6);
  });

  it('is exact for small areas, a few world units across', () => {
    const result = Rapid.geomAreaOverlap([[square(0, 0, 2)]], [[square(1, 0, 2)]]);
    assert.closeTo(result.areaA, 4, 1e-6);
    assert.closeTo(result.intersection, 2, 1e-6);
  });

  it('takes holes out, however the rings wind', () => {
    const outer = square(0, 0, 10);
    const hole = square(2, 2, 6);
    for (const rings of [[outer, hole], [outer, hole.toReversed()], [outer.toReversed(), hole]]) {
      const result = Rapid.geomAreaOverlap([rings], [[square(2, 2, 6)]]);
      assert.closeTo(result.areaA, 100 - 36, 1e-6);
      assert.closeTo(result.areaB, 36, 1e-6);
      assert.closeTo(result.intersection, 0, 1e-6);
    }
  });

  it('adds up the polygons of an area', () => {
    const result = Rapid.geomAreaOverlap([[square(0, 0, 10)], [square(20, 0, 10)]], [[square(5, 0, 20)]]);
    assert.closeTo(result.areaA, 200, 1e-6);
    assert.closeTo(result.intersection, 50 + 50, 1e-6);
  });

  it('counts a place that two polygons of an area cover once', () => {
    const result = Rapid.geomAreaOverlap([[square(0, 0, 10)]], [[square(0, 0, 6)], [square(4, 0, 6)]]);
    assert.closeTo(result.areaB, 60, 1e-6);
    assert.closeTo(result.intersection, 60, 1e-6);
  });

  it('is nothing in both, for areas that only touch, or an area with no rings', () => {
    assert.closeTo(Rapid.geomAreaOverlap([[square(0, 0, 10)]], [[square(10, 0, 10)]]).intersection, 0, 1e-6);
    const none = Rapid.geomAreaOverlap([[square(0, 0, 10)]], []);
    assert.strictEqual(none.areaB, 0);
    assert.strictEqual(none.intersection, 0);
  });
});


describe('geomEdgeDistance', () => {
  it('is the gap between the edges of two areas, either way round', () => {
    assert.closeTo(Rapid.geomEdgeDistance([[square(0, 0, 10)]], [[square(13, 5, 10)]]), 3, 1e-9);
    assert.closeTo(Rapid.geomEdgeDistance([[square(13, 5, 10)]], [[square(0, 0, 10)]]), 3, 1e-9);
  });

  it('finds the gap where a corner of one faces an edge of the other', () => {
    // A diamond, its corner 2 units from the square's edge.
    const diamond = [[X0 + 12, Y0 + 5], [X0 + 17, Y0], [X0 + 22, Y0 + 5], [X0 + 17, Y0 + 10], [X0 + 12, Y0 + 5]];
    assert.closeTo(Rapid.geomEdgeDistance([[square(0, 0, 10)]], [[diamond]]), 2, 1e-9);
  });

  it('is 0 for areas that touch, and Infinity with nothing to measure to', () => {
    assert.strictEqual(Rapid.geomEdgeDistance([[square(0, 0, 10)]], [[square(10, 0, 10)]]), 0);
    assert.strictEqual(Rapid.geomEdgeDistance([[square(0, 0, 10)]], []), Infinity);
  });
});
