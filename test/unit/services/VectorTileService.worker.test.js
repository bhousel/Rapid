import { afterEach, describe, it, mock } from 'bun:test';
import { assert } from 'chai';
import * as Rapid from '../../../modules/headless.js';

import * as WORKER from '../../../modules/services/VectorTileService.worker.ts';
import * as sample from '../core/NetworkSystem.sample.js';


describe('VectorTileService.worker listeners', () => {
  const signal = new AbortController().signal;
  const service = new Rapid.VectorTileService(new Rapid.MockContext());
  let originalFetch;

  afterEach(() => {
    if (originalFetch) {
      globalThis.fetch = originalFetch;
      originalFetch = undefined;
    }
  });

  // A tile, and features in it, as `decodeMVT` returns them
  const xyz = [8647, 8192, 14];
  const tile = service.getTile(xyz.join(','));
  const ex = tile.wgs84Extent;
  const w = ex.max[0] - ex.min[0];
  const h = ex.max[1] - ex.min[1];
  const at = (fx, fy) => [ex.min[0] + w * fx, ex.min[1] + h * fy];
  const square = (fx, fy, size) => [[at(fx, fy), at(fx + size, fy), at(fx + size, fy + size), at(fx, fy + size), at(fx, fy)]];
  const result = (properties, geometry, layerID = 'buildings') => ({ layerID: layerID, origID: 1, feature: { type: 'Feature', properties: properties, geometry: geometry } });


  describe('vectorTileServiceListeners export', () => {
    it('has the listeners', () => {
      assert.hasAllKeys(WORKER.vectorTileServiceListeners, ['vectortile:fetchMVT', 'vectortile:fetchPMTilesHeader', 'vectortile:fetchPMTile']);
    });
  });


  describe('prepareVTFeatures', () => {
    it('makes every property a string, sorted, and hashes them with the layer', () => {
      const [a] = WORKER.prepareVTFeatures([result({ height: 12, building: 'yes' }, { type: 'Polygon', coordinates: square(0.4, 0.4, 0.1) })], xyz);
      assert.deepEqual(Object.keys(a.parts[0].properties), ['building', 'height']);
      assert.strictEqual(a.parts[0].properties.height, '12');

      const [b] = WORKER.prepareVTFeatures([result({ building: 'yes', height: '12' }, { type: 'Polygon', coordinates: square(0.1, 0.1, 0.1) })], xyz);
      assert.strictEqual(a.prophash, b.prophash, 'the same properties, in any order and type');

      const [c] = WORKER.prepareVTFeatures([result({ building: 'yes', height: '12' }, { type: 'Polygon', coordinates: square(0.1, 0.1, 0.1) }, 'other')], xyz);
      assert.notStrictEqual(a.prophash, c.prophash, 'another layer');
    });

    it('keeps the ID field\'s value as `stableID`, and leaves `id` out of the properties', () => {
      const geometry = { type: 'Point', coordinates: at(0.5, 0.5) };
      const [a] = WORKER.prepareVTFeatures([result({ id: 'gers-1', name: 'A' }, geometry)], xyz);
      assert.strictEqual(a.stableID, 'gers-1');
      assert.notProperty(a.parts[0].properties, 'id');

      const [b] = WORKER.prepareVTFeatures([result({ ref: 'r-7', name: 'B' }, geometry)], xyz, { idField: 'ref' });
      assert.strictEqual(b.stableID, 'r-7');
    });

    it('splits a Multi* feature into its parts, leaving out a part wholly in the tile\'s buffer', () => {
      const multi = { type: 'MultiPolygon', coordinates: [square(0.1, 0.1, 0.2), square(0.6, 0.6, 0.2), square(1.02, 0.5, 0.02)] };
      const [a] = WORKER.prepareVTFeatures([result({ building: 'yes' }, multi)], xyz);
      assert.lengthOf(a.parts, 2);
      assert.isTrue(a.parts.every(part => part.geometry.type === 'Polygon'));
      assert.strictEqual(a.parts[0].properties, a.parts[1].properties, 'one properties object for the parts');
      assert.lengthOf(a.bboxes, 2);
      [...at(0.1, 0.1), ...at(0.3, 0.3)].forEach((v, i) => assert.closeTo(a.bboxes[0][i], v, 1e-9));
    });

    it('leaves out a feature whose parts are all in the buffer, and the layers it\'s told to', () => {
      const prepared = WORKER.prepareVTFeatures([
        result({ building: 'yes' }, { type: 'Polygon', coordinates: square(1.02, 0.5, 0.02) }),
        result({ class: 'junction' }, { type: 'Point', coordinates: at(0.5, 0.5) }, 'connector'),
        result({ class: 'road' }, { type: 'LineString', coordinates: [at(0.1, 0.5), at(0.9, 0.5)] }, 'segment')
      ], xyz, { skipLayers: ['connector'] });
      assert.deepEqual(prepared.map(p => p.layerID), ['segment']);
    });

    it('leaves out the features that a dataset\'s Clean leaves out', () => {
      const point = { type: 'Point', coordinates: at(0.5, 0.5) };
      const prepared = WORKER.prepareVTFeatures([
        result({ id: 'p1', confidence: 0.5 }, point, 'place'),
        result({ id: 'p2', confidence: 0.9 }, point, 'place'),
        result({ id: 'p3', confidence: 0.9, operating_status: 'permanently_closed' }, point, 'place'),
        result({ id: 'p4' }, point, 'place')
      ], xyz, { leaveOut: ['double(source.confidence) < 0.7', 'source.operating_status == "permanently_closed"'] });
      const kept = prepared.filter(p => !p.excluded);
      assert.deepEqual(kept.map(p => p.stableID), ['p2', 'p4'], '(a condition that fails leaves nothing out)');

      // The ones left out come back with their properties only, for the Clean step to try rules on
      const excluded = prepared.filter(p => p.excluded);
      assert.deepEqual(excluded.map(p => p.stableID), ['p1', 'p3']);
      assert.deepEqual(excluded.map(p => p.parts.length), [0, 0]);
      assert.strictEqual(excluded[0].excluded.confidence, '0.5');
    });

    it('gives the conditions the schema\'s lists', () => {
      const point = { type: 'Point', coordinates: at(0.5, 0.5) };
      const results = [result({ id: 'a', class: 'footway' }, point, 'segment'), result({ id: 'b', class: 'motorway' }, point, 'segment')];
      const excluded = lists => WORKER.prepareVTFeatures(results, xyz, { leaveOut: ['source.class in lists.path_highway_values'], lists: lists })
        .filter(p => p.excluded).map(p => p.stableID);
      assert.deepEqual(excluded({ path_highway_values: ['footway'] }), ['a']);
      assert.deepEqual(excluded({ path_highway_values: ['motorway'] }), ['b'], 'other lists, parsed again');
    });

    it('gives the conditions the lookup tables they name', () => {
      const point = { type: 'Point', coordinates: at(0.5, 0.5) };
      const results = [result({ id: 'a', class: 'footway' }, point, 'segment'), result({ id: 'b', class: 'motorway' }, point, 'segment')];
      const prepared = WORKER.prepareVTFeatures(results, xyz, {
        leaveOut: ['lookup(tables.kinds, source.class).drop == "yes"'],
        tables: { kinds: { motorway: { drop: 'yes' } } }
      });
      assert.deepEqual(prepared.filter(p => p.excluded).map(p => p.stableID), ['b']);
    });
  });


  describe('fetchMVT', () => {
    it('fetches, decodes and prepares a tile\'s features', async () => {
      originalFetch = globalThis.fetch;
      globalThis.fetch = mock(() => Promise.resolve(new Response(sample.singlePbf, { headers: { 'content-type': 'application/x-protobuf' } })));

      const env = await WORKER.fetchMVT({ url: 'https://tiles.example.com/14/8647/8192.mvt', tileXYZ: sample.tileXYZ, prepare: {} }, signal);
      assert.isTrue(env.ok);
      assert.isAbove(env.value.length, 0);
      const first = env.value[0];
      assert.strictEqual(first.layerID, 'test');
      assert.isString(first.prophash);
      assert.isAbove(first.parts.length, 0);
      assert.strictEqual(first.parts.length, first.bboxes.length);
    });
  });
});
