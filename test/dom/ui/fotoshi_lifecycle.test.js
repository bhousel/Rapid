import { describe, it, expect, mock } from 'bun:test';
import { select } from 'd3-selection';
import { UiFotoshiViewer } from '../../../modules/ui/UiFotoshiViewer.ts';

function fixture() {
  document.body.innerHTML = '<div class="photoviewer"><div class="middle-middle"></div></div>';
  let loaded, selection = [];
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  const context = {
    container: () => select(document.body), selectedIDs: () => selection, mode: { id: 'browse' }, enter: mock(),
    loadEntityAsync: () => promise,
    systems: {
      editor: { staging: { graph: { hasEntity: () => loaded } }, perform: mock(), commit: mock() },
      l10n: { t: key => key, displayName: tags => tags.name },
      photos: { currPhotoLayerID: 'fotoshi', currPhotoID: 'photo-a', selectPhoto: mock(), hideViewer: mock() }
    }
  };
  const place = { fid: 'feature-a', osm_type: 'n', osm_id: '123', loc: [0, 0], images: [{ oid: 'photo-a' }] };
  const viewer = new UiFotoshiViewer(context, { apiURL: 'https://example.org/overlay', getPlace: () => place });
  return { context, viewer, image: { id: 'photo-a', props: { placeID: 'feature-a', source: {} } },
    choose: ids => { selection = ids; },
    finish: () => { loaded = { id: 'n123', tags: { name: 'Loaded feature' } }; resolve(); } };
}

describe('upstream readiness probes', () => {
  it('closes through native PhotoSystem on Escape', () => {
    const { viewer, context, image } = fixture();
    viewer.render(select(document.body).select('.photoviewer'), image);
    viewer.show();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(context.systems.photos.hideViewer).toHaveBeenCalledTimes(1);
    viewer.hide();
  });
  it('does not reselect a linked object after the mapper chose another feature during its load', async () => {
    const f = fixture();
    f.viewer.render(select(document.body).select('.photoviewer'), f.image);
    f.choose(['w456']);
    f.finish();
    await Promise.resolve(); await Promise.resolve();
    expect(f.context.enter).not.toHaveBeenCalled();
  });
  it('keeps native selection when opening a photo for a linked feature', async () => {
    const f = fixture();
    f.choose(['w456', 'n789']);
    f.viewer.render(select(document.body).select('.photoviewer'), f.image);
    f.finish();
    await Promise.resolve(); await Promise.resolve();
    expect(f.context.selectedIDs()).toEqual(['w456', 'n789']);
    expect(f.context.enter).not.toHaveBeenCalled();
  });
});
