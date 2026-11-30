import { describe, it } from 'bun:test';
import { strict as assert } from 'bun:assert';
import * as Rapid from '../../../modules/headless.js';

const context = new Rapid.MockContext();


describe('geoHasSelfIntersections', () => {
  it('returns false for a degenerate way (no nodes)', () => {
    assert.equal(Rapid.geoHasSelfIntersections([], ''), false);
  });

  it('returns false if no activeID', () => {
    const a = new Rapid.OsmNode(context, {id: 'a', loc: [0, 0]});
    const b = new Rapid.OsmNode(context, {id: 'b', loc: [2, 0]});
    const c = new Rapid.OsmNode(context, {id: 'c', loc: [2, 2]});
    const d = new Rapid.OsmNode(context, {id: 'd', loc: [0, 2]});
    const nodes = [a, b, c, d, a];
    assert.equal(Rapid.geoHasSelfIntersections(nodes, ''), false);
  });

  it('returns false if there are no self intersections (closed way)', () => {
    //  a --- b
    //  |     |
    //  |     |
    //  d --- c
    const a = new Rapid.OsmNode(context, {id: 'a', loc: [0, 0]});
    const b = new Rapid.OsmNode(context, {id: 'b', loc: [2, 0]});
    const c = new Rapid.OsmNode(context, {id: 'c', loc: [2, 2]});
    const d = new Rapid.OsmNode(context, {id: 'd', loc: [0, 2]});
    const nodes = [a, b, c, d, a];
    assert.equal(Rapid.geoHasSelfIntersections(nodes, 'a'), false);
    assert.equal(Rapid.geoHasSelfIntersections(nodes, 'b'), false);
    assert.equal(Rapid.geoHasSelfIntersections(nodes, 'c'), false);
    assert.equal(Rapid.geoHasSelfIntersections(nodes, 'd'), false);
  });

  it('returns true if there are self intersections without a junction (closed way)', () => {
    //  a     c
    //  | \ / |
    //  |  /  |
    //  | / \ |
    //  d     b
    const a = new Rapid.OsmNode(context, {id: 'a', loc: [0, 0]});
    const b = new Rapid.OsmNode(context, {id: 'b', loc: [2, 2]});
    const c = new Rapid.OsmNode(context, {id: 'c', loc: [2, 0]});
    const d = new Rapid.OsmNode(context, {id: 'd', loc: [0, 2]});
    const nodes = [a, b, c, d, a];
    assert.equal(Rapid.geoHasSelfIntersections(nodes, 'a'), true);
    assert.equal(Rapid.geoHasSelfIntersections(nodes, 'b'), true);
    assert.equal(Rapid.geoHasSelfIntersections(nodes, 'c'), true);
    assert.equal(Rapid.geoHasSelfIntersections(nodes, 'd'), true);
  });

  it('returns false if there are self intersections with a junction (closed way)', () => {
    //  a     c
    //  | \ / |
    //  |  x  |
    //  | / \ |
    //  d     b
    const a = new Rapid.OsmNode(context, {id: 'a', loc: [0, 0]});
    const b = new Rapid.OsmNode(context, {id: 'b', loc: [2, 2]});
    const c = new Rapid.OsmNode(context, {id: 'c', loc: [2, 0]});
    const d = new Rapid.OsmNode(context, {id: 'd', loc: [0, 2]});
    const x = new Rapid.OsmNode(context, {id: 'x', loc: [1, 1]});
    const nodes = [a, x, b, c, x, d, a];
    assert.equal(Rapid.geoHasSelfIntersections(nodes, 'a'), false);
    assert.equal(Rapid.geoHasSelfIntersections(nodes, 'b'), false);
    assert.equal(Rapid.geoHasSelfIntersections(nodes, 'c'), false);
    assert.equal(Rapid.geoHasSelfIntersections(nodes, 'd'), false);
    assert.equal(Rapid.geoHasSelfIntersections(nodes, 'x'), false);
  });

  it('returns false if there are no self intersections (open way)', () => {
    //  a --- b
    //        |
    //        |
    //  d --- c
    const a = new Rapid.OsmNode(context, {id: 'a', loc: [0, 0]});
    const b = new Rapid.OsmNode(context, {id: 'b', loc: [2, 0]});
    const c = new Rapid.OsmNode(context, {id: 'c', loc: [2, 2]});
    const d = new Rapid.OsmNode(context, {id: 'd', loc: [0, 2]});
    const nodes = [a, b, c, d];
    assert.equal(Rapid.geoHasSelfIntersections(nodes, 'a'), false);
    assert.equal(Rapid.geoHasSelfIntersections(nodes, 'b'), false);
    assert.equal(Rapid.geoHasSelfIntersections(nodes, 'c'), false);
    assert.equal(Rapid.geoHasSelfIntersections(nodes, 'd'), false);
  });

  it('returns true if there are self intersections without a junction (open way)', () => {
    //  a     c
    //    \ / |
    //     /  |
    //    / \ |
    //  d     b
    const a = new Rapid.OsmNode(context, {id: 'a', loc: [0, 0]});
    const b = new Rapid.OsmNode(context, {id: 'b', loc: [2, 2]});
    const c = new Rapid.OsmNode(context, {id: 'c', loc: [2, 0]});
    const d = new Rapid.OsmNode(context, {id: 'd', loc: [0, 2]});
    const nodes = [a, b, c, d];
    assert.equal(Rapid.geoHasSelfIntersections(nodes, 'a'), true);
    assert.equal(Rapid.geoHasSelfIntersections(nodes, 'b'), true);
    assert.equal(Rapid.geoHasSelfIntersections(nodes, 'c'), true);
    assert.equal(Rapid.geoHasSelfIntersections(nodes, 'd'), true);
  });

  it('returns false if there are self intersections with a junction (open way)', () => {
    //  a     c
    //    \ / |
    //     x  |
    //    / \ |
    //  d     b
    const a = new Rapid.OsmNode(context, {id: 'a', loc: [0, 0]});
    const b = new Rapid.OsmNode(context, {id: 'b', loc: [2, 2]});
    const c = new Rapid.OsmNode(context, {id: 'c', loc: [2, 0]});
    const d = new Rapid.OsmNode(context, {id: 'd', loc: [0, 2]});
    const x = new Rapid.OsmNode(context, {id: 'x', loc: [1, 1]});
    const nodes = [a, x, b, c, x, d];
    assert.equal(Rapid.geoHasSelfIntersections(nodes, 'a'), false);
    assert.equal(Rapid.geoHasSelfIntersections(nodes, 'b'), false);
    assert.equal(Rapid.geoHasSelfIntersections(nodes, 'c'), false);
    assert.equal(Rapid.geoHasSelfIntersections(nodes, 'd'), false);
    assert.equal(Rapid.geoHasSelfIntersections(nodes, 'x'), false);
  });
});


describe('geoMetersToWorld', () => {
  it('converts meters to world units at the equator', () => {
    // At the equator, the world (WORLD_SIZE units) spans the equatorial circumference.
    const expected = Rapid.sdk.WORLD_SIZE / (2 * Math.PI * 6378137);
    assert.ok(Math.abs(Rapid.geoMetersToWorld(1, 0) - expected) < 1e-9);
  });

  it('scales by sec(lat) away from the equator', () => {
    const atEquator = Rapid.geoMetersToWorld(10, 0);
    assert.ok(Math.abs(Rapid.geoMetersToWorld(10, 60) - 2 * atEquator) < 1e-9);
    assert.ok(Math.abs(Rapid.geoMetersToWorld(10, -60) - 2 * atEquator) < 1e-9);
  });

  it('returns 0 at the poles', () => {
    assert.equal(Rapid.geoMetersToWorld(10, 90), 0);
  });
});


describe('geomCoverageBoxes', () => {
  it('returns an empty array for empty coords', () => {
    assert.deepEqual(Rapid.geomCoverageBoxes([], 1), []);
  });

  it('returns an empty array for a non-positive radius', () => {
    assert.deepEqual(Rapid.geomCoverageBoxes([[0, 0], [10, 0]], 0), []);
    assert.deepEqual(Rapid.geomCoverageBoxes([[0, 0], [10, 0]], -1), []);
  });

  it('covers a single point with one box centered on it', () => {
    const boxes = Rapid.geomCoverageBoxes([[5, 7]], 2);
    assert.equal(boxes.length, 1);
    const box = boxes[0];
    assert.deepEqual(box.coord, [5, 7]);
    assert.equal(box.angle, 0);
    assert.deepEqual([box.minX, box.minY, box.maxX, box.maxY], [3, 5, 7, 9]);
  });

  it('does not alias the input coordinate in the returned box', () => {
    const input = [3, 4];
    const boxes = Rapid.geomCoverageBoxes([input], 1);
    assert.notStrictEqual(boxes[0].coord, input);   // fresh array
    assert.deepEqual(boxes[0].coord, input);        // same values
  });

  it('covers a horizontal line with boxes spaced `step` apart, endpoints included', () => {
    // length 10, step 5 -> samples at 0, 5, 10
    const boxes = Rapid.geomCoverageBoxes([[0, 0], [10, 0]], 1, 5);
    assert.equal(boxes.length, 3);
    assert.deepEqual(boxes.map(b => b.coord), [[0, 0], [5, 0], [10, 0]]);
    for (const box of boxes) {
      assert.equal(box.angle, 0);   // horizontal heading
    }
  });

  it('every box has half-size `radius`', () => {
    const radius = 3;
    const boxes = Rapid.geomCoverageBoxes([[0, 0], [10, 0]], radius, 5);
    for (const box of boxes) {
      assert.equal(box.maxX - box.minX, 2 * radius);
      assert.equal(box.maxY - box.minY, 2 * radius);
      assert.equal((box.minX + box.maxX) / 2, box.coord[0]);
      assert.equal((box.minY + box.maxY) / 2, box.coord[1]);
    }
  });

  it('rounds the sample count up so the whole line is covered', () => {
    // length 10, step 4 -> ceil(10/4) = 3 intervals -> 4 samples at 0, 3.33, 6.67, 10
    const boxes = Rapid.geomCoverageBoxes([[0, 0], [10, 0]], 1, 4);
    assert.equal(boxes.length, 4);
    assert.deepEqual(boxes[0].coord, [0, 0]);
    assert.deepEqual(boxes[boxes.length - 1].coord, [10, 0]);
  });

  it('records the heading of the line at each box', () => {
    // first segment goes east (angle 0), second goes north (angle +PI/2 in y-up math space)
    const boxes = Rapid.geomCoverageBoxes([[0, 0], [10, 0], [10, 10]], 1, 5);
    const eastBoxes = boxes.filter(b => b.angle === 0);
    const northBoxes = boxes.filter(b => Math.abs(b.angle - Math.PI / 2) < 1e-9);
    assert.ok(eastBoxes.length > 0);
    assert.ok(northBoxes.length > 0);
  });

  it('measures how much the line turns around a point, over a window', () => {
    const coords = [[0, 0], [10, 0], [10, 10]];
    const dist = Rapid.geomLineDistances(coords);
    assert.ok(Math.abs(Rapid.geomTurnAlong(coords, dist, 10, 4) - Math.PI / 2) < 1e-9);   // at the corner
    assert.equal(Rapid.geomTurnAlong(coords, dist, 5, 4), 0);                              // along a straight leg
    assert.ok(Math.abs(Rapid.geomTurnAlong(coords, dist, 9, 4) - Math.PI / 4) < 1e-9);    // 1 before the corner: part of the turn
    assert.equal(Rapid.geomTurnAlong(coords, dist, 0, 4), 0);                              // an end has no turn
    assert.equal(Rapid.geomTurnAlong(coords, dist, 20, 4), 0);
  });

  it('measures a hairpin as a turn of half a circle', () => {
    const coords = [[0, 0], [10, 0], [0, 0.001]];
    const dist = Rapid.geomLineDistances(coords);
    assert.ok(Rapid.geomTurnAlong(coords, dist, 10, 4) > Math.PI * 0.99);
  });

  it('measures the heading over a window, so a box right at a sharp corner gets the direction in between', () => {
    const boxes = Rapid.geomCoverageBoxes([[0, 0], [10, 0], [10, 10]], 1, 5);
    const corner = boxes.find(b => b.coord[0] === 10 && b.coord[1] === 0);
    assert.ok(Math.abs(corner.angle - Math.PI / 4) < 1e-9);
  });

  it('smooths the heading of a line made of short, noisy segments', () => {
    // A line heading east, drawn as 0.5-long segments that wiggle up and down by 0.1 (about ±11°).
    const coords = [];
    for (let i = 0; i <= 40; i++) {
      coords.push([i * 0.5, (i % 2) ? 0.1 : 0]);
    }
    const boxes = Rapid.geomCoverageBoxes(coords, 2, 4);
    for (const box of boxes) {
      assert.ok(Math.abs(box.angle) < 0.03);   // under 2°
    }
  });

  it('spaces the boxes evenly along the whole line, however many vertices it has', () => {
    // A line of length 20 drawn with 40 short segments still gets boxes at 0, 5, 10, 15, 20.
    const coords = [];
    for (let i = 0; i <= 40; i++) {
      coords.push([i * 0.5, 0]);
    }
    const boxes = Rapid.geomCoverageBoxes(coords, 1, 5);
    assert.deepEqual(boxes.map(b => b.coord[0]), [0, 5, 10, 15, 20]);
  });

  it('spaces the boxes evenly across vertices, not segment by segment', () => {
    // Segments of length 3 and 3, step 4: the whole line is 6 long, so 2 intervals of 3, not 2 per segment.
    const boxes = Rapid.geomCoverageBoxes([[0, 0], [3, 0], [6, 0]], 1, 4);
    assert.deepEqual(boxes.map(b => b.coord), [[0, 0], [3, 0], [6, 0]]);
  });

  it('records the segment index and position along it for each box', () => {
    // length 10 each, step 5 -> boxes at 0, 5, 10, 15, 20 along the line.
    // A box right on a vertex is at the start of the segment that follows it (t = 0).
    const boxes = Rapid.geomCoverageBoxes([[0, 0], [10, 0], [10, 10]], 1, 5);
    assert.deepEqual(boxes.map(b => [b.index, b.t]), [[0, 0], [0, 0.5], [1, 0], [1, 0.5], [1, 1]]);
  });

  it('does not double-cover shared vertices between segments', () => {
    // corner at [10,0] is shared; it should appear exactly once
    const boxes = Rapid.geomCoverageBoxes([[0, 0], [10, 0], [10, 10]], 1, 5);
    const atCorner = boxes.filter(b => b.coord[0] === 10 && b.coord[1] === 0);
    assert.equal(atCorner.length, 1);
  });

  it('defaults `step` to `radius` when not provided', () => {
    // length 10, radius 5 -> step 5 -> samples at 0, 5, 10
    const boxes = Rapid.geomCoverageBoxes([[0, 0], [10, 0]], 5);
    assert.equal(boxes.length, 3);
    assert.deepEqual(boxes.map(b => b.coord), [[0, 0], [5, 0], [10, 0]]);
  });

  it('skips zero-length segments', () => {
    // duplicate middle point should not add extra boxes or NaN angles
    const boxes = Rapid.geomCoverageBoxes([[0, 0], [10, 0], [10, 0], [20, 0]], 1, 10);
    assert.deepEqual(boxes.map(b => b.coord), [[0, 0], [10, 0], [20, 0]]);
    for (const box of boxes) {
      assert.ok(!Number.isNaN(box.angle));
    }
  });

  it('falls back to a single box for a fully degenerate polyline', () => {
    const boxes = Rapid.geomCoverageBoxes([[5, 5], [5, 5], [5, 5]], 2);
    assert.equal(boxes.length, 1);
    assert.deepEqual(boxes[0].coord, [5, 5]);
  });

  it('includes both ends of the line exactly', () => {
    const coords = [[0.1, 0.2], [3.7, 1.1], [9.3, 4.4]];
    const boxes = Rapid.geomCoverageBoxes(coords, 1, 2);
    assert.deepEqual(boxes[0].coord, coords[0]);
    assert.deepEqual(boxes.at(-1).coord, coords[2]);
  });

  it('covers a closed ring (first vertex == last vertex)', () => {
    const ring = [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]];
    const boxes = Rapid.geomCoverageBoxes(ring, 1, 10);
    assert.ok(boxes.length > 0);
    // every box center is within the ring's extent
    for (const box of boxes) {
      assert.ok(box.coord[0] >= 0 && box.coord[0] <= 10);
      assert.ok(box.coord[1] >= 0 && box.coord[1] <= 10);
    }
  });
});


describe('geomLineSegments', () => {
  const EPSILON = 1e-9;

  it('returns an empty array for empty points', () => {
    assert.deepEqual(Rapid.geomLineSegments([], 2), []);
  });

  it('returns an empty array for a single point', () => {
    assert.deepEqual(Rapid.geomLineSegments([[0, 0]], 2), []);
  });

  it('returns no segment when spacing exceeds the line length', () => {
    // length 5, spacing 10 -> span = 5 - 10 < 0, so nothing is emitted
    assert.deepEqual(Rapid.geomLineSegments([[0, 0], [5, 0]], 10), []);
  });

  it('places positions every `spacing` units along a horizontal line', () => {
    // length 10, spacing 2 -> positions at 2,4,6,8,10 (the last coincides with the endpoint)
    const segments = Rapid.geomLineSegments([[0, 0], [10, 0]], 2);
    assert.equal(segments.length, 1);
    assert.deepEqual(segments[0].coords, [[2, 0], [4, 0], [6, 0], [8, 0], [10, 0]]);
    assert.equal(segments[0].angle, 0);
  });

  it('positions are evenly spaced by `spacing`', () => {
    const segments = Rapid.geomLineSegments([[0, 0], [12, 0]], 3);
    const coords = segments[0].coords;
    for (let i = 1; i < coords.length; i++) {
      assert.ok(Math.abs(Rapid.sdk.vecLength(coords[i - 1], coords[i]) - 3) < EPSILON);
    }
  });

  it('records the heading angle of the segment (vertical line)', () => {
    // straight up: heading is +PI/2 in y-up math space
    const segments = Rapid.geomLineSegments([[0, 0], [0, 10]], 2);
    assert.equal(segments.length, 1);
    assert.ok(Math.abs(segments[0].angle - Math.PI / 2) < EPSILON);
    for (const c of segments[0].coords) {
      assert.ok(Math.abs(c[0]) < EPSILON);   // x stays ~0
    }
  });

  it('emits a separate segment per line segment, each with its own heading', () => {
    // east then north
    const segments = Rapid.geomLineSegments([[0, 0], [10, 0], [10, 10]], 2);
    assert.equal(segments.length, 2);
    assert.equal(segments[0].angle, 0);
    assert.ok(Math.abs(segments[1].angle - Math.PI / 2) < EPSILON);
  });

  it('carries the leftover offset across vertices to keep spacing continuous', () => {
    // seg1 length 5, spacing 2 -> positions at 2,4; leftover so next starts 1 unit in
    const segments = Rapid.geomLineSegments([[0, 0], [5, 0], [5, 5]], 2);
    assert.equal(segments.length, 2);
    assert.deepEqual(segments[0].coords, [[2, 0], [4, 0]]);
    // first position on the vertical segment is 1 unit past the corner [5,0]
    Rapid.sdk.vecEqual(segments[1].coords[0], [5, 1], EPSILON);
  });

  it('offsets positions perpendicular and rotates the angle for sided lines', () => {
    // horizontal line, sided offset 7 -> positions shift +7 in +y (heading+PI/2 direction)
    const segments = Rapid.geomLineSegments([[0, 0], [10, 0]], 2, true, false, 7);
    assert.equal(segments.length, 1);
    assert.ok(Math.abs(segments[0].angle - Math.PI / 2) < EPSILON);
    for (const c of segments[0].coords) {
      assert.ok(Math.abs(c[1] - 7) < EPSILON);   // shifted up by the sided offset
    }
  });

  it('uses the default sided offset of 7 when not specified', () => {
    const segments = Rapid.geomLineSegments([[0, 0], [10, 0]], 2, true);
    for (const c of segments[0].coords) {
      assert.ok(Math.abs(c[1] - 7) < EPSILON);
    }
  });

  it('does not limit position count when `isLimited` is false', () => {
    // length 1000, spacing 2 -> hundreds of positions
    const segments = Rapid.geomLineSegments([[0, 0], [1000, 0]], 2, false, false);
    assert.ok(segments[0].coords.length > 200);
  });

  it('caps a very long segment to ~100 positions when `isLimited` is true', () => {
    // length 1000, spacing 2 -> span 998 >= 200, so spacing widens to fit ~100
    const limited = Rapid.geomLineSegments([[0, 0], [1000, 0]], 2, false, true);
    const unlimited = Rapid.geomLineSegments([[0, 0], [1000, 0]], 2, false, false);
    assert.ok(limited[0].coords.length <= 101);
    assert.ok(limited[0].coords.length >= 99);
    assert.ok(unlimited[0].coords.length > limited[0].coords.length);
  });

  it('does not widen spacing for segments below the limit threshold', () => {
    // length 50, spacing 2 -> span 48 < 200, so isLimited has no effect
    const limited = Rapid.geomLineSegments([[0, 0], [50, 0]], 2, false, true);
    const unlimited = Rapid.geomLineSegments([[0, 0], [50, 0]], 2, false, false);
    assert.deepEqual(limited[0].coords, unlimited[0].coords);
  });

  it('skips segments shorter than the carried offset but continues the line', () => {
    // tiny middle hop shouldn't crash; later long segment still produces positions
    const segments = Rapid.geomLineSegments([[0, 0], [1, 0], [1, 20]], 5);
    // first hop (length 1) is too short for spacing 5 -> no segment from it
    // the vertical hop (length 20) should produce positions
    assert.ok(segments.length >= 1);
    const last = segments[segments.length - 1];
    assert.ok(last.coords.length > 0);
  });
});


