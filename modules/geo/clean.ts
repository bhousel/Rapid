// Cleaning a dataset's features as they're loaded: what the Clean step of the data flow does.
// See "Clean" in `design/dataset-flow.md`.
import { Expression } from '../lib/Expression.ts';
import { geoLatToMeters, geoLonToMeters, geoSphericalDistance } from '@rapid-sdk/math';

import type { ExpressionEnvironment } from '../lib/Expression.ts';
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
  /**
   * Whether a line is cut where the values of its fields for stretches of it change (lists of
   * `{ value, between: [start, end] }`, as Overture's `subclass_rules` and `road_surface`): each
   * piece keeps only the values for its stretch (see `cleanCutByStretch`)
   */
  cutByStretch: boolean;
}

/** A piece of a line that was cut by stretch: the feature, and the stretch of the line it covers */
export interface CleanPiece {
  /** The piece, with the values of the cut fields for its stretch */
  feature: GeoJSON.Feature;
  /** The stretch of the line it covers, as fractions of its length */
  range: [number, number];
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
  leaveOut: [],
  cutByStretch: false
};

/**
 * Fields that hold stretches of a line but no values to cut at: Overture's `sources` says which
 * data each stretch came from. Of 41,113 Overture roads in downtown Seattle (Dec 18 2026), cutting
 * at it too would cut 10,115 instead of 8,600, mostly where `subclass_rules` cuts them already.
 */
const NOT_VALUES = new Set<string>(['sources']);

/** Cuts closer together than this along a line are one cut, in meters (a piece shorter than this is no piece) */
const CUT_MIN_METERS = 0.5;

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
  const texts = (val: unknown): string[] => Array.isArray(val)
    ? val.filter(text => typeof text === 'string').map(text => text.trim()).filter(Boolean)
    : [];
  result.leaveOut = texts(props?.leaveOut);
  result.cutByStretch = props?.cutByStretch === true;
  return result;
}


/**
 * Returns `true` if two sets of clean settings are the same.
 * @param a - Some settings
 * @param b - Other settings
 * @return `true` if they're the same
 */
export function cleanSettingsEqual(a: CleanSettings, b: CleanSettings): boolean {
  const same = (x: string[], y: string[]): boolean => x.length === y.length && x.every((text, i) => text === y[i]);
  return NUMBER_KEYS.every(key => a[key] === b[key]) && same(a.leaveOut, b.leaveOut) && a.cutByStretch === b.cutByStretch;
}


/**
 * Returns the values of a field that holds values for stretches of a line: a list of objects, each
 * with `between: [start, end]` (fractions of the line's length) if it holds for a stretch only. The
 * list may be JSON text, as in vector tiles.
 * @param value - The field's value
 * @return The values, or `null` if it isn't such a list
 */
function stretchValues(value: unknown): Array<Record<string, unknown>> | null {
  let list: unknown = value;
  if (typeof value === 'string') {
    if (value.charAt(0) !== '[') return null;
    try {
      list = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!Array.isArray(list) || !list.length) return null;
  if (!list.every(item => item && typeof item === 'object' && !Array.isArray(item))) return null;
  return list as Array<Record<string, unknown>>;
}


/**
 * Returns the stretch that a value holds for, or `undefined` if it holds for the whole line.
 * @param item - One of a field's values for stretches
 * @return The stretch, as fractions of the line's length
 */
function stretchOf(item: Record<string, unknown>): [number, number] | undefined {
  const between = item.between;
  if (!Array.isArray(between) || between.length !== 2) return undefined;
  const [start, end] = between.map(Number);
  return (isFinite(start) && isFinite(end) && start < end) ? [start, end] : undefined;
}


/**
 * Returns `true` if a field holds values for stretches of a line (see `cutByStretch`): a list in
 * which a value has `between`.
 * @param field - The field's name
 * @param value - The field's value
 * @return `true` if a line can be cut at its stretches
 */
function isStretchField(field: string, value: unknown): boolean {
  return !NOT_VALUES.has(field) && !!stretchValues(value)?.some(item => stretchOf(item));
}


/**
 * Returns the fields of some features that hold values for stretches of a line (see `cutByStretch`).
 * @param features - The features' properties
 * @return The fields, in the order they're found
 */
export function cleanStretchFields(features: Iterable<Record<string, unknown> | null | undefined>): string[] {
  const found = new Set<string>();
  for (const properties of features) {
    for (const [k, v] of Object.entries(properties ?? {})) {
      if (!found.has(k) && isStretchField(k, v)) found.add(k);
    }
  }
  return [...found];
}


/**
 * Cuts a line where the stretches of its fields that hold values for stretches (see
 * `cleanStretchFields`) start and end, so that each piece has one set of values: Overture's road segment that's a sidewalk for its first 10%, a crossing to 93%,
 * then a sidewalk again (`subclass_rules`) becomes three pieces. Each piece's field holds the values
 * for its stretch, without `between` (as JSON text), so a row of the data mapping reads it as for
 * a whole line. Cuts closer together than half a meter are one.
 * A feature that isn't a line, or has no such fields, is one piece: itself.
 * @param feature - The feature (not modified)
 * @return The pieces, in order along the line
 */
export function cleanCutByStretch(feature: GeoJSON.Feature): CleanPiece[] {
  const geometry = feature.geometry;
  const properties = feature.properties ?? {};
  const whole: CleanPiece[] = [{ feature: feature, range: [0, 1] }];
  if (geometry?.type !== 'LineString') return whole;

  // The values of each field, and where their stretches start and end
  const valuesOf = new Map<string, Array<Record<string, unknown>>>();
  const fractions = new Set<number>();
  for (const [field, value] of Object.entries(properties)) {
    if (!isStretchField(field, value)) continue;
    const values = stretchValues(value)!;
    valuesOf.set(field, values);
    for (const item of values) {
      const stretch = stretchOf(item);
      if (!stretch) continue;
      for (const f of stretch) {
        if (f > 0 && f < 1) fractions.add(f);
      }
    }
  }
  if (!valuesOf.size) return whole;

  // Where along the line each point is, in meters
  const coords = geometry.coordinates as Vec2[];
  const along: number[] = [0];
  for (let i = 1; i < coords.length; i++) {
    along.push(along[i - 1] + geoSphericalDistance(coords[i - 1], coords[i]));
  }
  const total = along.at(-1)!;
  if (!(total > 0)) return whole;

  // The cuts, without any closer than `CUT_MIN_METERS` to another or to an end
  const cuts: number[] = [];
  for (const f of [...fractions].sort((a, b) => a - b)) {
    const meters = f * total;
    if (meters < CUT_MIN_METERS || total - meters < CUT_MIN_METERS) continue;
    if (cuts.length && (meters - cuts.at(-1)! * total) < CUT_MIN_METERS) continue;
    cuts.push(f);
  }

  // The point at a fraction of the line's length, and the index of the segment it's on
  const pointAt = (f: number): { point: Vec2; index: number } => {
    const meters = f * total;
    let i = 1;
    while (i < coords.length - 1 && along[i] < meters) i++;
    const span = along[i] - along[i - 1];
    const t = span > 0 ? (meters - along[i - 1]) / span : 0;
    const [a, b] = [coords[i - 1], coords[i]];
    return { point: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], index: i };
  };

  const bounds = [0, ...cuts, 1];
  const pieces: CleanPiece[] = [];
  for (let p = 0; p < bounds.length - 1; p++) {
    const [start, end] = [bounds[p], bounds[p + 1]];
    const from = (start === 0) ? { point: coords[0], index: 1 } : pointAt(start);
    const to = (end === 1) ? { point: coords.at(-1)!, index: coords.length - 1 } : pointAt(end);
    const pieceCoords: Vec2[] = [];
    for (const c of [from.point, ...coords.slice(from.index, to.index), to.point]) {
      const last = pieceCoords.at(-1);
      if (!last || last[0] !== c[0] || last[1] !== c[1]) pieceCoords.push(c);   // (a cut at a point)
    }

    // Each cut field holds the values for this stretch: those for the whole line, and those whose
    // stretch holds the middle of this one.
    const middle = (start + end) / 2;
    const pieceProps: Record<string, unknown> = { ...properties };
    for (const [field, values] of valuesOf) {
      const kept = values
        .filter(item => {
          const stretch = stretchOf(item);
          return !stretch || (stretch[0] <= middle && middle < stretch[1]);
        })
        .map(item => {
          const copy = { ...item };
          delete copy.between;
          return copy;
        });
      pieceProps[field] = JSON.stringify(kept);
    }

    pieces.push({
      feature: { ...feature, properties: pieceProps, geometry: { type: 'LineString', coordinates: pieceCoords } },
      range: [start, end]
    });
  }
  return pieces;
}


/**
 * Returns the local ID of a piece of a line that was cut by stretch: the line's, with the stretch
 * (`<id>@0.105-0.929`), as conflation names the pieces of a line (see `pieceID` in `ConflationSystem`).
 * @param id - The line's local ID
 * @param range - The stretch the piece covers, as fractions of the line's length
 * @return The piece's local ID, or the line's if the piece is the whole line
 */
export function cleanPieceID(id: string, range: [number, number]): string {
  if (range[0] === 0 && range[1] === 1) return id;
  const fmt = (n: number): string => String(Math.round(n * 10000) / 10000);
  return `${id}@${fmt(range[0])}-${fmt(range[1])}`;
}


/**
 * Parses the conditions that leave features out (see `CleanSettings.leaveOut`).
 * @param texts - The conditions, in CEL
 * @param environment - The environment to parse them in, with the schema's lists and the lookup tables (see `RapidSystem.environment`)
 * @return The conditions that can be parsed (one that can't leaves nothing out)
 */
export function cleanConditions(texts: string[], environment: ExpressionEnvironment = Expression.environment({})): Expression[] {
  return texts.map(text => new Expression(text, { environment: environment })).filter(expr => !expr.error);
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
      if (condition.evaluate({ source: source }) === true) return true;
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
