import { Extent } from '../geo/Extent.ts';
import { geomGetDominantSurroundingRectangle, geomToOrigin } from '../geo/geom.ts';
import { polygonCentroid, polygonHull } from 'd3-polygon';
import polylabel from '@mapbox/polylabel';
import { projWgs84ToWorld } from '../geo/proj.ts';
import { vecAdd, vecInterp } from '../geo/vector.ts';

import type { Context } from '../Context.ts';
import type { SingularGeometry, SingularGeometryType } from './types.ts';
import type { SurroundingRectangle, Vec2 } from '../geo/types.ts';


/**
 * Copies GeoJSON coordinates (a position, or arrays of them) into new arrays.
 * @param coords - The coordinates to copy
 * @return The copy
 */
function copyCoords<T extends GeoJSON.Position | GeoJSON.Position[] | GeoJSON.Position[][]>(coords: T): T {
  if (typeof coords[0] === 'number') {
    return (coords as GeoJSON.Position).slice() as T;
  }
  return (coords as GeoJSON.Position[][]).map(item => copyCoords(item)) as T;
}

/**
 * Makes a ring's coordinate pairs from its flat coordinates.
 * @param flat - The ring, as `[x, y, x, y, …]`
 * @return New `[x, y]` pairs
 */
function ringToPairs(flat: number[]): Vec2[] {
  const n = flat.length >> 1;
  const ring: Vec2[] = new Array(n);
  for (let i = 0; i < n; i++) {
    ring[i] = [flat[i * 2], flat[i * 2 + 1]];
  }
  return ring;
}

/**
 * Makes the coordinates of a LineString (one ring) or a Polygon (rings) from flat rings.
 * @param type - 'LineString' or 'Polygon'
 * @param rings - The flat rings
 * @return The coordinate pairs, as GeoJSON has them
 */
function ringsToCoords(type: SingularGeometryType, rings: number[][]): Vec2[] | Vec2[][] {
  return (type === 'LineString') ? ringToPairs(rings[0]) : rings.map(ringToPairs);
}


/** Original data, in WGS84 coordinates (longitude, latitude - [0,0] is Null Island) */
export interface GeometryPartOrigData {
  /** GeoJSON Type - must be 'Point', 'LineString', or 'Polygon' */
  geojson: SingularGeometry;
  /** Original GeoJSON coordinates */
  coords: GeoJSON.Position | GeoJSON.Position[] | GeoJSON.Position[][];
  /** For LineString and Polygon, each ring's coordinates as `[lon, lat, lon, lat, …]` */
  flat?: number[][];
  /** Original Extent */
  extent: Extent;
}

/** Projected data, in "world coordinates" (EPSG:3857, prescaled to z16, range 0..16,777,216) */
export interface GeometryPartWorldData {
  /** World coordinates */
  coords: Vec2 | Vec2[] | Vec2[][];
  /** For LineString and Polygon, each ring's world coordinates as `[x, y, x, y, …]` */
  flat?: number[][];
  /** World extent */
  extent: Extent;
  /** World origin point (arbitrary, but we use `world.extent.center`) */
  origin?: Vec2;
  /** For Polygon, the outer ring; for LineString, just the coordinate array */
  outer?: Vec2[];
  /** Computed Convex hull */
  hull?: Vec2[];
  /** Computed Centroid */
  centroid?: Vec2;
  /** Computed Pole of Inaccessability (useful for label placement) */
  poi?: Vec2;
  /** Computed area (unsigned magnitude) */
  area?: number;
  /** Winding direction of the outer ring: +1 = CCW, -1 = CW (in y-up math space) */
  winding?: 1 | -1;
  /** Computed surrounding rectangle */
  surround?: SurroundingRectangle;
}

/** Local coordinate data (also EPSG:3857, but relative to `world.origin`) */
export interface GeometryPartLocalData {
  /** Local coordinates */
  coords: Vec2 | Vec2[] | Vec2[][];
  /** Local extent */
  extent: Extent;
  /** For Polygon, the outer ring; for LineString, just the coordinate array */
  outer?: Vec2[];
  /** Flattened coordinate data (Pixi prefers this): each ring as `[x, y, x, y, …]` */
  flat?: number[][];
  /** Local convex hull */
  hull?: Vec2[];
  /** Local centroid */
  centroid?: Vec2;
  /** Local Pole of Inaccessability (useful for label placement) */
  poi?: Vec2;
  /** How far the pole of inaccessability is from the polygon's edge: the widest circle that fits inside has this radius */
  inradius?: number;
  /** Whether a polygon has somewhere further than `distance` from its edge: `distance < inradius + precision`, mostly without finding the `inradius` */
  hasMiddle?: (distance: number, precision: number) => boolean;
  /** Local area (unsigned magnitude) */
  area?: number;
  /** Winding direction of the outer ring: +1 = CCW, -1 = CW (in y-up math space) */
  winding?: 1 | -1;
  /** Local surrounding rectangle */
  surround?: SurroundingRectangle;
}


/** Marks a derived product that hasn't been computed (`undefined` is a possible result) */
const UNSET = Symbol('unset');
type Unset = typeof UNSET;


/**
 * The `orig` frame of a LineString or Polygon part: its WGS84 coordinates, kept flat.
 * The GeoJSON form (`coords`, `geojson`) is made the first time it's read, and kept.
 */
class OrigFrame implements GeometryPartOrigData {
  public flat: number[][];
  public extent: Extent;

  protected _type: SingularGeometryType;
  protected _coords: Vec2[] | Vec2[][] | Unset;
  protected _geojson: SingularGeometry | Unset;

  /**
   * @param type - 'LineString' or 'Polygon'
   * @param flat - The rings' coordinates, flat
   * @param extent - The extent of the outer ring
   */
  public constructor(type: SingularGeometryType, flat: number[][], extent: Extent) {
    this.flat = flat;
    this.extent = extent;
    this._type = type;
    this._coords = UNSET;
    this._geojson = UNSET;
  }

  /** Original GeoJSON coordinates */
  public get coords(): Vec2[] | Vec2[][] {
    if (this._coords === UNSET) {
      this._coords = ringsToCoords(this._type, this.flat);
    }
    return this._coords;
  }

  /** The original GeoJSON geometry */
  public get geojson(): SingularGeometry {
    if (this._geojson === UNSET) {
      this._geojson = { type: this._type, coordinates: this.coords } as SingularGeometry;
    }
    return this._geojson;
  }

  /**
   * Forgets the GeoJSON form, which is made again when it's read (see `GeometryPart.trim`).
   */
  public trim(): void {
    this._coords = UNSET;
    this._geojson = UNSET;
  }
}


/**
 * The `local` frame of a LineString or Polygon part: its coordinates relative to `world.origin`.
 *
 * Only the extent is made with the part. The coordinates (`flat`, then `coords` and `outer` made
 * from it) and the derived products (hull, centroid, poi, area, winding, surround) are computed
 * the first time they're read, and kept. Most geometries are never rendered or conflated, so this
 * saves both memory and CPU on large datasets.
 *
 * They're getters on the class, not properties defined on each object: a part with a closure
 * and an accessor for each product took 3 KB before any was read, 2.3 KB of it for those
 * (see section 13 of `design/graphics-system-log.md`).
 * Computing in local space reduces floating point errors; `WorldFrame` translates the results.
 */
class LocalFrame implements GeometryPartLocalData {
  public extent: Extent;

  /** The part's type: a LineString has no pole of inaccessability of its own */
  protected _type: SingularGeometryType;
  /** Every ring (a LineString has one), flat, in world coordinates */
  protected _worldFlat: number[][];
  /** The world coordinate that's [0, 0] here */
  protected _origin: Vec2;
  /** How many coordinates the outer ring has */
  protected _outerCount: number;
  protected _flat: number[][] | Unset;
  protected _rings: Vec2[][] | Unset;
  protected _shoelace: number | Unset;
  protected _hull: Vec2[] | undefined | Unset;
  protected _centroid: Vec2 | undefined | Unset;
  protected _poi: Vec2 | undefined | Unset;
  protected _inradius: number | Unset;
  protected _surround: SurroundingRectangle | undefined | Unset;

  /**
   * @param type - 'LineString' or 'Polygon'
   * @param worldFlat - The rings' world coordinates, flat
   * @param origin - The world coordinate that's [0, 0] in this frame
   * @param extent - The extent of the outer ring, in this frame
   */
  public constructor(type: SingularGeometryType, worldFlat: number[][], origin: Vec2, extent: Extent) {
    this.extent = extent;
    this._type = type;
    this._worldFlat = worldFlat;
    this._origin = origin;
    this._outerCount = (worldFlat[0]?.length ?? 0) >> 1;
    this._flat = UNSET;
    this._rings = UNSET;
    this._shoelace = UNSET;
    this._hull = UNSET;
    this._centroid = UNSET;
    this._poi = UNSET;
    this._inradius = UNSET;
    this._surround = UNSET;
  }

  /** Flattened coordinate data (Pixi prefers this) - one flat array per ring. */
  public get flat(): number[][] {
    if (this._flat === UNSET) {
      const [ox, oy] = this._origin;
      this._flat = this._worldFlat.map(world => {
        const local: number[] = new Array(world.length);
        for (let i = 0; i < world.length; i += 2) {
          local[i] = world[i] - ox;
          local[i + 1] = world[i + 1] - oy;
        }
        return local;
      });
    }
    return this._flat;
  }

  /** Every ring's coordinate pairs (a LineString has one) */
  protected get _pairs(): Vec2[][] {
    if (this._rings === UNSET) {
      this._rings = this.flat.map(ringToPairs);
    }
    return this._rings;
  }

  /** Local coordinates */
  public get coords(): Vec2[] | Vec2[][] {
    return (this._type === 'LineString') ? this._pairs[0] : this._pairs;
  }

  /** For Polygon, the outer ring; for LineString, just the coordinate array */
  public get outer(): Vec2[] {
    return this._pairs[0];
  }

  /**
   * Shoelace sum on the outer ring (shared by area + winding).
   * The sign convention is the mathematical y-up one: positive = CCW.
   * (Note that d3-polygon's polygonArea() flips this for screen-space y-down,
   * we avoid it so callers don't have to reason about coordinate handedness.)
   * @return Twice the signed area
   */
  protected get _shoelaceSum(): number {
    if (this._shoelace === UNSET) {
      const outer = this.flat[0];
      const m = outer.length;
      let s2 = 0;
      for (let i = 0; i < m; i += 2) {
        const j = (i + 2) % m;
        s2 += outer[i] * outer[j + 1] - outer[j] * outer[i + 1];
      }
      this._shoelace = s2;
    }
    return this._shoelace;
  }

  /** Area (unsigned magnitude). It's translation-invariant, so `world.area` is the same. */
  public get area(): number | undefined {
    const outerLen = this._outerCount;
    if (outerLen === 0) return undefined;       // no coordinates? - shouldn't happen
    if (outerLen <= 2) return 0;                // single coordinate or 2 coordinate line
    return Math.abs(this._shoelaceSum) / 2;
  }

  /** Winding direction of the outer ring: +1 = CCW, -1 = CW (in y-up math space). */
  public get winding(): 1 | -1 | undefined {
    if (this._outerCount <= 2) return undefined;        // only meaningful for rings
    return this._shoelaceSum >= 0 ? 1 : -1;
  }

  /** Convex hull */
  public get hull(): Vec2[] | undefined {
    if (this._hull === UNSET) {
      this._hull = (this._outerCount <= 2) ? undefined : ((polygonHull(this.outer) as Vec2[] | null) ?? undefined);
    }
    return this._hull;
  }

  /** Centroid (computed from the hull for numerical stability). */
  public get centroid(): Vec2 | undefined {
    if (this._centroid === UNSET) {
      const outerLen = this._outerCount;
      let centroid: Vec2 | undefined;
      if (outerLen === 0) {
        centroid = undefined;
      } else if (outerLen === 1) {
        centroid = this.outer[0];
      } else if (outerLen === 2) {
        centroid = vecInterp(this.outer[0], this.outer[1], 0.5);  // average the 2 points
      } else {
        const hull = this.hull;
        if (!hull) {
          centroid = undefined;
        } else if (hull.length === 2) {
          centroid = vecInterp(hull[0], hull[1], 0.5);  // average the 2 points
        } else {
          centroid = polygonCentroid(hull) as Vec2;
        }
      }
      this._centroid = centroid;
    }
    return this._centroid;
  }

  /**
   * Whether the pole of inaccessability is just the centroid: for lines and degenerate rings.
   * @return `true` if `poi` falls back to `centroid`
   */
  public get poiIsCentroid(): boolean {
    return this._outerCount <= 2 || this._type === 'LineString';
  }

  /**
   * Pole of Inaccessability (useful for label placement).
   * Polygons use polylabel; lines and degenerate rings fall back to the centroid.
   */
  public get poi(): Vec2 | undefined {
    if (this._poi === UNSET) {
      this._poi = this.poiIsCentroid ? this.centroid : polylabel(this.coords as Vec2[][]) as Vec2;   // it expects outer + rings
    }
    return this._poi;
  }

  /**
   * How far the pole of inaccessability is from the polygon's edge (holes' edges included):
   * the radius of the widest circle that fits inside. It says at a glance whether the polygon
   * has a middle that a partial fill leaves empty (`geomAreaBand`).
   * The pole is found to within 1 unit, so the true radius is this or up to 1 more.
   * 0 for lines and degenerate rings.
   */
  public get inradius(): number {
    if (this._inradius === UNSET) {
      let inradius = 0;
      const poi = this.poiIsCentroid ? undefined : this.poi;
      if (poi) {
        let nearest = Infinity;   // squared
        for (const ring of this.flat) {
          for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
            const ax = ring[j];
            const ay = ring[j + 1];
            const dx = ring[i] - ax;
            const dy = ring[i + 1] - ay;
            const px = poi[0] - ax;
            const py = poi[1] - ay;
            const length2 = dx * dx + dy * dy;
            let t = (length2 > 0) ? (px * dx + py * dy) / length2 : 0;
            if (t < 0) t = 0;
            if (t > 1) t = 1;
            const ex = px - t * dx;
            const ey = py - t * dy;
            const distance2 = ex * ex + ey * ey;
            if (distance2 < nearest) nearest = distance2;
          }
        }
        if (Number.isFinite(nearest)) inradius = Math.sqrt(nearest);
      }
      this._inradius = inradius;
    }
    return this._inradius;
  }

  /**
   * Whether the polygon has a middle: somewhere further than a distance from its edge, which a
   * band of that width along the edge leaves empty. It gives what `distance < inradius + precision`
   * gives, mostly without finding the `inradius`, which is a search:
   * - A circle in the polygon fits in the polygon's box, and is no larger than its outer ring, so
   *   a narrow or a small polygon has no middle.
   * - If the center of the box is in the polygon, the circle around it that touches the nearest
   *   edge fits, so a polygon that's wide there has one.
   * @param distance - The distance from the edge, in this frame's coordinates
   * @param precision - How much the `inradius` may be short of the truth (it's found to within 1)
   * @return `true` if it has a middle
   */
  public hasMiddle(distance: number, precision: number): boolean {
    if (this._inradius !== UNSET) return distance < this._inradius + precision;
    if (this.poiIsCentroid) return distance < precision;   // (its `inradius` is 0)

    // No circle in it is larger than these
    const extent = this.extent;
    const boxRadius = Math.min(extent.max[0] - extent.min[0], extent.max[1] - extent.min[1]) / 2;
    if (distance >= boxRadius + precision) return false;
    const areaRadius = Math.sqrt(Math.abs(this._shoelaceSum) / 2 / Math.PI);
    if (distance >= areaRadius + precision) return false;

    // The circle around the center of the box, if that's inside: how far is the nearest edge?
    const px = (extent.min[0] + extent.max[0]) / 2;
    const py = (extent.min[1] + extent.max[1]) / 2;
    let nearest = Infinity;   // squared
    let isInside = false;
    for (const ring of this.flat) {
      for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
        const ax = ring[j];
        const ay = ring[j + 1];
        const bx = ring[i];
        const by = ring[i + 1];
        if ((ay > py) !== (by > py) && px < (bx - ax) * (py - ay) / (by - ay) + ax) {
          isInside = !isInside;   // (a ray from the center crosses this edge)
        }
        const dx = bx - ax;
        const dy = by - ay;
        const length2 = dx * dx + dy * dy;
        let t = (length2 > 0) ? ((px - ax) * dx + (py - ay) * dy) / length2 : 0;
        if (t < 0) t = 0;
        if (t > 1) t = 1;
        const ex = px - ax - t * dx;
        const ey = py - ay - t * dy;
        const distance2 = ex * ex + ey * ey;
        if (distance2 < nearest) nearest = distance2;
      }
    }
    if (isInside && distance < Math.sqrt(nearest)) return true;

    return distance < this.inradius + precision;
  }

  /** Surrounding rectangle (only meaningful for rings). */
  public get surround(): SurroundingRectangle | undefined {
    if (this._surround === UNSET) {
      this._surround = (this._outerCount <= 2) ? undefined : (geomGetDominantSurroundingRectangle(this.outer) ?? undefined);
    }
    return this._surround;
  }
}


/**
 * The `world` frame of a LineString or Polygon part: its world coordinates, kept flat. The
 * coordinate pairs (`coords`, `outer`) are made the first time they're read, and kept. Its derived
 * products are the local frame's, translated back by the origin the first time they're read (see
 * `LocalFrame`).
 */
class WorldFrame implements GeometryPartWorldData {
  public flat: number[][];
  public extent: Extent;
  public origin: Vec2;

  protected _type: SingularGeometryType;
  /** The local frame, where the derived products are computed */
  protected _local: LocalFrame;
  protected _rings: Vec2[][] | Unset;
  protected _hull: Vec2[] | undefined | Unset;
  protected _centroid: Vec2 | undefined | Unset;
  protected _poi: Vec2 | undefined | Unset;
  protected _surround: SurroundingRectangle | undefined | Unset;

  /**
   * @param type - 'LineString' or 'Polygon'
   * @param flat - The rings' world coordinates, flat
   * @param extent - The extent of the outer ring
   * @param origin - The origin of the local frame
   * @param local - The local frame
   */
  public constructor(type: SingularGeometryType, flat: number[][], extent: Extent, origin: Vec2, local: LocalFrame) {
    this.flat = flat;
    this.extent = extent;
    this.origin = origin;
    this._type = type;
    this._local = local;
    this._rings = UNSET;
    this._hull = UNSET;
    this._centroid = UNSET;
    this._poi = UNSET;
    this._surround = UNSET;
  }

  /** Every ring's coordinate pairs (a LineString has one) */
  protected get _pairs(): Vec2[][] {
    if (this._rings === UNSET) {
      this._rings = this.flat.map(ringToPairs);
    }
    return this._rings;
  }

  /** World coordinates */
  public get coords(): Vec2[] | Vec2[][] {
    return (this._type === 'LineString') ? this._pairs[0] : this._pairs;
  }

  /** For Polygon, the outer ring; for LineString, just the coordinate array */
  public get outer(): Vec2[] {
    return this._pairs[0];
  }

  /** Area (unsigned magnitude) */
  public get area(): number | undefined {
    return this._local.area;
  }

  /** Winding direction of the outer ring: +1 = CCW, -1 = CW (in y-up math space). */
  public get winding(): 1 | -1 | undefined {
    return this._local.winding;
  }

  /** Convex hull */
  public get hull(): Vec2[] | undefined {
    if (this._hull === UNSET) {
      const hull = this._local.hull;
      this._hull = hull ? geomToOrigin(hull, this.origin) : undefined;
    }
    return this._hull;
  }

  /** Centroid */
  public get centroid(): Vec2 | undefined {
    if (this._centroid === UNSET) {
      if (this.flat[0]?.length === 2) {
        this._centroid = [this.flat[0][0], this.flat[0][1]];
      } else {
        const centroid = this._local.centroid;
        this._centroid = centroid ? vecAdd(centroid, this.origin) : undefined;
      }
    }
    return this._centroid;
  }

  /** Pole of Inaccessability (useful for label placement) */
  public get poi(): Vec2 | undefined {
    if (this._poi === UNSET) {
      if (this._local.poiIsCentroid) {
        this._poi = this.centroid;
      } else {
        const poi = this._local.poi;
        this._poi = poi ? vecAdd(poi, this.origin) : undefined;
      }
    }
    return this._poi;
  }

  /** Surrounding rectangle (only meaningful for rings). */
  public get surround(): SurroundingRectangle | undefined {
    if (this._surround === UNSET) {
      const surround = this._local.surround;
      const origin = this.origin;
      this._surround = !surround ? undefined : {
        polygon:     geomToOrigin(surround.polygon, origin),
        angle:       surround.angle,
        centroid:    vecAdd(surround.centroid, origin),
        dimensions:  surround.dimensions.slice() as Vec2,   // copy, dimensions are the same
        shortAxis:   geomToOrigin(surround.shortAxis, origin),
        longAxis:    geomToOrigin(surround.longAxis, origin)
      };
    }
    return this._surround;
  }
}


/**
 * A `GeometryPart` is a wrapper for both original and projected geometry data.
 * The geometry data should be passed to `setData()` as a singular GeoJSON geometry object.
 * This class deals with singular geometry elements only: 'Point', 'LineString', 'Polygon'.
 *
 * Properties available:
 * - `orig`  - Original GeoJSON Geometry data (in WGS84 lon,lat)
 * - `world` - Projected world coordinate data (world z16, range 0..16,777,216)
 * - `local` - Projected local coordinate data (relative to `world.origin`)
 * - `worldExtent` - The world frame's extent, without making the frame
 *
 * (A frame is a coordinate frame: the same shape in another coordinate system.)
 * A LineString's or a Polygon's `world` and `local` frames are made the first time either is read,
 * and kept until `trim()`: most of a big dataset is never drawn or matched, and the frames were
 * about 500 bytes of a building's 1.2 KB `Geometry` (Dec 2026). Only the world extent is made with
 * the part, from the original extent: the projection keeps its corners (see `update`).
 *
 * A LineString or a Polygon keeps each frame's rings flat (`flat`, `[x, y, x, y, …]`), and makes
 * the coordinate pairs that GeoJSON has (`coords`, `outer`) only when they're first read. A pair
 * is an array of its own, about 60 bytes, and every frame had one for each coordinate.
 * The flat rings are plain arrays, not `Float64Array`s: V8 makes a small typed array several
 * times slower than an array of numbers, and most OSM ways have a handful of nodes. Pixi and the
 * stroke and hit-test code take plain arrays too, so their loops see one kind of array.
 */
export class GeometryPart {

  /** Global shared application context */
  public context: Context;
  /** Original data, in WGS84 coordinates (longitude, latitude - [0,0] is Null Island) */
  public orig: GeometryPartOrigData | null;

  /** The world frame, once it's made (see `world`) */
  protected _world: GeometryPartWorldData | null;
  /** The local frame, once it's made (see `local`) */
  protected _local: GeometryPartLocalData | null;
  /** The world frame's extent, made with the part (see `worldExtent`) */
  protected _worldExtent: Extent | null;

  /** One of 'Point', 'LineString', 'Polygon' (kept so asking doesn't make `orig.geojson`) */
  protected _type: SingularGeometryType | undefined;


  /**
   * @param  context - Global shared application context
   */
  public constructor(context: Context) {
    this.context = context;
    this.orig = null;
    this._world = null;
    this._local = null;
    this._worldExtent = null;
    this._type = undefined;
  }


  /**
   * Release memory.
   * Do not use the geometry part after calling `destroy()`.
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
    this._world = null;
    this._local = null;
    this._worldExtent = null;
    this._type = undefined;
  }


  /**
   * Returns a clone of this GeometryPart object.
   * Re-derives the projected frames from the original coordinates rather than deep-copying
   * the computed caches — this is cheap (the derived products are lazy and won't be
   * recomputed until accessed). A LineString's or Polygon's flat coordinates are shared:
   * they're never changed.
   * @return  A new GeometryPart
   */
  public clone(): GeometryPart {
    const copy = new GeometryPart(this.context);
    const orig = this.orig;
    if (orig instanceof OrigFrame) {
      copy.orig = new OrigFrame(this._type!, orig.flat, new Extent(orig.extent));
      copy._type = this._type;
      copy.update();
    } else if (orig) {
      copy.setData(orig.geojson);
    }
    return copy;
  }


  /**
   * The original data format is GeoJSON, this is just a convenience getter.
   * @return  One of 'Point', 'LineString', 'Polygon'
   * @readonly
   */
  public get type(): SingularGeometryType | undefined {
    return this._type;
  }

  /**
   * Projected data, in "world coordinates" (EPSG:3857, prescaled to z16, range 0..16,777,216).
   * A LineString's or a Polygon's is made the first time it's read (see `_makeFrames`).
   * @return The world frame, or `null` if there's no data
   */
  public get world(): GeometryPartWorldData | null {
    if (!this._world) this._makeFrames();
    return this._world;
  }
  public set world(val: GeometryPartWorldData | null) {
    this._world = val;
  }

  /**
   * Local coordinate data (also EPSG:3857, but relative to `world.origin`).
   * A LineString's or a Polygon's is made the first time it's read (see `_makeFrames`).
   * @return The local frame, or `null` if there's no data
   */
  public get local(): GeometryPartLocalData | null {
    if (!this._local) this._makeFrames();
    return this._local;
  }
  public set local(val: GeometryPartLocalData | null) {
    this._local = val;
  }

  /**
   * The extent of the outer ring in world coordinates, the same as `world.extent`, without making the
   * world frame. For what only needs to know where the part is (an index, a cull box).
   * @return The extent, or `null` if there's no data
   * @readonly
   */
  public get worldExtent(): Extent | null {
    return this._worldExtent;
  }


  /**
   * Forgets what can be worked out again from the original coordinates: the world and local frames
   * and everything derived from them (pole of inaccessability, surrounding rectangle, …), and the
   * original GeoJSON form. They're made again when they're next read.
   * For a feature that has gone out of view, so that what drawing and matching added doesn't stay
   * forever (+1.4 KB and +0.8 KB for a building, Dec 2026). Nothing is changed: whoever still holds
   * a frame or an array keeps it.
   */
  public trim(): void {
    if (!(this.orig instanceof OrigFrame)) return;   // (a point's frames are made with it, and small)
    this.orig.trim();
    this._world = null;
    this._local = null;
  }


  /**
   * This setter accepts singular GeoJSON Geometries only:  'Point', 'LineString', and 'Polygon'
   * If there is any existing data, it is first removed.
   * @param  geojson - GeoJSON geometry data
   */
  public setData(geojson: Partial<SingularGeometry> = {}): void {
    this.reset();

    const type = geojson.type;
    const coords = geojson.coordinates;
    if (!(/^(Point|LineString|Polygon)$/.test(type ?? '')) || !coords) return;  // do nothing
    this._type = type;

    // The coordinates are copied: the caller's arrays (e.g. a node's `loc`) must never be aliased.
    // (This is much cheaper than a `structuredClone` of the whole object.)
    if (type === 'Point') {
      const copy = copyCoords(coords as GeoJSON.Position);
      this.orig = {
        geojson: { type: type, coordinates: copy },
        coords: copy,
        extent: new Extent(copy as Vec2)
      };

    } else {
      // A LineString's or a Polygon's go in flat arrays, one for each ring.
      const rings = (type === 'LineString') ? [coords as GeoJSON.Position[]] : coords as GeoJSON.Position[][];
      const flat: number[][] = new Array(rings.length);
      for (let i = 0; i < rings.length; i++) {
        const ring = rings[i];
        const ringFlat: number[] = new Array(ring.length * 2);
        for (let j = 0; j < ring.length; j++) {
          ringFlat[j * 2] = ring[j][0];
          ringFlat[j * 2 + 1] = ring[j][1];
        }
        flat[i] = ringFlat;
      }
      this._setRings(type!, flat);
    }

    this.update();
  }


  /**
   * Sets a LineString's or a Polygon's coordinates from flat rings (`[lon, lat, lon, lat, …]`), as
   * `setData` does from GeoJSON, without making the GeoJSON first. The part keeps the arrays: the
   * caller makes them for it, and doesn't change them afterwards.
   * If there is any existing data, it is first removed.
   * @param  type - 'LineString' (one ring) or 'Polygon' (the outer ring, then any holes)
   * @param  rings - The rings' WGS84 coordinates, flat
   */
  public setFlat(type: 'LineString' | 'Polygon', rings: number[][]): void {
    this.reset();
    if (!rings.length) return;  // do nothing
    this._type = type;
    this._setRings(type, rings);
    this.update();
  }


  /**
   * Internal function, stores a LineString's or a Polygon's flat rings as its original data.
   * @param  type - 'LineString' or 'Polygon'
   * @param  rings - The rings' WGS84 coordinates, flat
   */
  protected _setRings(type: SingularGeometryType, rings: number[][]): void {
    // The extent is the outer ring's
    const outer = rings[0] ?? [];
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < outer.length; i += 2) {
      const x = outer[i];
      const y = outer[i + 1];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    this.orig = new OrigFrame(type, rings, new Extent([minX, minY], [maxX, maxY]));
  }


  /**
   * This converts original source data from WGS84 coordinates to world coordinates.
   * A point's frames are made now. A LineString's or a Polygon's world extent is made now, and its
   * frames when they're first read (`_makeFrames`).
   */
  public update(): void {
    if (!this.orig || this._worldExtent) return;  // can't do it, or done already

    const type = this.type;

    // Points are simple - project a single point.
    if (type === 'Point') {
      const coords = projWgs84ToWorld(this.orig.coords as Vec2);
      // `origin`, `centroid`, and `poi` for the point is just the point itself.
      this._world = {
        coords,
        extent: new Extent(coords),
        origin: coords,
        centroid: coords,
        poi: coords
      };
      // Points don't have a meaningful "local" coordinate system.
      this._local = {
        coords: [0, 0],
        extent: new Extent([0, 0]),
        centroid: [0, 0],
        poi: [0, 0]
      };
      this._worldExtent = this._world.extent;
      return;
    }

    // LineString or Polygon: the world extent is the original extent projected. Web Mercator projects
    // longitude and latitude on their own (x from one, y from the other), and keeps their order (y
    // grows southward), so the outer ring's extremes in world coordinates are its extremes in WGS84,
    // projected.
    const [minLon, minLat] = this.orig.extent.min;
    const [maxLon, maxLat] = this.orig.extent.max;
    if (!(minLon <= maxLon)) {   // no coordinates (an empty extent, as projecting them would give)
      this._worldExtent = new Extent([Infinity, Infinity], [-Infinity, -Infinity]);
      return;
    }
    const [x0, y0] = projWgs84ToWorld([minLon, minLat]);
    const [x1, y1] = projWgs84ToWorld([maxLon, maxLat]);
    this._worldExtent = new Extent([Math.min(x0, x1), Math.min(y0, y1)], [Math.max(x0, x1), Math.max(y0, y1)]);
  }


  /**
   * Makes a LineString's or a Polygon's world and local frames: projects its rings to world
   * coordinates. The local frame's coordinates and both frames' derived products are made when
   * they're first read (see `LocalFrame`).
   */
  protected _makeFrames(): void {
    const orig = this.orig;
    const worldExtent = this._worldExtent;
    if (!(orig instanceof OrigFrame) || !worldExtent) return;   // (no data, or a point: made already)

    // Project from original coordinates to "world" coordinates.
    const origFlat = orig.flat;
    const worldFlat: number[][] = new Array(origFlat.length);
    const loc: Vec2 = [0, 0];
    for (let i = 0; i < origFlat.length; i++) {
      const origRing = origFlat[i];
      const worldRing: number[] = new Array(origRing.length);
      for (let j = 0; j < origRing.length; j += 2) {
        loc[0] = origRing[j];
        loc[1] = origRing[j + 1];
        const [x, y] = projWgs84ToWorld(loc);
        worldRing[j] = x;
        worldRing[j + 1] = y;
      }
      worldFlat[i] = worldRing;
    }

    // Choose extent center as the "origin" point.
    const type = this.type!;
    const worldOrigin = worldExtent.center();

    // "Local" coordinates are world coordinates relative to the origin. Only their extent is made
    // now: the local frame makes its coordinates when they're first read.
    const [ox, oy] = worldOrigin;
    const [minX, minY] = worldExtent.min;
    const [maxX, maxY] = worldExtent.max;
    const localExtent = new Extent([minX - ox, minY - oy], [maxX - ox, maxY - oy]);

    // The frames hold the core data — a cheap projection that every consumer needs — and
    // compute their derived products when they're first read (see `LocalFrame`).
    const local = new LocalFrame(type, worldFlat, worldOrigin, localExtent);
    this._local = local;
    this._world = new WorldFrame(type, worldFlat, worldExtent, worldOrigin, local);
  }

}
