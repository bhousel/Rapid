import { beforeEach, describe, expect, it, mock } from 'bun:test';
import { FotoshiService } from '../../../modules/services/FotoshiService.ts';
import * as Rapid from '../../../modules/headless.js';

describe('FotoshiService', () => {
  let context, service;
  const place = () => ({ fid: 'feature-a', loc: [4, 44], preview: { oid: 'photo-a', loc: [4.001, 44], compass_angle: 90 } });

  beforeEach(() => {
    context = new Rapid.MockContext();
    context.systems = { spatial: new Rapid.SpatialSystem(context) };
    service = new FotoshiService(context);
  });

  it('keeps capture GPS and bearing independently from the place location', () => {
    service.cachePlace(place());
    expect(service.getImage('photo-a').loc).toEqual([4.001, 44]);
    expect(service.getImage('photo-a').props.ca).toBe(90);
    expect(service.getPlace('feature-a').loc).toEqual([4, 44]);
  });

  it('adapts Rapid tile XYZ coordinates to the provider Z/X/Y contract', () => {
    const fetch = mock(async () => new Response(new Uint8Array()));
    context.systems.network = { fetchRaw: fetch, abortMatching: mock(), isCompleted: () => false, isInflight: () => false };
    service._tiler = { getTiles: () => ({ tiles: [{ id: '14/12/34', xyz: [12, 34, 14] }] }) };
    service.loadTiles();
    expect(fetch.mock.calls[0][0]).toBe('https://tiles.fotoshi.com/coverage_points/14/12/34.pbf');
  });

  it('bounds origin tile requests without changing the shared network concurrency', async () => {
    const pending = [];
    const completed = new Set();
    const active = new Set();
    const fetch = mock((_url, { requestID }) => new Promise(resolve => {
      active.add(requestID);
      pending.push(() => { active.delete(requestID); completed.add(requestID); resolve(new Response(new Uint8Array())); });
    }));
    context.systems.network = { fetchRaw: fetch, abortMatching: mock(), isCompleted: id => completed.has(id), isInflight: id => active.has(id), maxInflight: 100 };
    service._tiler = { getTiles: () => ({ tiles: [1, 2, 3].map(x => ({ id: `${x}/0/14`, xyz: [x, 0, 14] })) }) };
    service.loadTiles();
    expect(fetch).toHaveBeenCalledTimes(2);
    pending[0]();
    await new Promise(resolve => { setImmediate(resolve); });
    service.loadTiles();
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(fetch.mock.calls[2][0]).toEndWith('/coverage_points/14/3/0.pbf');
    expect(context.systems.network.maxInflight).toBe(100);
    pending[1]();
    pending[2]();
  });

  it('retains full immutable gallery data when another tile supplies a preview', () => {
    const full = { ...place(), images: [place().preview, { oid: 'photo-b', loc: [4.002, 44] }] };
    service.cachePlace(full, true);
    const original = service.getImage('photo-a');
    service.cachePlace({ ...place(), name: 'stale preview' });
    expect(service.getPlace('feature-a').images).toHaveLength(2);
    expect(service.getImage('photo-a')).toBe(original);
    expect(service.getImage('photo-b').loc).toEqual([4.002, 44]);
  });

  it('does not mount or reclaim a viewer after another provider was selected', async () => {
    service.cachePlace({ ...place(), images: [place().preview] }, true);
    context.systems.photos = { currPhotoLayerID: 'streetside', currPhotoID: 'other' };
    service.startAsync = async () => {};
    let rendered = false;
    service._viewer = { prepareSelection: () => {}, render: () => { rendered = true; } };
    await service.selectImageAsync('photo-a');
    expect(rendered).toBe(false);
  });

  it('opens the most recently clicked coverage subject without selecting an OSM feature', async () => {
    const pending = new Map();
    const selectPhoto = mock();
    context.systems.photos = { selectPhoto };
    context.systems.gfx = { scene: { layers: new Map([['fotoshi', { enabled: true }]]) } };
    service.loadPlaceAsync = fid => new Promise(resolve => {
      pending.set(fid, () => {
        service.cachePlace({ fid, loc: [4, 44], images: [{ oid: 'photo-' + fid }] }, true);
        resolve();
      });
    });
    const first = service.selectPlaceAsync('first');
    const second = service.selectPlaceAsync('second');
    pending.get('second')();
    await second;
    pending.get('first')();
    await first;
    expect(selectPhoto.mock.calls).toEqual([['fotoshi', 'photo-second']]);
  });

  it('keeps a gallery when its feature remains selected and closes it when selection moves away', () => {
    const hideViewer = mock();
    context.systems.photos = { currPhotoLayerID: 'fotoshi', currPhotoID: 'photo-a', hideViewer };
    service.cachePlace({ ...place(), osm_type: 'n', osm_id: '123' }, true);
    service.nativeSelectionChanged(['n123', 'w456']);
    expect(hideViewer).not.toHaveBeenCalled();
    service.nativeSelectionChanged(['w456']);
    expect(hideViewer).toHaveBeenCalledTimes(1);
    context.systems.photos.currPhotoLayerID = 'panoramax';
    service.nativeSelectionChanged(['w456']);
    expect(hideViewer).toHaveBeenCalledTimes(1);
  });

  it('does not open a pending gallery after a native feature click', async () => {
    const selectPhoto = mock();
    context.systems.photos = { selectPhoto };
    context.systems.gfx = { scene: { layers: new Map([['fotoshi', { enabled: true }]]) } };
    let finish;
    service.loadPlaceAsync = () => new Promise(resolve => { finish = resolve; });
    const pending = service.selectPlaceAsync('feature-a');
    service.nativeSelectionChanged(['w456']);
    service.cachePlace({ ...place(), images: [place().preview] }, true);
    finish();
    await pending;
    expect(selectPhoto).not.toHaveBeenCalled();
  });


});
