import { AbstractSystem } from './AbstractSystem.ts';
import { GeoJSONData } from '../data/GeoJSONData.ts';
import { geoMetersToWorld, geomHeadingAlong, geomLineDistances, geomPositionAlong } from '../geo/geom.ts';
import { geomPathIntersections, projWorldToWgs84, vecAngle, vecDot, vecEqual, vecInterp, vecLength, vecProject, vecSubtract } from '@rapid-sdk/math';
import { makeDataID, splitDataID } from '../data/dataID.ts';
import { OsmEntity } from '../data/OsmEntity.ts';
import { PropMatcher } from '../lib/PropMatcher.ts';

import type { AbstractData } from '../data/AbstractData.ts';
import type { Context } from '../Context.ts';
import type { Difference } from '../lib/Difference.ts';
import type { LinePosition } from '../geo/geom.ts';
import type { GeoJSONProps } from '../data/GeoJSONData.ts';
import type { GeometryPart } from '../lib/GeometryPart.ts';
import type { Graph } from '../lib/Graph.ts';
import type { OsmFeature, OsmWay } from '../data/OsmWay.ts';
import type { OsmNode } from '../data/OsmNode.ts';
import type { OsmRelation } from '../data/OsmRelation.ts';
import type { OsmTags, Segment } from '../data/types.ts';
import type { Preset } from '../lib/Preset.ts';
import type { PropMatcherProps } from '../lib/PropMatcher.ts';
import type { RapidDataset } from '../lib/RapidDataset.ts';
import type { SpatialChange } from './SpatialSystem.ts';
import type { Vec2 } from '@rapid-sdk/math';


/** Default max heading difference (degrees) between a source line and a target line. */
const DEFAULT_MAX_ANGLE = 30;
/** Default distance (meters) that an end of a new line reaches for something to join. */
const DEFAULT_JOIN_METERS = 3;
/** The `highway` values of each network that the default join rules are about: lists in `osm_rulesets.json5`. */
const PATH_HIGHWAYS = 'var(path_highway_values)';
const ROAD_HIGHWAYS = 'var(major_highway_values, minor_highway_values)';
const ALL_HIGHWAYS = 'var(major_highway_values, minor_highway_values, path_highway_values)';
/**
 * Where a source line is bendy (its direction changes by more than `sameAngle` around a sample), the
 * direction at the sample says less, and a target may differ from it by this many times `sameAngle`.
 */
const BENDY_ANGLE_FACTOR = 2;
/** Lines are sampled at least this far apart (meters), so a `sameDist` of 0 still gives a usable spacing. */
const MIN_SAMPLE_METERS = 1;
/**
 * A source line shorter than this (meters) is a stub: it has no heading worth comparing, so it's
 * judged by distance alone. (Shorter than a rule's `sameDist`, if that's smaller still.)
 */
const STUB_METERS = 1;
/** An end of a run snaps to an existing OSM node if it is within this distance (meters). */
const JOIN_SNAP_METERS = 1;
/** Where the status changes along a line, the boundary between runs is found to within this distance (meters). */
const BOUNDARY_METERS = 0.1;
/**
 * The OSM data changes a little at a time (an edit, a tile arriving), and only the results near a
 * change are worked out again. Changes are noted on a grid of cells this many world units across:
 * about 38 m at the equator, and 27 m at 45°. A change makes the results within a cell or so of
 * it stale, so a smaller cell means fewer of them (a tile that arrives next to one already loaded
 * touches the lines this close to its edge), and more cells to keep.
 */
const CHANGE_CELL = 16;
/** A feature that passes through more cells than this (several km of line) isn't followed cell by cell: any change makes its result stale. */
const MAX_CELLS = 256;
/** A change to more entities than this (a restored session, a long undo) flushes every result. */
const MAX_CHANGES = 2000;
/** A result looks this much further than its rules do (meters), for whatever is right at the limit. */
const REACH_MARGIN_METERS = 1;
/** Which OSM geometries count as each kind of geometry named in a rule. */
const TARGET_GEOMETRY: Record<ConflationGeometry, GeometryType[]> = {
  point: ['point', 'vertex'],
  line: ['line'],
  area: ['area']
};


/** A kind of geometry, as named in a conflation rule. */
export type ConflationGeometry = 'point' | 'line' | 'area';

/** Conditions on one side of a rule: the source (the dataset's feature) or the target (the OSM feature). */
export interface ConflationSide {
  /** The geometry this side must have */
  geometry: ConflationGeometry;
  /** Property conditions this side must meet, all of them (AND). Source props are checked after the data mapping. */
  props?: PropMatcherProps[];
}

/**
 * A `ConflationRule` defines when a source feature and a target feature are the same thing.
 * - All of a rule's conditions must hold (AND).
 * - A dataset can have several rules, and any one of them saying "same" is enough (OR).
 * - Source props are checked after the dataset's data mapping has been applied.
 * - Distances are measured from the source to the target.
 */
export interface ConflationRule {
  /** Conditions on the source feature */
  source: ConflationSide;
  /** Conditions on the target feature */
  target: ConflationSide;
  /** Property keys whose values must be present and equal on both source and target. */
  sameKeys?: string[];
  /**
   * "Same": the target must be the same kind of thing as the source. A feature's kind is the preset
   * that its tags match (for the source, the tags it would get if accepted, after the data mapping).
   * Two presets are the same kind if they're the same, one is a form of the other, or both are forms
   * of the same preset: a sidewalk, a crossing and a plain footway are all footways, and a path
   * isn't (`Preset.isSameKindAs`). A source whose tags don't say what it is matches nothing.
   */
  samePreset?: boolean;
  /**
   * "Same": the target is within this distance of the source, in meters (0 means touching or inside).
   * For a line, it's to the side: the target is beside the line, this close (see `_conflateLine`).
   */
  sameDist: number;
  /** "Same", lines only: the heading difference is at most this, in degrees (default 30) */
  sameAngle?: number;
}

/**
 * A `JoinRule` says what a new source feature may connect to. Matching is about being the same
 * thing; joining is about the network: a sidewalk isn't a crossing, a path or a flight of steps,
 * and it connects to all three (see `design/dataset-flow.md`).
 * - All of a rule's conditions must hold (AND).
 * - A dataset can have several join rules, and any one of them allowing a join is enough (OR).
 * - Source props are checked after the dataset's data mapping has been applied.
 *
 * Where a new stretch of a line meets a stretch that's already mapped, it joins the way that
 * matched there. That needs no join rule.
 */
export interface JoinRule {
  /** Which of the dataset's features this rule is about */
  source: ConflationSide;
  /** What they may connect to */
  target: ConflationSide;
  /** Where the source connects to the target */
  at: JoinAt;
  /** `at: 'end'`: an end of the source that stops within this distance of the target joins it, in meters. Not used at a crossing. */
  joinDist: number;
}

/**
 * Where a join rule connects a new line to its target.
 * - `end` - An end of the line that stops at the target (within the rule's `joinDist`) joins it.
 *   `ConflationSystem` finds these, so they can be seen before the line is accepted.
 * - `crossing` - Where the line crosses the target, the two share a node. These are made when the
 *   line is accepted, by the fix of the validator that would report the crossing otherwise: the
 *   validator decides whether the two may connect (not a bridge over a road), and what the node
 *   is (a `highway=crossing` where a path crosses a street).
 */
export type JoinAt = 'end' | 'crossing';

/**
 * Per-dataset conflation settings, stored on `RapidDataset.conflation`.
 * Whether conflation runs at all is `RapidDataset.conflated`, a switch the user can flip to compare
 * the raw data with the result of the rules.
 */
export interface ConflationSettings {
  /** Whether to draw "already mapped" features in a muted style, instead of hiding them */
  showMatched: boolean;
  /** The rules that decide sameness. Any one rule saying "same" is enough. */
  rules: ConflationRule[];
  /** The rules that decide what a new feature may connect to. Any one rule allowing it is enough. */
  joins: JoinRule[];
}

/** A cached result, with what it takes to know whether it still holds. */
interface CachedResult {
  /** The feature it was computed for (a new version of a feature is a new object, with its own result) */
  datum: AbstractData;
  /** The result. `null` means no rule covers the feature's geometry. */
  result: ConflationResult | null;
  /** How many changes to the OSM data there had been when it was computed (see `_changeCount`) */
  asOf: number;
  /** The cells of the change grid that it depends on; `null` if there are too many to list */
  cells: number[] | null;
  /** The ranges of the feature that the user had accepted or ignored (see `RapidSystem.actedRanges`) */
  acted: Array<[number, number]>;
  /** How many tiles of OSM data had been merged (see `EditSystem.mergedTileCount`): what an `unknown` result waits for */
  tiles: number;
}

/**
 * Triage status.
 * - `matched` - already mapped
 * - `unmatched` - new
 * - `unknown` - OSM data isn't loaded here yet
 */
export type ConflationStatus = 'matched' | 'unmatched' | 'unknown';

/** Measures for one candidate pair (new feature, existing OSM feature). */
export interface ConflationMeasures {
  /** Mean distance over the boxes this candidate matched, in meters */
  distance: number;
  /** Mean heading difference over the boxes this candidate matched, in degrees */
  angle: number;
  /** Share of the new feature's boxes that this candidate matched, 0–1 */
  overlap: number;
  /** Whether the two geometries cross */
  intersects: boolean;
  /** Whether the candidate satisfies the rule's tag conditions (always true for kept candidates) */
  tags: boolean;
}

/** An existing OSM feature that may be the same as the new feature. */
export interface ConflationCandidate {
  /** The OSM feature: a way, or a relation such as a multipolygon (see `OsmWay.asFeature`) */
  entityID: EntityID;
  /** Score for this pair, 0–1 */
  score: number;
  /** Measures for this pair */
  measures: ConflationMeasures;
}

/** Triage of one coverage box along a new line. */
export interface BoxMatch {
  /** Box center, in world coordinates */
  coord: Vec2;
  /** `matched` or `unmatched` */
  status: ConflationStatus;
  /** OSM features that matched this box at its status, closest first */
  entityIDs: EntityID[];
  /** For each of `entityIDs`, the OSM way whose segment matched (the way that a run can join) */
  wayIDs: EntityID[];
  /**
   * The directions of the line that this box was tested across, in radians: a target is looked for
   * to each side, perpendicular to each. Usually one, the direction of the segment that the box is
   * on. Both segments' where it's on a vertex. None for a stub (a line too short to have a
   * direction), which is tested all around. The debug layer draws these.
   */
  headings: number[];
  /**
   * Set on a box that didn't match on its own, but isn't offered as new either: it's in a stretch too
   * short to be a run of its own, beside an already-mapped one (see `_lineRanges`), or in a stretch
   * that a join cuts off the end of a run (see `LineRun.cutOffStart`).
   */
  absorbed?: boolean;
  /**
   * Set on a box in a stretch that the user already accepted or ignored, or in a sliver left
   * beside one that's too short to offer. No run covers it, so there's nothing left to decide
   * there, and the debug layer leaves it out.
   */
  acted?: boolean;
}

/** Where the end of a run should connect to an existing OSM way. */
export interface JoinPoint {
  /** The OSM way to connect to */
  wayID: EntityID;
  /** The run's endpoint projected onto that way, in world coordinates */
  coord: Vec2;
  /** An existing node within snapping distance of `coord`, if any (reuse it instead of adding one) */
  nodeID?: EntityID;
  /** When there is no `nodeID`: the segment of the way that `coord` is on (add a node there) */
  edge?: [EntityID, EntityID];
}

/** Where the ends of a line being accepted should connect (see `ConflationSystem.getJoins`). */
export interface LineJoins {
  /** Join for the line's first node */
  start?: JoinPoint;
  /** Join for the line's last node */
  end?: JoinPoint;
}

/**
 * Props for the data element that stands for one run of a partly mapped line.
 * The run can be selected and accepted on its own, and carries where its ends should join.
 */
export interface ConflationRunProps extends GeoJSONProps {
  /** The source feature that this run is part of */
  sourceID: DataID;
  /** Join for the run's first node */
  startJoin?: JoinPoint;
  /** Join for the run's last node */
  endJoin?: JoinPoint;
}

/** A maximal stretch of a new line whose boxes share a status. */
export interface LineRun {
  /** `matched` or `unmatched`, or `unknown` for what's left of a line the user acted on before OSM data loaded there */
  status: ConflationStatus;
  /**
   * The stretch of the line that this run covers, as fractions of its length (see `pieceID`).
   * It can reach a little past `coords`, over a sliver too short to be a run of its own.
   */
  range: [number, number];
  /** WGS84 sub-line of the original geometry */
  coords: Vec2[];
  /** Set when the start of this run meets an already-mapped stretch, or an allowed target line */
  startJoin?: JoinPoint;
  /** Set when the end of this run meets an already-mapped stretch, or an allowed target line */
  endJoin?: JoinPoint;
  /**
   * The stretch that `startJoin` cuts off the start of this run (WGS84), if it's more than a few
   * centimeters: the run is trimmed to end where it joins. It's in the run's `range`, so acting on
   * the run settles it, but not in `coords`: it isn't added when the run is accepted.
   */
  cutOffStart?: Vec2[];
  /** The stretch that `endJoin` cuts off the end of this run (see `cutOffStart`) */
  cutOffEnd?: Vec2[];
  /**
   * A data element for just this stretch, so it can be drawn, selected, accepted and ignored on its own.
   * Its data ID is `pieceID(dataID, range)`. Every run has one, unless it is the source line itself
   * (the whole line, with no joins, so not trimmed either).
   */
  datum?: GeoJSONData<ConflationRunProps>;
}

/** The result of matching one new feature against OSM. */
export interface ConflationResult {
  /** The new feature */
  dataID: DataID;
  /** Triage status for the whole feature */
  status: ConflationStatus;
  /** Feature score, 0–1 */
  score: number;
  /** Lines: some stretches are already mapped and some are not */
  partial: boolean;
  /** Existing OSM features that may be the same, best first */
  candidates: ConflationCandidate[];
  /** Lines: one entry per coverage box, in order along the line */
  boxes?: BoxMatch[];
  /**
   * Lines: how far each box looks for targets, to each side of the line, in world units (the largest
   * `sameDist` of the rules whose source conditions the line meets). The debug layer draws it.
   */
  queryRadius?: number;
  /**
   * Lines: how far an end of the line looks for something to join, all around, in world units (the
   * largest `joinDist` of the join rules whose source conditions the line meets). The debug layer
   * draws it at each of `joinSearches`.
   */
  joinRadius?: number;
  /**
   * Lines: the ends of the line where something to join was looked for, in world coordinates, and
   * the cuts where a junction was found to join (see `cutJoinAt`). The debug layer draws a circle at each.
   */
  joinSearches?: Vec2[];
  /** Lines: the stretches of the line, in order */
  runs?: LineRun[];
}


/** A contiguous range of boxes that share a status (internal). */
interface BoxRange {
  status: ConflationStatus;
  start: number;   // first box index
  end: number;     // last box index
}

/** Where one run ends and the next begins, along the source line (internal). */
interface RunBoundary {
  pos: LinePosition;     // the boundary
  match?: BoxMatch;      // what matched there, if one side is already mapped (its last or first matched point)
}

/** The best match of one feature to one box, across all rules (internal). */
interface BoxHit {
  entityID: EntityID;   // the feature
  wayID: EntityID;      // the way that the segment is on
  distance: number;     // meters
  angle: number;        // degrees
}

/** Running totals for one candidate feature (internal). */
interface FeatureTally {
  count: number;        // boxes where it's the same
  distance: number;
  angle: number;
  wayIDs: Set<EntityID>;   // the feature's ways that matched (more than one for a multipolygon)
}


/** Pieces of lines go in a cache named after their line's spatial ID, with this suffix (`fbRoads.pieces`). */
const PIECES_SUFFIX = '.pieces';


/**
 * Returns the data ID of a piece of a line. Its spatial ID is the line's, with `.pieces` added, and its
 * local ID is the line's, with the range along the line that the piece covers, as fractions of the
 * line's length (like the linear referencing `between: [start, end]` that Overture uses).
 * For example, a piece of `fbRoads:abc` is `fbRoads.pieces:abc@0.85-1`. The fractions are rounded to
 * about 10 cm along the line: 4 decimals for a line up to 1 km, more for a longer one, so a piece's
 * range survives the round trip (`parsePieceID`), and what the rounding leaves over is shorter than
 * any run.
 * @param dataID - The line's data ID
 * @param range - The piece's start and end, as fractions of the line's length
 * @param lengthMeters - The line's length (default: up to 1 km)
 * @return The piece's data ID
 */
export function pieceID(dataID: DataID, range: [number, number], lengthMeters: number = 1000): DataID {
  const decimals = Math.max(4, Math.ceil(Math.log10(lengthMeters * 10)));
  const scale = 10 ** decimals;
  const fmt = (n: number) => String(Math.round(n * scale) / scale);
  const [spatialID, localID] = splitDataID(dataID);
  return makeDataID(spatialID + PIECES_SUFFIX, `${localID}@${fmt(range[0])}-${fmt(range[1])}`);
}


/**
 * Returns a number that stands for the shape of a way: the same for the same coordinates, and
 * (as good as always) another for any others. A node that's missing counts too.
 * @param coords - The way's nodes, in world coordinates (`undefined` for a node that isn't loaded)
 * @return The number
 */
function shapeNumber(coords: Array<Vec2 | undefined>): number {
  let h = coords.length;
  for (const coord of coords) {
    // (to a thousandth of a world unit, which is under 2 mm)
    h = (Math.imul(h, 31) + (coord ? Math.round(coord[0] * 1000) : 7)) | 0;
    h = (Math.imul(h, 31) + (coord ? Math.round(coord[1] * 1000) : 7)) | 0;
  }
  return h;
}


/**
 * Visits the cells of the change grid (see `CHANGE_CELL`) that a path passes through, or passes
 * within some distance of. A segment is halved until what's left of it fits in a cell and its
 * neighbor, so a long diagonal one doesn't take the whole box around it. A cell may be visited
 * more than once.
 * @param coords - The path, in world coordinates. A place that's missing (`undefined`) breaks the
 *   path there, and a single place is a path too.
 * @param reach - How far from the path a cell counts, in world units
 * @param visit - Called with each cell's key. Return `false` to stop.
 * @return `false` if `visit` stopped it
 */
function forEachCellAlong(coords: Array<Vec2 | undefined>, reach: number, visit: (cell: number) => boolean): boolean {
  const along = (a: Vec2, b: Vec2): boolean => {
    const minX = Math.min(a[0], b[0]);
    const minY = Math.min(a[1], b[1]);
    const maxX = Math.max(a[0], b[0]);
    const maxY = Math.max(a[1], b[1]);
    if (!Number.isFinite(minX + minY + maxX + maxY)) return true;   // not a place

    const isShort = Math.floor(maxX / CHANGE_CELL) - Math.floor(minX / CHANGE_CELL) <= 1 &&
      Math.floor(maxY / CHANGE_CELL) - Math.floor(minY / CHANGE_CELL) <= 1;
    if (!isShort) {
      const mid = vecInterp(a, b, 0.5);
      return along(a, mid) && along(mid, b);
    }

    const x1 = Math.floor((maxX + reach) / CHANGE_CELL);
    const y1 = Math.floor((maxY + reach) / CHANGE_CELL);
    for (let x = Math.floor((minX - reach) / CHANGE_CELL); x <= x1; x++) {
      for (let y = Math.floor((minY - reach) / CHANGE_CELL); y <= y1; y++) {
        if (!visit(x * 0x400000 + y)) return false;   // (the world is 2^20 cells across)
      }
    }
    return true;
  };

  let prev: Vec2 | undefined;
  for (const coord of coords) {
    if (coord && !along(prev ?? coord, coord)) return false;
    prev = coord;
  }
  return true;
}


/**
 * Splits the data ID of a piece of a line into the line's data ID and the range (see `pieceID`).
 * @param id - A data ID
 * @return The line's data ID and the range, or `undefined` if `id` isn't a piece's ID
 */
export function parsePieceID(id: DataID): { dataID: DataID; range: [number, number] } | undefined {
  const [spatialID, localID] = splitDataID(id);
  if (!spatialID.endsWith(PIECES_SUFFIX)) return undefined;

  const match = /^(.+)@(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)$/.exec(localID);
  if (!match) return undefined;
  const start = Number(match[2]);
  const end = Number(match[3]);
  if (!(start >= 0 && end <= 1 && start < end)) return undefined;
  return { dataID: makeDataID(spatialID.slice(0, -PIECES_SUFFIX.length), match[1]), range: [start, end] };
}


/**
 * Returns new default conflation settings: disabled, with one rule per geometry type. The line rule
 * needs the same `highway` value on both sides, so a sidewalk never matches a fence, a stream or a
 * power line beside it, and a source without a `highway` (no data mapping yet) matches nothing.
 * It also needs the same kind of thing (`samePreset`): what the presets say each feature is.
 *
 * The default join rules for ends are one per network: a line that's walked on joins lines that are
 * walked on (a sidewalk joins a path, a cycleway, steps), and a road joins roads. Not each other:
 * around Albany, most sidewalk ends near a road are beside a driveway or along a street, not at one.
 * Where two of them cross it's the other way around, and there's one rule for both networks: a path
 * or a road shares a node with any path or road that it crosses, as the crossing ways validator
 * asks of them (a sidewalk gets a node on the driveway that it crosses).
 * A source that's neither joins nothing, until its dataset has a join rule for it. The lists are the
 * highway classes in `osm_rulesets.json5`, so there's no joining without a schema to read them from.
 * @return Default settings
 */
export function conflationDefaults(): ConflationSettings {
  return {
    showMatched: false,
    rules: [
      { source: { geometry: 'line' }, target: { geometry: 'line' }, sameKeys: ['highway'], samePreset: true, sameDist: 3, sameAngle: DEFAULT_MAX_ANGLE },
      // { source: { geometry: 'point' }, target: { geometry: 'point' }, sameDist: 3 },
      // { source: { geometry: 'area' }, target: { geometry: 'area' }, sameDist: 0 }
    ],
    joins: [PATH_HIGHWAYS, ROAD_HIGHWAYS, ALL_HIGHWAYS].map(values => {
      const side: ConflationSide = { geometry: 'line', props: [{ key: 'highway', op: 'in', value: values }] };
      const isCrossing = (values === ALL_HIGHWAYS);
      return { source: side, target: structuredClone(side), at: isCrossing ? 'crossing' : 'end', joinDist: isCrossing ? 0 : DEFAULT_JOIN_METERS };
    })
  };
}


/**
 * Returns conflation settings with nothing left out: what's given, over the defaults.
 * Settings saved before a setting existed (the `joins`), or written by hand in a dataset's
 * definition, can be missing some. A join rule that doesn't say where it connects is for ends.
 * @param settings - Some conflation settings, or none
 * @return Complete settings (a copy)
 */
export function conflationSettings(settings?: Partial<ConflationSettings> | null): ConflationSettings {
  const complete = { ...conflationDefaults(), ...structuredClone(settings ?? {}) };
  complete.joins = complete.joins.map((join: Partial<JoinRule> & Pick<JoinRule, 'source' | 'target'>) => {
    const at = join.at ?? 'end';
    return { ...join, at: at, joinDist: join.joinDist ?? (at === 'end' ? DEFAULT_JOIN_METERS : 0) };
  });
  return complete;
}


/**
 * The `ConflationSystem` compares features from a Rapid dataset with the OSM data loaded in the
 * editor. For each new feature it runs the four stages: **match** (find nearby OSM features and
 * measure them), **score**, **triage** (already mapped or new), and it prepares what the
 * **act** stage needs, such as the runs of a partly mapped line and where they join existing ways.
 *
 * It compares against the stable graph's spatial index, so results only change when the user
 * finishes an edit. Results are computed lazily and cached per feature. An edit (`stablechange`) or
 * arriving data (`merge`) makes the results near it stale, and they're computed again when next
 * asked for. A change to the rules, the data mapping or the schema flushes them all (the schema
 * says what counts as an area, and what kind of thing a feature is).
 *
 * Every source feature whose geometry some rule covers is tested. A rule says "same" when all of its
 * conditions hold, and any one rule saying "same" is enough.
 *
 * Only LineStrings from GeoJSON-backed datasets are matched so far. Points and areas follow.
 *
 * See `design/conflation-system.md` for the full design.
 *
 * Events available:
 * - `conflationchange` - Fires when results are flushed or may have become stale, so they will be recomputed
 */
export class ConflationSystem extends AbstractSystem {

  /** Cached results, by datasetID then dataID */
  protected _results: Map<DatasetID, Map<DataID, CachedResult>>;
  /** How many times the OSM data has changed (an edit, or data arriving) */
  protected _changeCount: number;
  /**
   * For each cell of the change grid where the OSM data has changed, the `_changeCount` of the
   * last change there. A result is stale if a cell it depends on changed after it was computed.
   */
  protected _cellChanges: Map<number, number>;
  /**
   * The ways and multipolygons that have arrived, each with a number that stands for its shape
   * then (see `_merged`). A tile brings every entity on it, including what an earlier tile
   * brought: what arrives again unchanged makes nothing stale.
   */
  protected _arrived: WeakMap<OsmEntity, number>;
  /** Compiled property matchers, per rule side */
  protected _matchers: WeakMap<ConflationSide, PropMatcher[]>;
  /**
   * What kind of thing each source feature is (see `_sourceKind`), for the features that were asked.
   * It depends on the feature, its dataset's data mapping and the schema, and not on OSM data, so it
   * is kept when an edit flushes the results.
   */
  protected _kinds: WeakMap<AbstractData, Nullable<Preset>>;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super(context);
    this.id = 'conflation';
    this.requiredDependencies = new Set<SystemID>(['editor', 'rapid', 'spatial']);
    this.optionalDependencies = new Set<SystemID>(['schema']);

    this._results = new Map<DatasetID, Map<DataID, CachedResult>>();
    this._changeCount = 0;
    this._cellChanges = new Map<number, number>();
    this._arrived = new WeakMap<OsmEntity, number>();
    this._matchers = new WeakMap<ConflationSide, PropMatcher[]>();
    this._kinds = new WeakMap<AbstractData, Nullable<Preset>>();
  }


  /**
   * Called after all core objects have been constructed.
   * @return Promise resolved when this component has completed initialization
   */
  public initAsync(): Promise<void> {
    if (this._initPromise) return this._initPromise;

    const context = this.context;
    const editor = context.systems.editor!;
    const schema = context.systems.schema;   // optional
    const spatial = context.systems.spatial!;

    return this._initPromise = super.initAsync()
      .then(() => editor.initAsync())
      .then(() => {
        editor
          .on('stablechange', (difference: Difference) => this._stableChanged(difference))
          .on('merge', (entityIDs: Iterable<EntityID>) => this._merged(entityIDs));

        // A tile whose data has all been merged (see `EditSystem.mergeAsync`) may have brought
        // nothing that makes a result stale, and still the lines on it can be told apart now.
        spatial.on('datachange', (changes: Map<SpatialID, SpatialChange>) => {
          if (changes.has('editor_base-tiles')) this.emit('conflationchange');
        });

        // A schema change can change what counts as an area, and so which OSM ways are lines to match.
        // It can also change which preset a feature matches, which is what `samePreset` compares.
        schema?.on('schemachange', () => this.invalidate());
      });
  }


  /**
   * Called after all core objects have been initialized.
   * @return Promise resolved when this component has completed startup
   */
  public startAsync(): Promise<void> {
    return super.startAsync();
  }


  /**
   * Called after completing an edit session to reset any internal state.
   * @return Promise resolved when this component has completed resetting
   */
  public resetAsync(): Promise<void> {
    const context = this.context;
    const spatial = context.systems.spatial!;

    this._results.clear();
    this._cellChanges.clear();
    this._arrived = new WeakMap<OsmEntity, number>();
    spatial.clearMatching(spatialID => spatialID.endsWith(PIECES_SUFFIX));
    this._matchers = new WeakMap<ConflationSide, PropMatcher[]>();
    this._kinds = new WeakMap<AbstractData, Nullable<Preset>>();
    return Promise.resolve();
  }


  /**
   * Whether conflation is turned on for a dataset.
   * @param ds - The dataset
   * @return `true` if enabled
   */
  public isEnabled(ds: RapidDataset): boolean {
    return !!ds.conflated;
  }


  /**
   * Returns the conflation result for one feature of a dataset, computing it if needed.
   * @param ds - The dataset that the feature belongs to
   * @param datum - The new feature
   * @return The result, or `undefined` if conflation is off for the dataset or no rule covers the feature's geometry
   */
  public getResult(ds: RapidDataset, datum: AbstractData): ConflationResult | undefined {
    if (!this.isEnabled(ds)) return undefined;

    const context = this.context;
    const editor = context.systems.editor!;
    const rapid = context.systems.rapid!;
    const spatial = context.systems.spatial!;

    let cache = this._results.get(ds.id);
    if (!cache) {
      cache = new Map<DataID, CachedResult>();
      this._results.set(ds.id, cache);
    }

    const dataID = datum.dataID;
    const cached = cache.get(dataID);
    // (A new version of the feature, with the same ID, is computed again.)
    if (cached?.datum === datum && !this._isStale(cached, dataID)) {
      return cached.result ?? undefined;
    }

    const asOf = this._changeCount;
    const result = this._compute(ds, datum);
    // (An `unknown` result is kept too: it holds until another tile of OSM data is merged.)
    const isKnown = !!result && result.status !== 'unknown';
    cache.set(dataID, {
      datum: datum,
      result: result ?? null,
      asOf: asOf,
      cells: isKnown ? this._cellsOf(ds, datum) : [],
      acted: result ? rapid.actedRanges(dataID) : [],
      tiles: editor.mergedTileCount
    });

    // The pieces that the line was drawn as before, and isn't now, go.
    const oldIDs = (cached?.result?.runs ?? []).map(run => run.datum?.id).filter(Boolean) as string[];
    if (oldIDs.length) {
      const newIDs = new Set<string>((result?.runs ?? []).map(run => run.datum?.id).filter(Boolean) as string[]);
      const goneIDs = oldIDs.filter(id => !newIDs.has(id));
      if (goneIDs.length) {
        spatial.removeItems(splitDataID(dataID)[0] + PIECES_SUFFIX, goneIDs);
      }
    }
    return result;
  }


  /**
   * Whether a cached result no longer holds: the OSM data changed near the feature after it was
   * computed, or the user has accepted or ignored more (or less) of the feature since.
   * An `unknown` result doesn't look at the OSM data: it waits for the data to be there, so it
   * holds until another tile is merged (any tile: then it's asked again whether it's all there).
   * @param cached - The cached result
   * @param dataID - The feature's data ID
   * @return `true` if it should be computed again
   */
  protected _isStale(cached: CachedResult, dataID: DataID): boolean {
    const context = this.context;
    const editor = context.systems.editor!;
    const rapid = context.systems.rapid!;

    if (!cached.result) return false;   // no rule covers the feature: nothing it depends on

    if (cached.result.status === 'unknown') {
      if (editor.mergedTileCount !== cached.tiles) return true;
    } else if (!cached.cells) {
      if (this._changeCount > cached.asOf) return true;
    } else {
      for (const cell of cached.cells) {
        if ((this._cellChanges.get(cell) ?? 0) > cached.asOf) return true;
      }
    }

    const acted = rapid.actedRanges(dataID);
    if (acted.length !== cached.acted.length) return true;
    return acted.some((range, i) => range[0] !== cached.acted[i][0] || range[1] !== cached.acted[i][1]);
  }


  /**
   * Returns the cells of the change grid that a feature's result depends on: the ones within
   * reach of the feature, which is as far as its dataset's rules look (the largest `sameDist` or `joinDist`).
   * What a result takes from further away comes along a way that passes within reach, and a
   * change to a way is noted all along it (see `_noteWay`).
   * @param ds - The dataset that the feature belongs to
   * @param datum - The feature
   * @return The cells, or `null` if there are too many to list (then any change makes the result stale)
   */
  protected _cellsOf(ds: RapidDataset, datum: AbstractData): number[] | null {
    const part = datum.geoms.parts[0];
    const world = part?.world;
    if (!part?.orig || !world) return null;

    const settings = ds.conflation;
    const meters = Math.max(0, ...(settings?.rules ?? []).map(rule => rule.sameDist), ...(settings?.joins ?? []).map(join => join.joinDist)) + REACH_MARGIN_METERS;
    const reach = geoMetersToWorld(meters, part.orig.extent.center()[1]);
    const path = world.outer ?? [world.extent.min, world.extent.max];   // (a point is its own extent)

    const cells = new Set<number>();
    const isListed = forEachCellAlong(path, reach, cell => {
      cells.add(cell);
      return cells.size <= MAX_CELLS;
    });
    return isListed ? [...cells] : null;
  }


  /**
   * Notes that the OSM data changed along a path, in every cell of the change grid that the path
   * passes through (see `_cellChanges`).
   * @param coords - The path, in world coordinates (a place that's missing breaks the path)
   */
  protected _noteChange(coords: Array<Vec2 | undefined>): void {
    const count = this._changeCount;
    const cells = this._cellChanges;

    forEachCellAlong(coords, 0, cell => {
      cells.set(cell, count);
      return true;
    });
  }


  /**
   * Notes that a way changed (or arrived), all along it: whatever looks at any part of the way may
   * depend on the rest of it, e.g. on where it ends.
   * @param way - The way
   * @param graph - The graph that the way's nodes are in
   */
  protected _noteWay(way: OsmWay, graph: Graph): void {
    this._noteChange(way.nodes.map(nodeID => (graph.hasEntity(nodeID) as OsmNode | undefined)?.worldCoord()));
  }


  /**
   * Called when OSM data arrives. The results near the ways that came are stale: a way that wasn't
   * there may be what a line is, or what its end joins.
   * - A tile brings every entity on it again, including the ways that an earlier tile brought (a
   *   street runs through many tiles). A way that arrives again with the shape it had makes
   *   nothing stale (see `_arrived`).
   * - A multipolygon changes what its member ways are (an untagged way becomes the edge of an area,
   *   see `OsmWay.asFeature`), so its ways are noted too, when it arrives or more of them do.
   * - Nodes alone change nothing for a line.
   * @param entityIDs - The IDs of the entities that were merged, or whose shape changed
   */
  protected _merged(entityIDs: Iterable<EntityID>): void {
    const context = this.context;
    const editor = context.systems.editor!;

    const graph = editor.stable.graph;
    if (!graph) return;

    const coordsOf = (way: OsmWay) => way.nodes.map(nodeID => (graph.hasEntity(nodeID) as OsmNode | undefined)?.worldCoord());

    const paths: Array<Array<Vec2 | undefined>> = [];
    for (const entityID of entityIDs) {
      if (OsmEntity.type(entityID) === 'node') continue;   // (most of what arrives, known without looking it up)

      const entity = graph.hasEntity(entityID);
      if (entity?.type === 'way') {
        const coords = coordsOf(entity as OsmWay);
        const shape = shapeNumber(coords);
        if (this._arrived.get(entity) === shape) continue;
        this._arrived.set(entity, shape);
        paths.push(coords);

      } else if (entity?.type === 'relation' && (entity as OsmRelation).isMultipolygon()) {
        const ways: OsmWay[] = [];
        for (const member of (entity as OsmRelation).members) {
          const way = (member.type === 'way') ? graph.hasEntity(member.id) : undefined;
          if (way) ways.push(way as OsmWay);
        }
        if (this._arrived.get(entity) === ways.length) continue;
        this._arrived.set(entity, ways.length);
        for (const way of ways) {
          paths.push(coordsOf(way));
        }
      }
    }

    if (paths.length) {
      this._changeCount++;
      for (const path of paths) {
        this._noteChange(path);
      }
    }
    // (Even if nothing was noted: a line where no OSM data was loaded may have a result now.)
    this.emit('conflationchange');
  }


  /**
   * Called when the user finishes an edit (or undoes or redoes one). The results near what
   * changed are stale: along each way that changed, as it is now and as it was before.
   * @param difference - The difference between the stable graph before and after
   */
  protected _stableChanged(difference: Difference): void {
    const context = this.context;
    const editor = context.systems.editor!;

    const graph = editor.stable.graph;
    const changes = difference?.changes;
    if (!graph || !(changes instanceof Map) || changes.size > MAX_CHANGES) {
      this._flush();
      return;
    }

    this._changeCount++;

    // As it is now: what changed, and whatever that's part of (a moved node's ways, a changed
    // multipolygon's members).
    for (const entity of difference.complete().values()) {
      if (entity?.type === 'way') {
        this._noteWay(entity as OsmWay, graph);
      } else if (entity?.type === 'node') {
        this._noteChange([(entity as OsmNode).worldCoord()]);
      }
    }

    // As it was: a way that changed, and the ways through a node that moved, with their nodes
    // where they were.
    const coordBefore = (nodeID: EntityID): Vec2 | undefined => {
      const change = changes.get(nodeID);
      const node = change ? change.base : graph.hasEntity(nodeID);
      return (node as OsmNode | undefined)?.worldCoord();
    };
    for (const { base, head } of changes.values()) {
      if (base?.type === 'way') {
        this._noteChange((base as OsmWay).nodes.map(coordBefore));
      } else if (base?.type === 'node') {
        this._noteChange([(base as OsmNode).worldCoord()]);
        for (const way of (head ? graph.parentWays(head as OsmNode) : [])) {
          if (!changes.has(way.id)) this._noteChange(way.nodes.map(coordBefore));
        }
      }
    }
    this.emit('conflationchange');
  }


  /**
   * Returns where the ends of a line should connect when it is accepted.
   * Only the data element of a run has joins (see `LineRun.datum`): a run with joins is trimmed to
   * them, so it's never the source line itself.
   * @param ds - The dataset that the data belongs to
   * @param datum - A source feature, or the data element of one run
   * @return The joins, or `undefined` if there are none to make
   */
  public getJoins(ds: RapidDataset, datum: AbstractData): LineJoins | undefined {
    const props = datum.props as Partial<ConflationRunProps>;
    if (!props.sourceID || (!props.startJoin && !props.endJoin)) return undefined;
    return { start: props.startJoin, end: props.endJoin };
  }


  /**
   * Whether a new line of a dataset connects to an OSM feature where it crosses it: one of the
   * dataset's join rules for crossings (`at: 'crossing'`) is about the line, and allows the feature.
   * `actionRapidAcceptFeature` asks this about each way that the accepted line crosses.
   * @param ds - The dataset that the data belongs to
   * @param datum - A source feature, or the data element of one run
   * @param feature - The OSM feature that it crosses (see `OsmWay.asFeature`)
   * @return `true` if the two should share a node where they cross
   */
  public joinsAtCrossing(ds: RapidDataset, datum: AbstractData, feature: OsmFeature): boolean {
    if (!this.isEnabled(ds) || !(datum instanceof GeoJSONData)) return false;
    if (datum.geoms.parts[0]?.type !== 'LineString') return false;

    const sourceTags = ds.dictionary ? ds.dictionary.applyTransforms(datum.properties) : datum.properties;
    return (ds.conflation?.joins ?? []).some(join => {
      return join.at === 'crossing' &&
        join.source.geometry === 'line' &&
        PropMatcher.matchAll(this._propMatchers(join.source), sourceTags) &&
        this._targetAllowed(join.target, feature);
    });
  }


  /**
   * Flushes cached results so they are recomputed on next access, and emits `conflationchange`.
   * Call this after changing a dataset's rules (including editing a rule in place) or its data mapping.
   * @param datasetID - Flush only this dataset's results (default: all datasets)
   */
  public invalidate(datasetID?: DatasetID): void {
    // A data mapping may have changed, or the schema: what kind of thing each feature is goes too,
    // and the lists of the schema's that the rules' conditions name.
    this._kinds = new WeakMap<AbstractData, Nullable<Preset>>();
    this._matchers = new WeakMap<ConflationSide, PropMatcher[]>();
    this._flush(datasetID);
  }


  /**
   * Flushes cached results, and emits `conflationchange`. What was worked out from the datasets
   * alone (`_kinds`) is kept: this is for a change to the OSM data that's too big to follow (see
   * `_stableChanged`), as well as the first half of `invalidate`.
   * @param datasetID - Flush only this dataset's results (default: all datasets)
   */
  protected _flush(datasetID?: DatasetID): void {
    const context = this.context;
    const rapid = context.systems.rapid!;
    const spatial = context.systems.spatial!;

    // The pieces of lines are made with the results, so they go with them.
    // (They're cached under the dataset's `spatialID`, the spatial ID of its data, which is usually its ID.)
    if (datasetID) {
      const spatialID = rapid.catalog.get(datasetID)?.spatialID ?? datasetID;
      this._results.delete(datasetID);
      spatial.clearCache(spatialID + PIECES_SUFFIX);
    } else {
      this._results.clear();
      this._cellChanges.clear();   // (nothing is left that was computed before them)
      spatial.clearMatching(spatialID => spatialID.endsWith(PIECES_SUFFIX));
    }
    // Rules may have been edited in place, so recompile their property matchers too (it's cheap).
    this._matchers = new WeakMap<ConflationSide, PropMatcher[]>();
    this.emit('conflationchange');
  }


  /**
   * Computes the result for one feature.
   * @param ds - The dataset that the feature belongs to
   * @param datum - The new feature
   * @return The result, or `undefined` if no rule covers the feature's geometry
   */
  protected _compute(ds: RapidDataset, datum: AbstractData): ConflationResult | undefined {
    if (!(datum instanceof GeoJSONData)) return undefined;   // OSM-backed datasets: not yet

    const part = datum.geoms.parts[0];   // single part only, like `actionRapidAcceptFeature`
    if (!part?.orig || !part.world) return undefined;

    const geometry: ConflationGeometry = part.type === 'LineString' ? 'line' : part.type === 'Polygon' ? 'area' : 'point';
    const rules = (ds.conflation?.rules ?? []).filter(rule => rule.source.geometry === geometry);
    if (!rules.length) return undefined;
    const joins = (ds.conflation?.joins ?? []).filter(join => join.source.geometry === geometry);

    const tags = ds.dictionary ? ds.dictionary.applyTransforms(datum.properties) : datum.properties;
    if (geometry === 'line') {
      return this._conflateLine(datum, rules, joins, tags, part);
    }
    return undefined;   // points and areas: not yet
  }


  /**
   * Returns the compiled property matchers for one side of a rule.
   * @param side - The rule's source or target
   * @return PropMatchers for `side.props`
   */
  protected _propMatchers(side: ConflationSide): PropMatcher[] {
    const context = this.context;
    const schema = context.systems.schema;   // optional

    let matchers = this._matchers.get(side);
    if (!matchers) {
      // A condition can name a list of the schema's (`var(path_highway_values)`). Without a schema
      // there's no list to read, and a condition like that is met by nothing.
      const variables = schema?.getScope('osm').variables;
      matchers = (side.props ?? []).map(props => PropMatcher.from(props));
      if (variables) {
        for (const matcher of matchers) {
          matcher.resolveVariables(variables);
        }
      }
      this._matchers.set(side, matchers);
    }
    return matchers;
  }


  /**
   * Whether a target feature meets the target conditions of a rule or a join rule (geometry and props).
   * @param target - The rule's target side
   * @param feature - The target feature (see `OsmWay.asFeature`)
   * @return `true` if the feature is the kind of target the rule is about
   */
  protected _targetAllowed(target: ConflationSide, feature: OsmFeature): boolean {
    if (!TARGET_GEOMETRY[target.geometry].includes(feature.geometry)) return false;
    return PropMatcher.matchAll(this._propMatchers(target), feature.tags);
  }


  /**
   * Whether a target feature meets a rule's target conditions, and agrees with the source on `sameKeys`.
   * To be the same thing as the target, a rule with `samePreset` needs the same kind too (see `_isSameKind`).
   * @param rule - The rule
   * @param feature - The target feature (see `OsmWay.asFeature`)
   * @param sourceTags - The source feature's tags, after the data mapping
   * @return `true` if the rule's conditions on tags allow the two to be the same thing
   */
  protected _targetAgrees(rule: ConflationRule, feature: OsmFeature, sourceTags: Record<string, unknown>): boolean {
    if (!this._targetAllowed(rule.target, feature)) return false;

    for (const k of rule.sameKeys ?? []) {
      const sourceVal = sourceTags[k];
      if (sourceVal === undefined || sourceVal === null || sourceVal === '') return false;
      if (String(sourceVal) !== feature.tags[k]) return false;
    }
    return true;
  }


  /**
   * What kind of thing a source feature is: the preset that it would match if it were accepted,
   * which is the preset that its tags match after the data mapping.
   *
   * (This is the one place that says what a source feature is, in the target's terms. A dataset
   * with a schema of its own could answer here with the target presets that its own preset stands
   * for. See "What kind of thing a feature is" in `design/conflation-system.md`.)
   *
   * The answer is remembered for the feature (`_kinds`): finding a preset for a place is slow next
   * to the rest of matching a line, and the answer doesn't change when the OSM data does.
   * @param datum - The source feature
   * @param sourceTags - The source feature's tags, after the data mapping
   * @param geometry - The source feature's geometry
   * @param loc - Where the source feature is, as `[lon, lat]` (some presets are only for some places)
   * @return The preset; `null` if the tags don't say what the feature is (see `Preset.isGeneric`);
   *   `undefined` if there is no schema to ask, so kinds can't be compared at all
   */
  protected _sourceKind(datum: AbstractData, sourceTags: Record<string, unknown>, geometry: ConflationGeometry, loc: Vec2): Nullable<Preset> {
    const context = this.context;
    const schema = context.systems.schema;   // optional
    if (!schema) return undefined;

    if (this._kinds.has(datum)) return this._kinds.get(datum);

    const tags: OsmTags = {};
    for (const [k, v] of Object.entries(sourceTags)) {
      if (v === undefined || v === null || v === '') continue;
      tags[k] = String(v);
    }
    const preset = schema.matchTags(tags, geometry, loc);
    const kind = (preset && !preset.isGeneric()) ? preset : null;
    this._kinds.set(datum, kind);
    return kind;
  }


  /**
   * Whether a target feature is the same kind of thing as the source: the preset it matches and
   * the source's are the same kind (see `Preset.isSameKindAs`). So a source sidewalk is the same
   * kind as a sidewalk, a plain footway and a crossing, but not as a path or a cycleway.
   * Without a schema there are no kinds to compare, and every target passes.
   * @param sourceKind - The source's kind, from `_sourceKind`
   * @param feature - The target feature (see `OsmWay.asFeature`)
   * @param graph - The graph that the target is in
   * @return `true` if they're the same kind
   */
  protected _isSameKind(sourceKind: Nullable<Preset>, feature: OsmFeature, graph: Graph): boolean {
    const context = this.context;
    const schema = context.systems.schema;   // optional
    if (!schema || sourceKind === undefined) return true;
    if (!sourceKind) return false;

    const targetKind = schema.match(feature.entity, graph);
    return !!targetKind && sourceKind.isSameKindAs(targetKind);
  }


  /**
   * Whether OSM data is loaded at every one of some places, and in the editor: a tile's data is
   * merged a while after its request completes, and until then nothing there can be called new
   * (see `EditSystem.isDataMergedAt`).
   * Without an OSM service (tests, or a build without one), whatever is in the graph is all there is.
   * @param coords - World coordinates
   * @return `true` if loaded at all of them
   */
  protected _isLoaded(coords: Vec2[]): boolean {
    const context = this.context;
    const editor = context.systems.editor!;
    const osm = context.services.osm;

    if (!osm) return true;
    return editor.isDataMergedAt(coords);
  }


  /**
   * Matches a source LineString against target (OSM) features.
   * The segment index holds OSM ways; each one is resolved to the feature it represents
   * (`OsmWay.asFeature`), so an untagged multipolygon edge counts as its relation.
   *
   * The source is sampled at points along its length, and each sample (coverage box) is triaged on
   * its own: *matched* if some rule says a target feature is the same there (beside the line within
   * `sameDist`, heading the same way within `sameAngle`, and all the rule's conditions hold), and
   * *unmatched* otherwise. Consecutive boxes with the same status form runs.
   *
   * "Beside" is measured across the line: along the perpendicular to the segment that the sample is
   * on, to where the target crosses it. A target that's only ahead of the line's end, or behind its
   * start, is near the line but not beside it. That's something for the end to join, not a stretch
   * that's mapped. "Heading the same way" compares the target with that same segment, more loosely
   * where the line is bendy.
   * @param datum - The source feature
   * @param rules - The rules whose source geometry is 'line'
   * @param joins - The join rules whose source geometry is 'line'
   * @param sourceTags - The source feature's tags, after the data mapping
   * @param part - The source feature's geometry
   * @return The result
   */
  protected _conflateLine(
    datum: GeoJSONData,
    rules: ConflationRule[],
    joins: JoinRule[],
    sourceTags: Record<string, unknown>,
    part: GeometryPart
  ): ConflationResult {
    const context = this.context;
    const editor = context.systems.editor!;
    const rapid = context.systems.rapid!;

    const dataID = datum.dataID;
    const graph = editor.stable.graph!;

    // Rules whose source conditions this feature fails can't say "same" for it.
    // Nor can a join rule say what it joins. (These are the joins of its ends. What it joins where
    // it crosses it is asked when it's accepted: see `joinsAtCrossing`.)
    const active = rules.filter(rule => PropMatcher.matchAll(this._propMatchers(rule.source), sourceTags));
    const activeJoins = joins.filter(join => join.at !== 'crossing' && PropMatcher.matchAll(this._propMatchers(join.source), sourceTags));

    const lat = part.orig!.extent.center()[1];
    const metersPerWorld = 1 / geoMetersToWorld(1, lat);
    const queryMeters = Math.max(0, ...active.map(rule => rule.sameDist));
    const queryR = geoMetersToWorld(queryMeters, lat);

    // Samples are spaced by the smallest `sameDist`, so runs have that resolution.
    // Each query box reaches out to the largest `sameDist`, so every rule's targets are found.
    const spacing = Math.max(MIN_SAMPLE_METERS, Math.min(...rules.map(rule => rule.sameDist)));
    const boxes = part.computeCoverage(spacing);
    const source = part.world!.outer!;
    const sourceMeters = lineLength(source) * metersPerWorld;
    const dist = geomLineDistances(source);
    const window = geoMetersToWorld(spacing, lat);   // the stretch of the line that says how bendy it is, and which way an end is heading
    const distOf = (pos: { index: number; t: number }) => dist[pos.index] + pos.t * (dist[pos.index + 1] - dist[pos.index]);
    const endEpsilon = geoMetersToWorld(BOUNDARY_METERS, lat);   // this close to an end of the line is at it

    // Where OSM data isn't loaded all along the line, it can't be triaged yet. The stretches the user
    // already accepted or ignored still drop out (e.g. right after a session is restored), so what's
    // left of the line is its runs, and accepting it doesn't add the accepted stretches again.
    // Slivers are dropped as they are for a triaged line, below.
    if (!this._isLoaded(boxes.map(box => box.coord))) {
      const acted = rapid.actedRanges(dataID);
      if (!acted.length) {
        return { dataID: dataID, status: 'unknown', score: 0, partial: false, candidates: [] };
      }

      const total = dist.at(-1)!;
      const runs: LineRun[] = [];
      for (const piece of subtractRanges([0, 1], acted)) {
        if ((piece[1] - piece[0]) * sourceMeters < spacing) continue;
        const start = geomPositionAlong(source, dist, piece[0] * total);
        const end = geomPositionAlong(source, dist, piece[1] * total);
        const coords = subLine(source, start, end).map(coord => projWorldToWgs84(coord));
        runs.push({ status: 'unknown', range: piece, coords: coords });
      }
      this._makeRunData(datum, runs, sourceMeters);
      return { dataID: dataID, status: 'unknown', score: 0, partial: false, candidates: [], runs: runs };
    }

    // A line with no length (its points are all in one place) has no stretches to cut it into.
    // It's new, as a whole: accepting or ignoring it acts on the feature itself.
    if (!(sourceMeters > 0)) {
      return { dataID: dataID, status: 'unmatched', score: 0, partial: false, candidates: [] };
    }

    const nodeCoords = new Map<EntityID, Vec2>();
    const features = new Map<EntityID, OsmFeature | null>();   // by wayID; `null` if the way is missing
    const agrees = new Map<string, boolean>();                 // by `${ruleIndex}:${entityID}`
    const joinReaches = new Map<EntityID, number>();           // by feature entityID
    const sameKind = new Map<EntityID, boolean>();             // by feature entityID
    const allowedBySome = new Map<EntityID, boolean>();        // by feature entityID
    const wayCoords = new Map<EntityID, Vec2[] | null>();      // by wayID; `null` if a node of the way is missing
    let sourceKind: Nullable<Preset>;                          // what kind of thing the line is (see `_sourceKind`)..
    let hasSourceKind = false;                                 // ..worked out when a target first needs it
    const tallies = new Map<EntityID, FeatureTally>();         // by feature entityID
    const boxMatches: BoxMatch[] = [];
    const joinSearches: Vec2[] = [];                           // the ends of the line that looked for a join

    const coordOf = (nodeID: EntityID): Vec2 | undefined => {
      let coord = nodeCoords.get(nodeID);
      if (!coord) {
        const node = graph.hasEntity(nodeID);
        coord = node && graph.geometry(node).parts[0]?.world?.coords as Vec2 | undefined;  // A node should have a single world coord
        if (!coord) return undefined;
        nodeCoords.set(nodeID, coord);
      }
      return coord;
    };

    // Whether a point is past the end of a way, not beside it: the way's nearest point to it is its
    // first or last node, and the point is further past that node than it is off to the side.
    // `sameDist` is a tolerance to the side of a way. A way doesn't reach past its own end: if it did,
    // whatever begins where a way ends, as every piece of a network does, would have its first meters
    // "already mapped" (and a short piece all of it), by the piece before it.
    // (Looking across the line, in `hitsAt`, leaves out most of what's past an end. This is for what
    // it doesn't: a line that meets the end of a way at a slant still crosses the way's last
    // segment there, and a line that begins on a way's end node touches it.)
    // - A point as far to the side as past the end still counts as beside the way, so a line offset
    //   from a way joins its end on a diagonal, not with a jog to the side. That also shares out the
    //   outside of a corner where two ways meet: every point there is beside one of them.
    // - Where another way goes straight on from the end node, the point is beside that way instead.
    // - A line that begins or ends on the way's end node only touches it there (`atLineEnd`). A point
    //   in the middle of a line that's on such a node is still beside the way: the line runs along it.
    const isPastEndOf = (wayID: EntityID, coord: Vec2, atLineEnd: boolean): boolean => {
      let coords = wayCoords.get(wayID);
      if (coords === undefined) {
        const way = graph.hasEntity(wayID) as OsmWay | undefined;
        const found = (way && !way.isClosed() && way.nodes.length >= 2) ? way.nodes.map(nodeID => coordOf(nodeID)) : [];
        coords = (found.length && found.every(c => c)) ? found as Vec2[] : null;
        wayCoords.set(wayID, coords);
      }
      if (!coords) return false;

      const closest = vecProject(coord, coords);
      if (!closest) return false;
      const n = coords.length;
      // (Within a millimeter: world coordinates are large, so a point on the node projects a hair off it.)
      const isAt = (c: Vec2) => vecLength(closest.point, c) * metersPerWorld < 0.001;
      const [a, b] = (closest.index === 1 && isAt(coords[0])) ? [coords[0], coords[1]]
        : (closest.index === n - 1 && isAt(coords[n - 1])) ? [coords[n - 1], coords[n - 2]]
        : [undefined, undefined];
      if (!a || !b) return false;

      // How far past the end node the point is, along the way's last segment, and how far to the side
      const ab = vecSubtract(a, b);
      const abLength = Math.sqrt(vecDot(ab, ab));
      const ap = vecSubtract(coord, a);
      const pastMeters = vecDot(ap, ab) / abLength * metersPerWorld;
      const sideMeters = Math.abs(ap[0] * ab[1] - ap[1] * ab[0]) / abLength * metersPerWorld;
      if (pastMeters > sideMeters) return true;

      return atLineEnd && vecLength(coord, a) * metersPerWorld <= BOUNDARY_METERS;
    };

    const featureOf = (wayID: EntityID): OsmFeature | null => {
      let feature = features.get(wayID);
      if (feature === undefined) {
        const way = graph.hasEntity(wayID) as OsmWay | undefined;
        feature = way?.asFeature(graph) ?? null;
        features.set(wayID, feature);
      }
      return feature;
    };

    // How far an end of the line may be from this target and still join it: the largest `joinDist`
    // of the join rules that allow the target, or -1 if none does (cached).
    const joinReach = (feature: OsmFeature): number => {
      const entityID = feature.entity.id;
      let reach = joinReaches.get(entityID);
      if (reach === undefined) {
        reach = Math.max(-1, ...activeJoins.filter(join => this._targetAllowed(join.target, feature)).map(join => join.joinDist));
        joinReaches.set(entityID, reach);
      }
      return reach;
    };

    // Whether this target's tags let the rule `active[r]` say it's the same thing as the line: the
    // rule's target conditions and `sameKeys` (cached).
    const ruleAgrees = (r: number, feature: OsmFeature): boolean => {
      const key = `${r}:${feature.entity.id}`;
      let ok = agrees.get(key);
      if (ok === undefined) {
        ok = this._targetAgrees(active[r], feature, sourceTags);
        agrees.set(key, ok);
      }
      return ok;
    };

    // Whether the rule `active[r]` allows this target to be the same thing as the line: all of the
    // above, and the same kind of thing if the rule has `samePreset` (cached).
    const ruleAllows = (r: number, feature: OsmFeature): boolean => {
      if (!ruleAgrees(r, feature)) return false;
      if (!active[r].samePreset) return true;

      const entityID = feature.entity.id;
      let ok = sameKind.get(entityID);
      if (ok === undefined) {
        if (!hasSourceKind) {
          sourceKind = this._sourceKind(datum, sourceTags, 'line', part.orig!.extent.center());
          hasSourceKind = true;
        }
        ok = this._isSameKind(sourceKind, feature, graph);
        sameKind.set(entityID, ok);
      }
      return ok;
    };

    // Whether any rule allows this target to be the same thing as the line (cached).
    const someRuleAllows = (feature: OsmFeature): boolean => {
      const entityID = feature.entity.id;
      let ok = allowedBySome.get(entityID);
      if (ok === undefined) {
        ok = active.some((rule, r) => ruleAllows(r, feature));
        allowedBySome.set(entityID, ok);
      }
      return ok;
    };

    // For each target feature that some rule says is the same at a position on the source line,
    // finds its closest segment there.
    // A target is the same where it's beside the line: it crosses the perpendicular to the line
    // through the position, within `sameDist`. (Not: anywhere within `sameDist` of the position.
    // That reaches ahead of a line's end too, where a way that the line is about to meet would
    // count as the line itself, and the last `sameDist` of the line as already mapped.)
    // The line's direction at the position is that of the segment it's on (of both segments, on a
    // vertex): what's drawn there, not an average over a stretch of the line.
    const hitsAt = (pos: LinePosition): Map<EntityID, BoxHit> => {
      const coord = pos.coord;
      const d = distOf(pos);
      const local = localAt(pos);    // the directions of the line's own segments there
      const bend = bendAt(d);        // how much the line's direction changes around the position, in degrees
      const atLineEnd = d <= endEpsilon || d >= dist.at(-1)! - endEpsilon;
      const best = new Map<EntityID, BoxHit>();
      const query = {
        minX: coord[0] - queryR, minY: coord[1] - queryR,
        maxX: coord[0] + queryR, maxY: coord[1] + queryR
      };
      const segments = active.length ? editor.segmentsInBox(query, graph) : [];
      const pastEnd = new Map<EntityID, boolean>();   // by wayID, for this position

      for (const seg of segments) {
        const wayID = seg.wayID;

        const feature = featureOf(wayID);
        if (!feature) continue;

        // Most of what's near a line is something that no rule allows, like the street beside a
        // sidewalk. That's known from its tags, before any geometry.
        if (!someRuleAllows(feature)) continue;

        const a = coordOf(seg.edge[0]);
        const b = coordOf(seg.edge[1]);
        if (!a || !b) continue;

        // A way doesn't reach past its own end (see `isPastEndOf`).
        let isPast = pastEnd.get(wayID);
        if (isPast === undefined) {
          isPast = isPastEndOf(wayID, coord, atLineEnd);
          pastEnd.set(wayID, isPast);
        }
        if (isPast) continue;

        const entityID = feature.entity.id;
        const segmentAngle = vecAngle(a, b);
        const angle = Math.min(...local.map(dir => headingDiff(dir, segmentAngle)));
        const beside = Math.min(...local.map(dir => distanceBeside(coord, dir, a, b))) * metersPerWorld;
        let around: number | undefined;        // in any direction, worked out if a rule needs it

        for (let r = 0; r < active.length; r++) {
          const rule = active[r];
          if (!ruleAllows(r, feature)) continue;

          // A stub (a source line under `STUB_METERS`) has no direction worth comparing, so it is
          // judged by distance only, in any direction. Many datasets are split into short edges at
          // every junction. A longer short line keeps the angle test: a 2 m connector that meets a
          // sidewalk at a right angle isn't that sidewalk.
          // Where the line is bendy, the one segment a position is on says less about which way the
          // line is going: at a corner, in a curve drawn with a few long segments, or on a segment of
          // a few centimeters that points somewhere else. A target that follows the same bend can't
          // be within `sameAngle` of it. So the limit is wider there, and the distance, across the
          // line, is what's left to tell them apart.
          const isStub = isStubFor(rule);
          const sameAngle = rule.sameAngle ?? DEFAULT_MAX_ANGLE;
          const maxAngle = (bend > sameAngle) ? Math.min(90, BENDY_ANGLE_FACTOR * sameAngle) : sameAngle;
          let distance = beside;
          if (isStub) {
            around ??= (vecProject(coord, [a, b])?.distance ?? Infinity) * metersPerWorld;
            distance = around;
          }
          if (distance > rule.sameDist || (!isStub && angle > maxAngle)) continue;

          const prev = best.get(entityID);
          if (!prev || distance < prev.distance) {
            best.set(entityID, { entityID: entityID, wayID: wayID, distance: distance, angle: angle });
          }
        }
      }
      return best;
    };

    // Triages a position on the line by its best target features there.
    const matchOf = (pos: LinePosition, best: Map<EntityID, BoxHit>): BoxMatch => {
      const hits = [...best.values()];
      const status: ConflationStatus = hits.length ? 'matched' : 'unmatched';
      hits.sort((a, b) => a.distance - b.distance);
      return {
        coord: pos.coord,
        status: status,
        entityIDs: hits.map(h => h.entityID),
        wayIDs: hits.map(h => h.wayID),
        headings: active.every(isStubFor) ? [] : localAt(pos)
      };
    };

    // Whether the line is a stub for a rule: too short to have a direction (see `hitsAt`).
    const isStubFor = (rule: ConflationRule): boolean => sourceMeters < Math.min(rule.sameDist, STUB_METERS);

    // How bendy the line is around a distance along it: the most that the directions of two of its
    // segments differ, among the segments within half a window either side, in degrees (0–90).
    const bendAt = (d: number): number => {
      const lo = d - window / 2;
      const hi = d + window / 2;
      const dirs: number[] = [];
      for (let i = 0; i + 1 < source.length; i++) {
        if (dist[i + 1] > dist[i] && dist[i] < hi && dist[i + 1] > lo) dirs.push(vecAngle(source[i], source[i + 1]));
      }
      let bend = 0;
      for (let i = 0; i < dirs.length; i++) {
        for (let j = i + 1; j < dirs.length; j++) {
          bend = Math.max(bend, headingDiff(dirs[i], dirs[j]));
        }
      }
      return bend;
    };

    // The directions of the line's own segments at a position: the one it's on, or both where it's on
    // a vertex (within the precision that boundaries are found to).
    const localAt = (pos: { index: number; t: number }): number[] => {
      const i = pos.index;
      const length = dist[i + 1] - dist[i];
      const segments = [i];
      if (pos.t * length <= endEpsilon && i > 0) segments.push(i - 1);
      if ((1 - pos.t) * length <= endEpsilon && i + 2 < source.length) segments.push(i + 1);
      const dirs = segments.filter(k => dist[k + 1] > dist[k]).map(k => vecAngle(source[k], source[k + 1]));   // (a segment with no length has no direction)
      return dirs.length ? dirs : [vecAngle(source[i], source[i + 1])];
    };

    // A line end that isn't next to an already-mapped stretch can still join a target line that some
    // join rule allows, within that rule's `joinDist` and at any angle. This is how an accepted
    // crossing connects to the sidewalks at its ends. The join rules aren't the rules for being the
    // same thing: a line may end at something that it isn't (a sidewalk at a path, or at steps), and
    // not at just anything (a stream that it ends beside).
    //
    // An existing node in reach is joined before a new one is made:
    // - Of the nodes in reach, the best is the nearest, where a node counts as further away the more
    //   it's off the way the end is heading (`joinCost`). So a node just ahead of the end is chosen
    //   before a junction that's further off to the side.
    // - A junction (a node of two or more OSM ways), or the end of a way within snapping distance, is
    //   where ways meet. If that's the best node, it's joined, even when a way is closer: a line that
    //   ends near where a crossing meets a sidewalk should connect there, not with a new node on the
    //   crossing beside it. And a line that ends where another line ends continues it.
    // - Any other node is only a vertex of one way. It's joined if it's about as near as the point
    //   straight across on the closest way (within snapping distance, by the same measure): the end
    //   isn't bent a few meters to the side to reach a vertex that says nothing about where ways meet.
    //   Otherwise the end joins a junction in reach, if there is one, or else that point straight across.
    const endJoinMeters = Math.max(0, ...activeJoins.map(join => join.joinDist));

    // How far away a point is, for an end at `coord` to join it: its distance in meters, counted for
    // more the further it is off the direction that the line leaves in there (`outward`). Straight
    // ahead it's the distance itself, straight to the side twice that, and straight behind three times.
    const joinCostFrom = (coord: Vec2, outward: number) => (point: Vec2): number => {
      const meters = vecLength(coord, point) * metersPerWorld;
      if (meters < 0.001) return 0;   // on the end itself: no direction to compare
      let off = Math.abs(vecAngle(coord, point) - outward) % (2 * Math.PI);
      if (off > Math.PI) off = 2 * Math.PI - off;
      return meters * (1 + off / (Math.PI / 2));
    };

    // An end joins what the line arrives at, not what it runs along. The join rules let a line end at
    // something that it isn't, and a line can also run beside something like that: a sidewalk drawn
    // along a shared path that OSM has as a `cycleway`. That sidewalk is new (no rule says it's the
    // path), and its ends are within reach of the path all the same. Joined there, each piece of it
    // would be tied to the path at both ends.
    // So an end doesn't join a way that runs along the line there: beside the end, within reach,
    // and heading the same way. It's the test that says where a target is the same (`hitsAt`), with
    // the join's reach for the distance, and asked of every way the end may join. (A way that is
    // the same as the line and runs along its end never gets here: the end is already mapped, and
    // isn't looking. One that's further off than `sameDist` does: the sidewalk across the verge.)
    // Returns the ways (of the segments around an end) that run along the line there.
    const waysAlong = (which: 'start' | 'end', segments: Segment[]): Set<EntityID> => {
      const along = new Set<EntityID>();
      const endPos = geomPositionAlong(source, dist, (which === 'start') ? 0 : dist.at(-1)!);
      const coord = endPos.coord;
      const local = localAt(endPos);
      const sameAngle = active.length ? Math.max(...active.map(rule => rule.sameAngle ?? DEFAULT_MAX_ANGLE)) : DEFAULT_MAX_ANGLE;
      const maxAngle = (bendAt(distOf(endPos)) > sameAngle) ? Math.min(90, BENDY_ANGLE_FACTOR * sameAngle) : sameAngle;
      const isStub = sourceMeters < STUB_METERS;   // no direction worth comparing: by distance only, as in `hitsAt`

      for (const seg of segments) {
        const wayID = seg.wayID;
        if (along.has(wayID)) continue;

        const feature = featureOf(wayID);
        if (feature?.geometry !== 'line') continue;
        const reach = joinReach(feature);
        if (reach < 0) continue;

        const a = coordOf(seg.edge[0]);
        const b = coordOf(seg.edge[1]);
        if (!a || !b) continue;
        if (isPastEndOf(wayID, coord, true)) continue;   // the line ends at the way's end, or goes on from it

        if (isStub) {
          const around = (vecProject(coord, [a, b])?.distance ?? Infinity) * metersPerWorld;
          if (around <= reach) along.add(wayID);
        } else {
          const segmentAngle = vecAngle(a, b);
          const angle = Math.min(...local.map(dir => headingDiff(dir, segmentAngle)));
          const beside = Math.min(...local.map(dir => distanceBeside(coord, dir, a, b))) * metersPerWorld;
          if (beside <= reach && angle <= maxAngle) along.add(wayID);
        }
      }
      return along;
    };

    const endJoinAt = (which: 'start' | 'end'): JoinPoint | undefined => {
      if (endJoinMeters <= 0) return undefined;
      const coord = (which === 'start') ? source[0] : source.at(-1)!;
      const r = geoMetersToWorld(endJoinMeters, lat);
      const query = { minX: coord[0] - r, minY: coord[1] - r, maxX: coord[0] + r, maxY: coord[1] + r };

      const heading = geomHeadingAlong(source, dist, (which === 'start') ? 0 : dist.at(-1)!, window);
      const outward = (which === 'start') ? heading + Math.PI : heading;
      const joinCost = joinCostFrom(coord, outward);

      const segments = editor.segmentsInBox(query, graph);
      const along = waysAlong(which, segments);

      interface NodeChoice { join: JoinPoint; cost: number; isMeeting: boolean; }
      let bestNode: NodeChoice | undefined;      // of every node in reach
      let bestMeeting: NodeChoice | undefined;   // of the nodes where ways meet
      let bestWayID: EntityID | undefined;
      let bestDistance = Infinity;
      for (const seg of segments) {
        const feature = featureOf(seg.wayID);
        if (feature?.geometry !== 'line') continue;
        if (along.has(seg.wayID)) continue;

        const a = coordOf(seg.edge[0]);
        const b = coordOf(seg.edge[1]);
        if (!a || !b) continue;

        // The segment's nodes
        for (const [nodeID, nodeCoord] of [[seg.edge[0], a], [seg.edge[1], b]] as const) {
          const distance = vecLength(coord, nodeCoord) * metersPerWorld;
          if (distance > joinReach(feature)) continue;
          const cost = joinCost(nodeCoord);
          if (bestNode && bestMeeting && cost >= bestNode.cost && cost >= bestMeeting.cost) continue;
          const node = graph.hasEntity(nodeID);
          if (!node) continue;
          const way = graph.hasEntity(seg.wayID) as OsmWay | undefined;
          const isWayEnd = !!way && !way.isClosed() && (way.first() === nodeID || way.last() === nodeID);
          const isJunction = graph.parentWays(node).length >= 2;
          const isMeeting = isJunction || (isWayEnd && distance <= JOIN_SNAP_METERS);

          const choice: NodeChoice = { join: { wayID: seg.wayID, coord: nodeCoord, nodeID: nodeID }, cost: cost, isMeeting: isMeeting };
          if (!bestNode || cost < bestNode.cost || (cost === bestNode.cost && isMeeting && !bestNode.isMeeting)) bestNode = choice;
          if (isMeeting && (!bestMeeting || cost < bestMeeting.cost)) bestMeeting = choice;
        }

        const distance = (vecProject(coord, [a, b])?.distance ?? Infinity) * metersPerWorld;
        if (distance >= bestDistance) continue;
        if (distance > joinReach(feature)) continue;

        bestDistance = distance;
        bestWayID = seg.wayID;
      }

      const across = this._joinPoint(bestWayID, coord, graph, coordOf, metersPerWorld);
      if (!bestNode) return across;
      if (bestNode.isMeeting || !across) return bestNode.join;
      if (bestNode.cost - joinCost(across.coord) <= JOIN_SNAP_METERS) return bestNode.join;
      return bestMeeting?.join ?? across;
    };

    // Where a run meets an already-mapped stretch (a cut), it joins the way that matched there: at
    // the point straight across, or at a node of the way within snapping distance of that point
    // (`_joinPoint`). An existing node comes first here too: if that would make a new node, and a
    // junction of that way is in reach of the cut (as far as an end of the line may be from that way
    // to join it, by the join rules), the run joins the junction. Typically a sidewalk
    // that turns a corner beside the first meters of a crossing: it's cut there, and would join the
    // crossing a meter from where the crossing meets the sidewalk that's mapped.
    // A junction is a node that another way the run could join shares: not where the way crosses a
    // street, which is a node of both too. Of several, the one the run is heading for (`joinCostFrom`).
    // And not one behind the cut, back along the run itself: joining that would fold a short run
    // onto its own far end.
    const cutJoinAt = (wayID: EntityID | undefined, pos: LinePosition, which: 'start' | 'end'): JoinPoint | undefined => {
      const coord = positionOf(source, pos);
      const across = this._joinPoint(wayID, coord, graph, coordOf, metersPerWorld);
      if (!wayID || !across || across.nodeID) return across;

      const way = graph.hasEntity(wayID) as OsmWay | undefined;
      const feature = featureOf(wayID);
      if (!way || !feature) return across;

      const reach = joinReach(feature);
      const heading = geomHeadingAlong(source, dist, distOf(pos), window);
      const joinCost = joinCostFrom(coord, (which === 'start') ? heading + Math.PI : heading);

      let best: JoinPoint | undefined;
      let bestCost = Infinity;
      for (const nodeID of new Set(way.nodes)) {
        const nodeCoord = coordOf(nodeID);
        const meters = nodeCoord ? vecLength(coord, nodeCoord) * metersPerWorld : Infinity;
        if (!nodeCoord || meters > reach) continue;

        const node = graph.hasEntity(nodeID);
        const isJunction = !!node && graph.parentWays(node).some(other => {
          const otherFeature = (other.id !== wayID) ? featureOf(other.id) : null;
          return otherFeature?.geometry === 'line' && joinReach(otherFeature) >= 0;
        });
        if (!isJunction) continue;

        const cost = joinCost(nodeCoord);
        if (cost > 2 * meters) continue;   // more than 90° off the way the run is heading: behind the cut
        if (cost < bestCost) {
          bestCost = cost;
          best = { wayID: wayID, coord: nodeCoord, nodeID: nodeID };
        }
      }
      if (!best) return across;

      joinSearches.push(coord);   // (it looked around, and what it found is why it doesn't join straight across)
      return best;
    };

    // The OSM way that already runs between a line's two joins, if both are on one segment of it (each
    // at one of the segment's two nodes, or a new node between them), and the line is beside that
    // segment all along (within the rules' `sameDist`). A line like that stands for the stretch of the way between its joins:
    // accepted with both, it would be a second way between two nodes that are already connected.
    const segmentBetween = (coords: Vec2[], startJoin: JoinPoint, endJoin: JoinPoint): EntityID | undefined => {
      const startIDs = startJoin.nodeID ? [startJoin.nodeID] : (startJoin.edge ?? []);   // the node it's at, or the two it's between
      const endIDs = endJoin.nodeID ? [endJoin.nodeID] : (endJoin.edge ?? []);
      if (!startIDs.length || !endIDs.length) return undefined;
      if (startJoin.nodeID && startJoin.nodeID === endJoin.nodeID) return undefined;      // one node isn't a segment

      let wayID: EntityID | undefined;
      if (startJoin.nodeID && endJoin.nodeID) {            // two nodes: next to each other in some way
        const startID = startJoin.nodeID;
        const endID = endJoin.nodeID;
        const startNode = graph.hasEntity(startID);
        wayID = startNode && graph.parentWays(startNode).find(w => w.isAdjacent(startID, endID) && featureOf(w.id)?.geometry === 'line')?.id;
      } else if (startJoin.nodeID || endJoin.nodeID) {     // a node, and a new node on a segment that ends at it
        const [atNode, onEdge] = startJoin.nodeID ? [startJoin, endJoin] : [endJoin, startJoin];
        if (onEdge.edge!.includes(atNode.nodeID!)) wayID = onEdge.wayID;
      } else if (startIDs.every(nodeID => endIDs.includes(nodeID))) {   // two new nodes on the same segment
        wayID = startJoin.wayID;
      }
      if (!wayID) return undefined;

      // Only a way whose tags some rule would take for the line's: a line may join a way that it
      // could never be (a sidewalk beside a short path, with an end at each end of it).
      const feature = featureOf(wayID);
      if (!feature || !active.some((rule, r) => ruleAgrees(r, feature))) return undefined;

      const segment = [startJoin.coord, endJoin.coord];
      const isInReach = coords.every(c => (vecProject(c, segment)?.distance ?? Infinity) * metersPerWorld <= queryMeters);
      return isInReach ? wayID : undefined;
    };

    for (const box of boxes) {
      const best = hitsAt(box);

      // Tally the candidates, then triage the box by its best target features.
      for (const h of best.values()) {
        const tally = tallies.get(h.entityID) ?? { count: 0, distance: 0, angle: 0, wayIDs: new Set<EntityID>() };
        tally.count++;
        tally.distance += h.distance;
        tally.angle += h.angle;
        tally.wayIDs.add(h.wayID);
        tallies.set(h.entityID, tally);
      }
      boxMatches.push(matchOf(box, best));
    }

    // A line whose two ends would join one existing node, with nothing of the line left between the
    // joins, adds nothing there. Either it passes the node, with both ends in reach of it: a short
    // connector where this dataset draws out a corner that OSM has as one junction. Or all of it is
    // within snapping distance of the node: a segment of a few centimeters where lines meet. Both are
    // that node, already mapped. (A line with just one end at the node leaves from it, and is new:
    // it keeps that end's join, see the runs below.)
    // The same goes for a line whose ends would join the two nodes of one segment of an OSM way,
    // within reach of that segment all along (`segmentBetween`): it's that segment, already mapped,
    // unless just one of its ends is at its node.
    if (source.length >= 2 && boxMatches.every(match => match.status === 'unmatched')) {
      const startJoin = endJoinAt('start');
      const endJoin = endJoinAt('end');
      if (startJoin?.nodeID && endJoin?.nodeID) {
        const startMeters = vecLength(startJoin.coord, source[0]) * metersPerWorld;
        const endMeters = vecLength(endJoin.coord, source.at(-1)!) * metersPerWorld;
        const isAtStart = startMeters <= JOIN_SNAP_METERS;
        const isAtEnd = endMeters <= JOIN_SNAP_METERS;

        let mappedAs: EntityID | undefined;   // the way that the line is already mapped as
        if (startJoin.nodeID === endJoin.nodeID) {
          const from = lineLength(source) - cutDistance([...source].reverse(), startJoin.coord);
          const to = cutDistance(source, endJoin.coord);
          if ((to - from) * metersPerWorld < BOUNDARY_METERS) mappedAs = startJoin.wayID;
        } else {
          mappedAs = segmentBetween(source, startJoin, endJoin);
        }

        if (mappedAs && isAtStart === isAtEnd) {
          const wayID = mappedAs;
          const entityID = featureOf(wayID)?.entity.id ?? wayID;
          for (const match of boxMatches) {
            match.status = 'matched';
            match.entityIDs = [entityID];
            match.wayIDs = [wayID];
          }
          tallies.set(entityID, { count: boxMatches.length, distance: (startMeters + endMeters) / 2 * boxMatches.length, angle: 0, wayIDs: new Set<EntityID>([wayID]) });
          joinSearches.push(source[0], source.at(-1)!);   // what its two ends found is why it's already mapped
        }
      }
    }

    // Score: the share of boxes that are already mapped.
    const n = boxMatches.length;
    const score = n ? boxMatches.filter(bm => bm.status === 'matched').length / n : 0;

    // Candidates, with their measures.
    const candidates: ConflationCandidate[] = [];
    for (const [entityID, tally] of tallies) {
      const count = tally.count;
      const intersects = [...tally.wayIDs].some(wayID => {
        const wayCoords = (graph.hasEntity(wayID) as OsmWay | undefined)?.nodes
          .map(nodeID => coordOf(nodeID))
          .filter((c): c is Vec2 => !!c) ?? [];
        return geomPathIntersections(source, wayCoords).length > 0;
      });

      candidates.push({
        entityID: entityID,
        score: n ? count / n : 0,
        measures: {
          distance: tally.distance / count,
          angle: tally.angle / count,
          overlap: count / n,
          intersects: intersects,
          tags: true
        }
      });
    }
    candidates.sort((a, b) => b.score - a.score);

    // Samples are a spacing apart, so where the status changes between two of them, find where it
    // changes more precisely: test points in between, halving the gap until it is under BOUNDARY_METERS.
    // Each boundary is on the already-mapped side, if there is one, so that a run that isn't mapped
    // reaches exactly to where the mapped stretch ends, and joins it there.
    const found = new Map<number, RunBoundary>();   // by the index of the sample before the boundary
    const boundaryAfter = (i: number): RunBoundary => {
      let boundary = found.get(i);
      if (boundary) return boundary;

      const beforeStatus = boxMatches[i].status;
      const afterStatus = boxMatches[i + 1].status;
      let lo = distOf(boxes[i]);
      let hi = distOf(boxes[i + 1]);
      let loMatch = boxMatches[i];
      let hiMatch = boxMatches[i + 1];

      while ((hi - lo) * metersPerWorld > BOUNDARY_METERS) {
        const mid = (lo + hi) / 2;
        const pos = geomPositionAlong(source, dist, mid);
        const match = matchOf(pos, hitsAt(pos));
        if (match.status === beforeStatus) {
          lo = mid;
          loMatch = match;
        } else {
          hi = mid;
          hiMatch = match;
        }
      }

      if (beforeStatus === 'matched') {
        boundary = { pos: geomPositionAlong(source, dist, lo), match: loMatch };
      } else if (afterStatus === 'matched') {
        boundary = { pos: geomPositionAlong(source, dist, hi), match: hiMatch };
      } else {
        boundary = { pos: geomPositionAlong(source, dist, (lo + hi) / 2) };
      }
      found.set(i, boundary);
      return boundary;
    };

    // Runs. A stretch is measured between its boundaries, not between its samples: one sample that
    // didn't match can stand for a few centimeters at the end of the line, or for several meters.
    const total = dist.at(-1)!;
    const lengthOf = (range: BoxRange): number => {
      const start = (range.start > 0) ? distOf(boundaryAfter(range.start - 1).pos) : 0;
      const end = (range.end < boxes.length - 1) ? distOf(boundaryAfter(range.end).pos) : total;
      return (end - start) * metersPerWorld;
    };
    const ranges = this._lineRanges(boxMatches, lengthOf, spacing);
    for (const range of ranges) {
      for (let i = range.start; i <= range.end; i++) {
        if (boxMatches[i].status !== range.status) boxMatches[i].absorbed = true;
      }
    }
    const boundaries = ranges.slice(0, -1).map(range => boundaryAfter(range.end));   // `boundaries[i]` is between `ranges[i]` and `ranges[i + 1]`

    const toWgs84 = (coords: Vec2[]) => coords.map(coord => projWorldToWgs84(coord));
    const lineWayOf = (match: BoxMatch | undefined): EntityID | undefined =>
      match?.wayIDs.find(wayID => features.get(wayID)?.geometry === 'line');

    // The stretches of the line that the user already accepted or ignored are left out of the runs,
    // so they drop out even when the line matches again afterward (it now matches what was accepted).
    // A run cut this way doesn't join anything where it was cut, and a sliver left over shorter than
    // the sample spacing is dropped, like the short runs in `_lineRanges`.
    const fracOf = (pos: { index: number; t: number }) => (total > 0 ? distOf(pos) / total : 0);
    const acted = rapid.actedRanges(dataID);

    // Marks the samples in a stretch that a join cuts off (between two distances along the line).
    const markCutOff = (from: number, to: number): void => {
      boxes.forEach((box, i) => {
        const d = distOf(box);
        if (d >= from && d <= to && boxMatches[i].status === 'unmatched') {
          boxMatches[i].absorbed = true;
        }
      });
    };

    const runs: LineRun[] = [];
    const slivers: Array<[number, number]> = [];
    ranges.forEach((range, i) => {
      const prev = ranges[i - 1];
      const next = ranges[i + 1];
      const start = boundaries[i - 1]?.pos ?? boxes[range.start];
      const end = boundaries[i]?.pos ?? boxes[range.end];
      const whole: [number, number] = [fracOf(start), fracOf(end)];

      for (const piece of subtractRanges(whole, acted)) {
        const isStart = piece[0] === whole[0];
        const isEnd = piece[1] === whole[1];
        const pieceMeters = (piece[1] - piece[0]) * total * metersPerWorld;
        // A stretch shorter than the boundaries' precision is a sliver too, even a whole one: e.g. where
        // only a line's first sample matches, the boundary can land right on it, for a run of no length,
        // whose piece ID can't be parsed back (bug hunt 2, item 24). The line itself always stays.
        const isLine = piece[0] === 0 && piece[1] === 1;
        const isTiny = !isLine && pieceMeters < BOUNDARY_METERS;
        if (isTiny || (!(isStart && isEnd) && pieceMeters < spacing)) {
          slivers.push(piece);
          continue;
        }

        const pieceStart = isStart ? start : geomPositionAlong(source, dist, piece[0] * total);
        const pieceEnd = isEnd ? end : geomPositionAlong(source, dist, piece[1] * total);
        if (range.status === 'matched') {
          runs.push({ status: range.status, range: piece, coords: toWgs84(subLine(source, pieceStart, pieceEnd)) });
          continue;
        }

        // A run that isn't already mapped reaches to where a neighboring already-mapped stretch ends,
        // and joins the OSM way that matched there (if that way is a line, not an area's edge).
        let coords = subLine(source, pieceStart, pieceEnd);
        const run: LineRun = { status: range.status, range: piece, coords: [] };

        if (isStart && prev?.status === 'matched') {
          run.startJoin = cutJoinAt(lineWayOf(boundaries[i - 1].match), start, 'start');
        } else if (isStart && !prev) {
          run.startJoin = endJoinAt('start');
          joinSearches.push(source[0]);
        }
        if (isEnd && next?.status === 'matched') {
          run.endJoin = cutJoinAt(lineWayOf(boundaries[i].match), end, 'end');
        } else if (isEnd && !next) {
          run.endJoin = endJoinAt('end');
          joinSearches.push(source.at(-1)!);
        }

        // The two joins can't use up the line between them: e.g. a short line with one junction in reach
        // of both its ends, or a line whose far end is the nearest thing to its near end. Accepting that
        // would add a loop, or nothing at all. The end farther from what it joins gives up its join.
        // So does a whole line whose ends both join one segment of a way, within reach of it all along
        // (`segmentBetween`): with both joins it would be a second way along that segment.
        if (run.startJoin && run.endJoin) {
          const from = lineLength(coords) - cutDistance([...coords].reverse(), run.startJoin.coord);
          const to = cutDistance(coords, run.endJoin.coord);
          const isWholeLine = isStart && isEnd && !prev && !next;
          if ((to - from) * metersPerWorld < BOUNDARY_METERS || (isWholeLine && segmentBetween(coords, run.startJoin, run.endJoin))) {
            if (vecLength(coords[0], run.startJoin.coord) > vecLength(coords.at(-1)!, run.endJoin.coord)) {
              delete run.startJoin;
            } else {
              delete run.endJoin;
            }
          }
        }

        // Trim the run to its joins: it ends at the point on the source line nearest each join.
        // The extension above, or a join that snapped to a nearby node, can otherwise leave the run
        // reaching past where it connects (e.g. around a corner), which would add a hook on accept.
        // What a join cuts off stays in the run's range, and is kept to be drawn: it's the part of the
        // line that won't be added. Its samples aren't offered as new, whatever they matched.
        if (run.endJoin) {
          const kept = trimEnd(coords, run.endJoin.coord);
          const cutOff = cutOffOf(coords, kept);
          if (cutOff && lineLength(cutOff) * metersPerWorld >= BOUNDARY_METERS) {
            run.cutOffEnd = toWgs84(cutOff);
            markCutOff(distOf(pieceStart) + lineLength(kept) + endEpsilon, distOf(pieceEnd) + endEpsilon);
          }
          coords = kept;
        }
        if (run.startJoin) {
          const reversed = [...coords].reverse();
          const kept = trimStart(coords, run.startJoin.coord);
          const cutOff = cutOffOf(reversed, [...kept].reverse());
          if (kept !== coords && cutOff && lineLength(cutOff) * metersPerWorld >= BOUNDARY_METERS) {
            run.cutOffStart = toWgs84(cutOff.reverse());
            markCutOff(distOf(pieceStart) - endEpsilon, distOf(pieceStart) + lineLength(cutOff) - endEpsilon);
          }
          coords = kept;
        }
        run.coords = toWgs84(coords);
        runs.push(run);
      }
    });

    // A dropped sliver is never offered, so acting on every run would leave it as a gap between the
    // acted ranges, and the line would never count as acted on (`RapidSystem.isAcceptedOrIgnored`).
    // So the run next to it takes it into its range, and acting on that run covers it too.
    absorbSlivers(runs, slivers);

    // Once the user has accepted or ignored part of a line, what's left to act on is its runs.
    // The samples outside them are in the stretches acted on, or in a sliver beside one that was
    // too short to offer. (A sample right where a run begins or ends still belongs to the run.)
    if (acted.length) {
      boxes.forEach((box, i) => {
        const at = fracOf(box);
        const isInRun = runs.some(run => at >= run.range[0] && at <= run.range[1]);
        if (!isInRun) boxMatches[i].acted = true;
      });
    }

    // Each run gets its own data element, so it can be drawn, selected, accepted and ignored on its own,
    // unless it's the source line itself (the whole line, with no joins to trim it to).
    // - A run that's the whole line but trimmed to its joins is accepted as trimmed, not as the source.
    // - An already-mapped run (drawn when the dataset shows them) acts on its own stretch, not the line.
    // Its id is the line's id and the stretch the run covers (see `pieceID`), so it is the same each time
    // it's computed from the same data, and accepting or ignoring it can be remembered across restarts.
    // The pieces go in their own cache, so they can be found by data ID like any other data.
    const isSource = runs.length === 1 && runs[0].range[0] === 0 && runs[0].range[1] === 1 &&
      !runs[0].startJoin && !runs[0].endJoin;
    if (!isSource) {
      this._makeRunData(datum, runs, sourceMeters);
    }

    // Triage what's left for the user to act on (all of it, if they've acted on all of it).
    const statuses = new Set<ConflationStatus>((runs.length ? runs : ranges).map(r => r.status));
    const status: ConflationStatus = statuses.has('unmatched') ? 'unmatched' : 'matched';

    return {
      dataID: dataID,
      status: status,
      score: score,
      partial: statuses.has('matched') && statuses.size > 1,
      candidates: candidates,
      boxes: boxMatches,
      queryRadius: queryR,
      joinRadius: geoMetersToWorld(endJoinMeters, lat),
      joinSearches: joinSearches,
      runs: runs
    };
  }


  /**
   * Gives each run of a line its own data element (`LineRun.datum`), and puts them in the cache for
   * pieces of the line's dataset, where they can be found by data ID like any other data.
   * @param datum - The source line
   * @param runs - Its runs, which get their `datum`
   * @param sourceMeters - The source line's length, in meters (see `pieceID`)
   */
  protected _makeRunData(datum: GeoJSONData, runs: LineRun[], sourceMeters: number): void {
    const context = this.context;
    const spatial = context.systems.spatial!;

    const dataID = datum.dataID;
    const pieces: GeoJSONData<ConflationRunProps>[] = [];
    for (const run of runs) {
      const [spatialID, localID] = splitDataID(pieceID(dataID, run.range, sourceMeters));
      run.datum = new GeoJSONData<ConflationRunProps>(context, {
        id: localID,
        spatialID: spatialID,
        datasetID: datum.props.datasetID,
        serviceID: datum.props.serviceID,
        sourceID: dataID,
        startJoin: run.startJoin,
        endJoin: run.endJoin,
        geojson: {
          type: 'Feature',
          properties: datum.properties,
          geometry: { type: 'LineString', coordinates: run.coords }
        }
      });
      pieces.push(run.datum);
    }
    if (pieces.length) {
      spatial.replaceData(splitDataID(dataID)[0] + PIECES_SUFFIX, pieces);
    }
  }


  /**
   * Groups consecutive boxes with the same status into ranges.
   * A stretch shorter than `minLength` that isn't already mapped, next to an already-mapped one,
   * is treated as already mapped. These are usually misalignment noise at the ends of a match,
   * and a gap that short is closed by the join of whatever continues from it.
   * @param boxMatches - Triage for each box
   * @param lengthOf - Returns the length of a range's stretch of the line, in meters
   * @param minLength - Minimum length of a stretch that isn't already mapped, in meters
   * @return The ranges, in order
   */
  protected _lineRanges(
    boxMatches: BoxMatch[],
    lengthOf: (range: BoxRange) => number,
    minLength: number
  ): BoxRange[] {
    const group = (statusOf: (i: number) => ConflationStatus): BoxRange[] => {
      const ranges: BoxRange[] = [];
      for (let i = 0; i < boxMatches.length; i++) {
        const status = statusOf(i);
        const last = ranges.at(-1);
        if (last?.status === status) {
          last.end = i;
        } else {
          ranges.push({ status: status, start: i, end: i });
        }
      }
      return ranges;
    };

    const ranges = group(i => boxMatches[i].status);
    if (ranges.length < 2) return ranges;

    const absorbed = new Set<number>();
    for (let r = 0; r < ranges.length; r++) {
      const range = ranges[r];
      if (range.status === 'matched') continue;
      const hasMatchedNeighbor = ranges[r - 1]?.status === 'matched' || ranges[r + 1]?.status === 'matched';
      if (!hasMatchedNeighbor) continue;

      if (lengthOf(range) < minLength) {
        for (let i = range.start; i <= range.end; i++) absorbed.add(i);
      }
    }

    if (!absorbed.size) return ranges;
    return group(i => (absorbed.has(i) ? 'matched' : boxMatches[i].status));
  }


  /**
   * Finds where a run's end should connect to an existing OSM way.
   * @param wayID - The OSM way that matched next to the run
   * @param coord - The run's endpoint, in world coordinates
   * @param graph - The graph the way belongs to
   * @param coordOf - Returns a node's world coordinate
   * @param metersPerWorld - Meters per world unit at this latitude
   * @return The join point, or `undefined` if the way can't be resolved
   */
  protected _joinPoint(
    wayID: EntityID | undefined,
    coord: Vec2,
    graph: Graph,
    coordOf: (nodeID: EntityID) => Vec2 | undefined,
    metersPerWorld: number
  ): JoinPoint | undefined {
    if (!wayID) return undefined;
    const way = graph.hasEntity(wayID) as OsmWay | undefined;
    if (!way) return undefined;

    const nodeIDs = way.nodes.filter(nodeID => !!coordOf(nodeID));
    const points = nodeIDs.map(nodeID => coordOf(nodeID)!);
    const closest = vecProject(coord, points);
    if (!closest) return undefined;

    const join: JoinPoint = { wayID: wayID, coord: closest.point };

    // `closest.index` is the index of the end of the closest segment. Of its two nodes, the nearer one
    // within snapping distance (on a short segment, both can be).
    let snapMeters = JOIN_SNAP_METERS;
    for (const i of [closest.index - 1, closest.index]) {
      const nodeCoord = points[i];
      const meters = nodeCoord ? vecLength(nodeCoord, closest.point) * metersPerWorld : Infinity;
      if (meters <= snapMeters) {
        snapMeters = meters;
        join.nodeID = nodeIDs[i];
        join.coord = nodeCoord;
      }
    }
    if (!join.nodeID) {   // no node close enough, so a new one goes on this segment
      join.edge = [nodeIDs[closest.index - 1], nodeIDs[closest.index]];
    }
    return join;
  }

}


/**
 * Returns how far to the side of a line a segment is: the distance from a point on the line to where
 * the segment crosses the perpendicular to the line through that point.
 * @param coord - The point on the line
 * @param heading - The line's direction there, in radians
 * @param a - One end of the segment
 * @param b - The other end of the segment
 * @return The distance, in the units of the coordinates, or `Infinity` if the segment doesn't cross the perpendicular
 */
function distanceBeside(coord: Vec2, heading: number, a: Vec2, b: Vec2): number {
  const nx = -Math.sin(heading);   // the perpendicular's direction
  const ny = Math.cos(heading);
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const denom = nx * dy - ny * dx;
  if (Math.abs(denom) < 1e-15) return Infinity;   // the segment runs along the perpendicular, or has no length

  // `coord + s * n = a + t * (b - a)`: `t` is how far along the segment, `s` how far along the perpendicular
  const wx = a[0] - coord[0];
  const wy = a[1] - coord[1];
  const t = (ny * wx - nx * wy) / denom;
  if (t < -1e-9 || t > 1 + 1e-9) return Infinity;   // (a hair past an end counts, so a crossing at a node isn't lost between two segments)
  return Math.abs((wx * dy - wy * dx) / denom);
}


/**
 * Difference between two line headings, ignoring direction.
 * @param a - Heading in radians
 * @param b - Heading in radians
 * @return Difference in degrees, 0–90
 */
function headingDiff(a: number, b: number): number {
  let d = Math.abs(a - b) % Math.PI;   // opposite directions count as the same heading
  if (d > Math.PI / 2) d = Math.PI - d;
  return d * 180 / Math.PI;
}


/**
 * Returns the point at a position along a line (a box center, or a run boundary).
 * @param source - The line, in world coordinates
 * @param pos - The position: a segment index, and how far along it
 * @return World coordinate
 */
function positionOf(source: Vec2[], pos: { index: number; t: number }): Vec2 {
  const a = source[pos.index];
  const b = source[pos.index + 1] ?? a;
  return vecInterp(a, b, pos.t);
}


/**
 * Cuts the stretch of a line between two positions along it (box centers, or run boundaries).
 * @param source - The line, in world coordinates
 * @param from - The position where the stretch starts
 * @param to - The position where the stretch ends
 * @return The sub-line, in world coordinates
 */
function subLine(source: Vec2[], from: { index: number; t: number }, to: { index: number; t: number }): Vec2[] {
  const coords: Vec2[] = [positionOf(source, from)];
  for (let i = from.index + 1; i <= to.index; i++) {
    coords.push(source[i]);
  }
  coords.push(positionOf(source, to));

  const result: Vec2[] = [];
  for (const coord of coords) {
    if (result.length && vecEqual(result.at(-1)!, coord, 1e-9)) continue;
    result.push(coord);
  }
  return result;
}


/**
 * Finds where to cut a line so it ends near `point`: walking back from the line's end, the first place
 * where the line stops getting closer to `point`. That's not always the point on the line nearest to
 * it: a run that leaves a node and comes back to it passes the node twice, and its end must be cut on
 * its way back, not on its way out.
 * @param coords - The line, in world coordinates
 * @param point - The point to cut near
 * @return The index of the end of the segment to cut in, and the point to cut at
 */
function cutFromEnd(coords: Vec2[], point: Vec2): { index: number; point: Vec2 } | undefined {
  for (let i = coords.length - 1; i > 0; i--) {
    const closest = vecProject(point, [coords[i - 1], coords[i]]);
    if (!closest) continue;   // a segment with no length
    // Still getting closer at the segment's start, so the cut is further back.
    if (i > 1 && vecEqual(closest.point, coords[i - 1], 1e-12)) continue;
    return { index: i, point: closest.point };
  }
  return undefined;
}


/**
 * Returns the stretch that trimming a line's end cut off.
 * @param coords - The line before it was trimmed
 * @param kept - The line after (from `trimEnd`)
 * @return The stretch from where `kept` ends to where `coords` ends, or `undefined` if nothing was cut off
 */
function cutOffOf(coords: Vec2[], kept: Vec2[]): Vec2[] | undefined {
  if (kept === coords || !kept.length) return undefined;
  const last = kept.at(-1)!;
  const rest = coords.slice(kept.length - 1);
  if (!rest.length) return undefined;
  return vecEqual(rest[0], last, 1e-12) ? rest : [last, ...rest];
}


/**
 * Returns how far along a line `cutFromEnd` would cut it.
 * @param coords - The line, in world coordinates
 * @param point - The point to cut near
 * @return The distance from the line's start to the cut, in world units (the line's length if it can't be cut)
 */
function cutDistance(coords: Vec2[], point: Vec2): number {
  const cut = cutFromEnd(coords, point);
  if (!cut) return lineLength(coords);
  return lineLength([...coords.slice(0, cut.index), cut.point]);
}


/**
 * Cuts a line so it ends at `point`, projected onto its last stretch (see `cutFromEnd`).
 * Leaves the line as it is if cutting would leave nothing of it.
 * @param coords - The line, in world coordinates
 * @param point - The point to cut at
 * @return The trimmed line, in world coordinates
 */
function trimEnd(coords: Vec2[], point: Vec2): Vec2[] {
  const cut = cutFromEnd(coords, point);
  if (!cut) return coords;
  const trimmed = coords.slice(0, cut.index);   // the points before the cut segment's end
  if (!vecEqual(trimmed.at(-1)!, cut.point, 1e-9)) {
    trimmed.push(cut.point);
  }
  return (trimmed.length >= 2 && lineLength(trimmed) > 0) ? trimmed : coords;
}


/**
 * Cuts a line so it starts at `point`, projected onto its first stretch (see `cutFromEnd`).
 * Leaves the line as it is if cutting would leave nothing of it.
 * @param coords - The line, in world coordinates
 * @param point - The point to cut at
 * @return The trimmed line, in world coordinates
 */
function trimStart(coords: Vec2[], point: Vec2): Vec2[] {
  const reversed = [...coords].reverse();
  const trimmed = trimEnd(reversed, point);
  return trimmed === reversed ? coords : trimmed.reverse();
}


/**
 * Extends the ranges of runs over the slivers next to them, so that acting on the runs covers the
 * slivers too. A sliver goes to the run before it if they touch, or else to the run after it.
 * Consecutive slivers go along with the first one. Only ranges change, not coordinates: a sliver is
 * shorter than the sample spacing, and drawing it would overlap what was already accepted.
 * A sliver that touches no run (between two acted ranges) is left as it is.
 * @param runs - The runs, in order along the line (their ranges are changed)
 * @param slivers - The dropped slivers, in order along the line
 */
function absorbSlivers(runs: LineRun[], slivers: Array<[number, number]>): void {
  // Takes a sliver into the run that touches it, if there is one.
  const absorb = ([s0, s1]: [number, number]): boolean => {
    const before = runs.find(run => run.range[1] === s0);
    if (before) {
      before.range = [before.range[0], s1];
      return true;
    }
    const after = runs.find(run => run.range[0] === s1);
    if (after) {
      after.range = [s0, after.range[1]];
      return true;
    }
    return false;
  };

  // A sliver may only touch a run once its neighbor has been taken in, so go round until none is.
  let pending = [...slivers];
  while (pending.length) {
    const left = pending.filter(sliver => !absorb(sliver));
    if (left.length === pending.length) break;
    pending = left;
  }
}


/**
 * Removes ranges from a range, leaving the pieces that none of them cover.
 * Pieces that aren't cut keep their exact ends.
 * @param range - The range, `[start, end]`
 * @param cuts - The ranges to remove
 * @return The pieces left, in order
 */
function subtractRanges(range: [number, number], cuts: Array<[number, number]>): Array<[number, number]> {
  let pieces: Array<[number, number]> = [range];
  for (const [c0, c1] of cuts) {
    pieces = pieces.flatMap(([p0, p1]): Array<[number, number]> => {
      if (c1 <= p0 || c0 >= p1) return [[p0, p1]];
      const left: Array<[number, number]> = (c0 > p0) ? [[p0, c0]] : [];
      const right: Array<[number, number]> = (c1 < p1) ? [[c1, p1]] : [];
      return [...left, ...right];
    });
  }
  return pieces;
}


/**
 * Length of a line.
 * @param coords - The line, in world coordinates
 * @return Length in world units
 */
function lineLength(coords: Vec2[]): number {
  let length = 0;
  for (let i = 1; i < coords.length; i++) {
    length += vecLength(coords[i - 1], coords[i]);
  }
  return length;
}
