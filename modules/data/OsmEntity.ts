import { AbstractData, AbstractDataProps } from './AbstractData.ts';
import { Geometry } from '../lib/Geometry.ts';
import { utilArrayUnion } from '../util/array.ts';
import { utilDateRange } from '../util/date.ts';
import { utilNumberRanges, utilUnicodeCharsTruncated } from '../util/string.ts';

import type { Context } from '../Context.ts';
import type { GeoJSONObject } from '../lib/types.ts';
import type { Graph } from '../lib/Graph.ts';
import type { NumberRange } from '../util/types.ts';
import type { OsmTags } from './types.ts';


/**
 * Deep-copies plain data, as `structuredClone` would. OSM props are plain objects and arrays of
 * strings and numbers (`tags`, `loc`, `nodes`, `members`), and `structuredClone` cost 7 µs for a
 * node's props on a Surface Pro 4: nearly all of making the node, and a tile has thousands.
 * Anything that isn't a plain object or an array still goes to `structuredClone`.
 * @param value - The value to copy
 * @return A deep copy of it
 */
function clonePlain(value: unknown): unknown {
  if (typeof value === 'function') return structuredClone(value);   // (it throws, as it would have)
  if (typeof value !== 'object' || value === null) return value;
  if (Array.isArray(value)) {
    const copy = new Array(value.length);
    for (let i = 0; i < value.length; i++) {
      copy[i] = clonePlain(value[i]);
    }
    return copy;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return structuredClone(value);
  const copy: Record<string, unknown> = {};
  for (const k in value) {
    copy[k] = clonePlain((value as Record<string, unknown>)[k]);
  }
  return copy;
}


/**
 * Properties for OsmEntity data elements.
 */
export interface OsmEntityProps extends AbstractDataProps {
  /** OSM tags as key-value string pairs */
  tags?: OsmTags;
  /** OSM visibility attribute - objects with visible=false are considered deleted */
  visible?: boolean;
  /** OSM version attribute, used for conflict detection */
  version?: number;
  /** OSM user who last edited this entity */
  user?: string;
  /** OSM changeset ID */
  changeset?: string;
  /** Timestamp of last edit */
  timestamp?: string;
}


/**
 * This class contains logic that is common to OSM data elements.
 * Aside from the `props`, OSM data elements all contain a special `tags` object.
 *
 * OSM Entities are intended to be immutable - the `update()` method will return a new Entity.
 * (A lot of this was carried over from the previous `osmEntity` and similar classes.)
 *
 * Properties available:
 *   `geoms` - Geometry object (inherited from `AbstractData`)
 *   `props` - Properties object (inherited from `AbstractData`)
 *   `tags`  - Object containing key-value string pairs for the OSM tags
 */
export class OsmEntity extends AbstractData<OsmEntityProps> {

  /** Answers memoized on this object, see `memo()` (created when the first one is stored) */
  protected _memos: Map<string, unknown> | null;
  /** The schema generation that the memoized answers were computed with */
  protected _memoGeneration: number;


  /**
   * Data elements may be constructed by passing an application context or another data element.
   * They can also accept an optional properties object.
   * @param otherOrContext - copy another data element, or pass application context
   * @param props - Properties to assign to the data element
   * @param adopt - `true` to keep `props` as they are instead of copying them, when nothing else holds them (see `EditSystem.merge`)
   */
  public constructor(otherOrContext: OsmEntity | Context, props: Partial<OsmEntityProps> = {}, adopt: boolean = false) {
    super(otherOrContext, props, adopt);

    // Memos are a cache where we memoize expensive calculations.
    // They previously lived in the Graph, however we churn through Graphs
    // pretty frequently, so they now live with the OsmEntities themselves.
    // Each object has its own: a copy is a new entity, and starts without any.
    // Answers that depend on the Graph are only memoized while every Graph agrees on them,
    // see `memo()` and `Graph.canShareAnswers()`.
    this._memos = null;
    this._memoGeneration = 0;

    // Idea: Store tags in a proto-less object to avoid collisions with
    //  reserved words in JavaScript objects, see iD#3044
    // Good idea, but this won't survive `structuredClone` or other
    //  serialize/deserialize tricks like JSON.parse/JSON.stringify
    if (!this.props.tags) {
      // this.props.tags = Object.create(null);
      this.props.tags = {};
    }

    // For consistency, offer a `this.id` property.
    this.id = this.props.id || '';
  }

  /**
   * Copies props quickly: OSM props are plain data (see `clonePlain`).
   * @param props - The props to copy
   * @return A deep copy of them
   */
  protected override _cloneProps<T>(props: T): T {
    return clonePlain(props) as T;
  }


  /**
   * Every data element should have a destroy function that frees all the resources
   * Do not use the data element after calling `destroy()`.
   */
  public destroy(): void {
    super.destroy();
    this._memos = null;
  }

  /**
   * The entity's own geometry: a node's. A way's or a relation's shape depends on the Graph, so for
   * them this throws: read it through `graph.geometry(entity)`.
   * @return  Its Geometry
   * @throws  Error for a way or a relation
   */
  public get geoms(): Geometry {
    if (this.type === 'way' || this.type === 'relation') {
      throw new Error(`Read the geometry of ${this.type} ${this.id} through its graph: graph.geometry(entity)`);
    }
    // A node's geometry is built when it's first asked for. Most nodes are never asked: they
    // only give a way its shape, and a way builds that from its nodes' locations. (A node's
    // `Geometry` is 1.2 KB, most of what the node takes. Code that looks at every node asks for
    // `node.extent()`, `node.worldCoord()` or `node.loc`, which don't build it.)
    if (!this._geoms && this.props) {
      this._geoms = this.buildGeometry();
    }
    return this._geoms;
  }

  /**
   * Stores the entity's own geometry.
   * @param val - The new Geometry (it's never changed once stored, so copies may share it)
   */
  public set geoms(val: Geometry) {
    this._geoms = val;
  }

  /**
   * The geometry stored on this object: a node's own, or for a way or a relation, the shape the base
   * Graph of its lineage built (only that Graph writes it, at rebase). `graph.geometry(entity)`
   * returns it for every Graph that doesn't have a shape of its own for the entity.
   * A copy shares the original's, until a base Graph builds one for the copy.
   * @return  The stored Geometry
   */
  public get baseGeometry(): Geometry {
    return (this.type === 'node') ? this.geoms : this._geoms;
  }

  /**
   * Builds the entity's geometry as it is in a Graph, without storing it.
   * OSM geometry can be complicated.
   * Nodes are easy because they represent a single coordinate.
   * But the other data types require topology information from a Graph.
   * @param graph - the Graph that holds the topology needed
   * @return A new Geometry
   */
  public buildGeometry(graph?: Graph): Geometry {
    const geoms = new Geometry(this.context);
    geoms.setData(this.asGeoJSON(graph));
    return geoms;
  }

  /**
   * Rebuilds the geometry stored on this object (see `baseGeometry`): a node's own, or the base
   * Graph's shape of a way or a relation. Other Graphs keep their shapes in their records.
   * It stores a new `Geometry` and leaves the old one untouched, because a renderer may still hold its parts.
   * @param graph - the Graph that holds the topology needed
   * @returns this same OsmEntity
   */
  public updateGeometry(graph?: Graph): this {
    this.clearMemos();
    this._geoms = this.buildGeometry(graph);
    return this;
  }

  /**
   * Returns a GeoJSON representation of this data element.
   * (For generic OsmEntity, this currently returns an unlocated Feature)
   * @param _graph - optional param, used only for some OSM Entities
   * @returns GeoJSON representation of this data element
   */
  public asGeoJSON(_graph?: Graph): GeoJSONObject {
    return {
      type: 'Feature',
      id: this.id,
      properties: this.tags,
      geometry: null
    };
  }

  /**
   * Returns a JSON representation of this data element.
   * For OSM Entities, this is used to serialize the Entity into the backup history.
   * @returns JSON representation of this data element
   */
  public asJSON(): Partial<OsmEntityProps> {
    return { ...this.props };
  }

  /**
   * Returns a JXON representation of the data element.
   * For OSM Entities, this is used to prepare an OSM changeset XML.
   * @param _changesetID - optional changeset ID to include in the output
   * @returns JXON representation of the OsmEntity
   */
  public asJXON(_changesetID?: string): Record<string, unknown> {
    throw new Error(`Do not call 'asJXON' on OSMEntity`);
  }

  /**
   * Returns 'point', 'line', 'vertex', 'area, or 'relation' depending on the data type.
   * @param graph - the Graph that holds the topology needed
   * @returns 'point', 'line', 'vertex', 'area, or 'relation' depending on the data type
   */
  public geometry(graph: Graph): GeometryType {
    throw new Error(`Do not call 'geometry' on OsmEntity`);
  }

  /**
   * Makes a (mostly) deep copy of an OSM Entity.
   * Copied entities will start out with a fresh `id` and cleared out metadata.
   * This is like the sort of copy you would want when copy-pasting a feature.
   * Note that this function is subclassed, so that Ways and Relations can copy their child data too.
   * When completed, the `memo` argument will contain all the copied data elements.
   * @param _fromGraph - The Graph that owns the source object (needed for some data types)
   * @param memo - An Object to store seen copies (to prevent circular/infinite copying)
   * @returns a copy of this OsmEntity
   */
  public copy(_fromGraph: Graph, memo: Record<EntityID, OsmEntity> = {}): OsmEntity {
    if (memo[this.id]) {
      return memo[this.id];
    }
    const Type = this.constructor as new (other: OsmEntity, props: Partial<OsmEntityProps>) => OsmEntity;
    const copy = new Type(this, { id: undefined, user: undefined, version: undefined, v: undefined });
    memo[this.id] = copy;
    return copy;
  }

  /**
   * Memoizes a computed property for this Entity.
   * Memos are dropped when the schema changes (its `generation`), since many answers read it.
   * An answer that depends on a Graph (the entity's parents, its shape) is memoized only while every
   * Graph of the lineage agrees on it (`graph.canShareAnswers()`); otherwise it's computed each time.
   * @param graph - The Graph the answer depends on, or `null` if it depends only on this object
   * @param k - String cache key to lookup the computed value (e.g. 'geometry')
   * @param fn - Function that performs the computation
   * @returns The result of the function call
   */
  public memo<T>(graph: Graph | null, k: string, fn: () => T): T {
    if (graph && !graph.canShareAnswers(this.id)) return fn();

    const generation = this.context.systems.schema?.generation ?? 0;
    if (generation !== this._memoGeneration) {
      this._memos?.clear();
      this._memoGeneration = generation;
    }

    let v = this._memos?.get(k);
    if (v !== undefined) return v as T;  // return cached

    v = fn();   // compute value
    this._memos ??= new Map<string, unknown>();
    this._memos.set(k, v);
    return v as T;
  }

  /**
   * Returns an answer that `memo` has kept for this Entity, if it has one. Ask this first where
   * a question is asked for every entity, many times: then there's no function to make for `memo`
   * each time, only when the answer isn't there.
   * @param graph - The Graph the answer depends on, or `null` if it depends only on this object
   * @param k - String cache key of the computed value (e.g. 'geometry')
   * @returns The kept answer, or `undefined` if there's none that still counts
   */
  public memoized<T>(graph: Graph | null, k: string): T | undefined {
    if (!this._memos) return undefined;
    if (graph && !graph.canShareAnswers(this.id)) return undefined;
    if ((this.context.systems.schema?.generation ?? 0) !== this._memoGeneration) return undefined;
    return this._memos.get(k) as T | undefined;
  }

  /**
   * Drops the answers memoized on this object.
   * Used when something they were computed from changed, e.g. a rebase gave it new parents.
   */
  public clearMemos(): void {
    this._memos?.clear();
  }

  /**
   * Tags are the `key=value` pairs of strings that assign meaning to an OSM element.
   * @see https://wiki.openstreetmap.org/wiki/Elements#Tag
   * @return  This entity's tag object (empty object if none set)
   * @readonly
   */
  public get tags(): OsmTags {
    return this.props.tags ?? {};
  }

  /**
   * This is the OSM `visibility` attribute.
   * Objects with `visibility=false` are considered deleted.
   * @see https://wiki.openstreetmap.org/wiki/Elements#Common_attributes
   * @return  `true` if the entity is visible (not deleted)
   */
  public get visible(): boolean {
    return this.props.visible ?? true;
  }
  /** Sets the `visibility` attribute (false = deleted/hidden).
   * @param val - `false` marks the entity as deleted/hidden
   */
  public set visible(val: boolean) {
    this.props.visible = val;
  }
  /**
   * This is the OSM `version` attribute, used for conflict detection.
   * When updating an OSM object, its version must match the value on the server,
   *  otherwise the editing API will raise a conflict.
   * @see https://wiki.openstreetmap.org/wiki/Elements#Common_attributes
   * @return  The OSM version number, or `undefined` if not yet saved
   */
  public get version(): number | undefined {
    return this.props.version;
  }
  /** Sets the OSM `version` attribute (used for conflict detection on upload).
   * @param val - Version number from the OSM server, or `undefined` for unsaved entities
   */
  public set version(val: number | undefined) {
    this.props.version = val!;
  }


  /**
   * Get the entity type from an entity ID.
   * @param id - Entity ID (e.g. 'n123', 'w456', 'r789', 'c1')
   * @returns The entity type string
   */
  public static type(id: string): string | undefined {
    const types: Record<string, string> = {
      'c': 'changeset', 'n': 'node', 'w': 'way', 'r': 'relation'
    };
    return types[id[0]];
  }

  /**
   * Convert OSM type and numeric ID to entity ID format.
   * @param type - Entity type ('node', 'way', 'relation', 'changeset')
   * @param id - Numeric OSM ID
   * @returns Entity ID (e.g. 'n123')
   */
  public static fromOSM(type: string, id: string | number): EntityID {
    return type[0] + id;
  }

  /**
   * Extract the numeric OSM ID from an entity ID.
   * @param id - Entity ID (e.g. 'n123')
   * @returns Numeric ID as string (e.g. '123')
   */
  public static toOSM(id: EntityID): string {
    return id.slice(1);
  }

  /**
   * Compare entities by their OSM ID for sorting.
   * Orders existing entities oldest-first, new entities newest-first.
   * @param a - First entity
   * @param b - Second entity
   * @returns Comparison result for sorting
   */
  public static creationOrder(a: OsmEntity, b: OsmEntity): number {
    const aId = parseInt(OsmEntity.toOSM(a.id), 10);
    const bId = parseInt(OsmEntity.toOSM(b.id), 10);

    if (aId < 0 || bId < 0) return aId - bId;
    return bId - aId;
  }


  /**
   * This returns just the numeric part of the entityID.
   * @returns The numeric OSM ID as a string
   */
  public osmId(): string {
    return OsmEntity.toOSM(this.props.id ?? '');
  }

  /**
   * By convention, negative numbers are used for new Entities, and positive numbers are used for existing entities.
   * @returns `true` if the Entity is new, `false` if the entity was downloaded from OSM.
   */
  public isNew(): boolean {
    return parseInt(this.osmId(), 10) < 0;
  }

  /**
   * This merges the given tags into this Entity's existing tags.
   * When tags have different values, it attempts to convert them into a multi valued tag
   *   such as `key=val1;val2`, without overflowing the tag character limit.
   * @param tags - Tags to merge into this entity
   * @returns A new Entity copied from this Entity, but with the updated tags
   */
  public mergeTags(tags: OsmTags): this {
    const merged: OsmTags = { ...this.props.tags };  // shallow copy
    let changed = false;
    for (const k in tags) {
      const t1 = merged[k];
      const t2 = tags[k];
      if (!t1) {
        changed = true;
        merged[k] = t2;
      } else if (k === 'building') {
        if (t2 === 'yes') {
          continue;
        } else if (t1 === 'yes') {
          changed = true;
          merged[k] = t2;
        }
      } else if (t1 !== t2) {
        changed = true;
        merged[k] = utilUnicodeCharsTruncated(
          utilArrayUnion(t1.split(/;\s*/), t2.split(/;\s*/)).join(';'),
          255 // avoid exceeding character limit; see also services/osm.js -> maxCharsForTagValue()
        );
      }
    }
    return changed ? this.update({ tags: merged }) : this;
  }

  /**
   * Returns `true` if this Entity is a member of any parent Relations.
   * @param graph - the Graph that holds the topology needed
   * @returns `true` if this Entity has parent Relations, `false` if not
   */
  public hasParentRelations(graph: Graph): boolean {
    return graph.parentRelations(this).length > 0;
  }

  /**
   * Returns `true` if this Entity has tags other than `area=yes/no`.
   * @returns `true` if this Entity has non-geometry tags, `false` if not
   */
  public hasNonGeometryTags(): boolean {
    for (const k of Object.keys(this.tags)) {
      if (k !== 'area') return true;
    }
    return false;
  }

  /**
   * By convention, some tags are more for storing metadata and can be safely ignored.
   * (For example, `source`, `created_by`, etc).
   * Checks the 'uninteresting' formula (see `FormulaSystem.get`).
   * @param key - The tag key to check
   * @returns `true` if the tag key is "interesting", `false` if it is metadata/uninteresting
   */
  public isInterestingTag(key: string): boolean {
    const context = this.context;
    const formulas = context.systems.formulas;   // optional
    const uninteresting = formulas?.get('uninteresting');
    if (uninteresting) {
      return !uninteresting.matchesKey(key);
    }
    return true;  // if no formula available, assume all tags are interesting
  }

  /**
   * By convention, some tags are more for storing metadata and can be safely ignored.
   * (For example, `source`, `created_by`, etc).
   * @returns `true` if this Entity has "interesting" tags, `false` if not
   */
  public hasInterestingTags(): boolean {
    for (const k of Object.keys(this.tags)) {
      if (this.isInterestingTag(k)) return true;
    }
    return false;
  }

  /**
   * Returns a numeric layer to draw this Entity at, given the tags present.
   * '0' is considered "ground level", negative numbers are underground and positive numbers are aboveground.
   * The numbers are currently clamped in the range of [-10..10].
   * This is for the order that things are drawn in, so it puts rivers below the ground, for example, and power
   * lines above everything. For where something is, see `layerRanges()`.
   * @return A number that can be used for rendering layer
   */
  public layer(): number {
// TODO - we should stop doing this, it's a holdover from when iD used SVG groups for this.
    // explicit layer tag, clamp between -10, 10..
    if (isFinite(+(this.tags.layer))) {
      return Math.max(-10, Math.min(+(this.tags.layer), 10));
    }

    // implied layer tag..
    if (this.tags.covered === 'yes') return -1;
    if (this.tags.location === 'overground') return 1;
    if (this.tags.location === 'underground') return -1;
    if (this.tags.location === 'underwater') return -10;

    if (this.tags.power === 'line') return 10;
    if (this.tags.power === 'minor_line') return 10;
    if (this.tags.aerialway) return 10;
    if (this.tags.bridge) return 1;
    if (this.tags.cutting) return -1;
    if (this.tags.tunnel) return -1;
    if (this.tags.waterway) return -1;
    if (this.tags.man_made === 'pipeline') return -10;
    if (this.tags.boundary) return -10;
    return 0;
  }

  /**
   * Returns the layers that this Entity is on: its `layer` tag, or else what its other tags say about whether
   * it's above or below the ground. Unlike `layer()`, this only goes by tags that say so.
   * '0' is considered "ground level", negative numbers are underground and positive numbers are aboveground.
   * @return The layers, as ranges (usually one, of a single number)
   */
  public layerRanges(): NumberRange[] {
    const tags = this.tags;

    const ranges = utilNumberRanges(tags.layer);
    if (ranges.length) return ranges;

    const isBelow = ['underground', 'underwater'].includes(tags.location) ||
      (tags.tunnel && !['no', 'building_passage'].includes(tags.tunnel));   // (a passage is at ground level)
    if (isBelow) return [[-1, -1]];

    const isAbove = ['overground', 'overhead'].includes(tags.location) || (tags.bridge && tags.bridge !== 'no');
    if (isAbove) return [[1, 1]];

    return [[0, 0]];
  }

  /**
   * Returns the floors of a building that this Entity is on, given its `level` and `repeat_on` tags.
   * '0' is the ground floor. A value can have several floors (`0;1`), a range of them (`-1-3`), and
   * fractions, for what's between two floors (`0.5`).
   * @return The floors, as ranges, or `null` if its tags don't say
   */
  public levelRanges(): NumberRange[] | null {
    const ranges = [...utilNumberRanges(this.tags.level), ...utilNumberRanges(this.tags.repeat_on)];
    return ranges.length ? ranges : null;
  }

  /**
   * Returns the floors that a building (or a part of one) has, given its tags.
   * One that doesn't say how many floors it has may have any number of them, from the ground up.
   * @return The floors, as a range, or `null` if this isn't a building, or its `layer` is all that's known
   */
  public buildingFloors(): NumberRange | null {
    const tags = this.tags;
    const isBuilding = [tags.building, tags['building:part']].some(val => val && val !== 'no');
    if (!isBuilding) return null;

    const num = (key: string): number | null => {
      const val = parseFloat(tags[key]);
      return isFinite(val) ? val : null;
    };

    const min = num('min_level') ?? num('building:min_level') ?? (0 - (num('building:levels:underground') ?? 0));
    let max = num('max_level');
    if (max === null) {
      const levels = num('building:levels');
      if (levels !== null) {
        max = Math.ceil(levels) - 1 + Math.ceil(num('roof:levels') ?? 0);   // (they're counted from the ground floor, 0)
      } else if (utilNumberRanges(tags.layer).length) {
        return null;    // a skyway, a building over a road
      } else {
        max = Infinity;
      }
    }
    return [min, Math.max(min, max)];
  }

  /**
   * Returns how high this Entity is, as one number for whatever its tags give: the floors it's on
   * (`level`), else the floors it has (a building), else its `layer`. `level` and `layer` don't count the
   * same thing, but in both 0 is the ground, and most of what's below or above it has only one of them.
   * @return The heights, as ranges
   */
  public heightRanges(): NumberRange[] {
    const levels = this.levelRanges();
    const floors = this.buildingFloors();
    if (levels && floors && isFinite(floors[1])) return [...levels, floors];   // (`level` is for the shop that's in it)
    if (levels) return levels;
    if (floors) return [floors];
    return this.layerRanges();
  }

  /**
   * Returns when this Entity may have existed, given its `start_date` and `end_date` tags. Without one of them
   * (or if it can't be read), that side is open: it was always there, or it's still there.
   * The `start_date:edtf` and `end_date:edtf` tags of OpenHistoricalMap are for when there's no plain date.
   * If a date is approximate, this is the longest time that it can mean.
   * @return The first and last day (see `utilDateRange`), or `null` if its tags don't say either
   */
  public dateRange(): NumberRange | null {
    const tags = this.tags;
    const start = utilDateRange(tags.start_date) ?? utilDateRange(tags['start_date:edtf']);
    const end = utilDateRange(tags.end_date) ?? utilDateRange(tags['end_date:edtf']);
    if (!start && !end) return null;

    const first = start?.[0] ?? -Infinity;
    return [first, Math.max(first, end?.[1] ?? Infinity)];
  }

  /**
   * Is this Entity a highway intersection?
   * For most Entities this returns `false`, but is overridden in `OsmNode`.
   * @param _graph - the Graph that holds the topology needed
   * @returns `true` if this Entity is an intersection of parent highways, `false` if not
   */
  public isHighwayIntersection(_graph?: Graph): boolean {
    return false;
  }

  /**
   * Each Entity has a way of checking whether it is degenerate (aka invalid) or not.
   * For generic Entities, this returns `true`, but should be overridden with proper logic in the derived classes.
   * @param _graph - the Graph that holds the topology needed
   * @returns `true` if this Entity is degenerate, `false` if not
   */
  public isDegenerate(_graph?: Graph): boolean {
    return true;
  }

}
