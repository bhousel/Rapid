import { FillRule, areaPaths, intersect, union } from 'clipper2-ts';
import { vecProject } from '@rapid-sdk/math';

import type { Paths64 } from 'clipper2-ts';
import type { Vec2 } from '@rapid-sdk/math';

//
// How much two areas overlap, for matching a dataset's areas (buildings) against OSM's.
// An area is a list of polygons, each a list of rings (the first ring its outer edge, any others
// its holes), in world coordinates. A polygon's rings may wind either way: they're read even-odd.
// The polygons may overlap each other (several OSM buildings), and where they do, it counts once.
//

/** Clipper works in whole numbers: a world unit is this many of them, about 0.2 mm at zoom 16 */
const SCALE = 1e4;


/** How much two areas overlap (see `geomAreaOverlap`) */
export interface GeomAreaOverlap {
  /** The area of the first, in square world units */
  areaA: number;
  /** The area of the second, in square world units */
  areaB: number;
  /** The area that's in both, in square world units */
  intersection: number;
}


/**
 * Turns an area into Clipper's paths, in whole numbers, relative to an origin (so that the numbers
 * stay small enough for Clipper to be exact). Each polygon is read even-odd, and comes out wound
 * the way Clipper winds what it makes: outer edges one way and holes the other, so the polygons
 * can then be read together by `NonZero`, which counts a place that two of them cover once.
 * @param polygons - The area: polygons of rings, in world coordinates
 * @param origin - The world coordinate that's [0, 0]
 * @return The paths
 */
function toPaths(polygons: Vec2[][][], origin: Vec2): Paths64 {
  const paths: Paths64 = [];
  for (const rings of polygons) {
    const polygon: Paths64 = [];
    for (const ring of rings) {
      if (ring.length < 3) continue;
      polygon.push(ring.map(([x, y]) => ({ x: Math.round((x - origin[0]) * SCALE), y: Math.round((y - origin[1]) * SCALE) })));
    }
    if (polygon.length) paths.push(...union(polygon, FillRule.EvenOdd));
  }
  return paths;
}


/**
 * Returns the area that some paths cover (see `toPaths`).
 * @param paths - Clipper's paths
 * @return The area, in Clipper's square units
 */
function areaOf(paths: Paths64): number {
  return paths.length ? Math.abs(areaPaths(union(paths, FillRule.NonZero))) : 0;
}


/**
 * Measures how much two areas overlap.
 * @param a - The first area: polygons of rings, in world coordinates
 * @param b - The second area
 * @return The two areas and their intersection, in square world units
 */
export function geomAreaOverlap(a: Vec2[][][], b: Vec2[][][]): GeomAreaOverlap {
  const origin = a[0]?.[0]?.[0] ?? b[0]?.[0]?.[0] ?? [0, 0];
  const pathsA = toPaths(a, origin);
  const pathsB = toPaths(b, origin);
  const toWorld = 1 / (SCALE * SCALE);

  const areaA = areaOf(pathsA) * toWorld;
  const areaB = areaOf(pathsB) * toWorld;
  const both = (pathsA.length && pathsB.length) ? Math.abs(areaPaths(intersect(pathsA, pathsB, FillRule.NonZero))) * toWorld : 0;
  return { areaA: areaA, areaB: areaB, intersection: both };
}


/**
 * Returns how far apart the edges of two areas are: the shortest distance from a vertex of one to
 * an edge of the other. It doesn't say whether one is inside the other (`geomAreaOverlap` does).
 * @param a - The first area: polygons of rings, in world coordinates
 * @param b - The second area
 * @return The distance, in world units (`Infinity` if either has no edges)
 */
export function geomEdgeDistance(a: Vec2[][][], b: Vec2[][][]): number {
  let best = Infinity;
  const fromTo = (from: Vec2[][][], to: Vec2[][][]) => {
    for (const rings of from) {
      for (const ring of rings) {
        for (const point of ring) {
          for (const toRings of to) {
            for (const toRing of toRings) {
              const closest = vecProject(point, toRing);
              if (closest && closest.distance < best) best = closest.distance;
            }
          }
        }
      }
    }
  };
  fromTo(a, b);
  fromTo(b, a);
  return best;
}
