import * as PIXI from 'pixi.js';
import { PixiLayerGeoScribble } from '../../../modules/pixi/PixiLayerGeoScribble.ts';
import { PixiLayerKartaPhotos } from '../../../modules/pixi/PixiLayerKartaPhotos.ts';
import { PixiLayerKeepRight } from '../../../modules/pixi/PixiLayerKeepRight.ts';
import { PixiLayerMapillaryDetections } from '../../../modules/pixi/PixiLayerMapillaryDetections.ts';
import { PixiLayerMapillaryPhotos } from '../../../modules/pixi/PixiLayerMapillaryPhotos.ts';
import { PixiLayerMapillarySigns } from '../../../modules/pixi/PixiLayerMapillarySigns.ts';
import { PixiLayerMapRoulette } from '../../../modules/pixi/PixiLayerMapRoulette.ts';
import { PixiLayerOsmNotes } from '../../../modules/pixi/PixiLayerOsmNotes.ts';
import { PixiLayerOsmose } from '../../../modules/pixi/PixiLayerOsmose.ts';
import { PixiLayerPanoramaxPhotos } from '../../../modules/pixi/PixiLayerPanoramaxPhotos.ts';
import { PixiLayerStreetsidePhotos } from '../../../modules/pixi/PixiLayerStreetsidePhotos.ts';


// The layers that draw data from a service keep their features while only the view moves, as
// the OSM layer does (see "The cull box" in `design/graphics-system.md`): on every frame they
// ask for the tiles that cover the view, and only on a frame that does their pass do they ask
// for the data, in the frame's cull box.
describe('the data layers', () => {
  const LAYERS = [
    { Layer: PixiLayerKeepRight, serviceID: 'keepright', load: 'loadTiles', gets: ['getData'] },
    { Layer: PixiLayerOsmose, serviceID: 'osmose', load: 'loadTiles', gets: ['getData'] },
    { Layer: PixiLayerMapRoulette, serviceID: 'maproulette', load: 'loadTiles', gets: ['getData'] },
    { Layer: PixiLayerOsmNotes, serviceID: 'osm', load: 'loadNotes', gets: ['getNotes'] },
    { Layer: PixiLayerGeoScribble, serviceID: 'geoscribble', load: 'loadTiles', gets: ['getData'] },
    { Layer: PixiLayerMapillaryPhotos, serviceID: 'mapillary', load: 'loadTiles', gets: ['getSequences', 'getData'] },
    { Layer: PixiLayerMapillaryDetections, serviceID: 'mapillary', load: 'loadTiles', gets: ['getData'] },
    { Layer: PixiLayerMapillarySigns, serviceID: 'mapillary', load: 'loadTiles', gets: ['getData'] },
    { Layer: PixiLayerKartaPhotos, serviceID: 'kartaview', load: 'loadTiles', gets: ['getImages', 'getSequences'] },
    { Layer: PixiLayerStreetsidePhotos, serviceID: 'streetside', load: 'loadTiles', gets: ['getImages', 'getSequences'] },
    { Layer: PixiLayerPanoramaxPhotos, serviceID: 'panoramax', load: 'loadTiles', gets: ['getImages', 'getSequences'] }
  ];
  const viewport = { transform: { zoom: 17, rotation: 0 } };

  LAYERS.forEach(({ Layer, serviceID, load, gets }) => {
    describe(Layer.name, () => {
      let layer, calls, frame;

      beforeEach(() => {
        const context = new Rapid.MockContext();
        calls = [];
        const service = { started: true, on: () => {} };
        service[load] = () => calls.push(load);
        gets.forEach(get => {
          service[get] = (...args) => { calls.push([get, args.at(-1)]); return []; };
        });
        context.services = { [serviceID]: service };
        context.systems.photos = { fromDate: null, toDate: null, usernames: null, showsPhotoType: () => true };
        const scene = {
          context: context, gfx: {}, layers: new Map(), groups: new Map(),
          getSpatialContainer: () => new PIXI.Container(),
          worldContainer: () => new PIXI.Container(),
          setHitTester: () => {}
        };
        layer = new Layer(scene);
        layer._enabled = true;
        frame = { cullBox: { the: 'cull box' } };
      });

      it('asks for the tiles, and not the data, on a frame where it keeps its features', () => {
        layer.keepFeatures = () => true;
        layer.render(frame, viewport);
        assert.deepEqual(calls, [load]);
      });

      it('asks for the data in the frame\'s cull box on a frame that does its pass', () => {
        layer.keepFeatures = () => false;
        layer.render(frame, viewport);
        assert.strictEqual(calls[0], load);
        assert.deepEqual(calls.slice(1).map(call => call[0]).sort(), [...gets].sort());
        for (const call of calls.slice(1)) {
          assert.strictEqual(call[1], frame.cullBox);
        }
      });
    });
  });
});


// When the user turns or zooms the photo in the viewer, its view cone on the map follows: the layer
// draws the current photo again. Features are bound to their data by data ID, not the photo's ID.
describe('the photo layers', () => {
  const LAYERS = [
    { Layer: PixiLayerKartaPhotos, serviceID: 'kartaview' },
    { Layer: PixiLayerMapillaryPhotos, serviceID: 'mapillary' },
    { Layer: PixiLayerStreetsidePhotos, serviceID: 'streetside' },
    { Layer: PixiLayerPanoramaxPhotos, serviceID: 'panoramax' }
  ];

  LAYERS.forEach(({ Layer, serviceID }) => {
    it(`${Layer.name} draws the current photo again when the viewer turns`, () => {
      const context = new Rapid.MockContext();
      context.services = { [serviceID]: { started: true, on: () => {} } };
      context.systems.photos = { currPhotoLayerID: serviceID, currPhotoID: 'p1' };
      const redrawn = [];
      const scene = {
        context: context, gfx: { immediateRedraw: layerID => redrawn.push(layerID) }, layers: new Map(), groups: new Map(),
        getSpatialContainer: () => new PIXI.Container(),
        worldContainer: () => new PIXI.Container(),
        setHitTester: () => {}
      };
      const layer = new Layer(scene);
      const dirtied = [];
      layer.dirtyData = dataID => dirtied.push(dataID);

      layer._dirtyCurrentPhoto();
      assert.deepEqual(dirtied, [`${serviceID}-images:p1`]);
      assert.deepEqual(redrawn, [serviceID]);
    });
  });
});


// When its cull box moves, a layer hides what's left behind once a frame has time (`cullLater`),
// by what a pass would gather. The Rapid layer draws the ends of the roads it gathers, so an end
// stays while a road of its reaches into the box.
describe('PixiLayerRapid', () => {
  it('keeps a road\'s end while the road reaches into the cull box', async () => {
    const { PixiLayerRapid } = await import('../../../modules/pixi/PixiLayerRapid.ts');
    const context = new Rapid.MockContext();
    const layer = new PixiLayerRapid({ context: context, gfx: {}, layers: new Map() });
    layer._roadsOf.set('fbRoads:n1', new Set(['fbRoads:w1']));
    layer.bindData('rapid-fbRoads-n1', 'fbRoads:n1');
    const end = { id: 'rapid-fbRoads-n1' };

    const reaching = new Set(['fbRoads:w1']);
    const anyReaches = dataID => reaching.has(dataID);
    assert.isTrue(layer._gatheredInBox(end, null, anyReaches));
    reaching.clear();
    assert.isFalse(layer._gatheredInBox(end, null, anyReaches));
  });
});
