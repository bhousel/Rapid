import { Extent } from '../geo/Extent.ts';
import { GeometryPart } from './GeometryPart.ts';

import type { Context } from '../Context.ts';
import type { GeoJSONObject, SingularGeometry } from './types.ts';


/** Original extent data in WGS84 for Geometry */
export interface GeometryOrigData {
  extent: Extent;
}

/** Projected extent data in world coordinates for Geometry */
export interface GeometryWorldData {
  extent: Extent;
}


/**
 * A `Geometry` is a wrapper for both original and projected geometry data.
 * This class wraps `0..n` multiple `GeometryPart` elements in a collection.
 *
 * The geometry data should be passed to `setData()` as a GeoJSON object.
 *
 * Properties available:
 * - `orig`  - Original GeoJSON Geometry data (in WGS84 lon,lat)
 * - `world` - Projected world coordinate data (world z16, range 0..16,777,216)
 * - `parts` - Array of GeometryParts
 */
export class Geometry {

  /** Global shared application context */
  public context: Context;
  /** Array of GeometryPart elements */
  public parts: GeometryPart[];
  /** Original data, in WGS84 coordinates ([0,0] is Null Island) */
  public orig: GeometryOrigData | null;
  /** Projected data, in world coordinates (z16, range 0..16,777,216) */
  public world: GeometryWorldData | null;


  /**
   * @param  context - Global shared application context
   */
  public constructor(context: Context) {
    this.context = context;
    this.parts = [];
    this.orig = null;
    this.world = null;
  }


  /**
   * Release memory.
   * Do not use the geometry after calling `destroy()`.
   */
  public destroy(): void {
    this.reset();
    this.context = null!;
  }


  /**
   * Remove all stored data
   */
  public reset(): void {
    this.orig = null;
    this.world = null;
    this.parts = [];   // the parts aren't reset: they may be shared (see `setParts`)
  }


  /**
   * Forgets what each part can work out again from its original coordinates (see `GeometryPart.trim`),
   * for data whose features have gone out of view.
   */
  public trim(): void {
    for (const part of this.parts) {
      part.trim();
    }
  }


  /**
   * Returns a clone of this Geometry object
   * It clones both the calculated extents as well as the GeometryParts in the collection.
   * @return  A new Geometry
   */
  public clone(): Geometry {
    const copy = new Geometry(this.context);
    for (const obj of ['orig', 'world'] as const) {
      const src = this[obj];
      if (!src) continue;

      const dst: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(src)) {
        if (v instanceof Extent) {
          dst[k] = new Extent(v);
        /* c8 ignore start */
        } else {
          dst[k] = structuredClone(v);
        /* c8 ignore end */
        }
      }
      if (obj === 'orig') {
        copy.orig = dst as unknown as GeometryOrigData;
      } else {
        copy[obj] = dst as unknown as GeometryWorldData;
      }
    }

    for (const part of this.parts) {
      copy.parts.push(part.clone());
    }

    return copy;
  }


  /**
   * This method can accept all types of GeoJSON data.
   * It will automatically break multitypes and collections into parts
   *  and create separate GeometryPart elements for each part.
   * If there is any existing data, it is first removed.
   * @param  geojson - source GeoJSON data
   */
  public setData(geojson: Partial<GeoJSONObject> = {}): void {
    this.reset();

    const geojsonParts = this._geojsonToParts(geojson as GeoJSONObject);
    if (!geojsonParts.length) return; // do nothing if we found no usable parts

    const origExtent = new Extent();
    const worldExtent = new Extent();
    let isValid = false;

    for (const geojsonPart of geojsonParts) {
      const part = new GeometryPart(this.context);
      part.setData(geojsonPart);
      if (!part.orig || !part.worldExtent) continue;  // if the GeometryPart was invalid, skip it

      this.parts.push(part);
      origExtent.extendSelf(part.orig.extent);
      worldExtent.extendSelf(part.worldExtent);   // (without making the part's frames)
      isValid = true;
    }

    if (isValid) {   // At least one part was found to be valid
      this.orig  = { extent: origExtent };
      this.world = { extent: worldExtent };
    }
  }


  /**
   * Sets the parts of this Geometry to existing GeometryParts, without copying them.
   * A relation uses this to reference its members' parts. Parts are never changed after they're
   * made, so sharing them is safe; this Geometry doesn't own them.
   * If there is any existing data, it is first removed.
   * @param  parts - existing GeometryParts
   */
  public setParts(parts: GeometryPart[]): void {
    this.orig = null;
    this.world = null;
    this.parts = [];

    const origExtent = new Extent();
    const worldExtent = new Extent();
    for (const part of parts) {
      if (!part.orig || !part.worldExtent) continue;
      this.parts.push(part);
      origExtent.extendSelf(part.orig.extent);
      worldExtent.extendSelf(part.worldExtent);   // (without making the part's frames)
    }

    if (this.parts.length) {
      this.orig  = { extent: origExtent };
      this.world = { extent: worldExtent };
    }
  }


  /**
   * Break arbitrary GeoJSON into Geometry parts.
   * This will recurse down through the collection types if needed.
   * @param   geojson - source GeoJSON data
   * @param   parts - collected GeoJSON single geometry parts (Point, LineString, or Polygon)
   * @param   depth - recursion depth
   * @return  An array of singular GeoJSON geometries
   */
  protected _geojsonToParts(
    geojson: GeoJSONObject | undefined,
    parts: SingularGeometry[] = [],
    depth: number = 0
  ): SingularGeometry[] {
    if (!geojson?.type) return parts;
    if (depth > 4) return parts;  // limit recursion

    if (geojson.type === 'Feature') {
      this._geojsonToParts(geojson.geometry as GeoJSONObject | undefined, parts, depth + 1);

    } else if (geojson.type === 'FeatureCollection') {
      for (const feature of (geojson.features ?? [])) {
        this._geojsonToParts(feature as GeoJSONObject, parts, depth + 1);
      }

    } else if (geojson.type === 'GeometryCollection') {
      for (const geometry of (geojson.geometries ?? [])) {
        this._geojsonToParts(geometry as GeoJSONObject, parts, depth + 1);
      }

    } else if (geojson.type === 'MultiPoint') {
      for (const coords of (geojson.coordinates ?? [])) {
        parts.push({ type: 'Point', coordinates: coords });
      }

    } else if (geojson.type === 'MultiLineString') {
      for (const coords of (geojson.coordinates ?? [])) {
        parts.push({ type: 'LineString', coordinates: coords });
      }

    } else if (geojson.type === 'MultiPolygon') {
      for (const coords of (geojson.coordinates ?? [])) {
        parts.push({ type: 'Polygon', coordinates: coords });
      }

    } else if (/^(Point|LineString|Polygon)$/.test(geojson.type)) {
      parts.push(geojson as SingularGeometry);  // singular geometry parts are what we want
    }

    return parts;
  }

}
