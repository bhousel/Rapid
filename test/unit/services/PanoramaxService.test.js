import { beforeEach, describe, it, mock } from 'bun:test';
import { assert } from 'chai';
import * as Rapid from '../../../modules/headless.js';


describe('PanoramaxService', () => {
  let context, panoramax;

  // A photo from a vector tile, as the worker parses it
  const tilePhoto = (id, props = {}) => ({
    layerID: 'pictures',
    feature: {
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [2.34, 48.856] },
      properties: { id: id, ts: '2025-03-20 08:55:23+00', heading: 240, type: 'flat', first_sequence: 'seq-1', account_id: 'acct-1', ...props }
    }
  });

  // A piece of a sequence from a vector tile
  const tileSequence = (id, coords) => ({
    layerID: 'sequences',
    feature: {
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: coords },
      properties: { id: id, type: 'equirectangular', date: '2025-06-26' }
    }
  });

  // A photo, as `/api/pictures/{id}` describes it
  const item = (id, props = {}) => ({
    id: id,
    collection: 'seq-1',
    geometry: { type: 'Point', coordinates: [2.34, 48.856] },
    providers: [{ name: 'someone', roles: ['producer'] }],
    properties: { datetime: '2025-03-20T08:55:23+00:00', 'view:azimuth': 240, 'pers:interior_orientation': { field_of_view: 360 } },
    assets: { sd: { href: 'https://example.com/sd.jpg' }, hd: { href: 'https://example.com/hd.jpg' } },
    links: [
      { rel: 'license', href: 'https://creativecommons.org/licenses/by-sa/4.0/' },
      { rel: 'prev', href: 'https://api.panoramax.xyz/api/collections/seq-1/items/photo-0' },
      { rel: 'next', href: 'https://api.panoramax.xyz/api/collections/seq-1/items/photo-2' }
    ],
    ...props
  });

  beforeEach(() => {
    context = new Rapid.MockContext();
    context.systems = {
      l10n:    new Rapid.MockSystem(context),
      photos:  new Rapid.MockSystem(context),
      spatial: new Rapid.SpatialSystem(context)
    };
    context.systems.l10n.t = stringID => stringID;
    context.systems.l10n.displayShortDate = val => val;
    panoramax = new Rapid.PanoramaxService(context);
  });


  describe('constructor', () => {
    it('constructs a PanoramaxService from a context', () => {
      assert.instanceOf(panoramax, Rapid.PanoramaxService);
      assert.strictEqual(panoramax.id, 'panoramax');
      assert.isFalse(panoramax.autoStart);
      assert.isNull(panoramax._lastv);
    });
  });


  describe('_gotPhotos', () => {
    it('stores the photos from a tile', () => {
      panoramax._gotPhotos([tilePhoto('photo-1'), tilePhoto('photo-2', { type: 'equirectangular', heading: 'nope' })]);

      const a = panoramax.getImage('photo-1');
      assert.deepEqual(a.loc, [2.34, 48.856]);
      assert.strictEqual(a.props.ca, 240);
      assert.isFalse(a.props.isPano);
      assert.strictEqual(a.props.sequenceID, 'seq-1');
      assert.strictEqual(a.props.captured_at, '2025-03-20T08:55:23+00:00');   // a time every browser reads

      const b = panoramax.getImage('photo-2');
      assert.isTrue(b.props.isPano);
      assert.isUndefined(b.props.ca);
    });

    it('ignores the sequences, and keeps a photo that\'s been looked up', () => {
      panoramax._gotPhotos([tilePhoto('photo-1')]);
      const before = panoramax.getImage('photo-1').update({ detailsLoaded: true });
      context.systems.spatial.replaceData('panoramax-images', before);

      panoramax._gotPhotos([tilePhoto('photo-1'), tileSequence('seq-1', [[2.34, 48.856], [2.35, 48.857]])]);
      assert.strictEqual(panoramax.getImage('photo-1'), before);
      assert.isUndefined(context.systems.spatial.getItem('panoramax-sequences', 'seq-1'));
    });
  });


  describe('_gotSequences', () => {
    it('joins the pieces of a sequence from different tiles', () => {
      panoramax._gotSequences([tileSequence('seq-1', [[2.34, 48.856], [2.35, 48.857]])]);
      panoramax._gotSequences([tileSequence('seq-1', [[2.35, 48.857], [2.36, 48.858]])]);

      const sequence = context.systems.spatial.getItem('panoramax-sequences', 'seq-1');
      assert.lengthOf(sequence.props.geojson.features, 2);
      assert.isTrue(sequence.props.isPano);
      assert.strictEqual(sequence.props.captured_at, '2025-06-26');
    });
  });


  describe('loadTiles', () => {
    const network = () => ({
      fetch: mock(() => Promise.resolve([])),
      abortMatching: mock(),
      isCompleted: () => false,
      isInflight: () => false
    });

    it('asks for sequences only, below zoom 15', () => {
      context.systems.network = network();
      context.viewport.transform.zoom = 14;
      panoramax._sequenceTiler = { getTiles: () => ({ tiles: [{ id: '1,2,14', xyz: [1, 2, 14] }] }) };
      panoramax._photoTiler = { getTiles: () => ({ tiles: [{ id: '3,4,15', xyz: [3, 4, 15] }] }) };

      panoramax.loadTiles();
      const calls = context.systems.network.fetch.mock.calls;
      assert.deepEqual(calls.map(call => call[1].requestID), ['panoramax-sequences-1,2,14']);
      assert.strictEqual(calls[0][0], `${panoramax.apiURL}/api/map/14/1/2.mvt`);
      assert.strictEqual(calls[0][1].listenerID, 'network:fetchAndParseMVT');
    });

    it('asks for photos too, from zoom 15', () => {
      context.systems.network = network();
      context.viewport.transform.zoom = 16;
      panoramax._sequenceTiler = { getTiles: () => ({ tiles: [{ id: '1,2,14', xyz: [1, 2, 14] }] }) };
      panoramax._photoTiler = { getTiles: () => ({ tiles: [{ id: '3,4,15', xyz: [3, 4, 15] }] }) };

      panoramax.loadTiles();
      const calls = context.systems.network.fetch.mock.calls;
      assert.deepEqual(calls.map(call => call[1].requestID), ['panoramax-sequences-1,2,14', 'panoramax-photos-3,4,15']);
      assert.strictEqual(calls[1][0], `${panoramax.apiURL}/api/map/15/3/4.mvt`);
    });
  });


  describe('selectImageAsync', () => {
    it('looks up a photo that isn\'t in a tile yet, like one from the URL', async () => {
      const fetch = mock(() => Promise.resolve(item('photo-1')));
      context.systems.network = { fetch };
      context.systems.photos.currPhotoLayerID = 'panoramax';
      context.systems.photos.currPhotoID = 'photo-1';
      context.enter = mock();

      const image = await panoramax.selectImageAsync('photo-1');
      assert.strictEqual(fetch.mock.calls[0][0], `${panoramax.apiURL}/api/pictures/photo-1`);
      assert.strictEqual(image.id, 'photo-1');
      assert.deepEqual(image.loc, [2.34, 48.856]);
      assert.isTrue(image.props.isPano);
      assert.isTrue(image.props.detailsLoaded);
      assert.strictEqual(image.props.captured_by, 'someone');
      assert.strictEqual(image.props.sdURL, 'https://example.com/sd.jpg');
      assert.strictEqual(image.props.licenseURL, 'https://creativecommons.org/licenses/by-sa/4.0/');
      assert.strictEqual(image.props.prevID, 'photo-0');
      assert.strictEqual(image.props.nextID, 'photo-2');
      assert.strictEqual(context.enter.mock.calls.length, 0);
    });

    it('adds what it looks up to a photo from a tile, and looks it up once', async () => {
      const fetch = mock(() => Promise.resolve(item('photo-1', { properties: { datetime: '2025-03-20T08:55:23+00:00' } })));
      context.systems.network = { fetch };
      context.systems.photos.currPhotoLayerID = 'panoramax';
      context.systems.photos.currPhotoID = 'photo-1';
      panoramax._gotPhotos([tilePhoto('photo-1')]);

      const image = await panoramax.selectImageAsync('photo-1');
      assert.isFalse(image.props.isPano);
      assert.strictEqual(image.props.ca, 240);
      assert.strictEqual(image.props.nextID, 'photo-2');

      await panoramax.selectImageAsync('photo-1');
      assert.strictEqual(fetch.mock.calls.length, 1);
    });
  });


  describe('_step', () => {
    it('steps to the photos before and after this one in its sequence', () => {
      const selectPhoto = mock();
      context.systems.photos.selectPhoto = selectPhoto;
      context.systems.photos.currPhotoID = 'photo-1';
      panoramax._gotPhotos([tilePhoto('photo-1')]);
      const image = panoramax.getImage('photo-1').update({ prevID: 'photo-0', nextID: 'photo-2' });
      context.systems.spatial.replaceData('panoramax-images', image);

      panoramax._step(1);
      panoramax._step(-1);
      assert.deepEqual(selectPhoto.mock.calls, [['panoramax', 'photo-2'], ['panoramax', 'photo-0']]);
    });
  });
});
