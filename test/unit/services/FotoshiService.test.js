import { beforeEach, describe, it, mock } from 'bun:test';
import { assert } from 'chai';
import * as Rapid from '../../../modules/headless.js';


describe('FotoshiService', () => {
  let context, fotoshi;

  const preview = () => ({ oid: 'photo-a', loc: [4.001, 44], compass_angle: 90, display_url: 'https://cdn.example/photo-a-2560.jpeg' });
  const place = () => ({ fid: 'place-a', loc: [4, 44], name: 'Cafe', preview: preview() });

  beforeEach(() => {
    context = new Rapid.MockContext();
    context.systems = {
      l10n:    new Rapid.MockSystem(context),
      photos:  new Rapid.MockSystem(context),
      spatial: new Rapid.SpatialSystem(context)
    };
    context.systems.l10n.t = stringID => stringID;
    fotoshi = new Rapid.FotoshiService(context);
  });


  describe('constructor', () => {
    it('constructs a FotoshiService from a context', () => {
      assert.instanceOf(fotoshi, Rapid.FotoshiService);
      assert.strictEqual(fotoshi.id, 'fotoshi');
      assert.isFalse(fotoshi.autoStart);
      assert.isNull(fotoshi._lastv);
    });
  });


  describe('_cachePlace', () => {
    it('keeps where the camera was apart from where the place is', () => {
      fotoshi._cachePlace(place(), false);
      const image = fotoshi.getImage('place-a.photo-a');
      assert.deepEqual(image.loc, [4.001, 44]);
      assert.strictEqual(image.props.ca, 90);
      assert.isFalse(image.props.isApproximate);
      assert.strictEqual(image.props.placeID, 'place-a');
      assert.deepEqual(fotoshi.getPlace('place-a').loc, [4, 44]);
    });

    it('draws a photo without a camera location where its place is, without a direction', () => {
      fotoshi._cachePlace({ ...place(), preview: { oid: 'photo-a', compass_angle: 90 } }, false);
      fotoshi._cachePlace({ fid: 'place-b', loc: [5, 45], preview: { oid: 'photo-b', loc: [5, 45], location_source: 'place', compass_angle: 10 } }, false);

      const a = fotoshi.getImage('place-a.photo-a');
      assert.deepEqual(a.loc, [4, 44]);
      assert.isNull(a.props.ca);
      assert.isTrue(a.props.isApproximate);

      const b = fotoshi.getImage('place-b.photo-b');
      assert.isNull(b.props.ca);
      assert.isTrue(b.props.isApproximate);
    });

    it('ignores places without an ID or a location', () => {
      assert.isUndefined(fotoshi._cachePlace({ loc: [4, 44] }, false));
      assert.isUndefined(fotoshi._cachePlace({ fid: 'bad', loc: [4, NaN] }, false));
      assert.isUndefined(fotoshi.getPlace('bad'));
    });

    it('doesn\'t let a tile\'s preview replace a place with all of its photos', () => {
      const full = { ...place(), images: [preview(), { oid: 'photo-b', loc: [4.002, 44] }] };
      fotoshi._cachePlace(full, true);
      const original = fotoshi.getPlace('place-a');

      fotoshi._cachePlace({ ...place(), name: 'stale' }, false);
      assert.strictEqual(fotoshi.getPlace('place-a'), original);
      assert.deepEqual(fotoshi.getPlaceImages('place-a').map(d => d.id), ['place-a.photo-a', 'place-a.photo-b']);
    });

    it('lets a place\'s details replace its preview', () => {
      fotoshi._cachePlace(place(), false);
      assert.isFalse(fotoshi.getPlace('place-a').props.detailsLoaded);

      fotoshi._cachePlace({ ...place(), images: [preview(), { oid: 'photo-b', loc: [4.002, 44] }] }, true);
      assert.isTrue(fotoshi.getPlace('place-a').props.detailsLoaded);
      assert.lengthOf(fotoshi.getPlaceImages('place-a'), 2);
    });
  });


  describe('loadTiles', () => {
    it('asks for tiles as z/x/y', () => {
      const fetch = mock(() => Promise.resolve({ places: [] }));
      context.systems.network = { fetch, abortMatching: mock(), isCompleted: () => false, isInflight: () => false };
      fotoshi._tiler = { getTiles: () => ({ tiles: [{ id: '12,34,15', xyz: [12, 34, 15] }] }) };

      fotoshi.loadTiles();
      assert.strictEqual(fetch.mock.calls[0][0], `${fotoshi.apiURL}/overlay/tiles/15/12/34`);
    });

    it('has at most two tiles in flight', async () => {
      const pending = [];
      const completed = new Set();
      const inflight = new Set();
      const fetch = mock((_url, { requestID }) => new Promise(resolve => {
        inflight.add(requestID);
        pending.push(() => { inflight.delete(requestID); completed.add(requestID); resolve({ places: [] }); });
      }));
      context.systems.network = { fetch, abortMatching: mock(), isCompleted: id => completed.has(id), isInflight: id => inflight.has(id) };
      fotoshi._tiler = { getTiles: () => ({ tiles: [1, 2, 3].map(x => ({ id: `${x},0,15`, xyz: [x, 0, 15] })) }) };

      fotoshi.loadTiles();
      assert.strictEqual(fetch.mock.calls.length, 2);

      pending[0]();
      await new Promise(resolve => { setImmediate(resolve); });
      fotoshi.loadTiles();
      assert.strictEqual(fetch.mock.calls.length, 3);
      assert.isTrue(fetch.mock.calls[2][0].endsWith('/tiles/15/3/0'));
      pending[1]();
      pending[2]();
    });

    it('caches the places in a tile', async () => {
      const fetch = mock(() => Promise.resolve({ places: [place()] }));
      context.systems.network = { fetch, abortMatching: mock(), isCompleted: () => false, isInflight: () => false };
      fotoshi._tiler = { getTiles: () => ({ tiles: [{ id: '12,34,15', xyz: [12, 34, 15] }] }) };

      fotoshi.loadTiles();
      await new Promise(resolve => { setImmediate(resolve); });
      assert.isOk(fotoshi.getPlace('place-a'));
      assert.isOk(fotoshi.getImage('place-a.photo-a'));
    });
  });


  describe('loadPlaceAsync', () => {
    it('fetches a place\'s photos once', async () => {
      const details = { ...place(), images: [preview(), { oid: 'photo-b', loc: [4.002, 44] }] };
      const fetch = mock(() => Promise.resolve({ place: details }));
      context.systems.network = { fetch };
      fotoshi._cachePlace(place(), false);

      await fotoshi.loadPlaceAsync('place-a');
      assert.strictEqual(fetch.mock.calls[0][0], `${fotoshi.apiURL}/overlay/places/place-a`);
      assert.lengthOf(fotoshi.getPlaceImages('place-a'), 2);

      await fotoshi.loadPlaceAsync('place-a');
      assert.strictEqual(fetch.mock.calls.length, 1);
    });
  });


  describe('selectImageAsync', () => {
    it('loads the place\'s other photos, and doesn\'t touch the selection', async () => {
      const details = { ...place(), images: [preview(), { oid: 'photo-b', loc: [4.002, 44] }] };
      context.systems.network = { fetch: mock(() => Promise.resolve({ place: details })), abort: mock() };
      context.systems.photos.currPhotoLayerID = 'fotoshi';
      context.systems.photos.currPhotoID = 'place-a.photo-a';
      context.enter = mock();
      fotoshi._cachePlace(place(), false);

      const image = await fotoshi.selectImageAsync('place-a.photo-a');
      assert.strictEqual(image.id, 'place-a.photo-a');
      assert.lengthOf(fotoshi.getPlaceImages('place-a'), 2);
      assert.strictEqual(context.enter.mock.calls.length, 0);
    });

    it('loads the place in the photo\'s ID, for a photo from the URL', async () => {
      const details = { ...place(), images: [preview(), { oid: 'photo-b', loc: [4.002, 44] }] };
      const fetch = mock(() => Promise.resolve({ place: details }));
      context.systems.network = { fetch, abort: mock() };

      const image = await fotoshi.selectImageAsync('place-a.photo-b');
      assert.strictEqual(fetch.mock.calls[0][0], `${fotoshi.apiURL}/overlay/places/place-a`);
      assert.strictEqual(image.id, 'place-a.photo-b');
      assert.strictEqual(image.props.source.oid, 'photo-b');
    });
  });


  describe('_step', () => {
    it('steps through the place\'s photos, going around at the end', () => {
      const selectPhoto = mock();
      context.systems.photos.selectPhoto = selectPhoto;
      context.systems.photos.currPhotoID = 'place-a.photo-b';
      fotoshi._cachePlace({ ...place(), images: [preview(), { oid: 'photo-b', loc: [4.002, 44] }] }, true);

      fotoshi._step(1);
      assert.deepEqual(selectPhoto.mock.calls[0], ['fotoshi', 'place-a.photo-a']);
      fotoshi._step(-1);
      assert.deepEqual(selectPhoto.mock.calls[1], ['fotoshi', 'place-a.photo-a']);
    });
  });
});
