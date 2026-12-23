import { AbstractSystem } from './AbstractSystem.ts';
import { GeoJSONData } from '../data/GeoJSONData.ts';
import { geoMetersToWorld, geomHeadingAlong, geomLineDistances, geomPositionAlong, geomSamplesAlong } from '../geo/geom.ts';
import { geomAreaOverlap, geomEdgeDistance } from '../geo/overlap.ts';
import { geomPathLength, geomPointInPolygon, projWorldToWgs84, vecAngle, vecEqual, vecInterp, vecLength, vecProject } from '@rapid-sdk/math';
import { distanceBeside, END_AT_METERS, END_JOIN_METERS, endJoinKind, findEndJoin, headingDiff, isPastEndOfWay, joinPointOnWay, JOIN_SNAP_METERS, mayJoinEnd, openWayCoords, STUB_METERS } from '../lib/end_join.ts';
import { makeDataID, splitDataID } from '../data/dataID.ts';
import { Expression, NO_LISTS } from '../lib/Expression.ts';
import { OsmEntity } from '../data/OsmEntity.ts';
import { PropMatcher } from '../lib/PropMatcher.ts';

import type { AbstractData } from '../data/AbstractData.ts';
import type { Context } from '../Context.ts';
import type { Difference } from '../lib/Difference.ts';
import type { EndJoinQuery, JoinPoint } from '../lib/end_join.ts';
import type { ExpressionConjunct, ExpressionEnvironment, ExpressionMap, ExpressionValues } from '../lib/Expression.ts';
import type { LinePosition } from '../geo/geom.ts';
import type { GeoJSONProps } from '../data/GeoJSONData.ts';
import type { GeometryPart } from '../lib/GeometryPart.ts';
import type { Graph } from '../lib/Graph.ts';
import type { OsmFeature, OsmWay } from '../data/OsmWay.ts';
import type { OsmNode } from '../data/OsmNode.ts';
import type { OsmRelation } from '../data/OsmRelation.ts';
import type { OsmTags } from '../data/types.ts';
import type { Preset } from '../lib/Preset.ts';
import type { PropMatcherProps } from '../lib/PropMatcher.ts';
import type { RapidDataset } from '../lib/RapidDataset.ts';
import type { SpatialChange } from './SpatialSystem.ts';
import type { Vec2 } from '@rapid-sdk/math';
import type { VectorTileService } from '../services/VectorTileService.ts';


/** Default max heading difference (degrees) between a source line and a candidate line. */
const DEFAULT_MAX_ANGLE = 30;
/** Default least share of a source building that candidate buildings must cover (see `ConflationRule.minOverlap`). */
const DEFAULT_MIN_OVERLAP = 0.5;
/** What makes two addresses the same (see `matchRulesFor`): the same number on the same street. */
const SAME_ADDRESS = 'same(tags["addr:housenumber"], candidate["addr:housenumber"]) && same(tags["addr:street"], candidate["addr:street"])';
/**
 * How far apart two points of the same address may be, in meters (see `matchRulesFor`). OSM's may be
 * on the building and the dataset's at the door, or on the lot. (Of addresses that OSM has within
 * 100 m, 99% are within this, on 1,900 addresses in four US cities, Dec 3 2026.)
 */
const ADDRESS_METERS = 50;
/**
 * Where a source line is bendy (its direction changes by more than `sameAngle` around a sample), the
 * direction at the sample says less, and a candidate may differ from it by this many times `sameAngle`.
 */
const BENDY_ANGLE_FACTOR = 2;
/** Lines are sampled at least this far apart (meters), so a `sameDist` of 0 still gives a usable spacing. */
const MIN_SAMPLE_METERS = 1;
/**
 * A stretch that didn't match, between two that did, is new if it's at least this many sample spacings
 * long. In a shorter one, no place is farther than `sameDist` from where the line matched.
 */
const MIN_GAP_FACTOR = 2;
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
/** Where an end of a line is on a way, the way must be beside the line this far in too, in meters, or the end only touches it. */
const TOUCH_METERS = 1;
/** How often (ms) an `unknown` result asks again for the OSM tiles it's missing, while it's being drawn (see `_loadMissing`). */
const ASK_AGAIN_MS = 1000;
/**
 * A result that's asked for with `resultSoon()` and isn't there is computed at once for a tick's
 * first few milliseconds of matching (this many), and waits its turn after that. So a few new
 * features are drawn right the first time, and a whole view of them can't hold a frame up.
 */
const NOW_MS = 4;
/** The results that wait are computed a slice at a time: what's left of a tick, and no less than this (ms).. */
const SLICE_MIN_MS = 4;
/** ..or more than this (ms). */
const SLICE_MAX_MS = 12;
/** While results that waited are being computed, `conflationchange` says so this often (ms), and when the last one is done. */
const ANNOUNCE_MS = 250;
/** A building on both sides: `building` present, and not `no` (see `matchRulesFor`) */
const BOTH_BUILDINGS = 'tags.building != null && tags.building != "no" && candidate.building != null && candidate.building != "no"';
/** A path on both sides, and one that people may walk on in OSM, or of the same kind of path (see `matchRulesFor`) */
const BOTH_PATHS = 'tags.highway in lists.path_highway_values && candidate.highway in lists.path_highway_values && (candidate.foot != "no" || same(tags.highway, candidate.highway))';
/** A road on both sides, of any class: datasets and OSM often disagree on the class (see `matchRulesFor`) */
const BOTH_ROADS = '(tags.highway in lists.major_highway_values || tags.highway in lists.minor_highway_values) && (candidate.highway in lists.major_highway_values || candidate.highway in lists.minor_highway_values)';
/** How far to the side a path that's the same one may be, in meters (see `matchRulesFor`). At 3 m, many are missed. */
const PATH_METERS = 4;
/**
 * How far to the side a road that's the same one may be, in meters (see `matchRulesFor`). Roads are drawn
 * less precisely than paths, and further from each other. (With the Census Bureau's TIGER roads, more of
 * them match up to about 10 m, and beyond it more roads match the one beside them, Dec 21 2026.)
 */
const ROAD_METERS = 10;
/** Where a side of a rule (see `ConflationSystem._sideOf`) keeps the way to find what kind of thing its feature is */
const KIND = Symbol('kind');
/** The tags of a side that a rule's part doesn't read */
const NO_TAGS: Record<string, unknown> = Object.freeze({}) as Record<string, unknown>;
/** The source's side, for a rule's part that doesn't read it */
const NO_SOURCE: ExpressionValues = Object.freeze({ source: NO_TAGS, tags: NO_TAGS });
/**
 * The maps that a rule's formula reads (see `ConflationRule.formula`): the source feature's fields
 * (`source`) and tags (`tags`), and the candidate's tags (`candidate`).
 */
export const RULE_MAPS: ExpressionMap[] = ['source', 'tags', 'candidate'];
/**
 * Whether two features are the same kind of thing: what `sameKind(tags, candidate)` gives in a rule's
 * condition. Each side knows what kind of thing its feature is (see `ConflationSystem._sourceSide`):
 * the preset it matches, or `null` if its tags don't say (`Preset.isGeneric`). Two presets are the
 * same kind if `Preset.isSameKindAs` says so. A side that doesn't know (there's no schema) is the same
 * kind as anything.
 * @param source - The source's tags
 * @param candidate - The candidate's tags
 * @return `true` if they're the same kind
 */
function sameKindOf(source: unknown, candidate: unknown): boolean {
  const kindOf = (side: unknown): Nullable<Preset> => (side as Record<symbol, (() => Nullable<Preset>) | undefined> | null)?.[KIND]?.();
  const sourceKind = kindOf(source);
  if (sourceKind === undefined) return true;
  if (!sourceKind) return false;
  const candidateKind = kindOf(candidate);
  if (candidateKind === undefined) return true;
  return !!candidateKind && sourceKind.isSameKindAs(candidateKind);
}

/** Which OSM geometries count as each kind of geometry named in a rule. */
const CANDIDATE_GEOMETRY: Record<ConflationGeometry, GeometryType[]> = {
  point: ['point', 'vertex'],
  line: ['line'],
  area: ['area']
};


/** A kind of geometry, as named in a conflation rule. */
export type ConflationGeometry = 'point' | 'line' | 'area';

/** A candidate feature: what a way or a multipolygon stands for (see `OsmWay.asFeature`), or a node. */
type CandidateFeature = OsmFeature | { entity: OsmNode; geometry: 'point' | 'vertex'; tags: OsmTags };

/** One side of a rule: the source (the dataset's feature) or the candidate (the OSM feature). */
export interface ConflationSide {
  /** The geometry this side must have */
  geometry: ConflationGeometry;
  /** Of Rapid 3.0.0-pre.5, before CEL: conditions on this side's tags, read as part of the rule's `formula` (see `ruleCondition`) */
  props?: PropMatcherProps[];
}

/**
 * A `ConflationRule` defines when a source feature and a candidate feature are the same thing.
 * - All of a rule's conditions must hold (AND): its geometries, its `formula`, and its limits.
 * - A dataset can have several rules, and any one of them saying "same" is enough (OR).
 * - The source's tags are those after the dataset's data mapping.
 * - Distances are measured from the source to the candidate.
 */
export interface ConflationRule {
  /** The source feature's geometry */
  source: ConflationSide;
  /** The candidate feature's geometry */
  candidate: ConflationSide;
  /** Of Rapid 3.0.0-pre.5: the candidate's side, read as `candidate` (see `conflationSettings`) */
  target?: ConflationSide;
  /**
   * The rule's formula, in CEL (see `Expression`): whether, by their tags, the two features can be
   * the same thing. `tags` is the source's tags (after the data mapping), `source` its source fields,
   * and `candidate` the candidate's tags. It gives `true` or `false`:
   * `same(tags.highway, candidate.highway) && sameKind(tags, candidate)`.
   * - A tag the feature doesn't have is `null`, and the schema's lists are in the map `lists`
   *   (`candidate.highway in lists.path_highway_values`).
   * - `same(a, b)`: both values are there, and the same. A list (`9;11;13`) is the same as any of
   *   its items: an address `11` is the same as a building's `9;11;13`.
   * - `sameKind(tags, candidate)`: the candidate is the same kind of thing as the source, by the presets
   *   their tags match. Two presets are the same kind if they're the same, one is a form of the
   *   other, or both are forms of the same preset: a sidewalk, a crossing and a plain footway are all
   *   footways, and a path isn't (`Preset.isSameKindAs`). A source whose tags don't say what it is
   *   is the same kind as nothing.
   * - A condition that can't be parsed, fails, or gives anything but `true` doesn't hold.
   * None means any tags. A rule of Rapid 3.0.0-pre.5 has its sides' conditions, `sameKeys` and
   * `samePreset` instead, which are read as one (see `ruleCondition`).
   */
  formula?: string;
  /** Of Rapid 3.0.0-pre.5: keys whose values must be the same on both sides, read as `same()` in `formula` */
  sameKeys?: string[];
  /** Of Rapid 3.0.0-pre.5: whether the two must be the same kind of thing, read as `sameKind()` in `formula` */
  samePreset?: boolean;
  /**
   * "Same": the candidate is within this distance of the source, in meters (0 means touching or inside).
   * For a line, it's to the side: the candidate is beside the line, this close (see `_conflateLine`).
   */
  sameDist: number;
  /** "Same", lines only: the heading difference is at most this, in degrees (default 30) */
  sameAngle?: number;
  /**
   * "Same", areas only: the candidates cover at least this share of the source's area, together, 0–1
   * (default 0: touching, or as close as `sameDist`, is enough). A building that OSM has a little off,
   * or as several buildings, is mostly covered. A building beside one that OSM has barely is, and so
   * is a building around a shed that OSM has (see `_conflateArea`).
   */
  minOverlap?: number;
}

/** A rule's condition, parsed, in the parts that the features are checked by (see `ConflationSystem._testOf`) */
interface RuleTest {
  /** The part that reads only the source, or `null` for none */
  source: Expression | null;
  /** The part that reads only the candidate, or `null` for none */
  candidate: Expression | null;
  /** The part that reads both, or `null` for none */
  pair: Expression | null;
  /** Why the condition can't be read, or `null` if it can (a rule whose condition can't be read says "same" for nothing) */
  error: string | null;
}

/** What a rule's condition gives for two features' tags (see `ConflationSystem.testRule`) */
export interface RuleTestResult {
  /** Why it can't be read, or why it failed for these tags; `null` if neither */
  error: string | null;
  /** `true` if it holds */
  holds: boolean;
  /** Each of its top-level `&&`s, as written, and whether it holds */
  parts: Array<{ text: string, holds: boolean }>;
}

/** What a rule's condition says of a source feature alone, before there's a candidate (see `ConflationSystem.sourceTester`) */
export interface RuleSourceTest {
  /** `false` if the rule can't say "same" for this feature, whatever the candidate is */
  applies: boolean;
  /** Each of its top-level `&&`s, as written, and whether it holds (`null` if that depends on the candidate) */
  parts: Array<{ text: string, holds: boolean | null }>;
}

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
  /**
   * Whether an end of a new line connects to a line of its own kind that it stops at (a path to a
   * path, a road to a road, within 3 m). The fix of the almost junction validator makes these when
   * the line is accepted (see `actionRapidAcceptFeature`). Where a run of a line was cut beside a
   * mapped stretch, it joins the way that matched there, whatever this says.
   */
  joinEnds: boolean;
  /**
   * Whether a new line connects to the ways that it crosses. The fix of the crossing ways validator
   * makes these when the line is accepted (see `actionRapidAcceptFeature`): the validator decides
   * whether the two may connect (not a bridge over a road), and what the node is (a
   * `highway=crossing` where a path crosses a street).
   */
  joinCrossings: boolean;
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
  /** An `unknown` result: a place on each OSM tile that it's missing (see `_loadMissing`) */
  missing: Vec2[];
  /** When it last asked for the tiles it's missing (ms since the epoch) */
  askedAt: number;
  /** An `unknown` result for a feature that isn't complete: whether it asks for the rest of the feature (see `_loadMissingData`) */
  wantsRest: boolean;
}

/** A feature whose result was asked for, and waits to be computed (see `ConflationSystem.resultSoon`) */
interface WantedResult {
  /** The dataset that the feature belongs to */
  ds: RapidDataset;
  /** The feature, as it was when it was last asked for */
  datum: AbstractData;
  /** Who asked for it last (see `ConflationSystem.forgetWanted`) */
  asker: string;
}

/**
 * Why a cached result no longer holds:
 * - `user` - the user edited the OSM data near the feature (or undid an edit), or accepted or ignored some of it
 * - `arrival` - OSM data arrived near the feature
 */
type Staleness = 'user' | 'arrival';

/**
 * Triage status.
 * - `matched` - already mapped
 * - `unmatched` - new
 * - `unknown` - OSM data isn't loaded here yet, or the feature isn't complete (from vector tiles, some of whose tiles aren't loaded)
 */
export type ConflationStatus = 'matched' | 'unmatched' | 'unknown';

/** An existing OSM feature that may be the same as a new point or area. */
export interface ConflationCandidate {
  /** The OSM feature: a node, a way, or a relation such as a multipolygon (see `OsmWay.asFeature`) */
  entityID: EntityID;
  /**
   * How far apart the two are, in meters. For a point: to the node, to the line, or to the area's
   * edge (0 inside it). For an area: 0 if they overlap or touch, otherwise the gap between their edges.
   */
  distance: number;
  /** Areas: the share of the new area that this OSM area covers, 0–1 */
  overlap?: number;
  /**
   * Points and areas: where the candidate is, in world coordinates, for the debug layer to draw a
   * line to. For a point, the place on the candidate that its distance is measured to (the point
   * itself, inside an area). For an area, a place inside the candidate (its pole of inaccessibility).
   */
  coord?: Vec2;
}

/** Triage of one sample along a new line. */
export interface SampleMatch {
  /** Where the sample is, in world coordinates */
  coord: Vec2;
  /** `matched` or `unmatched`, or `unknown` on a line that can't be tested yet (OSM data isn't loaded all along it) */
  status: ConflationStatus;
  /** OSM features that matched this sample at its status, closest first */
  entityIDs: EntityID[];
  /** For each of `entityIDs`, the OSM way whose segment matched (the way that a run can join) */
  wayIDs: EntityID[];
  /**
   * The directions of the line that this sample was tested across, in radians: a candidate is looked for
   * to each side, perpendicular to each. Usually one, the direction of the segment that the sample is
   * on. Both segments' where it's on a vertex. None for a stub (a line too short to have a
   * direction), which is tested all around. The debug layer draws these.
   */
  headings: number[];
  /**
   * Set on a sample that didn't match on its own, but isn't offered as new either: it's in a stretch too
   * short to be a run of its own, beside an already-mapped one (see `_lineRanges`), or in a stretch
   * that a join trims off the end of a run (see `LineRun.trimmedStart`).
   */
  absorbed?: boolean;
  /**
   * Set on a sample in a stretch that the user already accepted or ignored, or in a sliver left
   * beside one that's too short to offer. No run covers it, so there's nothing left to decide
   * there, and the debug layer leaves it out.
   */
  acted?: boolean;
}

/**
 * Props for a piece: the data element that stands for one run of a partly mapped line.
 * The run can be selected and accepted on its own, and carries where it joins the way that it
 * was cut from, which `actionRapidAcceptFeature` reads. Only the ends of a run that are cuts have
 * one: what an end of the line itself connects to is found when it's accepted, by the almost
 * junction validator.
 */
export interface ConflationPieceProps extends GeoJSONProps {
  /** The source feature that this run is part of */
  sourceID: DataID;
  /** Join for the run's first node, if the run begins at a cut */
  startJoin?: JoinPoint;
  /** Join for the run's last node, if the run ends at a cut */
  endJoin?: JoinPoint;
}

/** A maximal stretch of a new line whose samples share a status. */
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
  /**
   * Set when the start of this run meets an already-mapped stretch (a cut): where it joins the way
   * that matched there. An end of the line itself has none: what it joins is found when the run
   * is accepted (see `actionRapidAcceptFeature`).
   */
  startJoin?: JoinPoint;
  /** Set when the end of this run meets an already-mapped stretch (see `startJoin`) */
  endJoin?: JoinPoint;
  /**
   * The stretch that `startJoin` trims off the start of this run (WGS84), if it's more than a few
   * centimeters: the run is trimmed to end where it joins. It's in the run's `range`, so acting on
   * the run settles it, but not in `coords`: it isn't added when the run is accepted.
   */
  trimmedStart?: Vec2[];
  /** The stretch that `endJoin` trims off the end of this run (see `trimmedStart`) */
  trimmedEnd?: Vec2[];
  /**
   * A data element for just this stretch (a piece), so it can be drawn, selected, accepted and ignored on its own.
   * Its data ID is `pieceID(dataID, range)`. Every run has one, unless it is the source line itself
   * (the whole line, with no joins).
   */
  datum?: GeoJSONData<ConflationPieceProps>;
}

/** A place where something to join was looked for, all around (see `ConflationResult.joinSearches`). */
export interface JoinSearch {
  /** Where it was looked for from, in world coordinates */
  coord: Vec2;
  /** How far it was looked for, in world units */
  radius: number;
}

/** The result of matching one new feature against OSM. */
export interface ConflationResult {
  /** The new feature */
  dataID: DataID;
  /** Triage status for the whole feature */
  status: ConflationStatus;
  /**
   * Areas: the share of the new area that the OSM areas within one rule's limits cover together, 0–1
   * (the most of any rule). Triage compares it with each rule's `minOverlap`.
   */
  covered?: number;
  /** Lines: some stretches are already mapped and some are not */
  partial: boolean;
  /**
   * Points and areas: existing OSM features that may be the same, best first. A line has none: its
   * samples say what matched where (`samples`).
   */
  candidates: ConflationCandidate[];
  /** Lines: one entry per sample, in order along the line (`unknown` ones, for a line that can't be tested yet) */
  samples?: SampleMatch[];
  /**
   * Set on a feature that no rule can apply to: its own fields and tags fail every rule's condition
   * (often because the data mapping doesn't set the tags that the rules read yet). It isn't compared
   * with anything, and counts as new. The debug layer draws it as untested.
   */
  noRule?: boolean;
  /**
   * Lines: how far each sample looks for candidates, to each side of the line, in world units (the largest
   * `sameDist` of the rules whose source conditions the line meets). Points: how far the point
   * looks, all around. With `noRule`, how far it would look: the largest `sameDist` of all the rules
   * for its geometry. The debug layer draws it.
   */
  queryRadius?: number;
  /**
   * Lines: where this system looked around for something to join, and found it: the cuts that join an
   * end or a junction of the way that matched there, not the point straight across (see `cutJoinAt`),
   * and the two ends of a short line that's already mapped because of what's in reach of them. The
   * debug layer draws a circle at each.
   * (What the end of a new line joins is looked for when the line is accepted, not here.)
   */
  joinSearches?: JoinSearch[];
  /** Lines: the stretches of the line, in order */
  runs?: LineRun[];
}


/** A contiguous range of samples that share a status (internal). */
interface SampleRange {
  status: ConflationStatus;
  start: number;   // first sample index
  end: number;     // last sample index
}

/** Where one run ends and the next begins, along the source line (internal). */
interface RunBoundary {
  pos: LinePosition;     // the boundary
  match?: SampleMatch;   // what matched there, if one side is already mapped (its last or first matched point)
}

/** The best match of one feature at one sample, across all rules (internal). */
interface SampleHit {
  entityID: EntityID;   // the feature
  wayID: EntityID;      // the way that the segment is on
  distance: number;     // meters
}



/** Pieces of lines go in a cache named after their line's spatial ID, with this suffix (`fbRoads.pieces`). */
const PIECES_SUFFIX = '.pieces';

/** The spatial ID of the copy of a feature that `ConflationSystem.previewFeature` tests: it's in no cache */
const PREVIEW_ID = 'conflation-preview';

/** `same()` of two values that are each read from a map by name, as a whole part of a condition */
const MAP_VALUE = '(?:source|tags|candidate)(?:\\.[A-Za-z_]\\w*|\\["[^"\\\\]+"\\])';
const SAME_VALUES = new RegExp(`^same\\(\\s*(${MAP_VALUE})\\s*,\\s*(${MAP_VALUE})\\s*\\)$`);

/**
 * Returns what a part of a rule's condition asks of the source feature alone, as a condition of its
 * own. A part that doesn't read the candidate asks all of it. One like
 * `same(tags.highway, candidate.highway)` can't hold unless the source has a `highway`.
 * @param part - The part (see `Expression.conjuncts`)
 * @return The condition, or `null` if nothing can be said without the candidate
 */
function sourceConditionOf(part: ExpressionConjunct): string | null {
  if (!part.reads.has('candidate')) return `(${part.text})`;
  const values = part.text.match(SAME_VALUES)?.slice(1).filter(value => !value.startsWith('candidate'));
  return values?.length ? values.map(value => `${value} != null`).join(' && ') : null;
}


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
 * Returns the cells of the change grid (see `CHANGE_CELL`) in a box, or within some distance of it.
 * @param min - The box's least corner, in world coordinates
 * @param max - The box's greatest corner
 * @param reach - How far from the box a cell counts, in world units
 * @return The cells, numbered as `forEachCellAlong` numbers them, or `null` if there are more than `MAX_CELLS`
 */
function cellsInBox(min: Vec2, max: Vec2, reach: number): number[] | null {
  const minX = Math.floor((min[0] - reach) / CHANGE_CELL);
  const minY = Math.floor((min[1] - reach) / CHANGE_CELL);
  const maxX = Math.floor((max[0] + reach) / CHANGE_CELL);
  const maxY = Math.floor((max[1] + reach) / CHANGE_CELL);
  if ((maxX - minX + 1) * (maxY - minY + 1) > MAX_CELLS) return null;

  const cells: number[] = [];
  for (let x = minX; x <= maxX; x++) {
    for (let y = minY; y <= maxY; y++) {
      cells.push(x * 0x400000 + y);
    }
  }
  return cells;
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
 * Returns new default conflation settings. There are no rules: what counts as the same thing depends on
 * the dataset, so whoever sets one up gives it the rules it needs (see `matchRulesFor`), and until then
 * nothing matches.
 *
 * A new line joins what's there, at its ends and where it crosses a way: accepting a line shouldn't
 * leave a warning that a join could have settled.
 * @return Default settings
 */
export function conflationDefaults(): ConflationSettings {
  return {
    showMatched: false,
    rules: [],
    joinEnds: true,
    joinCrossings: true
  };
}


/** What `matchRulesFor` has rules for */
export type MatchRulesID = 'addresses' | 'footways' | 'roads' | 'buildings' | 'things';

/**
 * Returns new rules that match a common kind of data. The services give these to their datasets, and
 * the Match step has a link to add each of them (but not `things`).
 *
 * - `addresses`: an address is mapped if OSM has the same number on the same street within 50 m, on a
 *   node or on an area (its building, usually), so there's a rule for each. Nothing else is compared:
 *   a dataset's address with a unit is mapped if OSM has the building's address. See "Points" in
 *   `design/conflation-system.md`.
 * - `footways`: a path of any kind is mapped if OSM has a path of any kind beside it that people may
 *   walk on, or one with the same `highway` (a cycleway is that cycleway, with `foot=no` too). Both sides need a path's `highway` value, so a sidewalk never matches a fence, a stream or
 *   the road beside it, and a source without a `highway` (no data mapping yet) matches nothing.
 * - `roads`: a road of any class is mapped if OSM has a road of any class along it. Datasets and OSM
 *   often disagree on the class (`residential`, `service`), so it isn't compared.
 * - `buildings`: a building on both sides (`building` present, and not `no`), where OSM's buildings
 *   cover at least half of the dataset's. Not `sameKind`: most buildings are only `building=yes`, which
 *   is no kind (see "Kinds for areas and points" in `design/conflation-system.md`). A building part
 *   (`building:part`) is a thing of its own, and other areas (a school's grounds) don't match at all.
 * - `things`: points that are a kind of thing (a tree, a cafe). One is mapped if OSM has the same kind
 *   of thing within 3 m, or it's inside an area of that kind. An address only is no kind (its preset is
 *   generic), so these never match it to a neighbor's address.
 * @param id - What to match
 * @return The rules
 */
export function matchRulesFor(id: MatchRulesID): ConflationRule[] {
  switch (id) {
    case 'addresses':
      return [
        { source: { geometry: 'point' }, candidate: { geometry: 'point' }, formula: SAME_ADDRESS, sameDist: ADDRESS_METERS },
        { source: { geometry: 'point' }, candidate: { geometry: 'area' }, formula: SAME_ADDRESS, sameDist: ADDRESS_METERS }
      ];
    case 'footways':
      return [
        { source: { geometry: 'line' }, candidate: { geometry: 'line' }, formula: BOTH_PATHS, sameDist: PATH_METERS, sameAngle: DEFAULT_MAX_ANGLE }
      ];
    case 'roads':
      return [
        { source: { geometry: 'line' }, candidate: { geometry: 'line' }, formula: BOTH_ROADS, sameDist: ROAD_METERS, sameAngle: DEFAULT_MAX_ANGLE }
      ];
    case 'things':
      return [
        { source: { geometry: 'point' }, candidate: { geometry: 'point' }, formula: 'sameKind(tags, candidate)', sameDist: 3 },
        { source: { geometry: 'point' }, candidate: { geometry: 'area' }, formula: 'sameKind(tags, candidate)', sameDist: 0 }
      ];
    case 'buildings':
      return [
        { source: { geometry: 'area' }, candidate: { geometry: 'area' }, formula: BOTH_BUILDINGS, sameDist: 0, minOverlap: DEFAULT_MIN_OVERLAP }
      ];
  }
}


/**
 * Returns the candidate that an OSM entity stands for: what a way or a multipolygon stands for (see
 * `OsmWay.asFeature`), or a node with tags of its own.
 * @param entity - The OSM entity
 * @param graph - The graph it's in
 * @return The candidate, or `undefined` for a node of a way (the most of what's near) or a relation
 *   that isn't a multipolygon
 */
function candidateOf(entity: OsmEntity, graph: Graph): CandidateFeature | undefined {
  if (entity.type === 'node') {
    const node = entity as OsmNode;
    if (!node.hasInterestingTags()) return undefined;
    return { entity: node, geometry: node.geometry(graph), tags: node.tags };
  } else if (entity.type === 'way') {
    return (entity as OsmWay).asFeature(graph);
  } else if (entity.type === 'relation' && (entity as OsmRelation).isMultipolygon()) {
    return { entity: entity, geometry: 'area', tags: entity.tags };
  }
  return undefined;
}


/**
 * Returns a rule's formula, in CEL (see `ConflationRule.formula`). A rule of Rapid 3.0.0-pre.5 has
 * conditions on each side (`props`), `sameKeys` and `samePreset` instead, which are read as one:
 * `highway=footway` on the source becomes `tags.highway == "footway"`, a key `highway` becomes
 * `same(tags.highway, candidate.highway)`, and `samePreset` becomes `sameKind(tags, candidate)`.
 * @param rule - The rule
 * @return The formula, or an empty string for any tags
 */
export function ruleCondition(rule: ConflationRule): string {
  if (rule.formula !== undefined) return rule.formula.trim();

  const parts: string[] = [];
  const wrap = (text: string): string => /\|\||\?/.test(text) ? `(${text})` : text;

  for (const side of ['source', 'candidate'] as const) {
    const props = rule[side]?.props;
    if (!props?.length) continue;
    parts.push(...props.map(p => wrap(PropMatcher.conditionsToCEL([p], (side === 'source') ? 'tags' : 'candidate'))));
  }
  for (const key of rule.sameKeys ?? []) {
    parts.push(`same(${Expression.fieldReference(key, 'tags')}, ${Expression.fieldReference(key, 'candidate')})`);
  }
  if (rule.samePreset) {
    parts.push('sameKind(tags, candidate)');
  }
  return parts.join(' && ');
}


/**
 * Returns conflation settings with nothing left out: what's given, over the defaults.
 * Settings saved before a setting existed, or written by hand in a dataset's definition, can be
 * missing some.
 * @param settings - Some conflation settings, or none
 * @return Complete settings (a copy)
 */
export function conflationSettings(settings?: Partial<ConflationSettings> | null): ConflationSettings {
  const result = { ...conflationDefaults(), ...structuredClone(settings ?? {}) };

  // Rules saved before the "near" band was dropped (Oct 26 2026) still carry it, and nothing reads it.
  // Rules of Rapid 3.0.0-pre.5 call the candidate's side `target`.
  for (const rule of result.rules) {
    Reflect.deleteProperty(rule, 'nearDist');
    Reflect.deleteProperty(rule, 'nearAngle');
    if (rule.target) {
      rule.candidate ??= rule.target;
      Reflect.deleteProperty(rule, 'target');
    }
  }
  return result;
}


/**
 * The `ConflationSystem` compares features from a Rapid dataset with the OSM data loaded in the
 * editor. For each new feature it **matches** (finds nearby OSM features and measures them against
 * the rules), **triages** (already mapped or new), and prepares what the **act** stage needs, such as the runs of a partly mapped line and where they join existing ways.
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
 * Points, LineStrings and Polygons from GeoJSON-backed datasets are matched.
 *
 * See `design/conflation-system.md` for the full design.
 *
 * Events available:
 * - `conflationchange` - Fires when results are flushed or may have become stale, so they will be recomputed,
 *   and when results that waited have been computed (see `resultSoon`)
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
  /** Each rule's condition, parsed, in its parts (see `_testOf`) */
  protected _tests: WeakMap<ConflationRule, RuleTest>;
  /** Each candidate's side of a rule: its tags, and the way to find what kind of thing it is (see `_candidateSide`) */
  protected _candidateSides: WeakMap<OsmEntity, Record<string | symbol, unknown>>;
  /** The environment that conditions are parsed in, with the schema's lists (made when it's needed) */
  protected _environment: ExpressionEnvironment | null;
  /**
   * What kind of thing each source feature is (see `_sourceKind`), for the features that were asked.
   * It depends on the feature, its dataset's data mapping and the schema, and not on OSM data, so it
   * is kept when an edit flushes the results.
   */
  protected _kinds: WeakMap<AbstractData, Nullable<Preset>>;
  /**
   * Like `_cellChanges`, for the changes that the user's edits made. What they make stale is
   * computed when it's next asked for, however much else is waiting (see `resultSoon`).
   */
  protected _cellEdits: Map<number, number>;
  /** The `_changeCount` of the user's last edit */
  protected _lastEdit: number;
  /** The results that were asked for and wait to be computed, by datasetID then dataID, in the order they were asked for (see `resultSoon`) */
  protected _wanted: Map<DatasetID, Map<DataID, WantedResult>>;
  /** Whether a slice of the waiting results is scheduled (see `_workSoon`) */
  protected _isWorking: boolean;
  /** Goes up by one on a reset, so a slice that was scheduled before it does nothing */
  protected _workGeneration: number;
  /** Milliseconds of matching that `resultSoon` has done at once in this tick (see `NOW_MS`) */
  protected _nowMs: number;
  /** How many of the results that waited have been computed since `conflationchange` last said so */
  protected _unannounced: number;
  /** When `conflationchange` last said so (`performance.now()`) */
  protected _announcedAt: number;
  /** While a result is computed: a place on each OSM tile that it found missing (see `_isLoaded`) */
  protected _missing: Map<TileID, Vec2>;
  /** While a result is computed: whether it found more OSM tiles missing than it would ask for (see `_isLoaded`) */
  protected _tooManyMissing: boolean;
  /** The sides of the sources that the editor of a rule tests a rule on, by their tags (see `ruleTester`) */
  protected _testSides: WeakMap<Record<string, string>, { geometry: ConflationGeometry, side: Record<string | symbol, unknown> }>;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super(context);
    this.id = 'conflation';
    this.requiredDependencies = new Set<SystemID>(['editor', 'rapid', 'spatial']);
    this.optionalDependencies = new Set<SystemID>(['scheduler', 'schema']);

    this._results = new Map<DatasetID, Map<DataID, CachedResult>>();
    this._changeCount = 0;
    this._cellChanges = new Map<number, number>();
    this._arrived = new WeakMap<OsmEntity, number>();
    this._tests = new WeakMap<ConflationRule, RuleTest>();
    this._candidateSides = new WeakMap<OsmEntity, Record<string | symbol, unknown>>();
    this._environment = null;
    this._kinds = new WeakMap<AbstractData, Nullable<Preset>>();
    this._cellEdits = new Map<number, number>();
    this._lastEdit = 0;
    this._wanted = new Map<DatasetID, Map<DataID, WantedResult>>();
    this._isWorking = false;
    this._workGeneration = 0;
    this._nowMs = 0;
    this._unannounced = 0;
    this._announcedAt = 0;
    this._missing = new Map<TileID, Vec2>();
    this._tooManyMissing = false;
    this._testSides = new WeakMap<Record<string, string>, { geometry: ConflationGeometry, side: Record<string | symbol, unknown> }>();
  }


  /**
   * Called after all core objects have been constructed.
   * @return Promise resolved when this component has completed initialization
   */
  public initAsync(): Promise<void> {
    if (this._initPromise) return this._initPromise;

    const context = this.context;
    const editor = context.systems.editor!;
    const rapid = context.systems.rapid!;
    const scheduler = context.systems.scheduler;   // optional
    const schema = context.systems.schema;   // optional
    const spatial = context.systems.spatial!;

    return this._initPromise = super.initAsync()
      .then(() => editor.initAsync())
      .then(() => {
        // Each tick may do a little matching at once (see `resultSoon`).
        scheduler?.addTickCallback('conflation', () => { this._nowMs = 0; });

        editor
          .on('stablechange', (difference: Difference) => this._stableChanged(difference))
          .on('merge', (entityIDs: Iterable<EntityID>) => this._merged(entityIDs));

        // A tile whose data has all been merged (see `EditSystem.mergeAsync`) may have brought
        // nothing that makes a result stale, and still the lines on it can be told apart now.
        spatial.on('datachange', (changes: Map<SpatialID, SpatialChange>) => {
          if (changes.has('editor_base-tiles')) this.emit('conflationchange');
        });

        // A schema change can change what counts as an area, and so which OSM ways are lines to match.
        // It can also change which preset a feature matches, which is what `sameKind()` compares.
        schema?.on('schemachange', () => this.invalidate());

        // A changed lookup table changes the tags of the datasets whose mappings use it, and
        // what the rules that name it say.
        rapid.on('tablechange', (tableID: TableID) => {
          for (const ds of rapid.catalog.values()) {
            if (ds.dictionary?.tablesUsed().has(tableID) || this._rulesUseTable(ds, tableID)) this.invalidate(ds.id);
          }
        });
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
    this._cellEdits.clear();
    this._wanted.clear();
    this._isWorking = false;
    this._workGeneration++;
    this._unannounced = 0;
    this._arrived = new WeakMap<OsmEntity, number>();
    spatial.clearMatching(spatialID => spatialID.endsWith(PIECES_SUFFIX));
    this._tests = new WeakMap<ConflationRule, RuleTest>();
    this._candidateSides = new WeakMap<OsmEntity, Record<string | symbol, unknown>>();
    this._environment = null;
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
   * Returns the conflation result that was last computed for one feature of a dataset, without
   * computing it (or asking for the OSM tiles it needs). It may be out of date.
   * @param ds - The dataset that the feature belongs to
   * @param datum - The feature
   * @return The result, or `undefined` if none has been computed for this version of the feature
   */
  public cachedResult(ds: RapidDataset, datum: AbstractData): ConflationResult | undefined {
    const cached = this._results.get(ds.id)?.get(datum.dataID);
    return (cached?.datum === datum) ? (cached.result ?? undefined) : undefined;
  }


  /**
   * Returns the conflation result for one feature of a dataset, computing it now if needed.
   * (What draws many features asks with `resultSoon()`, so that a frame doesn't wait for them all.)
   * @param ds - The dataset that the feature belongs to
   * @param datum - The new feature
   * @return The result, or `undefined` if conflation is off for the dataset or no rule covers the feature's geometry
   */
  public getResult(ds: RapidDataset, datum: AbstractData): ConflationResult | undefined {
    if (!this.isEnabled(ds)) return undefined;

    const dataID = datum.dataID;
    const cached = this._results.get(ds.id)?.get(dataID);
    // (A new version of the feature, with the same ID, is computed again.)
    if (cached?.datum === datum && !this._staleBy(cached, dataID)) {
      return this._stillHolds(cached, datum);
    }
    return this._refresh(ds, datum);
  }


  /**
   * Returns the conflation result for one feature of a dataset as it's known now, and has it
   * computed soon if it's missing or out of date. For what draws many features at once: all the
   * features in a view of a city can take seconds to match, and a frame can't wait for that.
   * - A result that's there and still holds is returned.
   * - One that the user made stale (an edit near it, an undo, an accept or ignore of some of the
   *   feature) is computed at once, so that what they did shows in the next frame.
   * - Any other that's missing or stale is computed at once during a tick's first `NOW_MS` of
   *   matching: a few new features are drawn right the first time.
   * - After that it waits its turn, and what's returned is the stale result, or `undefined` if
   *   there's none. What waits is computed a slice of a tick at a time (see `_workSlice`), and
   *   `conflationchange` says when there's something new to ask for.
   *
   * Whoever asks should ask again for everything it still wants after `conflationchange`, and
   * call `forgetWanted()` first: what it doesn't ask for again doesn't need computing.
   * Without a scheduler there's no later, and this is `getResult()`.
   * @param ds - The dataset that the feature belongs to
   * @param datum - The new feature
   * @param asker - A name for who's asking, e.g. a layer's ID (see `forgetWanted`)
   * @return The result, which may be out of date. `undefined` if conflation is off for the dataset,
   *   no rule covers the feature's geometry, or the feature waits for its first result.
   */
  public resultSoon(ds: RapidDataset, datum: AbstractData, asker: string): ConflationResult | undefined {
    const context = this.context;
    const scheduler = context.systems.scheduler;   // optional

    if (!scheduler) return this.getResult(ds, datum);
    if (!this.isEnabled(ds)) return undefined;

    const dataID = datum.dataID;
    const cached = this._results.get(ds.id)?.get(dataID);
    const current = (cached?.datum === datum) ? cached : undefined;
    const staleBy: Staleness | null = current ? this._staleBy(current, dataID) : 'arrival';
    if (current && !staleBy) {
      return this._stillHolds(current, datum);
    }

    if (staleBy === 'user' || this._nowMs < NOW_MS) {
      const t0 = performance.now();
      const result = this._refresh(ds, datum);
      this._nowMs += performance.now() - t0;
      return result;
    }

    let list = this._wanted.get(ds.id);
    if (!list) {
      list = new Map<DataID, WantedResult>();
      this._wanted.set(ds.id, list);
    }
    const wanted = list.get(dataID);
    if (wanted) {
      wanted.ds = ds;
      wanted.datum = datum;
      wanted.asker = asker;
    } else {
      list.set(dataID, { ds: ds, datum: datum, asker: asker });
    }
    this._workSoon();

    return current?.result ?? undefined;
  }


  /**
   * Forgets the results that someone asked for with `resultSoon()` and that still wait to be
   * computed. For whoever asks, before it asks again for everything it wants now (the Rapid layer,
   * at the start of a pass): what the view has left behind since isn't computed for nothing.
   * @param asker - The name that the results were asked for with
   */
  public forgetWanted(asker: string): void {
    for (const [datasetID, list] of this._wanted) {
      for (const [dataID, wanted] of list) {
        if (wanted.asker === asker) list.delete(dataID);
      }
      if (!list.size) this._wanted.delete(datasetID);
    }
  }


  /**
   * How many results were asked for with `resultSoon()` and still wait to be computed.
   * @return The number of results
   */
  public get numWaiting(): number {
    let count = 0;
    for (const list of this._wanted.values()) {
      count += list.size;
    }
    return count;
  }


  /**
   * Schedules a slice of the results that wait (see `_workSlice`), unless one is scheduled already.
   */
  protected _workSoon(): void {
    const context = this.context;
    const scheduler = context.systems.scheduler;   // optional

    if (this._isWorking || !scheduler) return;

    this._isWorking = true;
    const generation = this._workGeneration;
    scheduler.schedule(() => this._workSlice(generation))
      .catch(() => {   // (cancelled by a reset of the scheduler)
        if (generation === this._workGeneration) this._isWorking = false;
      });
  }


  /**
   * Computes some of the results that wait (see `resultSoon`), in the order they were asked for:
   * as many as fit in what's left of the tick (and `SLICE_MIN_MS` at least, `SLICE_MAX_MS` at
   * most), then schedules another slice for the rest. So the matching takes its share of each tick
   * and no more, however much of it there is.
   * It emits `conflationchange` when the last of them is done, and every `ANNOUNCE_MS` until then,
   * so that what's worked out shows up while the rest is.
   * @param generation - The `_workGeneration` when the slice was scheduled
   */
  protected _workSlice(generation: number): void {
    const context = this.context;
    const scheduler = context.systems.scheduler;   // optional

    if (generation !== this._workGeneration) return;   // (scheduled before a reset)
    this._isWorking = false;

    const ms = Math.min(SLICE_MAX_MS, Math.max(SLICE_MIN_MS, scheduler?.timeRemaining() ?? 0));
    const deadline = performance.now() + ms;
    let hasTime = true;

    for (const [datasetID, list] of this._wanted) {
      for (const [dataID, wanted] of list) {
        list.delete(dataID);
        if (!this.isEnabled(wanted.ds)) continue;

        this._refresh(wanted.ds, wanted.datum);
        this._unannounced++;
        if (performance.now() >= deadline) {
          hasTime = false;
          break;
        }
      }
      if (!list.size) this._wanted.delete(datasetID);
      if (!hasTime) break;
    }

    const isDone = !this._wanted.size;
    const now = performance.now();
    if (this._unannounced && (isDone || now - this._announcedAt >= ANNOUNCE_MS)) {
      this._unannounced = 0;
      this._announcedAt = now;
      this.emit('conflationchange');
    }
    if (!isDone) {
      this._workSoon();
    }
  }


  /**
   * Returns a cached result that still holds. Something that still needs a tile keeps asking for
   * it: see `OsmService.loadTileAtLoc`, and `VectorTileService.loadMissingTiles` for the rest of a
   * feature that isn't complete.
   * @param cached - The cached result
   * @param datum - The feature
   * @return The result, or `undefined` if no rule covers the feature's geometry
   */
  protected _stillHolds(cached: CachedResult, datum: AbstractData): ConflationResult | undefined {
    if (cached.missing.length || cached.wantsRest) {
      const now = Date.now();
      if (now - cached.askedAt >= ASK_AGAIN_MS) {
        cached.askedAt = now;
        this._loadMissing(cached.missing);
        if (cached.wantsRest) this._loadMissingData(datum);
      }
    }
    return cached.result ?? undefined;
  }


  /**
   * Computes the result for one feature of a dataset, and caches it in place of the one it had.
   * @param ds - The dataset that the feature belongs to
   * @param datum - The new feature
   * @return The result, or `undefined` if no rule covers the feature's geometry
   */
  protected _refresh(ds: RapidDataset, datum: AbstractData): ConflationResult | undefined {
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
    this._wanted.get(ds.id)?.delete(dataID);   // (it isn't waiting anymore)

    const asOf = this._changeCount;
    this._missing.clear();
    this._tooManyMissing = false;
    const result = this._compute(ds, datum);
    // (An `unknown` result is kept too: it holds until another tile of OSM data is merged.)
    const isKnown = !!result && result.status !== 'unknown';
    const missing = (result?.status === 'unknown') ? [...this._missing.values()] : [];
    // The rest of a feature that isn't complete is asked for, unless it couldn't be tested anyway:
    // what's here of it already needs more OSM tiles than it would ask for (a long ferry route).
    const wantsRest = result?.status === 'unknown' && !datum.isComplete() && !this._tooManyMissing;
    this._missing.clear();
    cache.set(dataID, {
      datum: datum,
      result: result ?? null,
      asOf: asOf,
      cells: isKnown ? this._cellsOf(ds, datum) : [],
      acted: result ? rapid.actedRanges(dataID) : [],
      tiles: editor.mergedTileCount,
      missing: missing,
      askedAt: Date.now(),
      wantsRest: wantsRest
    });
    this._loadMissing(missing);
    if (wantsRest) {
      this._loadMissingData(datum);
    }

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
   * Whether a cached result no longer holds, and why: the OSM data changed near the feature after
   * it was computed, or the user has accepted or ignored more (or less) of the feature since.
   * An `unknown` result doesn't look at the OSM data: it waits for the data to be there, so it
   * holds until another tile is merged (any tile: then it's asked again whether it's all there).
   * @param cached - The cached result
   * @param dataID - The feature's data ID
   * @return Why it should be computed again (`user` if the user's doing is any part of it), or `null` if it holds
   */
  protected _staleBy(cached: CachedResult, dataID: DataID): Staleness | null {
    const context = this.context;
    const editor = context.systems.editor!;
    const rapid = context.systems.rapid!;

    if (!cached.result) return null;   // no rule covers the feature: nothing it depends on

    const acted = rapid.actedRanges(dataID);
    if (acted.length !== cached.acted.length) return 'user';
    if (acted.some((range, i) => range[0] !== cached.acted[i][0] || range[1] !== cached.acted[i][1])) return 'user';

    const asOf = cached.asOf;
    if (cached.result.status === 'unknown') {
      return (editor.mergedTileCount !== cached.tiles) ? 'arrival' : null;
    }

    const isEdited = this._lastEdit > asOf;   // (there's been an edit since, somewhere)
    if (!cached.cells) {
      if (isEdited) return 'user';
      return (this._changeCount > asOf) ? 'arrival' : null;
    }

    let staleBy: Staleness | null = null;
    for (const cell of cached.cells) {
      if ((this._cellChanges.get(cell) ?? 0) <= asOf) continue;
      if (!isEdited) return 'arrival';
      if ((this._cellEdits.get(cell) ?? 0) > asOf) return 'user';
      staleBy = 'arrival';
    }
    return staleBy;
  }


  /**
   * Returns the cells of the change grid that a feature's result depends on: the ones within
   * reach of the feature, which is as far as its dataset's rules look (the largest `sameDist`, or
   * as far as an end reaches for something to join).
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
    const meters = Math.max(0, ...(settings?.rules ?? []).map(rule => rule.sameDist), settings?.joinEnds ? END_JOIN_METERS : 0) + REACH_MARGIN_METERS;
    const reach = geoMetersToWorld(meters, part.orig.extent.center()[1]);

    // An area depends on what's inside it too, not only near its edge.
    if (part.type === 'Polygon') {
      return cellsInBox(world.extent.min, world.extent.max, reach);
    }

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
   * A closed path may be an area, and what's inside an area depends on it too (a point in a
   * building that gets an address), so the change is noted all over its box, if that isn't more
   * than `MAX_CELLS`. (An area bigger than that, a park or a campus, is noted along its edge only.)
   * @param coords - The path, in world coordinates (a place that's missing breaks the path)
   * @param isEdit - Whether the user's edit made the change (see `_cellEdits`)
   */
  protected _noteChange(coords: Array<Vec2 | undefined>, isEdit: boolean): void {
    const count = this._changeCount;
    const cells = this._cellChanges;
    const edits = this._cellEdits;

    forEachCellAlong(coords, 0, cell => {
      cells.set(cell, count);
      if (isEdit) edits.set(cell, count);
      return true;
    });

    const first = coords[0];
    const last = coords.at(-1);
    if (coords.length >= 4 && first && last && vecEqual(first, last) && coords.every(Boolean)) {
      const xs = coords.map(coord => coord![0]);
      const ys = coords.map(coord => coord![1]);
      for (const cell of cellsInBox([Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)], 0) ?? []) {
        cells.set(cell, count);
        if (isEdit) edits.set(cell, count);
      }
    }
  }


  /**
   * Notes that a way changed (or arrived), all along it: whatever looks at any part of the way may
   * depend on the rest of it, e.g. on where it ends.
   * @param way - The way
   * @param graph - The graph that the way's nodes are in
   * @param isEdit - Whether the user's edit made the change (see `_cellEdits`)
   */
  protected _noteWay(way: OsmWay, graph: Graph, isEdit: boolean): void {
    this._noteChange(way.nodes.map(nodeID => (graph.hasEntity(nodeID) as OsmNode | undefined)?.worldCoord()), isEdit);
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
        this._noteChange(path, false);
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
    this._lastEdit = this._changeCount;

    // As it is now: what changed, and whatever that's part of (a moved node's ways, a changed
    // multipolygon's members).
    for (const entity of difference.complete().values()) {
      if (entity?.type === 'way') {
        this._noteWay(entity as OsmWay, graph, true);
      } else if (entity?.type === 'node') {
        this._noteChange([(entity as OsmNode).worldCoord()], true);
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
        this._noteChange((base as OsmWay).nodes.map(coordBefore), true);
      } else if (base?.type === 'node') {
        this._noteChange([(base as OsmNode).worldCoord()], true);
        for (const way of (head ? graph.parentWays(head as OsmNode) : [])) {
          if (!changes.has(way.id)) this._noteChange(way.nodes.map(coordBefore), true);
        }
      }
    }
    this.emit('conflationchange');
  }


  /**
   * Flushes cached results so they are recomputed on next access, and emits `conflationchange`.
   * Call this after changing a dataset's rules (including editing a rule in place) or its data mapping.
   * @param datasetID - Flush only this dataset's results (default: all datasets)
   */
  public invalidate(datasetID?: DatasetID): void {
    // A data mapping may have changed, or the schema: what kind of thing each feature is goes too,
    // and the lists of the schema's that the rules' conditions name. Rules may have been edited in
    // place, so their conditions are parsed again too (it's cheap).
    this._kinds = new WeakMap<AbstractData, Nullable<Preset>>();
    this._tests = new WeakMap<ConflationRule, RuleTest>();
    this._candidateSides = new WeakMap<OsmEntity, Record<string | symbol, unknown>>();
    this._environment = null;
    this._flush(datasetID);
  }


  /**
   * Flushes cached results, and emits `conflationchange`. What was worked out from the datasets
   * alone (`_kinds`, `_tests`) is kept: this is for a change to the OSM data that's too big to follow (see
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
      this._wanted.delete(datasetID);
      spatial.clearCache(spatialID + PIECES_SUFFIX);
    } else {
      this._results.clear();
      this._wanted.clear();
      this._cellChanges.clear();   // (nothing is left that was computed before them)
      this._cellEdits.clear();
      spatial.clearMatching(spatialID => spatialID.endsWith(PIECES_SUFFIX));
    }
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

    const conflation = ds.conflation;
    if (!conflation) return undefined;

    return this._conflate(datum, conflation, () => ds.dictionary ? ds.dictionary.applyTransforms(datum.properties) : datum.properties);
  }


  /**
   * Computes the result for one feature, with the settings and the tags that it's given.
   * @param datum - The new feature
   * @param conflation - The rules, and whether the ends of lines join
   * @param tagsOf - Returns the feature's tags, after the data mapping (it isn't called for a feature that no rule covers)
   * @return The result, or `undefined` if no rule covers the feature's geometry
   */
  protected _conflate(
    datum: GeoJSONData,
    conflation: Pick<ConflationSettings, 'rules' | 'joinEnds'>,
    tagsOf: () => Record<string, unknown>
  ): ConflationResult | undefined {
    const part = datum.geoms.parts[0];   // single part only, like `actionRapidAcceptFeature`
    if (!part?.orig || !part.world) return undefined;

    const geometry: ConflationGeometry = part.type === 'LineString' ? 'line' : part.type === 'Polygon' ? 'area' : 'point';
    const rules = (conflation.rules ?? []).filter(rule => rule.source.geometry === geometry);
    if (!rules.length) return undefined;

    const tags = tagsOf();
    if (geometry === 'line') {
      return this._conflateLine(datum, rules, !!conflation.joinEnds, tags, part);
    } else if (geometry === 'area') {
      return this._conflateArea(datum, rules, tags, part);
    } else {
      return this._conflatePoint(datum, rules, tags, part);
    }
  }


  /**
   * Compares a feature with the map using settings that aren't saved (for the Match step of the
   * Dataset Settings screen, which shows what the rules do as they're changed). Nothing is kept: the
   * dataset's own results and pieces stay as they are, no OSM data is loaded for it, and what the
   * user accepted or ignored doesn't count.
   * @param datum - The feature
   * @param tags - Its tags, after the data mapping
   * @param conflation - The rules, and whether the ends of lines join
   * @return The result, or `undefined` if no rule covers the feature's geometry
   */
  public previewFeature(datum: GeoJSONData, tags: Record<string, unknown>, conflation: Pick<ConflationSettings, 'rules' | 'joinEnds'>): ConflationResult | undefined {
    const context = this.context;

    const copy = new GeoJSONData(context, {
      id: 'feature',
      spatialID: PREVIEW_ID,
      datasetID: datum.props.datasetID,
      serviceID: datum.props.serviceID,
      missingTileIDs: datum.props.missingTileIDs,
      geojson: datum.asGeoJSON()
    });
    const result = this._conflate(copy, conflation, () => tags);
    this._missing.clear();   // (the tiles that it needs aren't asked for)
    this._tooManyMissing = false;
    return result;
  }


  /**
   * The environment that rules' conditions are parsed in: with the schema's lists
   * (`candidate.highway in lists.path_highway_values`, see `SchemaSystem.lists`), the lookup tables
   * (`tables`, see `RapidSystem.tableRows`), and `sameKind()`. Without a schema there's no list, and
   * a condition that names one holds for nothing.
   * @return The environment (made when it's first needed, and again after `invalidate`)
   */
  public get environment(): ExpressionEnvironment {
    const context = this.context;
    const rapid = context.systems.rapid!;
    const schema = context.systems.schema;   // optional

    if (!this._environment) {
      this._environment = Expression.environment({
        lists: schema?.lists ?? NO_LISTS,
        tables: () => rapid.tableRows,
        sameKind: sameKindOf
      });
    }
    return this._environment;
  }


  /**
   * Returns `true` if a dataset's rules name a lookup table (`tables.road_types`), so what they say
   * changes with it.
   * @param  ds - The dataset
   * @param  tableID - The table
   * @return `true` if one does
   */
  protected _rulesUseTable(ds: RapidDataset, tableID: TableID): boolean {
    const environment = this.environment;
    return (ds.conflation?.rules ?? []).some(rule => {
      const text = ruleCondition(rule);
      return !!text && new Expression(text, { environment: environment, maps: RULE_MAPS }).tables.includes(tableID);
    });
  }


  /**
   * Returns a rule's condition, parsed, in the parts that the features are checked by: the part
   * that reads only the source (checked once for each source feature), the part that reads only
   * the candidate (once for each candidate), and the part that reads both (for each pair). They're the
   * condition's top-level `&&`s, put together (see `Expression.conjuncts`).
   * @param rule - The rule
   * @return The parts (cached until the rules may have changed, see `invalidate`)
   */
  protected _testOf(rule: ConflationRule): RuleTest {
    let test = this._tests.get(rule);
    if (test) return test;

    const environment = this.environment;
    test = { source: null, candidate: null, pair: null, error: null };
    const text = ruleCondition(rule);
    if (text) {
      const expr = new Expression(text, { environment: environment, maps: RULE_MAPS });
      if (expr.error) {
        test.error = expr.error;
      } else {
        const groups: Record<'source' | 'candidate' | 'pair', string[]> = { source: [], candidate: [], pair: [] };
        for (const part of expr.conjuncts()) {
          const readsSource = part.reads.has('source') || part.reads.has('tags');
          const group = part.reads.has('candidate') ? (readsSource ? 'pair' : 'candidate') : 'source';
          groups[group].push(`(${part.text})`);
          if (group === 'pair') {   // (what it needs of the source is known before there's a candidate)
            const condition = sourceConditionOf(part);
            if (condition) groups.source.push(condition);
          }
        }
        const make = (parts: string[]): Expression | null => parts.length ? new Expression(parts.join(' && '), { environment: environment, maps: RULE_MAPS }) : null;
        test.source = make(groups.source);
        test.candidate = make(groups.candidate);
        test.pair = make(groups.pair);
      }
    }
    this._tests.set(rule, test);
    return test;
  }


  /**
   * Whether a part of a rule's condition holds for two features' tags. A part that fails, or gives
   * anything but `true`, doesn't hold.
   * @param expr - The part, or `null` for none (which holds)
   * @param source - The source's side (see `_sourceSide`)
   * @param candidate - The candidate's side (see `_candidateSide`)
   * @return `true` if it holds
   */
  protected _holds(expr: Expression | null, source: ExpressionValues, candidate: Record<string | symbol, unknown>): boolean {
    if (!expr) return true;
    if (expr.error) return false;
    try {
      return expr.evaluate({ source: source.source, tags: source.tags, candidate: candidate }) === true;
    } catch {
      return false;
    }
  }


  /**
   * Whether a source feature meets the part of a rule's condition that reads only the source. A rule
   * that it doesn't meet can't say "same" for it.
   * @param rule - The rule
   * @param source - The source's side (see `_sourceSide`)
   * @return `true` if it meets it
   */
  protected _meetsSource(rule: ConflationRule, source: ExpressionValues): boolean {
    const test = this._testOf(rule);
    return !test.error && this._holds(test.source, source, NO_TAGS);
  }


  /**
   * Whether a rule allows a candidate feature to be the same thing as the source, by its geometry and
   * the two features' tags: the candidate has the rule's candidate geometry, and the rule's condition
   * holds for the two (the part about the source alone is `_meetsSource`).
   * @param rule - The rule
   * @param feature - The candidate feature (see `CandidateFeature`)
   * @param source - The source's side (see `_sourceSide`)
   * @param graph - The graph that the candidate is in
   * @return `true` if the rule allows it
   */
  protected _allows(rule: ConflationRule, feature: CandidateFeature, source: ExpressionValues, graph: Graph): boolean {
    if (!CANDIDATE_GEOMETRY[rule.candidate.geometry].includes(feature.geometry)) return false;

    const test = this._testOf(rule);
    if (test.error) return false;
    if (!test.candidate && !test.pair) return true;

    const candidate = this._candidateSide(feature, graph);
    return this._holds(test.candidate, NO_SOURCE, candidate) && this._holds(test.pair, source, candidate);
  }


  /**
   * Returns a source feature's side of a rule: its source fields (`source`), and its tags (`tags`),
   * which also know what kind of thing it is, for `sameKind()` (see `_sourceKind`).
   * @param datum - The source feature
   * @param sourceTags - The source feature's tags, after the data mapping
   * @param geometry - The source feature's geometry
   * @param loc - Where the source feature is, as `[lon, lat]`
   * @return The side
   */
  protected _sourceSide(datum: AbstractData, sourceTags: Record<string, unknown>, geometry: ConflationGeometry, loc: Vec2): ExpressionValues {
    return {
      source: (datum instanceof GeoJSONData) ? datum.properties : NO_TAGS,
      tags: { ...sourceTags, [KIND]: () => this._sourceKind(datum, sourceTags, geometry, loc) }
    };
  }


  /**
   * Returns a candidate feature's side of a rule: its tags, which also know what kind of thing it is,
   * for `sameKind()` (the preset it matches). Kept for the entity, which doesn't change.
   * @param feature - The candidate feature (see `CandidateFeature`)
   * @param graph - The graph that the candidate is in
   * @return The side
   */
  protected _candidateSide(feature: CandidateFeature, graph: Graph): Record<string | symbol, unknown> {
    const context = this.context;
    const schema = context.systems.schema;   // optional

    const entity = feature.entity;
    let side = this._candidateSides.get(entity);
    if (!side) {
      side = { ...feature.tags, [KIND]: () => schema ? schema.match(entity, graph) : undefined };
      this._candidateSides.set(entity, side);
    }
    return side;
  }


  /**
   * Tests a rule's formula on two features, as written (for the editor of a rule, see
   * `UiRapidMatchRuleEditor`): whether it holds, and whether each of its parts does. What kind of
   * thing each feature is, for `sameKind()`, is the preset its tags match.
   * @param formula - The formula (see `ConflationRule.formula`)
   * @param source - The source's tags (after the data mapping), its source fields, and its geometry
   * @param candidate - The candidate's tags, and its geometry
   * @return Whether it holds, and each of its top-level `&&`s; or why it can't be read
   */
  public testRule(
    formula: string,
    source: { tags: Record<string, string>, fields: Record<string, unknown>, geometry: ConflationGeometry },
    candidate: { tags: Record<string, string>, geometry: ConflationGeometry }
  ): RuleTestResult {
    const environment = this.environment;
    const text = formula.trim();
    if (!text) return { error: null, holds: true, parts: [] };

    const expr = new Expression(text, { environment: environment, maps: RULE_MAPS });
    if (expr.error) return { error: expr.error, holds: false, parts: [] };

    const sourceSide = this._testSide(source.tags, source.geometry);
    const candidateSide = this._testSide(candidate.tags, candidate.geometry);

    let error: string | null = null;
    const holds = (e: Expression): boolean => {
      try {
        return e.evaluate({ source: source.fields, tags: sourceSide, candidate: candidateSide }) === true;
      } catch (err) {
        error ??= (err instanceof Error ? err.message.split('\n')[0] : String(err));
        return false;
      }
    };
    const parts = expr.conjuncts().map(part => ({ text: part.text, holds: holds(new Expression(part.text, { environment: environment, maps: RULE_MAPS })) }));
    return { error: error, holds: holds(expr), parts: parts };
  }


  /**
   * Returns what tests a rule's formula on many sources, with one candidate (for the editor of a
   * rule, which says how many of the dataset's features the rule would take to be that candidate).
   * The formula is parsed once, the candidate's kind is looked up once, and so is each source's, for
   * as long as the source's tags are the same object (`_testSides`).
   * @param formula - The formula (see `ConflationRule.formula`)
   * @param sourceGeometry - The sources' geometry
   * @param candidate - The candidate's tags, and its geometry
   * @return A function that says whether the formula holds for a source (its fields, and its tags
   *   after the data mapping), and throws if it fails for it; `null` if the formula can't be read
   */
  public ruleTester(
    formula: string,
    sourceGeometry: ConflationGeometry,
    candidate: { tags: Record<string, string>, geometry: ConflationGeometry }
  ): ((source: { tags: Record<string, string>, fields: Record<string, unknown> }) => boolean) | null {
    const text = formula.trim();
    if (!text) return () => true;

    const expr = new Expression(text, { environment: this.environment, maps: RULE_MAPS });
    if (expr.error) return null;

    const candidateSide = this._testSide(candidate.tags, candidate.geometry);
    return (source) => {
      let side = this._testSides.get(source.tags);
      if (side?.geometry !== sourceGeometry) {
        side = { geometry: sourceGeometry, side: this._testSide(source.tags, sourceGeometry) };
        this._testSides.set(source.tags, side);
      }
      return expr.evaluate({ source: source.fields, tags: side.side, candidate: candidateSide }) === true;
    };
  }


  /**
   * Returns what tests a rule's formula on source features alone, before there's a candidate (for the
   * Match step, which says how many of the dataset's features each rule can apply to). It says the same as
   * matching does (see `_meetsSource`). The formula is parsed once.
   * @param formula - The formula (see `ConflationRule.formula`)
   * @return A function that tests a source (its fields, and its tags after the data mapping); `null`
   *   if the formula can't be read
   */
  public sourceTester(formula: string): ((source: { tags: Record<string, string>, fields: Record<string, unknown> }) => RuleSourceTest) | null {
    const environment = this.environment;
    const text = formula.trim();
    if (!text) return () => ({ applies: true, parts: [] });

    const expr = new Expression(text, { environment: environment, maps: RULE_MAPS });
    if (expr.error) return null;

    const parts = expr.conjuncts().map(part => {
      const condition = sourceConditionOf(part);
      return {
        text: part.text,
        readsCandidate: part.reads.has('candidate'),
        expr: condition ? new Expression(condition, { environment: environment, maps: RULE_MAPS }) : null
      };
    });
    return (source) => {
      const sides: ExpressionValues = { source: source.fields, tags: source.tags };
      const tested = parts.map(part => {
        const holds = this._holds(part.expr, sides, NO_TAGS);
        return { text: part.text, holds: (holds && part.readsCandidate) ? null : holds };
      });
      return { applies: tested.every(part => part.holds !== false), parts: tested };
    };
  }


  /**
   * Returns one side of a rule, for a test from the editor of a rule: the tags, and the way to find
   * what kind of thing the feature is (the preset its tags match, looked up once, when it's asked).
   * @param tags - The feature's tags
   * @param geometry - The feature's geometry
   * @return The side
   */
  protected _testSide(tags: Record<string, string>, geometry: ConflationGeometry): Record<string | symbol, unknown> {
    const context = this.context;
    const schema = context.systems.schema;   // optional

    let kind: Nullable<Preset> | null = null;
    let isKnown = false;
    const kindOf = (): Nullable<Preset> => {
      if (!isKnown) {
        isKnown = true;
        if (schema) {
          const preset = schema.matchTags(tags, geometry);
          kind = (preset && !preset.isGeneric()) ? preset : null;
        } else {
          kind = undefined;
        }
      }
      return kind;
    };
    return { ...tags, [KIND]: kindOf };
  }


  /**
   * What kind of thing a source feature is: the preset that it would match if it were accepted,
   * which is the preset that its tags match after the data mapping.
   *
   * (This is the one place that says what a source feature is, in the candidate's terms. A dataset
   * with a schema of its own could answer here with the candidate presets that its own preset stands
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
   * Whether OSM data is loaded at every one of some places, and in the editor: a tile's data is
   * merged a while after its request completes, and until then nothing there can be called new
   * (see `EditSystem.isDataMergedAt`).
   * Without an OSM service (tests, or a build without one), whatever is in the graph is all there is.
   * Where it isn't, the tiles that are missing are noted, for `getResult` to ask for (see `_loadMissing`).
   * A feature that needs more tiles than `OsmService.maxWantedTiles` notes none: it's tested once
   * the user has looked along it.
   * @param coords - World coordinates
   * @return `true` if loaded at all of them
   */
  protected _isLoaded(coords: Vec2[]): boolean {
    const context = this.context;
    const editor = context.systems.editor!;
    const osm = context.services.osm;

    if (!osm) return true;
    if (editor.isDataMergedAt(coords)) return true;

    const missing = new Map<TileID, Vec2>();   // a place on each tile that's missing, by tile ID
    for (const coord of coords) {
      if (editor.isDataMergedAt([coord])) continue;
      const tile = osm.getTileAtLoc(projWorldToWgs84(coord));
      if (missing.has(tile.id)) continue;
      missing.set(tile.id, tile.wgs84Extent.center());
      if (this._missing.size + missing.size > osm.maxWantedTiles) {
        this._missing.clear();
        this._tooManyMissing = true;
        return false;
      }
    }
    for (const [tileID, loc] of missing) {
      this._missing.set(tileID, loc);
    }
    return false;
  }


  /**
   * Asks for the OSM tiles that a feature can't be tested without, outside of the view's own tiles
   * (a long line, or one that clips the corner of a tile the user never looked at), as the
   * operations' "not downloaded" checks do. `OsmService` loads them after the view's tiles.
   * Only while OSM data loads for the view: not zoomed out, where that would be too many requests.
   * The result is asked again when a tile is merged (see `_staleBy`). Until then, `getResult` asks
   * for the tiles again now and then, while the feature is drawn, so they stay on the wanted list.
   * @param locs - A place on each tile, WGS84 [lon, lat]
   */
  protected _loadMissing(locs: Vec2[]): void {
    const context = this.context;

    if (!locs.length || context.inIntro || !context.canLoadOsmData()) return;

    for (const loc of locs) {
      context.loadTileAtLoc(loc);
    }
  }


  /**
   * Asks for the rest of a feature that isn't complete: the vector tiles it goes on into (see
   * `VectorTileService.loadMissingTiles`), from the service that made it (a vector tile source's,
   * or Overture's). Until they arrive, the feature can't be tested. The result is computed again
   * when the feature is replaced, and until then `getResult` asks again now and then, while it's drawn.
   * @param datum - The feature
   */
  protected _loadMissingData(datum: AbstractData): void {
    const context = this.context;

    if (context.inIntro || !(datum instanceof GeoJSONData)) return;

    // (`missingTileIDs` is set only by a vector tile service, or one that extends it.)
    const service = context.services[datum.serviceID] as VectorTileService | undefined;
    service?.loadMissingTiles?.(datum);
  }


  /**
   * Matches a source LineString against candidate (OSM) features.
   * The segment index holds OSM ways; each one is resolved to the feature it represents
   * (`OsmWay.asFeature`), so an untagged multipolygon edge counts as its relation.
   *
   * The source is sampled at points along its length, and each sample is triaged on
   * its own: *matched* if some rule says a candidate feature is the same there (beside the line within
   * `sameDist`, heading the same way within `sameAngle`, and all the rule's conditions hold), and
   * *unmatched* otherwise. Consecutive samples with the same status form runs.
   *
   * "Beside" is measured across the line: along the perpendicular to the segment that the sample is
   * on, to where the candidate crosses it. A candidate that's only ahead of the line's end, or behind its
   * start, is near the line but not beside it. That's something for the end to join, not a stretch
   * that's mapped. "Heading the same way" compares the candidate with that same segment, more loosely
   * where the line is bendy.
   * @param datum - The source feature
   * @param rules - The rules whose source geometry is 'line'
   * @param joinEnds - Whether the line's ends join lines of its own kind (see `mayJoinEnd`)
   * @param sourceTags - The source feature's tags, after the data mapping
   * @param part - The source feature's geometry
   * @return The result
   */
  protected _conflateLine(
    datum: GeoJSONData,
    rules: ConflationRule[],
    joinEnds: boolean,
    sourceTags: Record<string, unknown>,
    part: GeometryPart
  ): ConflationResult {
    const context = this.context;
    const editor = context.systems.editor!;
    const rapid = context.systems.rapid!;
    const schema = context.systems.schema;   // optional

    const dataID = datum.dataID;
    const graph = editor.stable.graph!;
    const rulesets = schema?.getScope('osm').rulesets;

    // Rules whose condition on the source alone this feature fails can't say "same" for it.
    const sourceSide = this._sourceSide(datum, sourceTags, 'line', part.orig!.extent.center());
    const active = rules.filter(rule => this._meetsSource(rule, sourceSide));
    // Whether the line's ends join anything: a line that's walked on joins lines that are walked
    // on, a road joins roads (see `endJoinKind`), and a line of neither kind (a stream, a line with
    // no data mapping yet) joins nothing. When Rapid doesn't know, it leaves the line alone, and
    // without a schema there are no kinds to read. (What it joins where it crosses a way isn't
    // found here. The crossing ways validator's fix does that when the line is accepted: see
    // `actionRapidAcceptFeature`.)
    const endsJoin = joinEnds && !!endJoinKind(sourceTags, rulesets);

    const loc = part.orig!.extent.center();
    const lat = loc[1];
    const metersPerWorld = 1 / geoMetersToWorld(1, lat);
    const noRule = !active.length || undefined;
    const reaching = noRule ? rules : active;   // (with no rule that applies, the debug layer shows where it would be tested)
    const queryMeters = Math.max(0, ...reaching.map(rule => rule.sameDist));
    const queryR = geoMetersToWorld(queryMeters, lat);

    // Samples are spaced by the smallest `sameDist` of the rules that apply to this line, so runs have
    // that resolution. (Not of all the rules: a dataset's 10 m rule for paths isn't about its roads.)
    // Each query box reaches out to the largest `sameDist`, so every rule's candidates are found.
    const spacing = Math.max(MIN_SAMPLE_METERS, Math.min(...reaching.map(rule => rule.sameDist)));
    const source = part.world!.outer!;
    const sourceMeters = geomPathLength(source) * metersPerWorld;
    const dist = geomLineDistances(source);
    const window = geoMetersToWorld(spacing, lat);   // the stretch of the line that says how bendy it is, and which way an end is heading
    const samples = geomSamplesAlong(source, dist, window);
    const distOf = (pos: { index: number; t: number }) => dist[pos.index] + pos.t * (dist[pos.index + 1] - dist[pos.index]);
    const endEpsilon = geoMetersToWorld(END_AT_METERS, lat);   // this close to an end of the line is at it

    // Whether the line is a stub for a rule: too short to have a direction (see `hitsAt`), shorter than
    // `STUB_METERS`, or than the rule's `sameDist` if that's smaller still.
    const isStubFor = (rule: ConflationRule): boolean => sourceMeters < Math.min(rule.sameDist, STUB_METERS);

    // The directions of the line's own segments at a position: the one it's on, or both where it's on
    // a vertex (within the precision that boundaries are found to).
    // A segment no longer than that precision says nothing about the line's direction, so it counts
    // only if there's nothing else: data has them, like an 8 mm segment due east at the end of a
    // sidewalk that heads southwest (Albany, `17173_1`). On one, it's the segments either side.
    const localAt = (pos: { index: number; t: number }): number[] => {
      const i = pos.index;
      const length = dist[i + 1] - dist[i];
      const segments = [i];
      if (pos.t * length <= endEpsilon && i > 0) segments.push(i - 1);
      if ((1 - pos.t) * length <= endEpsilon && i + 2 < source.length) segments.push(i + 1);
      const long = segments.filter(k => dist[k + 1] - dist[k] > endEpsilon);
      const dirs = (long.length ? long : segments.filter(k => dist[k + 1] > dist[k]))   // (a segment with no length has no direction)
        .map(k => vecAngle(source[k], source[k + 1]));
      return dirs.length ? dirs : [vecAngle(source[i], source[i + 1])];
    };

    // Where OSM data isn't loaded all along the line, it can't be triaged yet. The stretches the user
    // already accepted or ignored still drop out (e.g. right after a session is restored), so what's
    // left of the line is its runs, and accepting it doesn't add the accepted stretches again.
    // Slivers are dropped as they are for a triaged line, below.
    // Its samples are `unknown`, so the debug layer shows where it would be tested, and that it isn't yet.
    // Nor can a line that isn't complete (a road from vector tiles, some of whose tiles aren't loaded):
    // it grows when they arrive, and runs are fractions of the whole line. Unless no rule could say
    // it's mapped and its ends join nothing (a ferry route): then it's new however much of it there
    // is, and its tiles aren't loaded for nothing.
    // (OSM data is asked for along what's here of it either way: see `getResult`.)
    const isLoaded = this._isLoaded(samples.map(sample => sample.coord));
    const waitsForRest = !datum.isComplete() && (active.length > 0 || endsJoin);
    if (waitsForRest || !isLoaded) {
      const acted = rapid.actedRanges(dataID);
      const total = dist.at(-1)!;
      const runs: LineRun[] = [];
      for (const span of (acted.length ? subtractRanges([0, 1], acted) : [])) {
        if ((span[1] - span[0]) * sourceMeters < spacing) continue;
        const start = geomPositionAlong(source, dist, span[0] * total);
        const end = geomPositionAlong(source, dist, span[1] * total);
        const coords = subLine(source, start, end).map(coord => projWorldToWgs84(coord));
        runs.push({ status: 'unknown', range: span, coords: coords });
      }

      const unknownSamples: SampleMatch[] = samples.map(sample => {
        const at = (total > 0) ? distOf(sample) / total : 0;
        return {
          coord: sample.coord,
          status: 'unknown',
          entityIDs: [],
          wayIDs: [],
          headings: reaching.every(isStubFor) ? [] : localAt(sample),
          acted: (acted.length > 0 && !runs.some(run => at >= run.range[0] && at <= run.range[1])) || undefined
        };
      });

      if (!acted.length) {
        return { dataID: dataID, status: 'unknown', partial: false, candidates: [], samples: unknownSamples, noRule: noRule, queryRadius: queryR };
      }
      this._makePieces(datum, runs, sourceMeters);
      return { dataID: dataID, status: 'unknown', partial: false, candidates: [], samples: unknownSamples, noRule: noRule, queryRadius: queryR, runs: runs };
    }

    // A line with no length (its points are all in one place) has no stretches to cut it into.
    // It's new, as a whole: accepting or ignoring it acts on the feature itself.
    if (!(sourceMeters > 0)) {
      return { dataID: dataID, status: 'unmatched', partial: false, candidates: [] };
    }

    const nodeCoords = new Map<EntityID, Vec2>();
    const features = new Map<EntityID, OsmFeature | null>();   // by wayID; `null` if the way is missing
    const agrees = new Map<string, boolean>();                 // by `${ruleIndex}:${entityID}`
    const joinReaches = new Map<EntityID, number>();           // by feature entityID
    const allows = new Map<string, boolean>();                 // by `${ruleIndex}:${entityID}`
    const allowedBySome = new Map<EntityID, boolean>();        // by feature entityID
    const wayCoords = new Map<EntityID, Vec2[] | null>();      // by wayID; `null` if a node of the way is missing
    const sampleMatches: SampleMatch[] = [];
    const joinSearches: JoinSearch[] = [];                     // where something to join was looked for

    const coordOf = (nodeID: EntityID): Vec2 | undefined => {
      let coord = nodeCoords.get(nodeID);
      if (!coord) {
        coord = (graph.hasEntity(nodeID) as OsmNode | undefined)?.worldCoord();
        if (!coord) return undefined;
        nodeCoords.set(nodeID, coord);
      }
      return coord;
    };

    // The coordinates of a way's nodes, or `null` for a way that's closed, or missing some (cached).
    const openWayCoordsOf = (wayID: EntityID): Vec2[] | null => {
      let coords = wayCoords.get(wayID);
      if (coords === undefined) {
        coords = openWayCoords(graph, wayID);
        wayCoords.set(wayID, coords);
      }
      return coords;
    };

    // Whether a point is past the end of a way, not beside it (see `isPastEndOfWay`): `sameDist` is
    // a tolerance to the side of a way, and a way doesn't reach past its own end.
    // (Looking across the line, in `hitsAt`, leaves out most of what's past an end. This is for what
    // it doesn't: a line that meets the end of a way at a slant still crosses the way's last
    // segment there, and a line that begins on a way's end node touches it.)
    const isPastEndOf = (wayID: EntityID, coord: Vec2, atLineEnd: boolean): boolean => {
      const coords = openWayCoordsOf(wayID);
      return !!coords && isPastEndOfWay(coords, coord, atLineEnd, metersPerWorld);
    };

    // How far a point is from a way, in any direction, in meters.
    const distanceToWay = (wayID: EntityID, coord: Vec2): number => {
      const way = graph.hasEntity(wayID) as OsmWay | undefined;
      const coords = (way?.nodes ?? []).map(coordOf).filter(c => !!c);
      return (vecProject(coord, coords)?.distance ?? Infinity) * metersPerWorld;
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

    // How far an end of the line may be from this candidate and still join it, in meters: -1 if the
    // line may not join it (cached). By the rule that the almost junction validator goes by when the
    // line is accepted (`mayJoinEnd`, with `sameKind`, as `actionRapidAcceptFeature` asks).
    const joinReach = (feature: OsmFeature): number => {
      const entityID = feature.entity.id;
      let reach = joinReaches.get(entityID);
      if (reach === undefined) {
        reach = (endsJoin && mayJoinEnd(sourceTags, feature.tags, rulesets, true)) ? END_JOIN_METERS : -1;
        joinReaches.set(entityID, reach);
      }
      return reach;
    };
    // The same, for a way: only a way that's a line is joined, not the edge of an area.
    const reachOf = (wayID: EntityID): number => {
      const feature = featureOf(wayID);
      return (feature?.geometry === 'line') ? joinReach(feature) : -1;
    };

    // Whether this candidate's tags let the rule `active[r]` say it's the same thing as the line,
    // whatever kind of thing each is: the rule's condition, with `sameKind()` left out (it holds for
    // a side that doesn't know its kind) (cached).
    const kindless: ExpressionValues = { source: sourceSide.source, tags: { ...sourceTags } };
    const tagsAgree = (r: number, feature: OsmFeature): boolean => {
      const key = `${r}:${feature.entity.id}`;
      let ok = agrees.get(key);
      if (ok === undefined) {
        ok = this._allows(active[r], feature, kindless, graph);
        agrees.set(key, ok);
      }
      return ok;
    };

    // Whether the rule `active[r]` allows this candidate to be the same thing as the line: its
    // geometry, and the rule's whole condition, `sameKind()` too (cached).
    const ruleAllows = (r: number, feature: OsmFeature): boolean => {
      const key = `${r}:${feature.entity.id}`;
      let ok = allows.get(key);
      if (ok === undefined) {
        ok = this._allows(active[r], feature, sourceSide, graph);
        allows.set(key, ok);
      }
      return ok;
    };

    // Whether any rule allows this candidate to be the same thing as the line (cached).
    const someRuleAllows = (feature: OsmFeature): boolean => {
      const entityID = feature.entity.id;
      let ok = allowedBySome.get(entityID);
      if (ok === undefined) {
        ok = active.some((rule, r) => ruleAllows(r, feature));
        allowedBySome.set(entityID, ok);
      }
      return ok;
    };

    // For each candidate feature that some rule says is the same at a position on the source line,
    // finds its closest segment there.
    // A candidate is the same where it's beside the line: it crosses the perpendicular to the line
    // through the position, within `sameDist`. (Not: anywhere within `sameDist` of the position.
    // That reaches ahead of a line's end too, where a way that the line is about to meet would
    // count as the line itself, and the last `sameDist` of the line as already mapped.)
    // The line's direction at the position is that of the segment it's on (of both segments, on a
    // vertex): what's drawn there, not an average over a stretch of the line.
    // An end of the line that's on a way may only touch it there: where the line meets a loop, or a
    // road that turns, the way goes on to both sides, and is "beside" the end. So the way counts at the
    // end only if it counts a little further along the line too (`TOUCH_METERS`). `isInside` is for
    // asking about that place.
    const hitsAt = (pos: LinePosition, isInside = false): Map<EntityID, SampleHit> => {
      const coord = pos.coord;
      const d = distOf(pos);
      const local = localAt(pos);    // the directions of the line's own segments there
      const bend = bendAt(d);        // how much the line's direction changes around the position, in degrees
      const atLineEnd = d <= endEpsilon || d >= dist.at(-1)! - endEpsilon;
      const best = new Map<EntityID, SampleHit>();
      const query = {
        minX: coord[0] - queryR, minY: coord[1] - queryR,
        maxX: coord[0] + queryR, maxY: coord[1] + queryR
      };
      const segments = active.length ? editor.segmentsInBox(query, graph) : [];
      const pastEnd = new Map<EntityID, boolean>();   // by wayID, for this position
      const isOnWay = new Map<EntityID, boolean>();   // by wayID, for this position
      let inside: Map<EntityID, SampleHit> | undefined;   // the hits a little further along the line, worked out if they're needed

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

        // Nor does it count where an end of the line only touches it (see above).
        if (atLineEnd && !isInside) {
          let isOn = isOnWay.get(wayID);
          if (isOn === undefined) {
            isOn = distanceToWay(wayID, coord) <= END_AT_METERS;
            isOnWay.set(wayID, isOn);
          }
          if (isOn) {
            const inward = Math.min(geoMetersToWorld(TOUCH_METERS, lat), dist.at(-1)! / 2);
            inside ??= hitsAt(geomPositionAlong(source, dist, (d <= endEpsilon) ? inward : dist.at(-1)! - inward), true);
            if (!inside.has(entityID)) continue;
          }
        }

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
          // a few centimeters that points somewhere else. A candidate that follows the same bend can't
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
            best.set(entityID, { entityID: entityID, wayID: wayID, distance: distance });
          }
        }
      }
      return best;
    };

    // Triages a position on the line by its best candidate features there.
    const matchOf = (pos: LinePosition, best: Map<EntityID, SampleHit>): SampleMatch => {
      const hits = [...best.values()];
      const status: ConflationStatus = hits.length ? 'matched' : 'unmatched';
      hits.sort((a, b) => a.distance - b.distance);
      return {
        coord: pos.coord,
        status: status,
        entityIDs: hits.map(h => h.entityID),
        wayIDs: hits.map(h => h.wayID),
        headings: reaching.every(isStubFor) ? [] : localAt(pos)
      };
    };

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

    // What an end of the line would join, within `END_JOIN_METERS` and at any angle: a line that it
    // may join (see `joinReach`). The ends aren't joined here: the almost
    // junction validator does that when the line is accepted, with the same function
    // (`findEndJoin`). This is asked only to tell that a short line adds nothing (below).
    // (A way that is the same as the line and runs along its end never gets there: the end is
    // already mapped, and isn't looking. One that's further off than `sameDist` does: the sidewalk
    // across the verge.)
    const endJoinMeters = endsJoin ? END_JOIN_METERS : 0;

    const endJoinAt = (which: 'start' | 'end'): JoinPoint | undefined => {
      if (endJoinMeters <= 0) return undefined;
      const coord = (which === 'start') ? source[0] : source.at(-1)!;
      const r = geoMetersToWorld(endJoinMeters, lat);
      const box = { minX: coord[0] - r, minY: coord[1] - r, maxX: coord[0] + r, maxY: coord[1] + r };

      const heading = geomHeadingAlong(source, dist, (which === 'start') ? 0 : dist.at(-1)!, window);
      const endPos = geomPositionAlong(source, dist, (which === 'start') ? 0 : dist.at(-1)!);
      const sameAngle = active.length ? Math.max(...active.map(rule => rule.sameAngle ?? DEFAULT_MAX_ANGLE)) : DEFAULT_MAX_ANGLE;

      const query: EndJoinQuery = {
        graph: graph,
        coord: coord,
        outward: (which === 'start') ? heading + Math.PI : heading,
        local: localAt(endPos),
        // (the test that says where a candidate is the same, in `hitsAt`: looser where the line is bendy)
        maxAngle: (bendAt(distOf(endPos)) > sameAngle) ? Math.min(90, BENDY_ANGLE_FACTOR * sameAngle) : sameAngle,
        isStub: sourceMeters < STUB_METERS,
        metersPerWorld: metersPerWorld,
        segments: editor.segmentsInBox(box, graph),
        reachOf: reachOf,
      };
      return findEndJoin(query);
    };

    // How far a cut looks for an existing node to join: as far as matching tolerates, or as an end of
    // the line reaches, if that's further.
    const endMeters = Math.max(END_JOIN_METERS, spacing);
    const searchedFrom = new Map<JoinPoint, Vec2>();   // the joins found by looking around, and the place each was looked for from

    // Finds the nearest node of a way for one end of a run to join, within `endMeters` of it: a junction,
    // or an end of the way. A junction is a node that another way the run could join shares: not where
    // a sidewalk's way meets a street, which is a node of both too, even if the way ends on it.
    // Not a node that the run's other end is nearer to: a short run would be folded onto that end.
    const joinNodeNear = (wayID: EntityID | undefined, coord: Vec2, otherEnd: Vec2): JoinPoint | undefined => {
      const way = wayID && graph.hasEntity(wayID) as OsmWay | undefined;
      if (!way || reachOf(wayID) < 0) return undefined;

      let best: JoinPoint | undefined;
      let bestMeters = endMeters;
      for (const nodeID of new Set(way.nodes)) {
        const node = graph.hasEntity(nodeID);
        const nodeCoord = coordOf(nodeID);
        const meters = nodeCoord ? vecLength(coord, nodeCoord) * metersPerWorld : Infinity;
        if (!node || !nodeCoord || meters > bestMeters) continue;
        if (vecLength(otherEnd, nodeCoord) * metersPerWorld < meters) continue;

        const others = graph.parentWays(node).filter(other => other.id !== wayID && featureOf(other.id)?.geometry === 'line');
        const isJunction = others.some(other => reachOf(other.id) >= 0);
        const isEnd = [way, ...others].every(w => !w.isClosed() && (nodeID === w.first() || nodeID === w.last()));
        if (!isJunction && !isEnd) continue;

        bestMeters = meters;
        best = { wayID: wayID, coord: nodeCoord, nodeID: nodeID };
      }
      if (best) searchedFrom.set(best, coord);
      return best;
    };

    // Where a run meets an already-mapped stretch (a cut), it joins the way that matched there: at
    // the point straight across, or at a node of the way within snapping distance of that point
    // (`joinPointOnWay`). An existing node comes first here too: if that would make a new node, and the
    // way has an end or a junction in reach of the cut, the run joins that. Typically a sidewalk
    // that turns a corner beside the first meters of a crossing: it's cut there, and would join the
    // crossing a meter from where the crossing meets the sidewalk that's mapped. Or a road that
    // carries on from where OSM's ends, drawn some meters to the side.
    const cutJoinAt = (wayID: EntityID | undefined, pos: LinePosition, otherEnd: LinePosition): JoinPoint | undefined => {
      const coord = positionOf(source, pos);
      const across = joinPointOnWay(wayID, coord, graph, metersPerWorld);
      if (!across || across.nodeID) return across;
      return joinNodeNear(wayID, coord, positionOf(source, otherEnd)) ?? across;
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
      if (!feature || !active.some((rule, r) => tagsAgree(r, feature))) return undefined;

      const segment = [startJoin.coord, endJoin.coord];
      const isInReach = coords.every(c => (vecProject(c, segment)?.distance ?? Infinity) * metersPerWorld <= queryMeters);
      return isInReach ? wayID : undefined;
    };

    // Triage each sample by its best candidate features.
    for (const sample of samples) {
      sampleMatches.push(matchOf(sample, hitsAt(sample)));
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
    if (source.length >= 2 && sampleMatches.every(match => match.status === 'unmatched')) {
      const startJoin = endJoinAt('start');
      const endJoin = endJoinAt('end');
      if (startJoin?.nodeID && endJoin?.nodeID) {
        const startMeters = vecLength(startJoin.coord, source[0]) * metersPerWorld;
        const endMeters = vecLength(endJoin.coord, source.at(-1)!) * metersPerWorld;
        const isAtStart = startMeters <= JOIN_SNAP_METERS;
        const isAtEnd = endMeters <= JOIN_SNAP_METERS;

        let mappedAs: EntityID | undefined;   // the way that the line is already mapped as
        if (startJoin.nodeID === endJoin.nodeID) {
          const from = geomPathLength(source) - trimDistance([...source].reverse(), startJoin.coord);
          const to = trimDistance(source, endJoin.coord);
          if ((to - from) * metersPerWorld < BOUNDARY_METERS) mappedAs = startJoin.wayID;
        } else {
          mappedAs = segmentBetween(source, startJoin, endJoin);
        }

        if (mappedAs && isAtStart === isAtEnd) {
          const wayID = mappedAs;
          const entityID = featureOf(wayID)?.entity.id ?? wayID;
          for (const match of sampleMatches) {
            match.status = 'matched';
            match.entityIDs = [entityID];
            match.wayIDs = [wayID];
          }
          for (const coord of [source[0], source.at(-1)!]) {   // what its two ends found is why it's already mapped
            joinSearches.push({ coord: coord, radius: geoMetersToWorld(endJoinMeters, lat) });
          }
        }
      }
    }

    // Samples are a spacing apart, so where the status changes between two of them, find where it
    // changes more precisely: test points in between, halving the gap until it is under BOUNDARY_METERS.
    // Each boundary is on the already-mapped side, if there is one, so that a run that isn't mapped
    // reaches exactly to where the mapped stretch ends, and joins it there.
    const found = new Map<number, RunBoundary>();   // by the index of the sample before the boundary
    const boundaryAfter = (i: number): RunBoundary => {
      let boundary = found.get(i);
      if (boundary) return boundary;

      const beforeStatus = sampleMatches[i].status;
      const afterStatus = sampleMatches[i + 1].status;
      let lo = distOf(samples[i]);
      let hi = distOf(samples[i + 1]);
      let loMatch = sampleMatches[i];
      let hiMatch = sampleMatches[i + 1];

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
    const lengthOf = (range: SampleRange): number => {
      const start = (range.start > 0) ? distOf(boundaryAfter(range.start - 1).pos) : 0;
      const end = (range.end < samples.length - 1) ? distOf(boundaryAfter(range.end).pos) : total;
      return (end - start) * metersPerWorld;
    };
    const ranges = this._lineRanges(sampleMatches, lengthOf, spacing);
    for (const range of ranges) {
      for (let i = range.start; i <= range.end; i++) {
        if (sampleMatches[i].status !== range.status) sampleMatches[i].absorbed = true;
      }
    }
    const boundaries = ranges.slice(0, -1).map(range => boundaryAfter(range.end));   // `boundaries[i]` is between `ranges[i]` and `ranges[i + 1]`

    // No cut within reach of an end of the line (Bryan, Dec 7 2026). A stretch already mapped at an
    // end that's shorter than an end reaches, or than a sliver, isn't a run of its own: the new run
    // beside it takes it in, as part of what its join at the cut trims off. The run is accepted as
    // before (from the cut, joined there), and acting on it settles the whole end. As a run of its
    // own, the stretch became a sliver once the run beside it was acted on, with nothing left to
    // take it in, and the line never counted as acted on.
    const isShortEnd = (r: number): boolean => {
      const range = ranges[r];
      const neighbor = (r === 0) ? ranges[1] : ranges[r - 1];
      return ranges.length > 1 && (r === 0 || r === ranges.length - 1) && range.status === 'matched' &&
        neighbor?.status === 'unmatched' && lengthOf(range) < endMeters;
    };
    const dropFirst = isShortEnd(0);
    const dropLast = isShortEnd(ranges.length - 1);

    const toWgs84 = (coords: Vec2[]) => coords.map(coord => projWorldToWgs84(coord));
    const lineWayOf = (match: SampleMatch | undefined): EntityID | undefined =>
      match?.wayIDs.find(wayID => features.get(wayID)?.geometry === 'line');

    // Whether the run beside a dropped end (see `dropFirst`) goes on to the line's own end, and isn't cut.
    // Trimming it back to its join is for the few decimeters, or a sidewalk's width, that go on past the
    // way it joins. Where the join is further from the cut than an end reaches, there's no such overlap:
    // the way is off to the side, and the line would lose a good part of itself to join it there.
    const keepsEnd = (boundary: RunBoundary, otherEnd: LinePosition): boolean => {
      const join = cutJoinAt(lineWayOf(boundary.match), boundary.pos, otherEnd);
      return !!join && vecLength(positionOf(source, boundary.pos), join.coord) * metersPerWorld > END_JOIN_METERS;
    };
    const keepFirst = dropFirst && keepsEnd(boundaries[0], boundaries[1]?.pos ?? samples.at(-1)!);
    const keepLast = dropLast && keepsEnd(boundaries.at(-1)!, boundaries.at(-2)?.pos ?? samples[0]);

    // The stretches of the line that the user already accepted or ignored are left out of the runs,
    // so they drop out even when the line matches again afterward (it now matches what was accepted).
    // A run that loses a stretch this way doesn't join anything there, and a sliver left over shorter than
    // the sample spacing is dropped, like the short runs in `_lineRanges`.
    const fracOf = (pos: { index: number; t: number }) => (total > 0 ? distOf(pos) / total : 0);
    const acted = rapid.actedRanges(dataID);

    // Marks the samples in a stretch that a join trims off (between two distances along the line).
    const markTrimmed = (from: number, to: number): void => {
      samples.forEach((sample, i) => {
        const d = distOf(sample);
        if (d >= from && d <= to && sampleMatches[i].status === 'unmatched') {
          sampleMatches[i].absorbed = true;
        }
      });
    };

    // Adds a dropped end (see `dropFirst`) to what a run's join trims off, as its first or last part:
    // the stretch of it that's left, between `frac` and the cut at `cut`.
    const trimDroppedEnd = (run: LineRun, frac: number, cut: LinePosition, which: 'start' | 'end'): void => {
      const distinct = (coords: Vec2[]): Vec2[] => coords.filter((coord, j) => j === 0 || !vecEqual(coord, coords[j - 1]));
      const at = geomPositionAlong(source, dist, frac * total);
      if (which === 'start' && frac < fracOf(cut)) {
        const dropped = toWgs84(subLine(source, at, cut));
        run.trimmedStart = distinct(run.trimmedStart ? [...dropped, ...run.trimmedStart] : dropped);
      } else if (which === 'end' && frac > fracOf(cut)) {
        const dropped = toWgs84(subLine(source, cut, at));
        run.trimmedEnd = distinct(run.trimmedEnd ? [...run.trimmedEnd, ...dropped] : dropped);
      }
    };

    const runs: LineRun[] = [];
    const slivers: Array<[number, number]> = [];
    ranges.forEach((range, i) => {
      if ((i === 0 && dropFirst) || (i === ranges.length - 1 && dropLast)) {   // (the run beside it takes it in)
        if ((i === 0) ? keepFirst : keepLast) return;   // (and adds it: its samples show what they matched)
        for (let j = range.start; j <= range.end; j++) sampleMatches[j].absorbed = true;
        return;
      }
      const prev = ranges[i - 1];
      const next = ranges[i + 1];
      const toLineStart = (i === 1 && dropFirst);
      const toLineEnd = (i === ranges.length - 2 && dropLast);
      const isKeptStart = toLineStart && keepFirst;
      const isKeptEnd = toLineEnd && keepLast;
      const start = isKeptStart ? samples[0] : boundaries[i - 1]?.pos ?? samples[range.start];
      const end = isKeptEnd ? samples.at(-1)! : boundaries[i]?.pos ?? samples[range.end];
      const whole: [number, number] = [toLineStart ? 0 : fracOf(start), toLineEnd ? 1 : fracOf(end)];

      for (const span of subtractRanges(whole, acted)) {
        // (Where the run takes in a dropped end, it still begins at the cut, if what's left of the end reaches it.)
        const isStart = span[0] === whole[0] || (toLineStart && span[0] < fracOf(start));
        const isEnd = span[1] === whole[1] || (toLineEnd && span[1] > fracOf(end));
        const spanMeters = (span[1] - span[0]) * total * metersPerWorld;
        // A stretch shorter than the boundaries' precision is a sliver too, even a whole one: e.g. where
        // only a line's first sample matches, the boundary can land right on it, for a run of no length,
        // whose span ID can't be parsed back (bug hunt 2, item 24). The line itself always stays.
        const isLine = span[0] === 0 && span[1] === 1;
        const isTiny = !isLine && spanMeters < BOUNDARY_METERS;
        if (isTiny || (!(isStart && isEnd) && spanMeters < spacing)) {
          slivers.push(span);
          continue;
        }

        const spanStart = isStart ? start : geomPositionAlong(source, dist, span[0] * total);
        const spanEnd = isEnd ? end : geomPositionAlong(source, dist, span[1] * total);
        if (range.status === 'matched') {
          runs.push({ status: range.status, range: span, coords: toWgs84(subLine(source, spanStart, spanEnd)) });
          continue;
        }

        // A run that isn't already mapped reaches to where a neighboring already-mapped stretch ends,
        // and joins the OSM way that matched there (if that way is a line, not an area's edge).
        let coords = subLine(source, spanStart, spanEnd);
        const run: LineRun = { status: range.status, range: span, coords: [] };

        if (isStart && prev?.status === 'matched') {
          const wayID = lineWayOf(boundaries[i - 1].match);
          run.startJoin = isKeptStart ? joinNodeNear(wayID, source[0], coords.at(-1)!) : cutJoinAt(wayID, start, spanEnd);
        }
        if (isEnd && next?.status === 'matched') {
          const wayID = lineWayOf(boundaries[i].match);
          run.endJoin = isKeptEnd ? joinNodeNear(wayID, source.at(-1)!, coords[0]) : cutJoinAt(wayID, end, spanStart);
        }

        // The two joins can't use up the run between them: a short run between two mapped stretches
        // that both join one junction. Accepting that would add a loop, or nothing at all. The
        // end farther from what it joins gives up its join.
        if (run.startJoin && run.endJoin) {
          const from = geomPathLength(coords) - trimDistance([...coords].reverse(), run.startJoin.coord);
          const to = trimDistance(coords, run.endJoin.coord);
          if ((to - from) * metersPerWorld < BOUNDARY_METERS) {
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
        // What a join trims off stays in the run's range, and is kept to be drawn: it's the part of the
        // line that won't be added. Its samples aren't offered as new, whatever they matched.
        if (run.endJoin) {
          const kept = trimEnd(coords, run.endJoin.coord);
          const trimmedOff = trimmedPart(coords, kept);
          if (trimmedOff && geomPathLength(trimmedOff) * metersPerWorld >= BOUNDARY_METERS) {
            run.trimmedEnd = toWgs84(trimmedOff);
            markTrimmed(distOf(spanStart) + geomPathLength(kept) + endEpsilon, distOf(spanEnd) + endEpsilon);
          }
          coords = kept;
        }
        if (run.startJoin) {
          const reversed = [...coords].reverse();
          const kept = trimStart(coords, run.startJoin.coord);
          const trimmedOff = trimmedPart(reversed, [...kept].reverse());
          if (kept !== coords && trimmedOff && geomPathLength(trimmedOff) * metersPerWorld >= BOUNDARY_METERS) {
            run.trimmedStart = toWgs84(trimmedOff.reverse());
            markTrimmed(distOf(spanStart) - endEpsilon, distOf(spanStart) + geomPathLength(trimmedOff) - endEpsilon);
          }
          coords = kept;
        }

        for (const join of [run.startJoin, run.endJoin]) {
          const coord = join && searchedFrom.get(join);
          if (coord) joinSearches.push({ coord: coord, radius: geoMetersToWorld(endMeters, lat) });
        }

        if (toLineStart && isStart) trimDroppedEnd(run, span[0], start, 'start');
        if (toLineEnd && isEnd) trimDroppedEnd(run, span[1], end, 'end');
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
      samples.forEach((sample, i) => {
        const at = fracOf(sample);
        const isInRun = runs.some(run => at >= run.range[0] && at <= run.range[1]);
        if (!isInRun) sampleMatches[i].acted = true;
      });
    }

    // Each run gets its own data element, so it can be drawn, selected, accepted and ignored on its own,
    // unless it's the source line itself (the whole line, with no joins).
    // - A run that's the whole line can still have a join: where only the line's first sample
    //   matched, it's cut at its very start, and joins the way that matched there.
    // - An already-mapped run (drawn when the dataset shows them) acts on its own stretch, not the line.
    // Its id is the line's id and the stretch the run covers (see `pieceID`), so it is the same each time
    // it's computed from the same data, and accepting or ignoring it can be remembered across restarts.
    // The pieces go in their own cache, so they can be found by data ID like any other data.
    const isSource = runs.length === 1 && runs[0].range[0] === 0 && runs[0].range[1] === 1 &&
      !runs[0].startJoin && !runs[0].endJoin;
    if (!isSource) {
      this._makePieces(datum, runs, sourceMeters);
    }

    // Triage what's left for the user to act on (all of it, if they've acted on all of it).
    const statuses = new Set<ConflationStatus>((runs.length ? runs : ranges).map(r => r.status));
    const status: ConflationStatus = statuses.has('unmatched') ? 'unmatched' : 'matched';

    return {
      dataID: dataID,
      status: status,
      partial: statuses.has('matched') && statuses.size > 1,
      candidates: [],
      samples: sampleMatches,
      noRule: noRule,
      queryRadius: queryR,
      joinSearches: joinSearches,
      runs: runs
    };
  }


  /**
   * Matches a source Polygon against candidate (OSM) areas.
   * The OSM entities near the polygon are resolved to the features they represent
   * (`OsmWay.asFeature`), so a building drawn as a multipolygon is one candidate, the relation.
   *
   * A rule says the source is already mapped when the candidates that it allows (all its conditions
   * on tags hold, and they're within `sameDist`: 0 if they overlap or touch, otherwise the gap
   * between their edges) cover at least `minOverlap` of the source, together. So a building that
   * OSM has as several buildings, or has a little off, is mapped, and a building around a shed
   * that OSM has is new. An area is matched or not as a whole: it has no runs.
   *
   * `candidates` lists the candidates that some rule allows, each with the share of the source that it
   * covers, best first: the ones that cover too little are there too, so the debug layer can show
   * what nearly matched. `covered` is the most of the source that one rule's candidates cover.
   * @param datum - The source feature
   * @param rules - The rules whose source geometry is 'area'
   * @param sourceTags - The source feature's tags, after the data mapping
   * @param part - The source feature's geometry
   * @return The result
   */
  protected _conflateArea(
    datum: GeoJSONData,
    rules: ConflationRule[],
    sourceTags: Record<string, unknown>,
    part: GeometryPart
  ): ConflationResult {
    const context = this.context;
    const editor = context.systems.editor!;

    const dataID = datum.dataID;
    const graph = editor.stable.graph!;
    const world = part.world!;
    const source = [world.coords as Vec2[][]];

    // Rules whose condition on the source alone this feature fails can't say "same" for it.
    const sourceSide = this._sourceSide(datum, sourceTags, 'area', part.orig!.extent.center());
    const active = rules.filter(rule => this._meetsSource(rule, sourceSide));

    // An area that isn't complete (from vector tiles, some of whose tiles aren't loaded) waits too,
    // if a rule could say it's mapped. If none could, it's new however much of it there is.
    const isLoaded = this._isLoaded(world.outer!);
    if ((active.length && !datum.isComplete()) || !isLoaded) {
      return { dataID: dataID, status: 'unknown', partial: false, candidates: [] };
    }
    if (!active.length) {
      return { dataID: dataID, status: 'unmatched', partial: false, candidates: [], noRule: true };
    }

    const loc = part.orig!.extent.center();
    const metersPerWorld = 1 / geoMetersToWorld(1, loc[1]);
    const queryR = geoMetersToWorld(Math.max(0, ...active.map(rule => rule.sameDist)) + REACH_MARGIN_METERS, loc[1]);
    const box = {
      minX: world.extent.min[0] - queryR, minY: world.extent.min[1] - queryR,
      maxX: world.extent.max[0] + queryR, maxY: world.extent.max[1] + queryR
    };

    const seen = new Set<EntityID>();
    const candidates: ConflationCandidate[] = [];
    const nearBy = new Map<ConflationRule, { areas: Vec2[][][]; overlaps: number[] }>();   // the candidates within each rule's limits
    let sourceArea = 0;

    for (const entity of editor.entitiesInBox(box, graph)) {
      if (entity.type === 'node') continue;
      const feature = candidateOf(entity, graph);
      if (!feature || feature.geometry !== 'area' || seen.has(feature.entity.id)) continue;
      seen.add(feature.entity.id);

      // Most of what's near an area is something that no rule allows. That's known from its tags,
      // before any geometry.
      const allowing = active.filter(rule => this._allows(rule, feature, sourceSide, graph));
      if (!allowing.length) continue;

      const areas = graph.geometry(feature.entity).parts
        .filter(p => p.type === 'Polygon' && p.world)
        .map(p => p.world!.coords as Vec2[][]);
      if (!areas.length) continue;

      const measured = geomAreaOverlap(source, areas);
      sourceArea = measured.areaA;
      const intersects = measured.intersection > 0;
      const distance = intersects ? 0 : geomEdgeDistance(source, areas) * metersPerWorld;

      const near = allowing.filter(rule => distance <= rule.sameDist);
      if (!near.length) continue;

      const overlap = sourceArea > 0 ? Math.min(1, measured.intersection / sourceArea) : 0;
      for (const rule of near) {
        const allowed = nearBy.get(rule) ?? { areas: [], overlaps: [] };
        allowed.areas.push(...areas);
        allowed.overlaps.push(overlap);
        nearBy.set(rule, allowed);
      }
      candidates.push({
        entityID: feature.entity.id,
        distance: distance,
        overlap: overlap,
        coord: graph.geometry(feature.entity).parts.find(p => p.type === 'Polygon')?.world?.poi
      });
    }

    candidates.sort((a, b) => (b.overlap! - a.overlap!) || (a.distance - b.distance));

    // How much of the source each rule's candidates cover, together. (With one candidate, that's its own
    // share: the candidates are measured together only when there are more.)
    let mostCovered = 0;
    let isMatched = false;
    for (const [rule, allowed] of nearBy) {
      const covered = (allowed.overlaps.length === 1) ? allowed.overlaps[0]
        : (sourceArea > 0 ? Math.min(1, geomAreaOverlap(source, allowed.areas).intersection / sourceArea) : 0);
      mostCovered = Math.max(mostCovered, covered);
      if (covered >= (rule.minOverlap ?? 0)) isMatched = true;
    }

    return {
      dataID: dataID,
      status: isMatched ? 'matched' : 'unmatched',
      covered: mostCovered,
      partial: false,
      candidates: candidates
    };
  }


  /**
   * Matches a source Point against candidate (OSM) features: nodes (points and vertices), and the
   * features that ways and multipolygons stand for (`OsmWay.asFeature`).
   *
   * A rule says the source is already mapped when a candidate that it allows (all its conditions on
   * tags hold) is within `sameDist`: the distance to a node, to a line, or to the edge of an area,
   * and 0 inside an area. So a tree is mapped if OSM has a tree within a few meters, and an address
   * if OSM has that address on a node nearby or on the building that it's in. A point is matched or
   * not as a whole: it has no runs.
   *
   * `candidates` lists the candidates within some allowing rule's `sameDist`, nearest first.
   * @param datum - The source feature
   * @param rules - The rules whose source geometry is 'point'
   * @param sourceTags - The source feature's tags, after the data mapping
   * @param part - The source feature's geometry
   * @return The result
   */
  protected _conflatePoint(
    datum: GeoJSONData,
    rules: ConflationRule[],
    sourceTags: Record<string, unknown>,
    part: GeometryPart
  ): ConflationResult {
    const context = this.context;
    const editor = context.systems.editor!;

    const dataID = datum.dataID;
    const graph = editor.stable.graph!;
    const world = part.world!;
    const point = world.extent.center();

    // Rules whose condition on the source alone this feature fails can't say "same" for it.
    const loc = part.orig!.extent.center();
    const sourceSide = this._sourceSide(datum, sourceTags, 'point', loc);
    const active = rules.filter(rule => this._meetsSource(rule, sourceSide));

    // How far it looks, for the debug layer (or would look, with no rule that applies).
    const reach = geoMetersToWorld(Math.max(0, ...(active.length ? active : rules).map(rule => rule.sameDist)), loc[1]);

    const metersPerWorld = 1 / geoMetersToWorld(1, loc[1]);
    const queryR = geoMetersToWorld(Math.max(0, ...active.map(rule => rule.sameDist)) + REACH_MARGIN_METERS, loc[1]);
    const box = { minX: point[0] - queryR, minY: point[1] - queryR, maxX: point[0] + queryR, maxY: point[1] + queryR };

    // Everywhere it looks must be loaded: a candidate just over a tile's edge counts too.
    const corners: Vec2[] = [[box.minX, box.minY], [box.maxX, box.minY], [box.maxX, box.maxY], [box.minX, box.maxY]];
    if (!this._isLoaded([point, ...corners])) {
      // (With how far it would look, so the debug layer shows it, gray.)
      return { dataID: dataID, status: 'unknown', partial: false, candidates: [], noRule: !active.length || undefined, queryRadius: reach };
    }
    if (!active.length) {
      return { dataID: dataID, status: 'unmatched', partial: false, candidates: [], noRule: true, queryRadius: reach };
    }

    const seen = new Set<EntityID>();
    const candidates: ConflationCandidate[] = [];

    for (const entity of editor.entitiesInBox(box, graph)) {
      const feature = candidateOf(entity, graph);
      if (!feature || seen.has(feature.entity.id)) continue;
      seen.add(feature.entity.id);

      // Most of what's near a point is something that no rule allows. That's known from its tags,
      // before any geometry.
      const allowing = active.filter(rule => this._allows(rule, feature, sourceSide, graph));
      if (!allowing.length) continue;

      const measured = pointDistance(point, feature, graph);
      const distance = measured.distance * metersPerWorld;
      const near = allowing.filter(rule => distance <= rule.sameDist);
      if (!near.length) continue;

      candidates.push({
        entityID: feature.entity.id,
        distance: distance,
        coord: measured.coord
      });
    }

    candidates.sort((a, b) => a.distance - b.distance);

    const isMatched = candidates.length > 0;
    return {
      dataID: dataID,
      status: isMatched ? 'matched' : 'unmatched',
      partial: false,
      candidates: candidates,
      queryRadius: reach
    };
  }


  /**
   * Gives each run of a line its own data element (`LineRun.datum`), and puts them in the cache for
   * pieces of the line's dataset, where they can be found by data ID like any other data.
   * @param datum - The source line
   * @param runs - Its runs, which get their `datum`
   * @param sourceMeters - The source line's length, in meters (see `pieceID`)
   */
  protected _makePieces(datum: GeoJSONData, runs: LineRun[], sourceMeters: number): void {
    const context = this.context;
    const spatial = context.systems.spatial!;

    if (datum.props.spatialID === PREVIEW_ID) return;   // (only looked at, see `previewFeature`)

    const dataID = datum.dataID;
    const pieces: GeoJSONData<ConflationPieceProps>[] = [];
    for (const run of runs) {
      const [spatialID, localID] = splitDataID(pieceID(dataID, run.range, sourceMeters));
      run.datum = new GeoJSONData<ConflationPieceProps>(context, {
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
      }, true);   // (adopts them: the run and the line share them, but data is never changed in place)
      pieces.push(run.datum);
    }
    if (pieces.length) {
      spatial.replaceData(splitDataID(dataID)[0] + PIECES_SUFFIX, pieces);
    }
  }


  /**
   * Groups consecutive samples with the same status into ranges.
   * A stretch shorter than `minLength` that isn't already mapped, next to an already-mapped one,
   * is treated as already mapped. These are usually misalignment noise at the ends of a match.
   * So is a gap, with an already-mapped stretch on both sides of it, that's shorter than
   * `MIN_GAP_FACTOR` times that: the line isn't cut for it.
   * @param sampleMatches - Triage for each sample
   * @param lengthOf - Returns the length of a range's stretch of the line, in meters
   * @param minLength - Minimum length of a stretch that isn't already mapped, at an end of the line, in meters
   * @return The ranges, in order
   */
  protected _lineRanges(
    sampleMatches: SampleMatch[],
    lengthOf: (range: SampleRange) => number,
    minLength: number
  ): SampleRange[] {
    const group = (statusOf: (i: number) => ConflationStatus): SampleRange[] => {
      const ranges: SampleRange[] = [];
      for (let i = 0; i < sampleMatches.length; i++) {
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

    const ranges = group(i => sampleMatches[i].status);
    if (ranges.length < 2) return ranges;

    const absorbed = new Set<number>();
    for (let r = 0; r < ranges.length; r++) {
      const range = ranges[r];
      if (range.status === 'matched') continue;
      const isMatchedBefore = ranges[r - 1]?.status === 'matched';
      const isMatchedAfter = ranges[r + 1]?.status === 'matched';
      if (!isMatchedBefore && !isMatchedAfter) continue;

      const isGap = isMatchedBefore && isMatchedAfter;
      if (lengthOf(range) < (isGap ? MIN_GAP_FACTOR * minLength : minLength)) {
        for (let i = range.start; i <= range.end; i++) absorbed.add(i);
      }
    }

    if (!absorbed.size) return ranges;
    return group(i => (absorbed.has(i) ? 'matched' : sampleMatches[i].status));
  }

}


/**
 * Returns how far a point is from a candidate feature: from a node, from a line, or from the edge of
 * an area (0 inside it, holes left out), and the place on the candidate that's that far.
 * @param point - The point, in world coordinates
 * @param feature - The candidate feature
 * @param graph - The graph that the candidate is in
 * @return The distance, in world units (`Infinity` if the candidate has no shape to measure to), and
 *   the place, in world coordinates (the point itself, inside an area)
 */
function pointDistance(point: Vec2, feature: CandidateFeature, graph: Graph): { distance: number; coord: Vec2 } {
  if (feature.geometry === 'point' || feature.geometry === 'vertex') {
    const coord = (feature.entity as OsmNode).worldCoord();
    return coord ? { distance: vecLength(point, coord), coord: coord } : { distance: Infinity, coord: point };
  }

  let best = { distance: Infinity, coord: point };
  for (const part of graph.geometry(feature.entity).parts) {
    const coords = part.world?.coords;
    if (!coords) continue;
    const rings = (part.type === 'Polygon') ? coords as Vec2[][] : (part.type === 'LineString') ? [coords as Vec2[]] : [];

    // Inside an area: inside an odd number of its rings (the outer one, and not a hole).
    if (part.type === 'Polygon' && feature.geometry === 'area') {
      const inside = rings.filter(ring => geomPointInPolygon(point, ring)).length % 2 === 1;
      if (inside) return { distance: 0, coord: point };
    }
    for (const ring of rings) {
      const closest = vecProject(point, ring);
      if (closest?.point && closest.distance < best.distance) best = { distance: closest.distance, coord: closest.point };
    }
  }
  return best;
}


/**
 * Returns the point at a position along a line (a sample, or a run boundary).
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
 * Cuts the stretch of a line between two positions along it (samples, or run boundaries).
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
 * Finds where to trim a line so it ends near `point`: walking back from the line's end, the first place
 * where the line stops getting closer to `point`. That's not always the point on the line nearest to
 * it: a run that leaves a node and comes back to it passes the node twice, and its end must be trimmed
 * on its way back, not on its way out.
 * @param coords - The line, in world coordinates
 * @param point - The point to trim near
 * @return The index of the end of the segment to trim in, and the point to trim at
 */
function trimPoint(coords: Vec2[], point: Vec2): { index: number; point: Vec2 } | undefined {
  for (let i = coords.length - 1; i > 0; i--) {
    const closest = vecProject(point, [coords[i - 1], coords[i]]);
    if (!closest) continue;   // a segment with no length
    // Still getting closer at the segment's start, so the trim is further back.
    if (i > 1 && vecEqual(closest.point, coords[i - 1], 1e-12)) continue;
    return { index: i, point: closest.point };
  }
  return undefined;
}


/**
 * Returns the stretch that trimming a line's end took off.
 * @param coords - The line before it was trimmed
 * @param kept - The line after (from `trimEnd`)
 * @return The stretch from where `kept` ends to where `coords` ends, or `undefined` if nothing was trimmed off
 */
function trimmedPart(coords: Vec2[], kept: Vec2[]): Vec2[] | undefined {
  if (kept === coords || !kept.length) return undefined;
  const last = kept.at(-1)!;
  const rest = coords.slice(kept.length - 1);
  if (!rest.length) return undefined;
  return vecEqual(rest[0], last, 1e-12) ? rest : [last, ...rest];
}


/**
 * Returns how far along a line `trimPoint` would trim it.
 * @param coords - The line, in world coordinates
 * @param point - The point to trim near
 * @return The distance from the line's start to the trim, in world units (the line's length if it can't be trimmed)
 */
function trimDistance(coords: Vec2[], point: Vec2): number {
  const trim = trimPoint(coords, point);
  if (!trim) return geomPathLength(coords);
  return geomPathLength([...coords.slice(0, trim.index), trim.point]);
}


/**
 * Trims a line so it ends at `point`, projected onto its last stretch (see `trimPoint`).
 * Leaves the line as it is if trimming would leave nothing of it.
 * @param coords - The line, in world coordinates
 * @param point - The point to trim at
 * @return The trimmed line, in world coordinates
 */
function trimEnd(coords: Vec2[], point: Vec2): Vec2[] {
  const trim = trimPoint(coords, point);
  if (!trim) return coords;
  const trimmed = coords.slice(0, trim.index);   // the points before the trimmed segment's end
  if (!vecEqual(trimmed.at(-1)!, trim.point, 1e-9)) {
    trimmed.push(trim.point);
  }
  return (trimmed.length >= 2 && geomPathLength(trimmed) > 0) ? trimmed : coords;
}


/**
 * Trims a line so it starts at `point`, projected onto its first stretch (see `trimPoint`).
 * Leaves the line as it is if trimming would leave nothing of it.
 * @param coords - The line, in world coordinates
 * @param point - The point to trim at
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
 * Removes ranges from a range, leaving the spans that none of them cover.
 * Spans that nothing is removed from keep their exact ends.
 * @param range - The range, `[start, end]`
 * @param removed - The ranges to remove
 * @return The spans left, in order
 */
function subtractRanges(range: [number, number], removed: Array<[number, number]>): Array<[number, number]> {
  let spans: Array<[number, number]> = [range];
  for (const [c0, c1] of removed) {
    spans = spans.flatMap(([p0, p1]): Array<[number, number]> => {
      if (c1 <= p0 || c0 >= p1) return [[p0, p1]];
      const left: Array<[number, number]> = (c0 > p0) ? [[p0, c0]] : [];
      const right: Array<[number, number]> = (c1 < p1) ? [[c1, p1]] : [];
      return [...left, ...right];
    });
  }
  return spans;
}


