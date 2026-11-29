import { beforeEach, describe, expect, it } from 'bun:test';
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
    service._viewer = { render: () => { rendered = true; } };
    await service.selectImageAsync('photo-a');
    expect(rendered).toBe(false);
  });
});
