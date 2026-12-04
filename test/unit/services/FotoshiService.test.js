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
    const fetch = mock(async () => ({ places: [] }));
    context.systems.network = { fetch, abortMatching: mock(), isCompleted: () => false, isInflight: () => false };
    service._tiler = { getTiles: () => ({ tiles: [{ id: '15/12/34', xyz: [12, 34, 15] }] }) };
    service.loadTiles();
    expect(fetch.mock.calls[0][0]).toBe(`${service.apiURL}/tiles/15/12/34`);
  });

  it('bounds origin tile requests without changing the shared network concurrency', async () => {
    const pending = [];
    const completed = new Set();
    const active = new Set();
    const fetch = mock((_url, { requestID }) => new Promise(resolve => {
      active.add(requestID);
      pending.push(() => { active.delete(requestID); completed.add(requestID); resolve({ places: [] }); });
    }));
    context.systems.network = { fetch, abortMatching: mock(), isCompleted: id => completed.has(id), isInflight: id => active.has(id), maxInflight: 100 };
    service._tiler = { getTiles: () => ({ tiles: [1, 2, 3].map(x => ({ id: `${x}/0/15`, xyz: [x, 0, 15] })) }) };
    service.loadTiles();
    expect(fetch).toHaveBeenCalledTimes(2);
    pending[0]();
    await new Promise(resolve => { setImmediate(resolve); });
    service.loadTiles();
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(fetch.mock.calls[2][0]).toEndWith('/tiles/15/3/0');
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

  it('reconciles explicit local links through native Undo and Redo', () => {
    service.cachePlace({ ...place(), images: [place().preview] }, true);
    let linked = true;
    context.systems.editor = { staging: { graph: { hasEntity: () => linked ? { tags: { 'ref:fotoshi': 'feature-a' } } : undefined } } };
    service.rememberLocalLink('feature-a', 'n-1');
    expect(service.getPlace('feature-a').osm_id).toBe('-1');
    linked = false;
    service._reconcileLocalLinks();
    expect(service.getPlace('feature-a').osm_id).toBeUndefined();
    linked = true;
    service._reconcileLocalLinks();
    expect(service.getPlace('feature-a').osm_id).toBe('-1');
    expect(service.getImage('photo-a').loc).toEqual([4.001, 44]);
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

  it('can link to a different entity after undoing a created place', () => {
    service.cachePlace({ ...place(), images: [place().preview] }, true);
    let target = 'n-1';
    context.systems.editor = { staging: { graph: { hasEntity: id => id === target ? { tags: { fotoshi: 'photo-a' } } : undefined } } };
    service.rememberLocalLink('feature-a', target);
    target = null;
    service._reconcileLocalLinks();
    expect(service.getPlace('feature-a').osm_id).toBeUndefined();
    target = 'n-2';
    service.rememberLocalLink('feature-a', target);
    expect(service.getPlace('feature-a').osm_id).toBe('-2');
    target = null;
    service._reconcileLocalLinks();
    expect(service.getPlace('feature-a').osm_id).toBeUndefined();
  });
});
