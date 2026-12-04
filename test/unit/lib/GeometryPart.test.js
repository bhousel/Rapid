import { describe, it } from 'bun:test';
import { assert } from 'chai';
import * as Rapid from '../../../modules/headless.js';
import * as sample from '../data/GeoJSONData.sample.js';


describe('GeometryPart', () => {
  const context = new Rapid.MockContext();

  describe('constructor', () => {
    it('constructs a GeometryPart', () => {
      const part = new Rapid.GeometryPart(context);
      assert.instanceOf(part, Rapid.GeometryPart);
      assert.isNotOk(part.type);
      assert.isNull(part.orig);
      assert.isNull(part.world);
      assert.isNull(part.local);
    });
  });

  describe('destroy', () => {
    it('destroys a Geometry', () => {
      const part = new Rapid.GeometryPart(context);
      part.setData(sample.point.geometry);
      part.destroy();
      assert.isNotOk(part.type);
      assert.isNull(part.orig);
      assert.isNull(part.world);
      assert.isNull(part.local);
      assert.isNull(part.context);
    });
  });

  describe('reset', () => {
    it('resets a Geometry', () => {  // similar to destroy, but leave context alone
      const part = new Rapid.GeometryPart(context);
      part.setData(sample.point.geometry);
      part.reset();
      assert.isNotOk(part.type);
      assert.isNull(part.orig);
      assert.isNull(part.world);
      assert.isNull(part.local);
    });
  });

  describe('clone', () => {
    it('clones a Geometry', () => {
      const part = new Rapid.GeometryPart(context);
      part.setData(sample.point.geometry);

      const clone = part.clone();
      assert.notStrictEqual(clone, part);
      assert.strictEqual(clone.context, part.context);
      assert.strictEqual(clone.type, part.type);

      // orig
      assert.isObject(clone.orig);
      assert.notStrictEqual(clone.orig, part.orig);
      assert.instanceOf(clone.orig.extent, Rapid.sdk.Extent);
      assert.notStrictEqual(clone.orig.extent, part.orig.extent);
      assert.isOk(clone.orig.extent.equals(part.orig.extent));

      // world
      assert.isObject(clone.world);
      assert.notStrictEqual(clone.world, part.world);
      assert.instanceOf(clone.world.extent, Rapid.sdk.Extent);
      assert.notStrictEqual(clone.world.extent, part.world.extent);
      assert.isOk(clone.world.extent.equals(part.world.extent));

      // local
      assert.isObject(clone.local);
      assert.notStrictEqual(clone.local, part.local);
      assert.instanceOf(clone.local.extent, Rapid.sdk.Extent);
      assert.notStrictEqual(clone.local.extent, part.local.extent);
      assert.isOk(clone.local.extent.equals(part.local.extent));
    });

    it('doesn\'t error on missing data', () => {
      const part = new Rapid.GeometryPart(context);
      part.setData(sample.point.geometry);
      part.orig = null;
      part.world = null;

      const clone = part.clone();
      assert.isNull(clone.orig);
      assert.isNull(clone.world);
    });
  });

  describe('setData', () => {
    it('accepts a Point from a Geometry', () => {
      const part = new Rapid.GeometryPart(context);
      part.setData(sample.point.geometry);
      assert.strictEqual(part.type, 'Point');
      assert.isObject(part.orig);
      assert.instanceOf(part.orig.extent, Rapid.sdk.Extent);
      assert.isObject(part.world);
      assert.instanceOf(part.world.extent, Rapid.sdk.Extent);
    });

    it('accepts a LineString from a Geometry', () => {
      const part = new Rapid.GeometryPart(context);
      part.setData(sample.linestring.geometry);
      assert.strictEqual(part.type, 'LineString');
      assert.isObject(part.orig);
      assert.instanceOf(part.orig.extent, Rapid.sdk.Extent);
      assert.isObject(part.world);
      assert.instanceOf(part.world.extent, Rapid.sdk.Extent);
    });

    it('accepts a Polygon from a Geometry', () => {
      const part = new Rapid.GeometryPart(context);
      part.setData(sample.polygon.geometry);
      assert.strictEqual(part.type, 'Polygon');
      assert.isObject(part.orig);
      assert.instanceOf(part.orig.extent, Rapid.sdk.Extent);
      assert.isObject(part.world);
      assert.instanceOf(part.world.extent, Rapid.sdk.Extent);
    });

    it('clones the original geojson geometry', () => {
      const part = new Rapid.GeometryPart(context);
      part.setData(sample.point.geometry);
      assert.notStrictEqual(part.orig.geojson, sample.point.geometry);
      assert.deepEqual(part.orig.geojson, sample.point.geometry);
    });

    it('resets when passed other things', () => {
      const part = new Rapid.GeometryPart(context);

      part.setData();
      assert.isNull(part.orig);

      part.setData({});
      assert.isNull(part.orig);

      part.setData('hi');
      assert.isNull(part.orig);

      part.setData(sample.point);
      assert.isNull(part.orig);

      part.setData(sample.multipoint);
      assert.isNull(part.orig);

      part.setData(sample.multipoint.geometry);
      assert.isNull(part.orig);

      part.setData(sample.linestring);
      assert.isNull(part.orig);

      part.setData(sample.multilinestring);
      assert.isNull(part.orig);

      part.setData(sample.multilinestring.geometry);
      assert.isNull(part.orig);

      part.setData(sample.polygon);
      assert.isNull(part.orig);

      part.setData(sample.multipolygon);
      assert.isNull(part.orig);

      part.setData(sample.multipolygon.geometry);
      assert.isNull(part.orig);

      part.setData(sample.featurecollection);
      assert.isNull(part.orig);

      part.setData(sample.geometrycollection);
      assert.isNull(part.orig);

      part.setData(sample.geometrycollection.geometry);
      assert.isNull(part.orig);

      part.setData(sample.nullfeature);
      assert.isNull(part.orig);

      part.setData(sample.emptyfeaturecollection);
      assert.isNull(part.orig);

      part.setData(sample.nullpoint);
      assert.isNull(part.orig);
    });
  });

  describe('update', () => {
    it('calculates world coordinate data', () => {
      const part = new Rapid.GeometryPart(context);
      part.setData(sample.point.geometry);

      assert.isObject(part.orig);
      assert.deepEqual(part.orig.coords, [0, 0]);
      assert.deepEqual(part.orig.extent, new Rapid.sdk.Extent([0, 0], [0, 0]));

      // World coords are z16 (WORLD_ZOOM=16): [0,0] lon/lat maps to [WORLD_HALF, WORLD_HALF]
      const WORLD_HALF = Rapid.sdk.WORLD_HALF;
      assert.isObject(part.world);
      assert.deepEqual(part.world.coords, [WORLD_HALF, WORLD_HALF]);
      assert.deepEqual(part.world.extent, new Rapid.sdk.Extent([WORLD_HALF, WORLD_HALF], [WORLD_HALF, WORLD_HALF]));
      assert.deepEqual(part.world.centroid, [WORLD_HALF, WORLD_HALF]);
      assert.deepEqual(part.world.poi, [WORLD_HALF, WORLD_HALF]);
    });

    it('keeps tiny polygon centroid inside projected extent', () => {
      const part = new Rapid.GeometryPart(context);
      part.setData({
        type: 'Polygon',
        coordinates: [[
          [-74.0000, 40.0000],
          [-73.99985, 40.0000],
          [-73.99985, 40.0001],
          [-74.0000, 40.0001],
          [-74.0000, 40.0000]
        ]]
      });

      assert.isObject(part.world);
      assert.isOk(part.world.centroid);
      assert.isAtLeast(part.world.centroid[0], part.world.extent.min[0]);
      assert.isAtMost(part.world.centroid[0], part.world.extent.max[0]);
      assert.isAtLeast(part.world.centroid[1], part.world.extent.min[1]);
      assert.isAtMost(part.world.centroid[1], part.world.extent.max[1]);
    });

    it('skips calculations if no original data', () => {
      const part = new Rapid.GeometryPart(context);
      part.setData(sample.point.geometry);
      part.orig = null;
      part.world = null;

      part.update();
      assert.isNull(part.orig);
      assert.isNull(part.world);
    });

    it('computes local coordinate data', () => {
      const part = new Rapid.GeometryPart(context);
      part.setData(sample.point.geometry);

      // For a point, local coords should be [0, 0] since origin is the point itself
      assert.isObject(part.local);
      assert.deepEqual(part.local.coords, [0, 0]);
      assert.deepEqual(part.local.extent, new Rapid.sdk.Extent([0, 0], [0, 0]));
      assert.deepEqual(part.local.centroid, [0, 0]);
      assert.deepEqual(part.local.poi, [0, 0]);
    });

    it('local centroid is centered in local extent', () => {
      const part = new Rapid.GeometryPart(context);
      part.setData({
        type: 'Polygon',
        coordinates: [[
          [-74.0000, 40.0000],
          [-73.99985, 40.0000],
          [-73.99985, 40.0001],
          [-74.0000, 40.0001],
          [-74.0000, 40.0000]
        ]]
      });

      assert.isObject(part.local);
      assert.isOk(part.local.centroid);
      assert.isAtLeast(part.local.centroid[0], part.local.extent.min[0]);
      assert.isAtMost(part.local.centroid[0], part.local.extent.max[0]);
      assert.isAtLeast(part.local.centroid[1], part.local.extent.min[1]);
      assert.isAtMost(part.local.centroid[1], part.local.extent.max[1]);
    });

    it('world centroid is centered in world extent (derived from local)', () => {
      const part = new Rapid.GeometryPart(context);
      part.setData({
        type: 'Polygon',
        coordinates: [[
          [-74.0000, 40.0000],
          [-73.99985, 40.0000],
          [-73.99985, 40.0001],
          [-74.0000, 40.0001],
          [-74.0000, 40.0000]
        ]]
      });

      assert.isObject(part.world);
      assert.isOk(part.world.centroid);
      assert.isAtLeast(part.world.centroid[0], part.world.extent.min[0]);
      assert.isAtMost(part.world.centroid[0], part.world.extent.max[0]);
      assert.isAtLeast(part.world.centroid[1], part.world.extent.min[1]);
      assert.isAtMost(part.world.centroid[1], part.world.extent.max[1]);
    });
  });


  describe('frames made when first read', () => {
    const building = {
      type: 'Polygon',
      coordinates: [[ [-75.281, 40.246], [-75.2805, 40.246], [-75.2805, 40.2464], [-75.281, 40.2464], [-75.281, 40.246] ], [ [-75.2808, 40.2461], [-75.2807, 40.2461], [-75.2807, 40.2462], [-75.2808, 40.2461] ]]
    };

    it('makes only the world extent with the part, the same as the world frame\'s', () => {
      const part = new Rapid.GeometryPart(context);
      part.setData(building);
      assert.isNull(part._world);
      assert.isNull(part._local);

      // the extent of the outer ring's projected coordinates
      const projected = building.coordinates[0].map(loc => Rapid.sdk.projWgs84ToWorld(loc));
      const xs = projected.map(p => p[0]);
      const ys = projected.map(p => p[1]);
      assert.deepEqual(part.worldExtent.min, [Math.min(...xs), Math.min(...ys)]);
      assert.deepEqual(part.worldExtent.max, [Math.max(...xs), Math.max(...ys)]);

      assert.strictEqual(part.world.extent, part.worldExtent);
      assert.isOk(part._world);
      assert.isOk(part._local);
      assert.deepEqual(part.world.flat[0].slice(0, 2), projected[0]);
    });

    it('a Geometry is made without making its parts\' frames', () => {
      const geoms = new Rapid.Geometry(context);
      geoms.setData({ type: 'Feature', properties: {}, geometry: building });
      assert.isNull(geoms.parts[0]._world);
      assert.isOk(geoms.world.extent.equals(geoms.parts[0].worldExtent));
    });

    it('forgets the frames and what came from them when trimmed, and makes the same again', () => {
      const part = new Rapid.GeometryPart(context);
      part.setData(building);
      const world = part.world;
      const flat = part.local.flat;
      const poi = part.world.poi;
      const surround = part.local.surround;
      const coverage = part.computeCoverage(5);

      part.trim();
      assert.isNull(part._world);
      assert.isNull(part._local);
      assert.strictEqual(world.poi, poi);   // (a frame that was handed out is left as it was)

      assert.notStrictEqual(part.world, world);
      assert.deepEqual(part.local.flat, flat);
      assert.deepEqual(part.world.poi, poi);
      assert.deepEqual(part.local.surround, surround);
      assert.deepEqual(part.computeCoverage(5), coverage);
      assert.strictEqual(part.worldExtent, world.extent);   // (the extent stays)
    });

    it('a point\'s frames are made with it, and trimming leaves them', () => {
      const part = new Rapid.GeometryPart(context);
      part.setData({ type: 'Point', coordinates: [-75.28, 40.24] });
      const world = part._world;
      assert.isOk(world);
      part.trim();
      assert.strictEqual(part.world, world);
    });
  });


  describe('lazy derived products', () => {
    const square = {
      type: 'Polygon',
      coordinates: [[ [-1, -1], [1, -1], [1, 1], [-1, 1], [-1, -1] ]]
    };

    it('computes hull, area, and winding for a polygon', () => {
      const part = new Rapid.GeometryPart(context);
      part.setData(square);

      assert.isArray(part.local.hull);
      assert.isArray(part.world.hull);
      assert.isNumber(part.world.area);
      assert.isAbove(part.world.area, 0);
      assert.strictEqual(part.local.area, part.world.area);   // area is translation-invariant
      assert.oneOf(part.world.winding, [1, -1]);
      assert.strictEqual(part.local.winding, part.world.winding);
    });

    it('computes a surrounding rectangle for a polygon', () => {
      const part = new Rapid.GeometryPart(context);
      part.setData(square);

      assert.isObject(part.local.surround);
      assert.isObject(part.world.surround);
      assert.isNumber(part.world.surround.angle);
      assert.isArray(part.world.surround.polygon);
    });

    it('computes a flattened coordinate array for each ring', () => {
      const part = new Rapid.GeometryPart(context);
      part.setData(square);

      const flat = part.local.flat;
      assert.isArray(flat);
      assert.isArray(flat[0]);
      assert.lengthOf(flat[0], 10);   // 5 coordinate pairs -> 10 numbers
    });

    it('keeps each frame\'s rings flat, with the same coordinates as its pairs', () => {
      const part = new Rapid.GeometryPart(context);
      const outer = [[0, 0], [0.004, 0], [0.004, 0.004], [0, 0.004], [0, 0]];
      const hole = [[0.001, 0.001], [0.001, 0.002], [0.002, 0.002], [0.001, 0.001]];
      part.setData({ type: 'Polygon', coordinates: [outer, hole] });

      for (const frame of [part.orig, part.world, part.local]) {
        assert.lengthOf(frame.flat, 2);
        frame.flat.forEach((ring, i) => {
          assert.deepEqual(ring, frame.coords[i].flat());
        });
      }
      assert.deepEqual(part.orig.coords, [outer, hole]);
      assert.deepEqual(part.orig.geojson, { type: 'Polygon', coordinates: [outer, hole] });
      assert.strictEqual(part.world.outer, part.world.coords[0]);
    });

    it('copies the caller\'s coordinates, and doesn\'t alias them', () => {
      const part = new Rapid.GeometryPart(context);
      const coords = [[0, 0], [0.001, 0.001]];
      part.setData({ type: 'LineString', coordinates: coords });
      coords[0][0] = 1;
      assert.deepEqual(part.orig.coords, [[0, 0], [0.001, 0.001]]);
      assert.notStrictEqual(part.orig.coords[0], coords[0]);
    });

    it('makes the same part from flat rings as from GeoJSON', () => {
      const outer = [[0, 0], [0.004, 0], [0.004, 0.004], [0, 0.004], [0, 0]];
      const hole = [[0.001, 0.001], [0.001, 0.002], [0.002, 0.002], [0.001, 0.001]];
      for (const [type, coordinates] of [['LineString', outer], ['Polygon', [outer, hole]]]) {
        const fromGeoJSON = new Rapid.GeometryPart(context);
        fromGeoJSON.setData({ type: type, coordinates: coordinates });
        const fromFlat = new Rapid.GeometryPart(context);
        const rings = (type === 'LineString') ? [outer] : [outer, hole];
        fromFlat.setFlat(type, rings.map(ring => ring.flat()));

        assert.strictEqual(fromFlat.type, type);
        assert.deepEqual(fromFlat.orig.geojson, fromGeoJSON.orig.geojson);
        assert.deepEqual(fromFlat.orig.extent, fromGeoJSON.orig.extent);
        assert.deepEqual(fromFlat.world.flat, fromGeoJSON.world.flat);
        assert.deepEqual(fromFlat.world.extent, fromGeoJSON.world.extent);
        assert.deepEqual(fromFlat.local.flat, fromGeoJSON.local.flat);
      }
    });

    it('shares its flat coordinates with a clone', () => {
      const part = new Rapid.GeometryPart(context);
      part.setData(square);
      const copy = part.clone();
      assert.strictEqual(copy.orig.flat, part.orig.flat);
      assert.deepEqual(copy.world.flat, part.world.flat);
      assert.deepEqual(copy.local.coords, part.local.coords);
    });

    it('memoizes derived products (returns the same reference on repeated access)', () => {
      const part = new Rapid.GeometryPart(context);
      part.setData(square);

      assert.strictEqual(part.world.hull, part.world.hull);
      assert.strictEqual(part.local.flat, part.local.flat);
      assert.strictEqual(part.world.surround, part.world.surround);
    });

    it('computes the inradius of a polygon: how far its pole of inaccessability is from its edge', () => {
      const part = new Rapid.GeometryPart(context);
      part.setData({ type: 'Polygon', coordinates: [[[0, 0], [0.004, 0], [0.004, 0.002], [0, 0.002], [0, 0]]] });

      // The rectangle is twice as wide as it's high: the widest circle in it is half its height across.
      const [width, height] = part.local.extent.dimensions();
      assert.closeTo(width, 2 * height, 0.01);
      assert.isAtMost(part.local.inradius, height / 2);
      assert.isAbove(part.local.inradius, height / 2 - 1);   // (the pole is found to within 1 unit)
    });

    it('counts a hole\'s edge too', () => {
      // A square of 0.004°, with two slits from near its top to near its bottom. The widest circle
      // fits between the slits, 0.0023° apart: it touches both, and nothing of the outer ring.
      const outer = [[0, 0], [0.004, 0], [0.004, 0.004], [0, 0.004], [0, 0]];
      const slit = x => [[x, 0.0002], [x + 0.0001, 0.0002], [x + 0.0001, 0.0038], [x, 0.0038], [x, 0.0002]];
      const whole = new Rapid.GeometryPart(context);
      whole.setData({ type: 'Polygon', coordinates: [outer] });
      const slitted = new Rapid.GeometryPart(context);
      slitted.setData({ type: 'Polygon', coordinates: [outer, slit(0.00075), slit(0.00315)] });

      const side = whole.local.extent.dimensions()[0];
      assert.closeTo(whole.local.inradius, side / 2, 1);
      assert.closeTo(slitted.local.inradius, side * (0.0023 / 0.004) / 2, 1);
    });

    it('gives a line no inradius', () => {
      const part = new Rapid.GeometryPart(context);
      part.setData({ type: 'LineString', coordinates: [[0, 0], [0.001, 0.001], [0.002, 0]] });
      assert.strictEqual(part.local.inradius, 0);
    });

    it('LineString poi falls back to the centroid', () => {
      const part = new Rapid.GeometryPart(context);
      part.setData({ type: 'LineString', coordinates: [[0, 0], [0.001, 0.001], [0.002, 0]] });

      assert.isOk(part.world.centroid);
      assert.strictEqual(part.world.poi, part.world.centroid);
      assert.strictEqual(part.local.poi, part.local.centroid);
    });

    it('handles a two-coordinate line without computing rings', () => {
      const part = new Rapid.GeometryPart(context);
      part.setData({ type: 'LineString', coordinates: [[0, 0], [0.001, 0]] });

      assert.strictEqual(part.world.area, 0);
      assert.isUndefined(part.world.winding);
      assert.isUndefined(part.world.hull);
      assert.isUndefined(part.world.surround);
      assert.isOk(part.world.centroid);
      assert.deepEqual(part.world.poi, part.world.centroid);
    });

    it('clone re-derives equal derived products as independent arrays', () => {
      const part = new Rapid.GeometryPart(context);
      part.setData(square);

      const area = part.world.area;
      const hull = part.world.hull;

      const clone = part.clone();
      assert.strictEqual(clone.world.area, area);
      assert.deepEqual(clone.world.hull, hull);
      assert.notStrictEqual(clone.world.hull, hull);   // independent arrays
    });
  });


  describe('computeCoverage', () => {
    const point = { type: 'Point', coordinates: [0, 0] };
    const line = { type: 'LineString', coordinates: [[0, 0], [0.001, 0], [0.001, 0.001]] };
    const square = {
      type: 'Polygon',
      coordinates: [[ [-0.001, -0.001], [0.001, -0.001], [0.001, 0.001], [-0.001, 0.001], [-0.001, -0.001] ]]
    };

    it('returns an empty array when there is no data', () => {
      const part = new Rapid.GeometryPart(context);
      assert.deepEqual(part.computeCoverage(2), []);
    });

    it('returns an empty array for a non-positive radius', () => {
      const part = new Rapid.GeometryPart(context);
      part.setData(line);
      assert.deepEqual(part.computeCoverage(0), []);
      assert.deepEqual(part.computeCoverage(-1), []);
    });

    it('covers a Point with one box centered on it, sized in meters', () => {
      const part = new Rapid.GeometryPart(context);
      part.setData(point);
      const r = Rapid.geoMetersToWorld(2, 0);

      const boxes = part.computeCoverage(2);
      assert.lengthOf(boxes, 1);
      assert.deepEqual(boxes[0].coord, part.world.coords);
      assert.closeTo(boxes[0].maxX - boxes[0].minX, 2 * r, 1e-9);
      assert.closeTo(boxes[0].maxY - boxes[0].minY, 2 * r, 1e-9);
    });

    it('covers a LineString with a chain of boxes from end to end', () => {
      const part = new Rapid.GeometryPart(context);
      part.setData(line);
      const r = Rapid.geoMetersToWorld(2, part.orig.extent.center()[1]);

      const boxes = part.computeCoverage(2);
      assert.isAbove(boxes.length, 2);
      assert.deepEqual(boxes[0].coord, part.world.outer[0]);
      assert.deepEqual(boxes[boxes.length - 1].coord, part.world.outer[2]);
      for (const box of boxes) {
        assert.closeTo(box.maxX - box.minX, 2 * r, 1e-9);
      }
    });

    it('covers a Polygon with its world extent grown by the radius', () => {
      const part = new Rapid.GeometryPart(context);
      part.setData(square);
      const r = Rapid.geoMetersToWorld(3, 0);
      const extent = part.world.extent;

      const boxes = part.computeCoverage(3);
      assert.lengthOf(boxes, 1);
      assert.closeTo(boxes[0].minX, extent.min[0] - r, 1e-9);
      assert.closeTo(boxes[0].minY, extent.min[1] - r, 1e-9);
      assert.closeTo(boxes[0].maxX, extent.max[0] + r, 1e-9);
      assert.closeTo(boxes[0].maxY, extent.max[1] + r, 1e-9);
      assert.deepEqual(boxes[0].coord, extent.center());
    });

    it('grows the boxes at higher latitudes, where a meter spans more world units', () => {
      const equator = new Rapid.GeometryPart(context);
      equator.setData({ type: 'Point', coordinates: [0, 0] });
      const north = new Rapid.GeometryPart(context);
      north.setData({ type: 'Point', coordinates: [0, 60] });

      const eqBox = equator.computeCoverage(2)[0];
      const northBox = north.computeCoverage(2)[0];
      assert.closeTo((northBox.maxX - northBox.minX) / (eqBox.maxX - eqBox.minX), 2, 1e-6);  // sec(60°) = 2
    });

    it('caches the result for the same radius and recomputes for a new one', () => {
      const part = new Rapid.GeometryPart(context);
      part.setData(line);

      const first = part.computeCoverage(2);
      assert.strictEqual(part.computeCoverage(2), first);

      const wider = part.computeCoverage(4);
      assert.notStrictEqual(wider, first);
      assert.isBelow(wider.length, first.length);   // wider boxes are spaced further apart
    });

    it('drops the cached coverage when the data changes', () => {
      const part = new Rapid.GeometryPart(context);
      part.setData(line);
      const first = part.computeCoverage(2);

      part.setData(point);
      const second = part.computeCoverage(2);
      assert.notStrictEqual(second, first);
      assert.lengthOf(second, 1);
    });
  });

});
