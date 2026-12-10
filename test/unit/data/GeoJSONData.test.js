import { describe, it } from 'bun:test';
import { assert } from 'chai';
import * as Rapid from '../../../modules/headless.js';
import * as sample from './GeoJSONData.sample.js';


describe('GeoJSONData', () => {
  const context = new Rapid.MockContext();

  describe('constructor', () => {
    it('constructs empty data, but flags it as dirty', () => {
      const data = new Rapid.GeoJSONData(context, {});
      assert.instanceOf(data, Rapid.GeoJSONData);
      assert.isObject(data.props);
      const geoms = data.geoms;
      assert.instanceOf(geoms, Rapid.Geometry);
      assert.lengthOf(geoms.parts, 0);
      assert.isNull(geoms.world);
    });

    it('clones the original GeoJSONData data into props', () => {
      const orig = { geojson: sample.point };
      const data = new Rapid.GeoJSONData(context, orig);
      assert.deepInclude(data.props, orig);
      assert.notStrictEqual(data.props, orig);                  // cloned, not ===
      assert.notStrictEqual(data.props.geojson, sample.point);  // cloned, not ===
    });

    it('keeps the props it was given when it adopts them', () => {
      const props = { id: 'a', geojson: structuredClone(sample.point) };
      const geojson = props.geojson;
      const data = new Rapid.GeoJSONData(context, props, true);
      assert.strictEqual(data.props, props);
      assert.strictEqual(data.props.geojson, geojson);
      assert.lengthOf(data.geoms.parts, 1);
    });

    it('constructs a Point from a Feature', () => {
      const data = new Rapid.GeoJSONData(context, { geojson: sample.point });
      assert.instanceOf(data, Rapid.GeoJSONData);
      const geoms = data.geoms;
      assert.lengthOf(geoms.parts, 1);
      assert.isObject(geoms.world);
      assert.instanceOf(geoms.world.extent, Rapid.sdk.Extent);
    });

    it('constructs a Point from a Geometry', () => {
      const data = new Rapid.GeoJSONData(context, { geojson: sample.point.geometry });
      assert.instanceOf(data, Rapid.GeoJSONData);
      const geoms = data.geoms;
      assert.lengthOf(geoms.parts, 1);
      assert.isObject(geoms.world);
      assert.instanceOf(geoms.world.extent, Rapid.sdk.Extent);
    });

    it('constructs a MultiPoint from a Feature', () => {
      const data = new Rapid.GeoJSONData(context, { geojson: sample.multipoint });
      assert.instanceOf(data, Rapid.GeoJSONData);
      const geoms = data.geoms;
      assert.lengthOf(geoms.parts, 2);
      assert.isObject(geoms.world);
      assert.instanceOf(geoms.world.extent, Rapid.sdk.Extent);
    });

    it('constructs a MultiPoint from a Geometry', () => {
      const data = new Rapid.GeoJSONData(context, { geojson: sample.multipoint.geometry });
      assert.instanceOf(data, Rapid.GeoJSONData);
      const geoms = data.geoms;
      assert.lengthOf(geoms.parts, 2);
      assert.isObject(geoms.world);
      assert.instanceOf(geoms.world.extent, Rapid.sdk.Extent);
    });

    it('constructs a LineString from a Feature', () => {
      const data = new Rapid.GeoJSONData(context, { geojson: sample.linestring });
      assert.instanceOf(data, Rapid.GeoJSONData);
      const geoms = data.geoms;
      assert.lengthOf(geoms.parts, 1);
      assert.isObject(geoms.world);
      assert.instanceOf(geoms.world.extent, Rapid.sdk.Extent);
    });

    it('constructs a LineString from a Geometry', () => {
      const data = new Rapid.GeoJSONData(context, { geojson: sample.linestring.geometry });
      assert.instanceOf(data, Rapid.GeoJSONData);
      const geoms = data.geoms;
      assert.lengthOf(geoms.parts, 1);
      assert.isObject(geoms.world);
      assert.instanceOf(geoms.world.extent, Rapid.sdk.Extent);
    });

    it('constructs a MultiLineString from a Feature', () => {
      const data = new Rapid.GeoJSONData(context, { geojson: sample.multilinestring });
      assert.instanceOf(data, Rapid.GeoJSONData);
      const geoms = data.geoms;
      assert.lengthOf(geoms.parts, 2);
      assert.isObject(geoms.world);
      assert.instanceOf(geoms.world.extent, Rapid.sdk.Extent);
    });

    it('constructs a MultiLineString from a Geometry', () => {
      const data = new Rapid.GeoJSONData(context, { geojson: sample.multilinestring.geometry });
      assert.instanceOf(data, Rapid.GeoJSONData);
      const geoms = data.geoms;
      assert.lengthOf(geoms.parts, 2);
      assert.isObject(geoms.world);
      assert.instanceOf(geoms.world.extent, Rapid.sdk.Extent);
    });

    it('constructs a Polygon from a Feature', () => {
      const data = new Rapid.GeoJSONData(context, { geojson: sample.polygon });
      assert.instanceOf(data, Rapid.GeoJSONData);
      const geoms = data.geoms;
      assert.lengthOf(geoms.parts, 1);
      assert.isObject(geoms.world);
      assert.instanceOf(geoms.world.extent, Rapid.sdk.Extent);
    });

    it('constructs a Polygon from a Geometry', () => {
      const data = new Rapid.GeoJSONData(context, { geojson: sample.polygon.geometry });
      assert.instanceOf(data, Rapid.GeoJSONData);
      const geoms = data.geoms;
      assert.lengthOf(geoms.parts, 1);
      assert.isObject(geoms.world);
      assert.instanceOf(geoms.world.extent, Rapid.sdk.Extent);
    });

    it('constructs a MultiPolygon from a Feature', () => {
      const data = new Rapid.GeoJSONData(context, { geojson: sample.multipolygon });
      assert.instanceOf(data, Rapid.GeoJSONData);
      const geoms = data.geoms;
      assert.lengthOf(geoms.parts, 2);
      assert.isObject(geoms.world);
      assert.instanceOf(geoms.world.extent, Rapid.sdk.Extent);
    });

    it('constructs a MultiPolygon from a Geometry', () => {
      const data = new Rapid.GeoJSONData(context, { geojson: sample.multipolygon.geometry });
      assert.instanceOf(data, Rapid.GeoJSONData);
      const geoms = data.geoms;
      assert.lengthOf(geoms.parts, 2);
      assert.isObject(geoms.world);
      assert.instanceOf(geoms.world.extent, Rapid.sdk.Extent);
    });

    it('constructs multiple items from a FeatureCollection', () => {
      const data = new Rapid.GeoJSONData(context, { geojson: sample.featurecollection });
      assert.instanceOf(data, Rapid.GeoJSONData);
      const geoms = data.geoms;
      assert.lengthOf(geoms.parts, 3);
      assert.isObject(geoms.world);
      assert.instanceOf(geoms.world.extent, Rapid.sdk.Extent);
    });

    it('constructs multiple items from a Feature GeometryCollection', () => {
      const data = new Rapid.GeoJSONData(context, { geojson: sample.geometrycollection });
      assert.instanceOf(data, Rapid.GeoJSONData);
      const geoms = data.geoms;
      assert.lengthOf(geoms.parts, 3);
      assert.isObject(geoms.world);
      assert.instanceOf(geoms.world.extent, Rapid.sdk.Extent);
    });

    it('constructs multiple items from a Geometry GeometryCollection', () => {
      const data = new Rapid.GeoJSONData(context, { geojson: sample.geometrycollection.geometry });
      assert.instanceOf(data, Rapid.GeoJSONData);
      const geoms = data.geoms;
      assert.lengthOf(geoms.parts, 3);
      assert.isObject(geoms.world);
      assert.instanceOf(geoms.world.extent, Rapid.sdk.Extent);
    });
  });

  describe('update', () => {
    it('returns a new GeoJSONData element', () => {
      const a = new Rapid.GeoJSONData(context, { geojson: sample.point });
      const b = a.update({});
      assert.instanceOf(b, Rapid.GeoJSONData);
      assert.notStrictEqual(a, b);
    });
  });

  describe('updateGeometry', () => {
    it('stores a new Geometry and leaves the old one and its parts untouched', () => {
      const a = new Rapid.GeoJSONData(context, { geojson: sample.linestring });
      const oldGeoms = a.geoms;
      const oldPart = oldGeoms.parts[0];
      const oldCoords = structuredClone(oldPart.orig.coords);

      a.updateGeometry();

      assert.notStrictEqual(a.geoms, oldGeoms);
      assert.notStrictEqual(a.geoms.parts[0], oldPart);
      assert.lengthOf(oldGeoms.parts, 1);
      assert.isObject(oldGeoms.world);
      assert.isObject(oldPart.world);
      assert.deepEqual(oldPart.orig.coords, oldCoords);
    });
  });

  describe('asGeoJSON', () => {
    it('returns the originally cloned GeoJSONData data, stored in props', () => {
      const orig = { geojson: sample.point };
      const a = new Rapid.GeoJSONData(context, orig);
      const result = a.asGeoJSON();
      // result will be a clone of sample.point, but with an `id` property added
      assert.deepInclude(result, sample.point);
      assert.notStrictEqual(result, sample.point);
    });
  });

  describe('properties', () => {
    it('gets the original geojson properties object', () => {
      const a = new Rapid.GeoJSONData(context, { geojson: sample.point });
      assert.strictEqual(a.properties, a.props.geojson.properties);
    });

    it('returns an empty object if the source Feature has null properties', () => {
      const a = new Rapid.GeoJSONData(context, { geojson: sample.nullfeature });
      assert.deepEqual(a.properties, {});
    });
  });

  describe('isComplete', () => {
    it('is complete, unless it says which tiles it goes on into that aren\'t loaded', () => {
      const a = new Rapid.GeoJSONData(context, { geojson: sample.point });
      assert.isTrue(a.isComplete());
      const b = a.update({ missingTileIDs: ['1,2,14'] });
      assert.isFalse(b.isComplete());
      assert.isTrue(b.update({ missingTileIDs: [] }).isComplete());
    });
  });

  describe('serviceID', () => {
    it('gets the serviceID property', () => {
      const a = new Rapid.GeoJSONData(context, { serviceID: 'mapillary', geojson: sample.point });
      assert.strictEqual(a.serviceID, 'mapillary');
    });
  });

  describe('extent', () => {
    it('returns null for empty GeoJSONData', () => {
      const data = new Rapid.GeoJSONData(context, {});
      const extent = data.extent();
      assert.isNotOk(extent);
    });

    it('returns a Point extent', () => {
      const data = new Rapid.GeoJSONData(context, { geojson: sample.point });
      const extent = data.extent();
      assert.deepEqual(extent, new Rapid.sdk.Extent([0, 0], [0, 0]));
    });

    it('returns a MultiPoint extent', () => {
      const data = new Rapid.GeoJSONData(context, { geojson: sample.multipoint });
      const extent = data.extent();
      assert.deepEqual(extent, new Rapid.sdk.Extent([0, 0], [1, 1]));
    });

    it('returns a LineString extent', () => {
      const data = new Rapid.GeoJSONData(context, { geojson: sample.linestring });
      const extent = data.extent();
      assert.deepEqual(extent, new Rapid.sdk.Extent([-1, 0], [1, 0]));
    });

    it('returns a MultiLinestring extent', () => {
      const data = new Rapid.GeoJSONData(context, { geojson: sample.multilinestring });
      const extent = data.extent();
      assert.deepEqual(extent, new Rapid.sdk.Extent([-1, 0], [1, 2]));
    });

    it('returns a Polygon extent', () => {
      const data = new Rapid.GeoJSONData(context, { geojson: sample.polygon });
      const extent = data.extent();
      assert.deepEqual(extent, new Rapid.sdk.Extent([-5, -5], [5, -1]));
    });

    it('returns a MultiPolygon extent', () => {
      const data = new Rapid.GeoJSONData(context, { geojson: sample.multipolygon });
      const extent = data.extent();
      assert.deepEqual(extent, new Rapid.sdk.Extent([-5, -5], [5, 5]));
    });

    it('returns a FeatureCollection extent', () => {
      const data = new Rapid.GeoJSONData(context, { geojson: sample.featurecollection });
      const extent = data.extent();
      assert.deepEqual(extent, new Rapid.sdk.Extent([-5, -5], [5, 0]));
    });

    it('returns a GeometryCollection extent', () => {
      const data = new Rapid.GeoJSONData(context, { geojson: sample.geometrycollection });
      const extent = data.extent();
      assert.deepEqual(extent, new Rapid.sdk.Extent([-5, -5], [5, 0]));
    });
  });

  describe('intersects', () => {
    it('returns true for a Point within the given extent', () => {
      const data = new Rapid.GeoJSONData(context, { geojson: sample.point });
      const extent = new Rapid.sdk.Extent([-5, -5], [5, 5]);
      assert.isTrue(data.intersects(extent));
    });

    it('returns false for a Point outside the given extent', () => {
      const data = new Rapid.GeoJSONData(context, { geojson: sample.point });
      const extent = new Rapid.sdk.Extent([-5, -5], [-1, -1]);
      assert.isFalse(data.intersects(extent));
    });

    it('returns false for empty GeoJSONData', () => {
      const data = new Rapid.GeoJSONData(context, {});
      const extent = new Rapid.sdk.Extent([-5, -5], [5, 5]);
      assert.isFalse(data.intersects(extent));
    });
  });

});
