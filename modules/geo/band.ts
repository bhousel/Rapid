// The band along the inside of an area's edge: what a partial fill fills.
// See "The line builder" in `design/graphics-system.md`.
import { ClipType, EndType, FillRule, JoinType, PolyTree64, booleanOpWithPolyTree, difference, inflatePaths } from 'clipper2-ts';

import type { Path64, Paths64, Point64, PolyPath64 } from 'clipper2-ts';


/** A ring as `[x, y, x, y, …]` */
type FlatRing = number[] | Float32Array | Float64Array;

/**
 * One piece of an area's band: a ring, and the rings cut out of it.
 * Each is `[x, y, x, y, …]`, without its first point again at the end.
 */
export interface BandPolygon {
  outer: number[];
  holes: number[][];
}

// Clipper works in whole numbers: a unit of the coordinates is this many of them.
// (For a pixel at zoom 16 that's finer than a pixel at zoom 22. Clipper takes numbers up to 2^53,
// and world coordinates at zoom 16 are under 2^25.)
const SCALE = 256;

// The band's inside edge is an arc around a corner that points into the area. The arc is drawn
// in straight pieces that stray from it by no more than this share of the band's width (a quarter
// of a pixel, for a band of 32).
const ARC_TOLERANCE = 1 / 128;

// The middle is shrunk from the outline without its detail finer than this share of the band's
// width, which moves the band's inside edge by no more than that (4 pixels, for a band of 32).
// Shrinking costs more than the detail is worth: every point of a wiggly edge makes an arc, and
// the arcs all cross each other. A forest traced tree by tree took 500 ms (10,000 points, Rugkrog
// in Denmark, r9152605), and takes 8 ms without its detail.
const SIMPLIFY_TOLERANCE = 1 / 8;

// A hole finer than that detail is like a line if it's no wider than this share of its length. Its
// width is measured across the line between its two ends, so it's twice the width of a rectangle:
// one of 16 by 1 is the shortest that's like a line. It has no band around it, which would be up to
// 32 pixels either side of what looks like a line. (Clipper 3 doesn't grow a hole with no width.)
const LINE_RATIO = 1 / 8;


/**
 * Turns rings into Clipper's paths, in whole numbers.
 * @param rings - The rings, each as `[x, y, x, y, …]` (the last point may repeat the first)
 * @param first - The first of them to take
 * @param end - Where to stop (the ring before this one is the last)
 * @param scale - How many whole numbers a unit of the coordinates is
 * @return The paths. A ring of fewer than three points has none, and a point that isn't a number is left out.
 */
function toPaths(rings: FlatRing[], first: number, end: number, scale: number): Paths64 {
  const paths: Paths64 = [];
  for (let r = first; r < end; r++) {
    const ring = rings[r];
    let numPoints = ring.length >> 1;
    if (numPoints > 1 && ring[0] === ring[numPoints * 2 - 2] && ring[1] === ring[numPoints * 2 - 1]) {
      numPoints--;
    }
    const path: Path64 = [];
    for (let i = 0; i < numPoints; i++) {
      const x = Math.round(ring[i * 2] * scale);
      const y = Math.round(ring[i * 2 + 1] * scale);
      if (Number.isFinite(x) && Number.isFinite(y)) {
        path.push({ x: x, y: y });
      }
    }
    if (path.length >= 3) {
      paths.push(path);
    }
  }
  return paths;
}


/**
 * The squared distance from a point to a segment.
 * @param p - The point
 * @param a - One end of the segment
 * @param b - The other end
 * @return The squared distance
 */
function segmentDistanceSq(p: Point64, a: Point64, b: Point64): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length2 = dx * dx + dy * dy;
  const t = length2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length2)) : 0;
  const ex = a.x + t * dx - p.x;
  const ey = a.y + t * dy - p.y;
  return ex * ex + ey * ey;
}


/**
 * Finds the point of a ring that's furthest from one of its points.
 * @param path - The ring
 * @param from - The index of the point to measure from
 * @return The index of the furthest point
 */
function furthest(path: Path64, from: number): number {
  const { x, y } = path[from];
  let far = from;
  let farthest = 0;
  for (let i = 0; i < path.length; i++) {
    const d = (path[i].x - x) ** 2 + (path[i].y - y) ** 2;
    if (d > farthest) {
      farthest = d;
      far = i;
    }
  }
  return far;
}


/**
 * Leaves out the points of a ring that are within a distance of the segment between the points
 * kept either side of them (Douglas-Peucker). Every point left out is that near the ring that's
 * left, and every point of the ring that's left is that near the ring.
 * (Clipper's own `simplifyPaths` measures to the whole line through the points either side, so it
 * drops a spike that points along that line, however long.)
 * @param path - The ring
 * @param epsilon - The distance
 * @return The ring that's left: fewer than three points if all of it was within the distance of a line
 */
function simplifyRing(path: Path64, epsilon: number): Path64 {
  const n = path.length;
  if (n < 3) return path;

  // The ring is two lines: from a point at one end of it to the point furthest from that, and back.
  // (Started from a point between its ends, a thin ring could fold flat and still have three points.)
  const origin = furthest(path, 0);
  const far = (furthest(path, origin) - origin + n) % n;

  const epsilonSq = epsilon * epsilon;
  const keep = new Uint8Array(n + 1);   // (the last is the first point again, closing the ring)
  keep[0] = keep[far] = keep[n] = 1;
  const at = (i: number): Point64 => path[(origin + i) % n];
  const stack = [0, far, far, n];
  while (stack.length) {
    const end = stack.pop()!;
    const start = stack.pop()!;
    let worst = -1;
    let worstSq = epsilonSq;
    for (let i = start + 1; i < end; i++) {
      const d = segmentDistanceSq(at(i), at(start), at(end));
      if (d > worstSq) {
        worstSq = d;
        worst = i;
      }
    }
    if (worst !== -1) {
      keep[worst] = 1;
      stack.push(start, worst, worst, end);
    }
  }

  const ring: Path64 = [];
  for (let i = 0; i < n; i++) {
    if (keep[i]) ring.push(at(i));
  }
  return ring;
}


/**
 * The points of a ring that are furthest forward, back and to either side, along the line between
 * its two ends, in the ring's order. They go around the same way as the ring, and the shape they
 * make never crosses itself (the corners of the convex hull come in the same order along the ring).
 * @param path - The ring
 * @return Its extreme points, or none if the ring is like a line (see `LINE_RATIO`)
 */
function extremes(path: Path64): Path64 {
  const origin = furthest(path, 0);
  const first = path[origin];
  const last = path[furthest(path, origin)];
  const ux = last.x - first.x;
  const uy = last.y - first.y;

  // how far each point is along that line, and to the side of it (both times the line's length)
  const along = path.map(p => (p.x - first.x) * ux + (p.y - first.y) * uy);
  const aside = path.map(p => (p.y - first.y) * ux - (p.x - first.x) * uy);
  let back = 0, front = 0, right = 0, left = 0;
  for (let i = 1; i < path.length; i++) {
    if (along[i] < along[back]) back = i;
    if (along[i] > along[front]) front = i;
    if (aside[i] < aside[right]) right = i;
    if (aside[i] > aside[left]) left = i;
  }
  if (aside[left] - aside[right] <= (along[front] - along[back]) * LINE_RATIO) return [];

  return [...new Set([back, front, right, left])].sort((a, b) => a - b).map(i => path[i]);
}


/**
 * Turns one of Clipper's paths back into a ring.
 * @param path - The path
 * @param scale - How many whole numbers a unit of the coordinates is
 * @return The ring as `[x, y, x, y, …]`
 */
function toRing(path: Path64, scale: number): number[] {
  const ring: number[] = new Array(path.length * 2);
  for (let i = 0; i < path.length; i++) {
    ring[i * 2] = path[i].x / scale;
    ring[i * 2 + 1] = path[i].y / scale;
  }
  return ring;
}


/**
 * Gathers the polygons of a result of Clipper's: a ring with its holes, then whatever is inside
 * those holes, and so on down.
 * @param node - A ring that has area inside it. Its children are its holes.
 * @param scale - How many whole numbers a unit of the coordinates is
 * @param polygons - Where to add the polygons
 */
function gatherPolygons(node: PolyPath64, scale: number, polygons: BandPolygon[]): void {
  const outer = node.poly;
  if (!outer) return;

  const holes: number[][] = [];
  for (let i = 0; i < node.count; i++) {
    const hole = node.child(i);
    if (hole.poly) {
      holes.push(toRing(hole.poly, scale));
    }
  }
  polygons.push({ outer: toRing(outer, scale), holes: holes });

  for (let i = 0; i < node.count; i++) {
    const hole = node.child(i);
    for (let k = 0; k < hole.count; k++) {
      gatherPolygons(hole.child(k), scale, polygons);
    }
  }
}


/**
 * Works out the band along the inside of an area's edge: the part of the area that's within a
 * distance of its outline, holes' outlines included. It's the area without its middle, where
 * the middle is the area shrunk by that distance (Clipper does the shrinking, and cleans up
 * what folds over). So the band never leaves the area, and nothing in it is covered twice.
 *
 * Most areas have no middle at that distance: a building 60 across has none at 32. Then the
 * band is the whole area, and the answer is `null`. A caller that knows the widest circle that
 * fits in the area (`GeometryPart`'s `inradius`) knows that without asking.
 *
 * Around a corner that points into the area, the band's inside edge is an arc: it's everywhere
 * the distance from the edge. Coordinates are rounded to 1/256 of a unit.
 *
 * The band's outside edge is the area's edge, exactly. Its inside edge doesn't follow detail of
 * the outline that's finer than an eighth of the width (`SIMPLIFY_TOLERANCE`), so it can be up
 * to that much nearer the edge, or further from it. A hole finer than that has a band around it
 * too, unless it's like a line (`LINE_RATIO`). It's cut out of the band either way.
 *
 * @param rings - The area's rings, each as `[x, y, x, y, …]`: the outer ring, then its holes.
 *   A ring's last point may repeat its first, and it may go around either way. A hole counts
 *   only where it's inside the outer ring.
 * @param width - How wide the band is, in the units of the coordinates
 * @return The band's polygons, or `null` if the band is the whole area. No polygons if there's
 *   no area, or no width.
 */
export function geomAreaBand(rings: FlatRing[], width: number): BandPolygon[] | null {
  if (!rings.length || !(width > 0)) return [];

  const scale = SCALE;

  // The area is what's inside the outer ring and in none of the holes, whichever way the rings
  // go around, and wherever the holes are (in OSM they're not always inside their outer ring).
  let area = toPaths(rings, 0, 1, scale);
  if (rings.length > 1) {
    area = difference(area, toPaths(rings, 1, rings.length, scale), FillRule.NonZero);
  }
  if (!area.length) return [];

  // (A ring that's all within the tolerance of a line, like a small or thin hole, is its extreme
  // points: left out, it would have no band around it, and kept whole, a forest's clearings cost
  // as much as the rest of it. One that's like a line itself is left out.)
  const outline: Paths64 = [];
  for (const path of area) {
    let ring = simplifyRing(path, width * scale * SIMPLIFY_TOLERANCE);
    if (ring.length < 3) ring = extremes(path);
    if (ring.length >= 3) outline.push(ring);
  }
  const middle = inflatePaths(outline, -width * scale, JoinType.Round, EndType.Polygon, 2, width * scale * ARC_TOLERANCE);
  if (!middle.length) return null;

  const tree = new PolyTree64();
  booleanOpWithPolyTree(ClipType.Difference, area, middle, tree, FillRule.NonZero);

  const polygons: BandPolygon[] = [];
  for (let i = 0; i < tree.count; i++) {
    gatherPolygons(tree.child(i), scale, polygons);
  }
  return polygons;
}
