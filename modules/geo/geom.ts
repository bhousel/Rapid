import { geoMetersToLon, geomLineIntersection, geomPointInPolygon, vecAdd, vecAngle, vecEqual, vecInterp, vecLength, WORLD_SIZE } from '@rapid-sdk/math';

import type { OsmNode } from '../data/OsmNode.ts';
import type { Vec2 } from '@rapid-sdk/math';


/** A position along a line. */
export interface LinePosition {
  /** Index of the segment the position is on (from `coords[index]` to `coords[index + 1]`) */
  index: number;
  /** How far along that segment, from `0` (start) to `1` (end) */
  t: number;
  /** The point itself */
  coord: Vec2;
}


/**
 * Returns the distance along a line to each of its vertices.
 * Pass the result to `geomPositionAlong` and `geomHeadingAlong`.
 * @param  coords - The line
 * @return Distances, one per vertex, starting at `0`
 */
export function geomLineDistances(coords: Vec2[]): number[] {
  const dist: number[] = [0];
  for (let i = 1; i < coords.length; i++) {
    dist.push(dist[i - 1] + vecLength(coords[i - 1], coords[i]));
  }
  return dist;
}


/**
 * Finds the position at a distance along a line. It is never on a zero-length segment, and a
 * position right on a vertex is at the start of the segment that follows it (or at the end of the
 * last segment).
 * @param  coords - The line (2 or more coords, not all the same point)
 * @param  dist - The distance to each vertex, from `geomLineDistances(coords)`
 * @param  d - The distance along the line (clamped to the line)
 * @return The position
 */
export function geomPositionAlong(coords: Vec2[], dist: number[], d: number): LinePosition {
  const lastSegment = coords.length - 2;
  let lo = 0;
  let hi = lastSegment;
  while (lo < hi) {   // the last segment that starts at or before `d`
    const mid = (lo + hi + 1) >> 1;
    if (dist[mid] <= d) lo = mid; else hi = mid - 1;
  }
  let index = lo;
  while (index > 0 && dist[index + 1] === dist[index]) index--;
  while (index < lastSegment && dist[index + 1] === dist[index]) index++;

  const len = dist[index + 1] - dist[index];
  const t = (len > 0) ? Math.min(1, Math.max(0, (d - dist[index]) / len)) : 0;

  const a = coords[index];
  const b = coords[index + 1];
  const coord: Vec2 = (t === 0) ? [a[0], a[1]] : (t === 1) ? [b[0], b[1]] : vecInterp(a, b, t);
  return { index: index, t: t, coord: coord };
}


/**
 * Returns positions evenly spaced along the whole of a line, at most `step` apart, including both
 * ends. The spacing doesn't depend on where the vertices are, so a curve drawn with many short
 * segments gets no more positions than a straight line of the same length. (Unlike
 * `geomLineSegments`, which puts markers exactly a spacing apart and leaves the rest at the end, the
 * spacing here is the line's length divided evenly, so both ends get one.)
 * @param  coords - The line (2 or more coords)
 * @param  dist - The distance to each vertex, from `geomLineDistances(coords)`
 * @param  step - The most spacing between positions, in the same units as `coords`
 * @return The positions, in order along the line; just the start for a line with no length
 */
export function geomSamplesAlong(coords: Vec2[], dist: number[], step: number): LinePosition[] {
  const total = dist.at(-1) ?? 0;
  if (total === 0 || !(step > 0)) {
    return [{ index: 0, t: 0, coord: [coords[0][0], coords[0][1]] }];
  }

  const n = Math.max(1, Math.ceil(total / step));
  const positions: LinePosition[] = [];
  for (let k = 0; k <= n; k++) {
    const d = (k === n) ? total : total * k / n;
    positions.push(geomPositionAlong(coords, dist, d));
  }
  return positions;
}


/**
 * Returns the heading of a line around a distance along it: the direction from the point half a
 * window behind to the point half a window ahead. Near an end of the line, the window is shifted to
 * stay on the line. Measuring over a window smooths out the noise of short segments on a curve.
 * @param  coords - The line (2 or more coords, not all the same point)
 * @param  dist - The distance to each vertex, from `geomLineDistances(coords)`
 * @param  d - The distance along the line
 * @param  window - The length of the window, in the same units as `coords`
 * @return Heading angle, in radians
 */
export function geomHeadingAlong(coords: Vec2[], dist: number[], d: number, window: number): number {
  const total = dist.at(-1)!;
  let lo = d - window / 2;
  let hi = d + window / 2;
  if (lo < 0) {
    hi = Math.min(total, hi - lo);
    lo = 0;
  }
  if (hi > total) {
    lo = Math.max(0, lo - (hi - total));
    hi = total;
  }
  const a = geomPositionAlong(coords, dist, lo).coord;
  const b = geomPositionAlong(coords, dist, hi).coord;
  return vecAngle(a, b);
}


/**
 * Converts a distance in meters to world units (z16 pre-scaled Mercator) at a given latitude.
 * Web Mercator is conformal, so the scale is the same along x and y. It grows with latitude
 * (by `1/cos(lat)`), so the result is only valid near `atLat`. That is accurate enough for
 * the short distances used in conflation, such as a buffer of a few meters around one feature.
 * @param  m - Distance in meters
 * @param  atLat - Latitude (degrees) where the distance is measured
 * @return Distance in world units (`0` at the poles)
 */
export function geoMetersToWorld(m: number, atLat: number): number {
  return geoMetersToLon(m, atLat) / 360 * WORLD_SIZE;
}


/** A run of evenly-spaced positions along a line that share a common heading. */
export interface LineSegment {
  /** Array of [x,y] coordinates along the segment */
  coords: Vec2[];
  /** Heading angle in radians */
  angle: number;
}


/**
 * Walks a line and breaks it up into segments containing evenly-spaced positions
 * that share a heading.  Used to position things along a line — oneway arrows,
 * sided markers, or the positions of rope labels.
 * For example:
 * ```
 *   a --- b       [{ coords: [>,>,>,>], angle: 0     },
 *         |   ->   { coords: [v,v],     angle: -PI/2 },
 *   d --- c        { coords: [<,<,<,<], angle: PI    }]
 * ```
 *
 * The function is unit-agnostic: `spacing` is interpreted in the same planar units as `points`.
 *
 * @param   points      - Array of [x,y] coordinates that make up the line.
 * @param   spacing     - Distance between positions (in the same units as `points`)
 * @param   isSided     - If applying a 'sided' style to the line, arrows will be drawn perpendicular to the line segments.
 * @param   isLimited   - Whether to limit the number (temporary, see below)
 * @param   sidedOffset - Perpendicular offset used for sided markers (in the same units as `points`). Default 7.
 * @return  Array of segment Objects in the format `{ coords: Array<Vec2>, angle: number }`
 */
export function geomLineSegments(
  points: Vec2[],
  spacing: number,
  isSided: boolean = false,
  isLimited: boolean = false,
  sidedOffset: number = 7
): LineSegment[] {
  let offset = spacing;
  let a: Vec2 | undefined;

  const segments: LineSegment[] = [];
  for (const b of points) {
    if (a) {
      let span = vecLength(a, b) - offset;

      if (span >= 0) {
        const heading = vecAngle(a, b);

        // temporary, see https://github.com/facebook/Rapid/issues/544
        // If we would generate more than 100 markers on this segment, widen the spacing
        // so exactly 100 fit instead.  Use a segment-local variable so the adjusted
        // spacing doesn't bleed into subsequent point-pairs on the same line.
        // Note: when the condition holds, span/100 >= spacing > 0 (no risk of zero-step).
        let segSpacing = spacing;
        if (isLimited && (span >= spacing * 100)) {
          segSpacing = span / 100;
        }

        const dx = segSpacing * Math.cos(heading);
        const dy = segSpacing * Math.sin(heading);

        let sided_dx = 0;
        let sided_dy = 0;
        // For 'sided' segments, we want to offset the arrows so that they are not centered on the line segment's path
        if (isSided) {
          sided_dx = sidedOffset * Math.cos(heading + Math.PI / 2);
          sided_dy = sidedOffset * Math.sin(heading + Math.PI / 2);
        }

        let p: Vec2 = [
          a[0] + offset * Math.cos(heading) + sided_dx,
          a[1] + offset * Math.sin(heading) + sided_dy
        ];

        // generate coordinates between `a` and `b`, spaced `segSpacing` apart
        const coords: Vec2[] = [a, p];

        for (span -= segSpacing; span >= 0; span -= segSpacing) {
          p = vecAdd(p, [dx, dy]);
          coords.push(p);
        }
        coords.push(b);

        segments.push({
          coords: coords.slice(1, -1),   // skip first and last
          angle: heading + (isSided ? Math.PI / 2 : 0)
        });
      }

      offset = -span;
    }
    a = b;
  }

  return segments;
}


/**
 * Test active (dragged or drawing) segments against inactive segments.
 * This is used to test whether a way intersects with itself.
 * @param nodes - All nodes of the way
 * @param activeID - The ID of the node being dragged
 * @returns true if the way has self-intersections, false otherwise
 */
export function geoHasSelfIntersections(nodes: OsmNode[], activeID: EntityID): boolean {
  const actives: Vec2[][] = [];
  const inactives: Vec2[][] = [];

  // group active and passive segments along the nodes
  for (let j = 0; j < nodes.length - 1; j++) {
    const n1 = nodes[j];
    const n2 = nodes[j + 1];
    const segment: Vec2[] = [n1.loc!, n2.loc!];
    if (n1.id === activeID || n2.id === activeID) {
      actives.push(segment);
    } else {
      inactives.push(segment);
    }
  }

  // test
  for (const p of actives) {
    for (const q of inactives) {
      // skip if segments share an endpoint
      if (vecEqual(p[1], q[0]) || vecEqual(p[0], q[1]) ||
          vecEqual(p[0], q[0]) || vecEqual(p[1], q[1])) {
        continue;
      }

      const hit = geomLineIntersection(p, q);
      if (hit) {
        const epsilon = 1e-8;
        // skip if the hit is at the segment's endpoint
        if (vecEqual(p[1], hit, epsilon) || vecEqual(p[0], hit, epsilon) ||
            vecEqual(q[1], hit, epsilon) || vecEqual(q[0], hit, epsilon)) {
          continue;
        } else {
          return true;
        }
      }
    }
  }

  return false;
}


/**
 * Makes a test of whether points are inside a polygon, for asking about many points. It gives the
 * same answers as `geomPointInPolygon` (it makes the same test of each edge), and is quicker:
 * the polygon's edges are sorted into rows once, by how far up and down they reach, and a point
 * is tested against the edges in its row only. A multipolygon's 6,000 points of inner rings,
 * tested against its 3,900-point outer ring, took 700 ms one at a time (Rugkrog, r9152605).
 * Sorting costs a few tests' worth, so for one or two points, or a small ring, use `geomPointInPolygon`.
 * A ring whose edges would fill too many rows is tested the plain way instead.
 * @param polygon - The polygon's ring (its last point may repeat its first)
 * @return The test: `true` if a point is inside the polygon
 */
export function geomPointInPolygonTester(polygon: Vec2[]): (point: Vec2) => boolean {
  const n = polygon.length;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [, y] of polygon) {
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  if (!(maxY > minY)) return () => false;   // (no edge goes up or down: none is ever crossed)

  // An edge counts for a point when the point's y is from its lower end up to (not including) its
  // upper end, so a row lists every edge that reaches into it.
  const numRows = Math.max(1, Math.min(n >> 2, 65536));
  const rowHeight = (maxY - minY) / numRows;
  const rowOf = (y: number): number => Math.min(numRows - 1, Math.floor((y - minY) / rowHeight));

  // An edge goes in every row it reaches into, about 1.5 rows each in real outlines (2.4 at most in
  // Rugkrog's rings). A ring of many tall edges, like a comb, would put most edges in most rows:
  // n²/4 entries, 85 ms to build for 10,000 points. Past 8 a point, test each point the plain way.
  let numEntries = 0;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const yi = polygon[i][1];
    const yj = polygon[j][1];
    if (yi === yj) continue;
    numEntries += rowOf(Math.max(yi, yj)) - rowOf(Math.min(yi, yj)) + 1;
  }
  if (numEntries > 8 * n) {
    return (point: Vec2): boolean => geomPointInPolygon(point, polygon);
  }

  const rows: number[][] = Array.from({ length: numRows }, () => []);
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const yi = polygon[i][1];
    const yj = polygon[j][1];
    if (yi === yj) continue;   // (flat: never crossed)
    const last = rowOf(Math.max(yi, yj));
    for (let r = rowOf(Math.min(yi, yj)); r <= last; r++) {
      rows[r].push(i);
    }
  }

  return (point: Vec2): boolean => {
    const [x, y] = point;
    if (!(y >= minY && y < maxY)) return false;
    let inside = false;
    for (const i of rows[rowOf(y)]) {
      const [xi, yi] = polygon[i];
      const [xj, yj] = polygon[i === 0 ? n - 1 : i - 1];
      const intersect = ((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi);
      if (intersect) inside = !inside;
    }
    return inside;
  };
}
