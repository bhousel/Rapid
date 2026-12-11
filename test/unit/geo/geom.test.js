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


describe('geomSamplesAlong', () => {
  const samples = (coords, step) => Rapid.geomSamplesAlong(coords, Rapid.geomLineDistances(coords), step);

  it('spaces positions `step` apart along a line, both ends included', () => {
    // length 10, step 5 -> samples at 0, 5, 10
    assert.deepEqual(samples([[0, 0], [10, 0]], 5).map(s => s.coord), [[0, 0], [5, 0], [10, 0]]);
  });

  it('rounds the count up, so no two are more than `step` apart', () => {
    // length 10, step 4 -> ceil(10/4) = 3 intervals -> 4 samples at 0, 3.33, 6.67, 10
    const result = samples([[0, 0], [10, 0]], 4);
    assert.equal(result.length, 4);
    assert.deepEqual(result[0].coord, [0, 0]);
    assert.deepEqual(result.at(-1).coord, [10, 0]);
  });

  it('spaces them evenly along the whole line, however many vertices it has', () => {
    // A line of length 20 drawn with 40 short segments still gets samples at 0, 5, 10, 15, 20.
    const coords = [];
    for (let i = 0; i <= 40; i++) {
      coords.push([i * 0.5, 0]);
    }
    assert.deepEqual(samples(coords, 5).map(s => s.coord[0]), [0, 5, 10, 15, 20]);
  });

  it('spaces them evenly across vertices, not segment by segment', () => {
    // Segments of length 3 and 3, step 4: the whole line is 6 long, so 2 intervals of 3, not 2 per segment.
    assert.deepEqual(samples([[0, 0], [3, 0], [6, 0]], 4).map(s => s.coord), [[0, 0], [3, 0], [6, 0]]);
  });

  it('records the segment index and position along it for each sample', () => {
    // length 10 each, step 5 -> samples at 0, 5, 10, 15, 20 along the line.
    // A sample right on a vertex is at the start of the segment that follows it (t = 0), once.
    const result = samples([[0, 0], [10, 0], [10, 10]], 5);
    assert.deepEqual(result.map(s => [s.index, s.t]), [[0, 0], [0, 0.5], [1, 0], [1, 0.5], [1, 1]]);
  });

  it('skips zero-length segments', () => {
    const result = samples([[0, 0], [10, 0], [10, 0], [20, 0]], 10);
    assert.deepEqual(result.map(s => s.coord), [[0, 0], [10, 0], [20, 0]]);
    assert.ok(!result.some(s => s.index === 1));   // never on the segment with no length
  });

  it('gives just the start for a line with no length', () => {
    const result = samples([[5, 5], [5, 5], [5, 5]], 2);
    assert.equal(result.length, 1);
    assert.deepEqual(result[0].coord, [5, 5]);
  });

  it('includes both ends of the line exactly, as copies', () => {
    const coords = [[0.1, 0.2], [3.7, 1.1], [9.3, 4.4]];
    const result = samples(coords, 2);
    assert.deepEqual(result[0].coord, coords[0]);
    assert.deepEqual(result.at(-1).coord, coords[2]);
    assert.notEqual(result[0].coord, coords[0]);
  });
});


describe('geomHeadingAlong', () => {
  const heading = (coords, d, window) => Rapid.geomHeadingAlong(coords, Rapid.geomLineDistances(coords), d, window);

  it('follows the line around a turn', () => {
    // first segment goes east (angle 0), second goes north (angle +PI/2 in y-up math space)
    const coords = [[0, 0], [10, 0], [10, 10]];
    assert.equal(heading(coords, 5, 5), 0);
    assert.ok(Math.abs(heading(coords, 15, 5) - Math.PI / 2) < 1e-9);
  });

  it('measures over a window, so right at a sharp corner it gets the direction in between', () => {
    assert.ok(Math.abs(heading([[0, 0], [10, 0], [10, 10]], 10, 5) - Math.PI / 4) < 1e-9);
  });

  it('shifts the window to stay on the line at its ends', () => {
    assert.equal(heading([[0, 0], [10, 0], [10, 10]], 0, 5), 0);
    assert.ok(Math.abs(heading([[0, 0], [10, 0], [10, 10]], 20, 5) - Math.PI / 2) < 1e-9);
  });

  it('smooths the heading of a line made of short, noisy segments', () => {
    // A line heading east, drawn as 0.5-long segments that wiggle up and down by 0.1 (about ±11°).
    const coords = [];
    for (let i = 0; i <= 40; i++) {
      coords.push([i * 0.5, (i % 2) ? 0.1 : 0]);
    }
    for (let d = 0; d <= 20; d += 2.5) {
      assert.ok(Math.abs(heading(coords, d, 4)) < 0.03);   // under 2°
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




describe('geomPointInPolygonTester', () => {
  // A small seeded random number generator (mulberry32), so a failure can be replayed.
  function makeRandom(seed) {
    let a = seed;
    return () => {
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  it('gives the same answers as geomPointInPolygon, for random rings and points (on vertices and edges too)', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const random = makeRandom(seed);
      const n = 3 + Math.floor(random() * 60);
      const grid = random() < 0.5;   // (on a grid, many edges are flat, and points land on vertices and edges)
      const coord = () => grid ? Math.floor(random() * 10) : random() * 10;
      const ring = [];
      for (let i = 0; i < n; i++) ring.push([coord(), coord()]);
      if (random() < 0.5) ring.push(ring[0]);    // closed, or not
      const isInside = Rapid.geomPointInPolygonTester(ring);

      const points = [...ring, [NaN, 5], [5, NaN], [-1, -1], [11, 11]];
      for (let i = 0; i < 300; i++) points.push([coord(), grid ? coord() : random() * 12 - 1]);
      for (const point of points) {
        assert.equal(isInside(point), Rapid.sdk.geomPointInPolygon(point, ring), `seed ${seed}: ${point}`);
      }
    }
  });

  it('tests a ring of many tall edges (a comb) the plain way, without sorting them into rows', () => {
    // 20,000 points: sorting into rows would make 50 million entries (half a second, and hundreds of MB)
    const n = 20000;
    const comb = [];
    for (let i = 0; i < n; i++) comb.push([Math.floor(i / 2), (i % 4 === 0 || i % 4 === 3) ? 0 : 100]);
    const start = performance.now();
    const isInside = Rapid.geomPointInPolygonTester(comb);
    const elapsed = performance.now() - start;
    assert.ok(elapsed < 200, `took ${elapsed} ms`);
    for (const point of [[0.5, 50], [1.5, 50], [2.5, 50], [3.5, 50], [-1, 50], [5000.5, 99], [5000.5, 101]]) {
      assert.equal(isInside(point), Rapid.sdk.geomPointInPolygon(point, comb), `${point}`);
    }
  });

  it('says no for a ring that goes nowhere up or down, or has no points', () => {
    assert.equal(Rapid.geomPointInPolygonTester([[0, 1], [5, 1], [9, 1]])([4, 1]), false);
    assert.equal(Rapid.geomPointInPolygonTester([])([0, 0]), false);
  });
});
