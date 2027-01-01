/**
 * 📈 Geometric (planar) math functions
 * @module
 */

import { ANGLE_EPSILON, HALF_PI, WORLD_SIZE } from './constants.ts';
import { Extent } from './Extent.ts';
import { geoMetersToLon } from './geo.ts';
import { numWrap } from './number.ts';
import { polygonCentroid as d3_polygonCentroid, polygonHull as d3_polygonHull } from 'd3-polygon';
import { vecAdd, vecAngle, vecEqual, vecInterp, vecLength } from './vector.ts';

import type { OsmNode } from '../data/OsmNode.ts';
import type { SurroundingRectangle, Vec2 } from './types.ts';


/** Test whether two given coordinates describe the same edge
 * @param a
 * @param b
 * @returns `true` if equal, `false` if unequal.
 * @example
 * geomEdgeEqual([1, 2], [1, 2]);   // returns true
 * geomEdgeEqual([1, 2], [2, 1]);   // returns true
 */
export function geomEdgeEqual(a: Vec2, b: Vec2): boolean {
  return (a[0] === b[0] && a[1] === b[1]) || (a[0] === b[1] && a[1] === b[0]);
}


/** Reflect all points across a line axis, without modifying the input points array
 * @remarks Axis is the infinite line through `axis[0]` and `axis[1]`.
 * @param points Array of points to reflect
 * @param axis reflection axis as `[start, end]`
 * @returns reflected points
 * @example
 * const points = [[0, 0], [2, 2], [3, 1]];
 * geomReflect(points, [[0, 1], [2, 1]]);   // returns [[0, 2], [2, 0], [3, 1]]
 */
export function geomReflect<T extends Vec2[]>(points: T, axis: [Vec2, Vec2]): T {
  const result: Vec2[] = new Array(points.length);  // prealloc
  const [axisA, axisB] = axis;
  const [axisAX, axisAY] = axisA;
  const dx = axisB[0] - axisAX;
  const dy = axisB[1] - axisAY;
  const denom = dx * dx + dy * dy;

  // Degenerate axis - keep geometry unchanged.
  if (!denom) {
    for (let i = 0; i < points.length; i++) {
      const point = points[i];
      result[i] = [point[0], point[1]];
    }
    return result as T;
  }

  // reflect p across ab
  // http://math.stackexchange.com/questions/65503/point-reflection-over-a-line
  const a = (dx * dx - dy * dy) / denom;
  const b = (2 * dx * dy) / denom;

  for (let i = 0; i < points.length; i++) {
    const point = points[i];
    const radialX = point[0] - axisAX;
    const radialY = point[1] - axisAY;
    result[i] = [
      a * radialX + b * radialY + axisAX,
      b * radialX - a * radialY + axisAY
    ];
  }
  return result as T;
}


/** Rotate all points counterclockwise around a pivot point by given angle (in radians), without modifying the input points array
 * @param points Array of points to rotate
 * @param angle angle in radians
 * @param origin pivot point
 * @returns rotated points
 * @example
 * const points = [[1, 0], [1, 1]];
 * const origin = [0, 0];
 * geomRotate(points, Math.PI, origin);   // returns [[-1, 0], [-1, -1]]
 */
export function geomRotate<T extends Vec2[]>(points: T, angle: number, origin: Vec2): T {
  const result: Vec2[] = new Array(points.length);  // prealloc
  const [originX, originY] = origin;
  const sin = Math.sin(angle);
  const cos = Math.cos(angle);

  for (let i = 0; i < points.length; i++) {
    const point = points[i];
    const radialX = point[0] - originX;
    const radialY = point[1] - originY;
    result[i] = [
      radialX * cos - radialY * sin + originX,
      radialX * sin + radialY * cos + originY
    ];
  }
  return result as T;
}


/** Scale all points relative to an origin point, without modifying the input points array
 * @param points Array of points to scale
 * @param scaleFactor scale factor (`1` keeps size unchanged)
 * @param origin origin point
 * @returns scaled points
 * @example
 * const points = [[1, 0], [2, 0]];
 * const origin = [0, 0];
 * geomScale(points, 2, origin);   // returns [[2, 0], [4, 0]]
 */
export function geomScale<T extends Vec2[]>(points: T, scaleFactor: number, origin: Vec2): T {
  const result: Vec2[] = new Array(points.length);  // prealloc
  const [originX, originY] = origin;

  for (let i = 0; i < points.length; i++) {
    const point = points[i];
    result[i] = [
      originX + scaleFactor * (point[0] - originX),
      originY + scaleFactor * (point[1] - originY)
    ];
  }
  return result as T;
}


/** Convert points from global coordinates into a local coordinate frame.
 * @remarks Subtracting a local origin is useful before precision-sensitive geometry
 * operations (for example cross products used in centroid/area calculations).
 * @param points target points
 * @param origin local frame origin
 * @returns points in local frame
 * @example
 * const world = [[1000, 2000], [1005, 2003]];
 * geomToLocal(world, [1000, 2000]);   // returns [[0, 0], [5, 3]]
 */
export function geomToLocal<T extends Vec2[]>(points: T, origin: Vec2): T {
  const result: Vec2[] = new Array(points.length);  // prealloc
  const [originX, originY] = origin;

  for (let i = 0; i < points.length; i++) {
    const point = points[i];
    result[i] = [point[0] - originX, point[1] - originY];
  }
  return result as T;
}


/** Convert points from a local coordinate frame back into global coordinates.
 * @param points points in local frame
 * @param origin local frame origin
 * @returns points in global coordinates
 * @example
 * const local = [[0, 0], [5, 3]];
 * geomToOrigin(local, [1000, 2000]);   // returns [[1000, 2000], [1005, 2003]]
 */
export function geomToOrigin<T extends Vec2[]>(points: T, origin: Vec2): T {
  const result: Vec2[] = new Array(points.length);  // prealloc
  const [originX, originY] = origin;

  for (let i = 0; i < points.length; i++) {
    const point = points[i];
    result[i] = [point[0] + originX, point[1] + originY];
  }
  return result as T;
}


/** Return the intersection point of 2 line segments
 * @remarks From https://github.com/pgkelley4/line-segments-intersect
 * This uses the vector cross product approach http://stackoverflow.com/a/565282/786339
 * @param a
 * @param b
 * @returns intersection point if exists, null otherwise
 * @example
 *         b0
 *         |
 *   a0 ---*--- a1
 *         |
 *         b1
 * const a = [[0, 0], [10, 0]];
 * const b = [[5, 5], [5, -5]];
 * geomLineIntersection(a, b);   // returns [5, 0]
 */
export function geomLineIntersection(a: Vec2[], b: Vec2[]): Vec2 | null;
export function geomLineIntersection(a0: Vec2, a1: Vec2, b0: Vec2, b1: Vec2): Vec2 | null;
export function geomLineIntersection(
  aOrA0: Vec2[] | Vec2,
  bOrA1: Vec2[] | Vec2,
  cOrB0?: Vec2,
  dOrB1?: Vec2
): Vec2 | null {
  let a0: Vec2;
  let a1: Vec2;
  let b0: Vec2;
  let b1: Vec2;

  if (cOrB0 !== undefined && dOrB1 !== undefined) {
    a0 = aOrA0 as Vec2;
    a1 = bOrA1 as Vec2;
    b0 = cOrB0;
    b1 = dOrB1;
  } else {
    const a = aOrA0 as Vec2[];
    const b = bOrA1 as Vec2[];
    if (a.length !== 2 || b.length !== 2) return null;
    a0 = a[0];
    a1 = a[1];
    b0 = b[0];
    b1 = b[1];
  }

  const rx = a1[0] - a0[0];
  const ry = a1[1] - a0[1];
  const sx = b1[0] - b0[0];
  const sy = b1[1] - b0[1];
  const qpx = b0[0] - a0[0];
  const qpy = b0[1] - a0[1];

  // 2D cross products: r×s determines parallelism; (q-p)×r and (q-p)×s solve segment parameters.
  const uNumerator = qpx * ry - qpy * rx;
  const denominator = rx * sy - ry * sx;

  if (denominator) {
    const u = uNumerator / denominator;
    const t = (qpx * sy - qpy * sx) / denominator;   // t,u are intersection factors along segments a and b

    if (t >= 0 && t <= 1 && u >= 0 && u <= 1) {
      return [a0[0] + t * rx, a0[1] + t * ry];
    }
  }

  return null;
}


/** Return all intersection points of 2 paths
 * @param path1
 * @param path2
 * @returns intersection points
 * @example
 *        b0
 *        | \
 *  a0 ---*--*--- a1
 *        |   \
 *       b1 -- b2
 * const a = [[0, 0], [10, 0]];
 * const b = [[5, 5], [5, -5], [10, -5], [5, 5]];
 * geomPathIntersections(a, b);   // returns [[5, 0], [7.5, 0]]
 */
export function geomPathIntersections(path1: Vec2[], path2: Vec2[]): Vec2[] {
  const intersections: Vec2[] = [];
  for (let i = 0; i < path1.length - 1; i++) {
    const a0 = path1[i];
    const a1 = path1[i + 1];
    for (let j = 0; j < path2.length - 1; j++) {
      const hit = geomLineIntersection(a0, a1, path2[j], path2[j + 1]);
      if (hit) {
        intersections.push(hit);
      }
    }
  }
  return intersections;
}


/** Return true if paths intersect, false if not
 * @param path1
 * @param path2
 * @returns
 * @example
 *        b0
 *        | \
 *  a0 ---*--*--- a1
 *        |   \
 *       b1 -- b2
 * const a = [[0, 0], [10, 0]];
 * const b = [[5, 5], [5, -5], [10, -5], [5, 5]];
 * geomPathHasIntersections(a, b);   // returns true
 */
export function geomPathHasIntersections(path1: Vec2[], path2: Vec2[]): boolean {
  for (let i = 0; i < path1.length - 1; i++) {
    const a0 = path1[i];
    const a1 = path1[i + 1];
    for (let j = 0; j < path2.length - 1; j++) {
      if (geomLineIntersection(a0, a1, path2[j], path2[j + 1])) {
        return true;
      }
    }
  }
  return false;
}


/** Return true if point is contained in polygon, false otherwise
 * @remarks From https://github.com/substack/point-in-polygon
 * ray-casting algorithm based on http://www.ecse.rpi.edu/Homepages/wrf/Research/Short_Notes/pnpoly.html
 * @param point
 * @param polygon
 * @returns
 * @example
 *  p1 --- p2
 *  |   *   |
 *  p0 --- p3
 * const poly = [[0, 0], [0, 1], [1, 1], [1, 0], [0, 0]];
 * const point = [0.5, 0.5];
 * geomPointInPolygon(point, poly);   // returns true
 */
export function geomPointInPolygon(point: Vec2, polygon: Vec2[]): boolean {
  const [x, y] = point;
  let inside = false;

  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i];
    const [xj, yj] = polygon[j];

    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }

  return inside;
}


/** Return true if every point of inner polygon is contained within outer polygon, false otherwise
 * @remarks From https://github.com/substack/point-in-polygon
 * ray-casting algorithm based on http://www.ecse.rpi.edu/Homepages/wrf/Research/Short_Notes/pnpoly.html
 * @param outer
 * @param inner
 * @returns
 * @example
 *  o1 -------- o2
 *  |  i1 -- i2  |
 *  |  |      |  |
 *  |  i0 -- i3  |
 *  o0 -------- o3
 * const outer = [[0, 0], [0, 3], [3, 3], [3, 0], [0, 0]];
 * const inner = [[1, 1], [1, 2], [2, 2], [2, 1], [1, 1]];
 * geomPolygonContainsPolygon(outer, inner);   // returns true
 */
export function geomPolygonContainsPolygon(outer: Vec2[], inner: Vec2[]): boolean {
  return inner.every((point: Vec2) => {
    return geomPointInPolygon(point, outer);
  });
}


/** Return true if any part of inner polygon intersects outer polygon, false otherwise
 * @param outer
 * @param inner
 * @param checkSegments if true test each segment (stricter but slower).
 * @returns
 * @example
 *      i1 -- i2
 *  o1 -+------+-- o2
 *  |   |      |   |
 *  |   |      |   |
 *  o0 -+------+-- o3
 *      i0 -- i3
 * const outer = [[0, 0], [0, 3], [3, 3], [3, 0], [0, 0]];
 * const inner = [[1, -1], [1, 4], [2, 4], [2, -1], [1, -1]];
 * geomPolygonIntersectsPolygon(outer, inner, false);   // returns false (lax test - points only)
 * geomPolygonIntersectsPolygon(outer, inner, true);    // returns true (strict test - points and segments)
 */
export function geomPolygonIntersectsPolygon(outer: Vec2[], inner: Vec2[], checkSegments?: boolean): boolean {
  function testPoints(outer2: Vec2[], inner2: Vec2[]): boolean {
    return inner2.some((point: Vec2) => {
      return geomPointInPolygon(point, outer2);
    });
  }

  return testPoints(outer, inner) || (!!checkSegments && geomPathHasIntersections(outer, inner));
}


/**
 * Normalize an angle into `[0, π/2)`, snapping near-axis values to 0.
 * @param   angle  The input angle to normalize
 * @return  The normalized angle
 */
function _normalizeAngle(angle: number): number {
  const wrapped = numWrap(angle, 0, HALF_PI);
  return (wrapped < ANGLE_EPSILON || (HALF_PI - wrapped) < ANGLE_EPSILON) ? 0 : wrapped;
}


/**
 * Rotate `points` by `-angle` around `pivot` and return the axis-aligned bounding
 * `Extent` of the result - i.e. the bounding box measured in the rotated frame.
 * The pivot can be any point - we subtract here and add it back later in `_buildSurroundingRectangle`.
 * Choosing a pivot near the input data keeps floating-point errors small.
 * @param   points  The points to rotate
 * @param   angle   The angle to rotate by (we use -angle to get to the x-axis)
 * @param   pivot   The origin point to pivot around (see notes)
 * @return  The Extent in the rotated frame
 */
function _getRotatedExtent(points: Vec2[], angle: number, pivot: Vec2): Extent {
  const rotated = geomRotate(points, -angle, pivot);
  const rotExtent = new Extent();
  for (const point of rotated) {
    rotExtent.extendSelf(point);
  }
  return rotExtent;
}


/**
 * Build a `SurroundingRectangle` result from an already-rotated Extent.
 * At this step, we've already chosen the rotated Extent that we want,
 * we are just rotating it back and generating the result object.
 * Important to use the same `pivot` that was supplied to `_getRotatedExtent` earlier.
 * @param   rotExtent  The rotated extent
 * @param   angle      The angle to rotate by (we use +angle here to restore the points)
 * @param   pivot      The origin point to pivot around (see notes)
 * @return  A `SurroundingRectangle` result object
 */
function _buildSurroundingRectangle(rotExtent: Extent, angle: number, pivot: Vec2): SurroundingRectangle {
  // This extent is rotated - rotate the points back
  const polygon = geomRotate(rotExtent.polygon(), angle, pivot);

  // xAxis: segment connecting the midpoints of the two short (left/right) edges.
  //   It spans the rectangle along its local-x / width direction.
  // yAxis: segment connecting the midpoints of the two long (bottom/top) edges.
  //   It spans the rectangle along its local-y / height direction.
  const xAxis: [Vec2, Vec2] = [
    [(polygon[3][0] + polygon[0][0]) / 2, (polygon[3][1] + polygon[0][1]) / 2],  // midpoint of left edge
    [(polygon[1][0] + polygon[2][0]) / 2, (polygon[1][1] + polygon[2][1]) / 2]   // midpoint of right edge
  ];
  const yAxis: [Vec2, Vec2] = [
    [(polygon[0][0] + polygon[1][0]) / 2, (polygon[0][1] + polygon[1][1]) / 2],  // midpoint of bottom edge
    [(polygon[2][0] + polygon[3][0]) / 2, (polygon[2][1] + polygon[3][1]) / 2]   // midpoint of top edge
  ];

  // The width and height can be measured in the rotated (local) frame
  const [width, height] = rotExtent.dimensions();
  const longAxis = width >= height ? xAxis : yAxis;
  const shortAxis = width >= height ? yAxis : xAxis;

  // The centroid of a rectangle is the intersection of its diagonals, which equals
  // the midpoint of either diagonal (polygon[0]↔polygon[2] or polygon[1]↔polygon[3]).
  const centroid: Vec2 = [
    (polygon[0][0] + polygon[2][0]) / 2,
    (polygon[0][1] + polygon[2][1]) / 2
  ];

  return {
    polygon: polygon,
    angle: angle,
    centroid: centroid,
    dimensions: [width, height],
    shortAxis: shortAxis,
    longAxis: longAxis
  };
}


/**
 * Return the Smallest Surrounding Rectangle for a given array of points.
 * We compute the smallest surrounding rectangle by rotating the points by each hull edge angle
 * to determine which angle produces the bounding extent with the smallest area.
 * @remarks
 * http://gis.stackexchange.com/questions/22895/finding-minimum-area-rectangle-for-given-points
 * http://gis.stackexchange.com/questions/3739/generalisation-strategies-for-building-outlines/3756#3756
 * @param points
 * @returns The smallest `SurroundingRectangle` by area, or `null` if the given points did not produce a valid hull.
 * @example
 * p5 --- p4
 * |      |
 * |      p3 ------ p2
 * |                |
 * p0 ------------- p1
 * const footprint = [[0, 0], [8, 0], [8, 2], [3, 2], [3, 6], [0, 6], [0, 0]];
 * const points = geomRotate(footprint, Math.PI / 6, [0, 0]);
 * const ssr = geomGetSmallestSurroundingRectangle(points);
 * // ssr.angle == Math.PI / 6
 */
export function geomGetSmallestSurroundingRectangle(points: Vec2[]): SurroundingRectangle | null {
  const hull: Vec2[] | null = d3_polygonHull(points);
  if (!hull) return null;

  const centroid: Vec2 = d3_polygonCentroid(hull);
  const checkedAngles = new Set<number>();
  let bestArea = Infinity;
  let bestExtent = new Extent();
  let bestAngle = 0;

  // Try each convex-hull edge angle - the minimum-area enclosing rectangle is
  // guaranteed to be aligned with one of them (rotating calipers).
  for (let i = 0; i < hull.length; i++) {
    const c1: Vec2 = hull[i];
    const c2: Vec2 = i === hull.length - 1 ? hull[0] : hull[i + 1];
    const angle = _normalizeAngle(Math.atan2(c2[1] - c1[1], c2[0] - c1[0]));
    const angleKey = Math.round(angle / ANGLE_EPSILON);
    if (checkedAngles.has(angleKey)) continue;
    checkedAngles.add(angleKey);

    // We'll use a rotated extent to perform the area measurement.
    // The pivot point is arbitrary, so we'll use the centroid.
    const rotExtent = _getRotatedExtent(hull, angle, centroid);
    const area = rotExtent.area();
    if (area < bestArea) {
      bestArea = area;
      bestExtent = rotExtent;
      bestAngle = angle;
    }
  }

  // Important, must use the same pivot point we used before with `_getRotatedExtent`
  return _buildSurroundingRectangle(bestExtent, bestAngle, centroid);
}


/**
 * Return the Dominant Surrounding Rectangle for a given array of points.
 * We compute an "edge-length-weighted dominant orientation".  Essentially we use the edges
 * as "votes" for the dominant axis - longer or frequently occurring edge angles get more votes.
 * @remarks
 * Uses the outline edge lengths to find the dominant orthogonal axis, then returns
 * the surrounding rectangle aligned to that axis.
 * @param points
 * @returns The dominant-axis `SurroundingRectangle`, or `null` if the given points did not produce a valid hull.
 * @example
 * p5 --- p4
 * |      |
 * |      p3 ------ p2
 * |                |
 * p0 ------------- p1
 * const footprint = [[0, 0], [8, 0], [8, 2], [3, 2], [3, 6], [0, 6], [0, 0]];
 * const points = geomRotate(footprint, Math.PI / 6, [0, 0]);
 * const dsr = geomGetDominantSurroundingRectangle(points);
 * // dsr.angle == Math.PI / 6
 */
export function geomGetDominantSurroundingRectangle(points: Vec2[]): SurroundingRectangle | null {
  if (points.length < 3) return null;  // match hull-based null semantics

  const edges: { angle: number, length: number }[] = [];

  for (let i = 0; i < points.length; i++) {
    const c1: Vec2 = points[i];
    const c2: Vec2 = i === points.length - 1 ? points[0] : points[i + 1];
    const dx = c2[0] - c1[0];
    const dy = c2[1] - c1[1];
    const length = Math.hypot(dx, dy);
    if (!length) continue;

    edges.push({ angle: _normalizeAngle(Math.atan2(dy, dx)), length });
  }

  let bestAngle = 0;
  let bestScore = -Infinity;
  const checkedAngles = new Set<number>();

  for (const edge of edges) {
    const angleKey = Math.round(edge.angle / ANGLE_EPSILON);
    if (checkedAngles.has(angleKey)) continue;
    checkedAngles.add(angleKey);

    let score = 0;
    for (const other of edges) {
      score += other.length * Math.abs(Math.cos(2 * (other.angle - edge.angle)));
    }

    if (score > bestScore) {
      bestScore = score;
      bestAngle = edge.angle;
    }
  }

  // To generate the surrounding rectangle we need a rotated extent.
  // The pivot point is arbitrary, so we pick the first local point,
  // but it is important to use the same pivot point for both functions.
  const origin: Vec2 = points[0];
  const rotExtent = _getRotatedExtent(points, bestAngle, origin);
  return _buildSurroundingRectangle(rotExtent, bestAngle, origin);
}


/**
 * Return the length of the given path
 * @param path
 * @returns length
 * @example
 *          p2
 *         /
 * p0 -- p1
 * const path = [[0, 0], [1, 0], [5, 3]];
 * geomPathLength(path);  // returns 6
 */
export function geomPathLength(path: Vec2[]): number {
  let length = 0;
  for (let i = 0; i < path.length - 1; i++) {
    length += vecLength(path[i], path[i + 1]);
  }
  return length;
}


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
 * sided markers. (Rope labels take the same steps, from `RopePath`.)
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
