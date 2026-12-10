import { AbstractData, AbstractDataProps } from './AbstractData.ts';
import { GENERATED_ID_PREFIX } from './dataID.ts';
import { Geometry } from '../lib/Geometry.ts';

import type { Context } from '../Context.ts';
import type { GeoJSONObject } from '../lib/types.ts';
import type { GeometryPart } from '../lib/GeometryPart.ts';


/**
 * Properties for GeoJSON data elements.
 */
export interface GeoJSONProps extends AbstractDataProps {
  /** The raw GeoJSON source data */
  geojson: GeoJSONObject;
  /** Associated serviceID (e.g. 'mapillary', 'keepright') */
  serviceID: ServiceID;
  /**
   * Keep the coordinates only in `geoms`: `geojson` keeps the feature without its geometry
   * (`geometry: null`), and `asGeoJSON()` makes the geometry from the original coordinates when it's
   * asked for. For a dataset's features, whose coordinates were kept three times (nested here, and
   * flat twice in `geoms`): about 400 bytes of a building (Dec 2026). Only for data whose geometry
   * nobody reads from `props.geojson`.
   */
  compact?: boolean;
  /**
   * For a feature from vector tiles: the tiles it may go on into that aren't loaded yet. Until they
   * are, it's only the part of the feature that the loaded tiles hold (see `isComplete()`, and
   * `design/vector-tiles.md`).
   */
  missingTileIDs?: TileID[];
  /** For a feature from vector tiles that has a stable ID: the tiles that hold its pieces */
  tileIDs?: TileID[];
}


/**
 * This is a wrapper for any kind of arbitrary GeoJSON data.
 * Important:  pass the raw GeoJSON source as a `geojson` property.
 *
 * Properties available:
 * - `geoms` - Geometry object (inherited from `AbstractData`)
 * - `props` - Properties object (inherited from `AbstractData`)
 */
export class GeoJSONData<P extends GeoJSONProps = GeoJSONProps> extends AbstractData<P> {

  // The constructor accepts `Partial<P>` for flexibility (e.g. tests),
  // but access sites can trust that required properties exist.
  // `declare` emits no JavaScript — it only refines the type.
  /** Narrows the inherited `Partial<P>` props to `P` */
  public declare props: P;


  /**
   * Data elements may be constructed by passing an application context or another data element.
   * They can also accept an optional properties object.
   * @param otherOrContext - copy another data element, or pass application context
   * @param props - Properties to assign to the data element
   * @param adopt - `true` to keep `props` as they are instead of copying them, when nothing else holds them
   *   (data just parsed or made, see `RapidDataset._gotData`)
   */
  public constructor(otherOrContext: GeoJSONData<P> | Context, props: Partial<P> = {}, adopt: boolean = false) {
    super(otherOrContext, props, adopt);

    if (!this.props.id) {  // no ID provided - generate one
      this.props.id = GENERATED_ID_PREFIX + this.context.next('geojson');
    }

    // For consistency, offer a `this.id` property.
    this.id = this.props.id;

    // A compact copy that isn't given new GeoJSON keeps its shape (`AbstractData` shares it): its
    // GeoJSON has no geometry to make it from again.
    const keepsShape = (otherOrContext instanceof GeoJSONData) && this.props.compact && props.geojson === undefined;
    if (!keepsShape) {
      this.updateGeometry();
    }

    // Once the shape is made, a compact feature's GeoJSON lets go of its geometry.
    const geojson = this.props.geojson as GeoJSON.Feature | undefined;
    if (this.props.compact && geojson?.type === 'Feature' && geojson.geometry) {
      this.props.geojson = { ...geojson, geometry: null } as GeoJSONObject;
    }
  }

  /**
   * Forces a recomputation of the internal geometry data.
   * It stores a new `Geometry` and leaves the old one untouched, because a renderer may still hold its parts.
   * The constructor calls it. To change a data element, make a new one with `update()` instead: data
   * isn't changed in place.
   * @returns this same data element
   */
  public updateGeometry(): this {
    const geoms = new Geometry(this.context);
    geoms.setData(this.asGeoJSON());
    this.geoms = geoms;
    return this;
  }

  /**
   * We expect to find the original GeoJSON source in a `geojson` property.
   * A compact feature's geometry is made from its original coordinates (see `GeoJSONProps.compact`).
   * @returns GeoJSON representation of this data element
   */
  public asGeoJSON(): GeoJSONObject {
    const geojson = this.props.geojson;
    if (geojson) {
      if (this.props.compact && geojson.type === 'Feature' && !geojson.geometry && this._geoms?.parts.length) {
        return Object.assign({}, geojson, { id: this.id, geometry: geometryOfParts(this._geoms.parts) });
      }
      return Object.assign({}, geojson, { id: this.id });

    } else {  // fallback
      return {
        type: 'Feature',
        id: this.id,
        properties: this.props,
        geometry: null
      };
    }
  }

  /**
   * GeoJSON may be associated with a 'serviceID' string.
   * For example 'keepright', 'maproulette', 'mapillary', etc.
   * @return  The service that owns this data element
   * @readonly
   */
  public get serviceID(): ServiceID {
    return this.props.serviceID;
  }

  /**
   * Whether this is the whole feature. Data from a file always is. A feature from vector tiles is
   * once every tile it goes on into is loaded (see `GeoJSONProps.missingTileIDs`).
   * @return `true` if it's complete
   */
  public override isComplete(): boolean {
    return !this.props.missingTileIDs?.length;
  }

  /**
   * Get the real GeoJSON properties.
   * @return  The GeoJSON feature's `properties` object, or an empty object
   * @readonly
   */
  public get properties(): Record<string, unknown> {
    const geojson = this.props.geojson;
    return (geojson as any)?.properties ?? {};
  }

}


/**
 * The GeoJSON geometry of some parts, from their original coordinates: the part's own for one part,
 * a Multi… for parts of one type, or else a GeometryCollection.
 * @param parts - The parts
 * @return The geometry
 */
function geometryOfParts(parts: GeometryPart[]): GeoJSON.Geometry {
  const geometries = parts.map(part => part.orig!.geojson as GeoJSON.Point | GeoJSON.LineString | GeoJSON.Polygon);
  if (geometries.length === 1) return geometries[0];

  const type = geometries[0].type;
  if (geometries.every(g => g.type === type)) {
    return { type: `Multi${type}`, coordinates: geometries.map(g => g.coordinates) } as GeoJSON.Geometry;
  }
  return { type: 'GeometryCollection', geometries: geometries };
}
