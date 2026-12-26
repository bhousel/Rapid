import { Extent } from '../geo/Extent.ts';
import { Geometry } from '../lib/Geometry.ts';
import { makeDataID } from './dataID.ts';

import type { Context } from '../Context.ts';
import type { GeoJSONObject } from '../lib/types.ts';
import type { Graph } from '../lib/Graph.ts';
import type { DataConstructor } from './types.ts';


/**
 * Properties for AbstractData
 * Base properties shared by all data elements.
 */
export interface AbstractDataProps {
  /** Unique identifier for this data element, within its cache */
  id?: string;
  /** The ID of the `SpatialSystem` cache that holds this data element, which its ID is unique within.
   *  Not set for OSM data. See `design/data-ids.md`. */
  spatialID?: SpatialID;
  /** String describing what kind of data element this is (e.g. 'node', 'way', 'relation') */
  type?: string;
  /** Version stamp, new on every `update()` (never changed in place), see `key` */
  v?: number;
  /** Extra properties are allowed */
  [key: string]: unknown;
}


/**
 * AbstractData is the base class from which all managed data elements inherit.
 * A data element is the internal representation of a piece of map data.
 * It can refer to an OSM Entity or a GeoJSON object.
 * It has a type, geometry, and properties.
 *
 * Data elements are intended to be immutable - the `update()` method will return a new data element.
 * (A lot of this was carried over from the previous `osmEntity` and similar classes.)
 *
 * Properties available:
 * - `id`               - Identifier for this data element, unique within its cache
 * - `dataID`           - Identifier unique across all of Rapid (see `design/data-ids.md`)
 * - `type`             - String describing what kind of data element this is (e.g. 'node', 'way', 'relation')
 * - `v`                - Version stamp, new on every `update()` (a changed element is a new object)
 * - `geoms`            - Geometry object
 * - `props`            - Properties object
 *
 * @template P - The props interface for this data element (must extend AbstractDataProps)
 */
export class AbstractData<P extends AbstractDataProps = AbstractDataProps> {

  /** Unique identifier for this data element */
  public id: string;
  /** Application context */
  public context: Context;
  /** Properties object */
  public props: Partial<P>;
  /** The geometry stored on this object, see `geoms` */
  protected _geoms: Geometry;


  /**
   * Data elements may be constructed by passing an application context or another data element.
   * They can also accept an optional properties object.
   * @param otherOrContext - copy another data element, or pass application context
   * @param props - Properties to assign to the data element
   * @param adopt - `true` to keep `props` as they are instead of copying them, when nothing else
   *   holds them (data just parsed, see `EditSystem.merge`). Copying is most of what making a node costs.
   */
  public constructor(otherOrContext: AbstractData<P> | Context, props: Partial<P> = {}, adopt: boolean = false) {
    this.id = '';  // put this first so debug inspect shows it first

    if (otherOrContext instanceof AbstractData) {  // copy other
      const other = otherOrContext;
      this.context = other.context;
      this.props = this._cloneProps(other.props);
      this._geoms = other._geoms;   // shared: a recompute stores a new Geometry, it never changes this one

      Object.assign(this.props, this._cloneProps(props));  // override with passed in props

    } else {
      const context = otherOrContext;
      this.context = context;
      this.props = adopt ? props : this._cloneProps(props);
      this._geoms = new Geometry(context);
    }

    // For consistency, offer a `this.id` property.
    this.id = this.props.id || '';
  }


  /**
   * Copies props, so that the data element shares nothing with whoever gave them (it's immutable).
   * @param props - The props to copy
   * @return A deep copy of them
   */
  protected _cloneProps<T>(props: T): T {
    return structuredClone(props);
  }


  /**
   * Every data element should have a destroy function that frees all the resources
   * Do not use the data element after calling `destroy()`.
   * @abstract
   */
  public destroy(): void {
    this._geoms = null!;   // not destroyed: copies of this data element (and relations) may share it
    this.props = null!;
    this.context = null!;
  }

  /**
   * Update the data element's properties and return a new data element.
   * Data elements are intended to be immutable.  To modify a data element,
   *  pass in the properties to change, and you'll get a new data element.
   * The new data element will have an updated `v` internal version number.
   * Note that this version number always increases and is shared by all data elements.
   * We did it this way to avoid situations where you undo to a previous version
   *  you don't want it to increment it back to the same version and appear unchanged.
   * @see Rapid@9ac2776a
   * (There is no way to change the version of a data element in place: renderers rebind a feature when
   * its data is a different object, see `design/graph-geometry.md`.)
   * @param props - the updated properties
   * @returns a new data element
   */
  public update(props: Partial<P>): this {
    const Type = this.constructor as DataConstructor<this>;
    const copy = new Type(this, props);
    copy.props.v = this.context.next('v');
    return copy;
  }

  /**
   * Whether all of this feature is here. Most data arrives whole, so by default it's complete. Data
   * that can arrive in parts says otherwise: a relation whose members aren't all in the graph
   * (`OsmRelation`), or a feature from vector tiles whose other tiles aren't loaded (`GeoJSONData`).
   * This is about the feature itself, not what's around it (whether the data that it connects to is
   * loaded, see `EditSystem.isDataMergedAt`).
   * @param _graph - The graph to look in, for data whose parts are in a graph
   * @return `true` if it's complete
   */
  public isComplete(_graph?: Graph): boolean {
    return true;
  }

  /**
   * Forces a recomputation of the internal geometry data.
   * The Graph param is only needed for OSM data types that require a Graph to know their topology.
   * @param _graph - optional param, used only for some OSM Entities
   * @returns this same data element
   * @abstract
   */
  public updateGeometry(_graph?: Graph): this {
    throw new Error(`Do not call 'updateGeometry' on AbstractData`);
  }

  /**
   * Returns a GeoJSON representation of this data element.
   * @param _graph - optional param, used only for some OSM Entities
   * @returns GeoJSON representation of the data element
   * @abstract
   */
  public asGeoJSON(_graph?: Graph): GeoJSONObject {
    throw new Error(`Do not call 'asGeoJSON' on AbstractData`);
  }

  /**
   * Get an Extent (in WGS84 lon/lat) from this data elemenent's geometry.
   * Note that this may return `undefined` in situations where an Extent could not be determined.
   * (e.g. Called before geometry is ready, Way without nodes, Relation without members, etc.)
   * @returns Extent representing the data element's bounding box, or `undefined`
   */
  public extent(): Extent | undefined {
    return this.geoms?.orig?.extent;
  }

  /**
   * Test if this data element intersects the given other Extent
   * Note that this may return `false` in situations where an Extent could not be determined.
   * (e.g. Called before geometry is ready, Way without nodes, Relation without members, etc.)
   * @param other - the test extent
   * @returns `true` if it intersects, `false` if not
   */
  public intersects(other: Extent): boolean {
    const extent = this.geoms?.orig?.extent;
    return extent?.intersects(other) ?? false;
  }

  /**
   * The data element's geometry, containing its original and projected data.
   * OSM ways and relations don't have one of their own: their shape depends on the graph, so
   * read it through `graph.geometry(entity)` (see `OsmEntity`).
   * @return  Its Geometry
   */
  public get geoms(): Geometry {
    return this._geoms;
  }

  /**
   * Stores the data element's geometry.
   * @param val - The new Geometry (it's never changed once stored, so copies may share it)
   */
  public set geoms(val: Geometry) {
    this._geoms = val;
  }

  /**
   * A string describing what kind of data element this is (e.g. 'node', 'way', 'relation')
   * The meaning of this type is data-dependant.  For OSM data it will be something like
   *  'node', 'way', 'relation', but for other data may be unset.
   * @return  Type string for this data element
   * @readonly
   */
  public get type(): string {
    return (this.props as Partial<AbstractDataProps>).type ?? '';
  }

  /**
   * Unique string to identify this data element across all of Rapid: `${spatialID}:${id}`,
   * or the bare `id` for OSM data (see `design/data-ids.md`).
   * @return  This data element's data ID
   * @readonly
   */
  public get dataID(): DataID {
    return makeDataID((this.props as Partial<AbstractDataProps>).spatialID, this.id);
  }

  /**
   * Version stamp of the data element: `update()` gives each new element a newer one, and nothing
   * changes it in place. Renderers compare objects instead (a changed element is a new object).
   * @return  Version counter
   * @readonly
   */
  public get v(): number {
    return (this.props as Partial<AbstractDataProps>).v || 0;
  }

  /**
   * The 'key' includes both the id and the version
   * @return  Combined `id + version` key string
   * @readonly
   */
  public get key(): string {
    return `${this.id}v${this.v}`;
  }

}
