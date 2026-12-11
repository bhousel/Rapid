// Cleaning a dataset's features as they're loaded: what the Clean step of the data flow does.
// See "Clean" in `design/dataset-flow.md`.
import { Expression } from '../lib/Expression.ts';
import { geoLatToMeters, geoLonToMeters, geoSphericalDistance } from '@rapid-sdk/math';

import type { Vec2 } from '@rapid-sdk/math';


/**
 * How a dataset's features are cleaned as they're loaded. A setting of 0 does nothing.
 */
export interface CleanSettings {
  /** Points of a line or an area closer than this to the one before are merged into it, in meters */
  mergeMeters: number;
  /** Lines shorter than this are left out, in meters */
  minLineMeters: number;
  /** Areas smaller than this are left out, in square meters */
  minAreaMeters: number;
  /**
   * Conditions on a feature's source fields, in CEL (see `Expression`): a feature for which any of
   * them is true is left out, `double(confidence) < 0.7` (see `design/transform.md`)
   */
  leaveOut: string[];
}

/** The settings that are numbers */
export type CleanNumberKey = 'mergeMeters' | 'minLineMeters' | 'minAreaMeters';

/** What a dataset's features are cleaned with if its definition doesn't say */
export const DEFAULT_CLEAN: Readonly<CleanSettings> = {
  // Rapid's close nodes validator flags two points of a path closer than 10 cm (`pathDist`), and
  // conflation can't tell which way a segment that short goes.
  mergeMeters: 0.1,
  // Tiny lines and areas are flaws in the data, not things to map (Bryan, Dec 3 2026: in a demo,
  // ODOT's sidewalk segments of a few centimeters kept coming up). 20 cm, and 400 cm² (20 cm by 20 cm).
  minLineMeters: 0.2,
  minAreaMeters: 0.04,
  leaveOut: []
};

const NUMBER_KEYS: CleanNumberKey[] = ['mergeMeters', 'minLineMeters', 'minAreaMeters'];


/**
 * Returns clean settings with every setting there, from settings that may leave some out or be
 * of the wrong type (a dataset's definition, settings saved before a setting existed).
 * @param props - The settings, possibly incomplete
 * @return Complete settings
 */
export function cleanSettings(props?: Partial<CleanSettings> | null): CleanSettings {
  const result = { ...DEFAULT_CLEAN, leaveOut: [] as string[] };
  for (const key of NUMBER_KEYS) {
    const val = props?.[key];
    if (typeof val === 'number' && isFinite(val) && val >= 0) {
      result[key] = val;
    }
  }
  const leaveOut: unknown = props?.leaveOut;
  if (Array.isArray(leaveOut)) {
    result.leaveOut = leaveOut.filter(text => typeof text === 'string').map(text => text.trim()).filter(Boolean);
  }
  return result;
}


/**
 * Returns `true` if two sets of clean settings are the same.
 * @param a - Some settings
 * @param b - Other settings
 * @return `true` if they're the same
 */
export function cleanSettingsEqual(a: CleanSettings, b: CleanSettings): boolean {
  return NUMBER_KEYS.every(key => a[key] === b[key])
    && a.leaveOut.length === b.leaveOut.length
    && a.leaveOut.every((text, i) => text === b.leaveOut[i]);
}


/**
 * Parses the conditions that leave features out (see `CleanSettings.leaveOut`).
 * @param texts - The conditions, in CEL
 * @return The conditions that can be parsed (one that can't leaves nothing out)
 */
export function cleanConditions(texts: string[]): Expression[] {
  return texts.map(text => new Expression(text)).filter(expr => !expr.error);
}


/**
 * Returns `true` if a feature is left out by the conditions: any of them is true for its source
 * fields. A condition that fails for the feature doesn't leave it out.
 * @param conditions - The conditions (see `cleanConditions`)
 * @param properties - The feature's source fields
 * @return `true` if it's left out
 */
export function cleanLeavesOut(conditions: Expression[], properties: Record<string, unknown> | null | undefined): boolean {
  if (!conditions.length) return false;
  const source = properties ?? {};
  for (const condition of conditions) {
    try {
      if (condition.evaluate(source) === true) return true;
    } catch {
      // (it fails for this feature: it doesn't leave it out)
    }
  }
  return false;
}


/**
 * Merges the points of a line that are closer than `meters` to the point before them.
 * The line's ends stay where they are: lines of a network meet there. A line shorter than `meters`
 * keeps its two ends (see "Except for stubs" in `design/conflation-system.md`).
 * @param coords - The line's points, `[lon, lat]`
 * @param meters - How close two points may be
 * @return The line's points, the same array if nothing was merged
 */
export function geoMergeLinePoints(coords: Vec2[], meters: number): Vec2[] {
  if (!(meters > 0) || coords.length < 3) return coords;

  const result: Vec2[] = [coords[0]];
  for (let i = 1; i < coords.length - 1; i++) {
    if (geoSphericalDistance(result.at(-1)!, coords[i]) >= meters) {
      result.push(coords[i]);
    }
  }

  // The last point stays: if the one kept before it is too close, that one goes instead.
  const last = coords.at(-1)!;
  if (result.length > 1 && geoSphericalDistance(result.at(-1)!, last) < meters) {
    result.pop();
  }
  result.push(last);

  return (result.length === coords.length) ? coords : result;
}


/**
 * Merges the points of a ring that are closer than `meters` to the point before them.
 * A ring that would have fewer than 3 corners left is kept as it is.
 * @param ring - The ring's points, `[lon, lat]`, its first point again at the end
 * @param meters - How close two points may be
 * @return The ring's points, the same array if nothing was merged
 */
export function geoMergeRingPoints(ring: Vec2[], meters: number): Vec2[] {
  if (!(meters > 0) || ring.length < 5) return ring;

  const merged = geoMergeLinePoints(ring, meters);   // (its first point, at both ends, stays)
  return (merged.length < 4) ? ring : merged;
}


/**
 * Returns the length of a line.
 * @param coords - The line's points, `[lon, lat]`
 * @return Its length, in meters
 */
export function geoLineMeters(coords: Vec2[]): number {
  let meters = 0;
  for (let i = 1; i < coords.length; i++) {
    meters += geoSphericalDistance(coords[i - 1], coords[i]);
  }
  return meters;
}


/**
 * Returns the area of a polygon: its outer ring's, less its holes'.
 * (Measured flat, around the polygon's first point: close enough for the areas of buildings.)
 * @param rings - The polygon's rings, `[lon, lat]`, the outer ring first
 * @return Its area, in square meters
 */
export function geoPolygonMeters(rings: Vec2[][]): number {
  const origin = rings[0]?.[0];
  if (!origin) return 0;

  const ringArea = (ring: Vec2[]): number => {
    let sum = 0;
    for (let i = 1; i < ring.length; i++) {
      const [x0, y0] = toMeters(ring[i - 1]);
      const [x1, y1] = toMeters(ring[i]);
      sum += x0 * y1 - x1 * y0;
    }
    return Math.abs(sum / 2);
  };
  const toMeters = (coord: Vec2): Vec2 => [
    geoLonToMeters(coord[0] - origin[0], origin[1]),
    geoLatToMeters(coord[1] - origin[1])
  ];

  const [outer, ...holes] = rings;
  return Math.max(0, holes.reduce((area, hole) => area - ringArea(hole), ringArea(outer)));
}


/**
 * Cleans a feature of a dataset as it's loaded: merges its points that are too close together,
 * and leaves it out if it's too small. The feature must be a single part (a `Point`, a
 * `LineString` or a `Polygon`).
 * @param feature - The feature (not modified)
 * @param settings - How to clean it
 * @return The feature, a cleaned copy of it, or `null` to leave it out
 */
export function geoCleanFeature(feature: GeoJSON.Feature, settings: CleanSettings): GeoJSON.Feature | null {
  const geometry = feature.geometry;

  if (geometry?.type === 'LineString') {
    const coords = geoMergeLinePoints(geometry.coordinates as Vec2[], settings.mergeMeters);
    if (settings.minLineMeters > 0 && geoLineMeters(coords) < settings.minLineMeters) return null;
    if (coords === geometry.coordinates) return feature;
    return { ...feature, geometry: { ...geometry, coordinates: coords } };
  }

  if (geometry?.type === 'Polygon') {
    const rings = geometry.coordinates as Vec2[][];
    const merged = rings.map(ring => geoMergeRingPoints(ring, settings.mergeMeters));
    if (settings.minAreaMeters > 0 && geoPolygonMeters(merged) < settings.minAreaMeters) return null;
    if (merged.every((ring, i) => ring === rings[i])) return feature;
    return { ...feature, geometry: { ...geometry, coordinates: merged } };
  }

  return feature;
}
