import { beforeEach, describe, expect, it, mock } from 'bun:test';
import { select } from 'd3-selection';
import { UiFotoshiViewer } from '../../../modules/ui/UiFotoshiViewer.ts';

describe('Fotoshi viewer', () => {
  let $parent, context, entity, place, viewer;
  const image = { id: 'photo-a', props: { placeID: 'feature-a', source: { username: 'mapper', license: 'CC-BY-4.0' } } };
  beforeEach(() => {
    document.body.innerHTML = '<div class="photoviewer"><div class="middle-middle"><div class="photo-wrapper ms-wrapper"></div></div></div>';
    $parent = select(document.body).select('.photoviewer');
    entity = { tags: { name: 'Live OSM name', 'image:fotoshi': 'existing-photo' } };
    place = { fid: 'feature-a', osm_type: 'n', osm_id: '123', name: 'Stale API name', images: [{ oid: 'photo-a' }] };
    context = {
      container: () => select(document.body),
      systems: {
        editor: { staging: { graph: { hasEntity: () => entity } }, perform: mock(), commit: mock() },
        l10n: { t: key => key, displayName: tags => tags.name },
        photos: { selectPhoto: mock() }
      }
    };
    context.loadEntityAsync = async () => {};
    context.selectedIDs = () => [];
    viewer = new UiFotoshiViewer(context, { apiURL: 'https://editors.fotoshi.com/rapid/overlay', getPlace: () => place });
  });

  it('reads linked names from the current OSM graph and recognizes legacy photo tags', () => {
    viewer.render($parent, image);
    expect($parent.select('.fotoshi-title').text()).toBe('Live OSM name');
    expect($parent.select('.fotoshi-photo-reference-warning p').text()).toBe('fotoshi.actions.photo_exists');
    expect($parent.selectAll('.fotoshi-id-button:not([hidden])').size()).toBe(1);
    expect($parent.select('.fotoshi-reference-link').attr('href')).toBe('https://fotoshi.com/place/feature-a');
    expect(context.systems.editor.perform).not.toHaveBeenCalled();
    entity.tags.name = 'Local edited name';
    viewer.render();
    expect($parent.select('.fotoshi-title').text()).toBe('Local edited name');
  });

  it('uses a neutral linked heading while OSM data is unavailable', () => {
    entity = undefined;
    viewer.render($parent, image);
    expect($parent.select('.fotoshi-title').text()).toBe('fotoshi.viewer.linked_feature');
  });

  it('shows a flat checklist and navigates to a remaining photo when filtering', () => {
    place.images = [
      { oid: 'photo-a', scene_type: 'outdoor', photo_types: ['entrance'] },
      { oid: 'photo-b', scene_type: 'indoor', photo_types: ['menu'] }
    ];
    viewer.render($parent, image);
    $parent.select('.fotoshi-type-toggle').node().click();
    const $inputs = $parent.selectAll('.fotoshi-type-list input');
    expect($inputs.size()).toBe(4);
    expect($inputs.nodes().every(input => input.checked)).toBe(true);
    const uncheck = id => {
      const input = $inputs.filter(option => option.id === id).node();
      input.checked = false;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    };
    uncheck('outdoor');
    expect(context.systems.photos.selectPhoto).not.toHaveBeenCalled();
    uncheck('entrance');
    expect(context.systems.photos.selectPhoto).toHaveBeenCalledWith('fotoshi', 'photo-b');
  });

  it('shows success for the linked photo and restores a real conflict after Undo', () => {
    entity.tags['image:fotoshi'] = 'photo-a';
    viewer.render($parent, image);
    expect($parent.selectAll('.fotoshi-photo-reference-warning').size()).toBe(0);
    const $photo = $parent.selectAll('.fotoshi-id-button').filter(d => d.id === 'photo');
    expect($photo.attr('aria-label')).toBe('fotoshi.actions.has_photo');
    expect($photo.property('disabled')).toBe(true);
    entity.tags['image:fotoshi'] = 'different-photo';
    viewer.render();
    expect($parent.selectAll('.fotoshi-photo-reference-warning').size()).toBe(1);
  });

  it('copies current photo and place IDs using the shared copy control', async () => {
    const previous = navigator.clipboard;
    const writeText = mock(async () => {});
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    try {
      viewer.render($parent, image);
      const $buttons = $parent.selectAll('.fotoshi-reference-id-copy');
      expect($buttons.size()).toBe(2);
      $buttons.nodes()[0].click();
      $buttons.nodes()[1].click();
      await Promise.resolve();
      expect(writeText.mock.calls.map(call => call[0])).toEqual(['feature-a', 'photo-a']);
      expect($parent.select('.fotoshi-reference-id-status').text()).toBe('fotoshi.viewer.photo_id_copied');
      expect($buttons.nodes().every(button => button.dataset.state === 'copy')).toBe(true);
      expect(context.systems.editor.perform).not.toHaveBeenCalled();
    } finally { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: previous }); }
  });

  it('relocalizes mounted controls without replacing OCR text or undo history', () => {
    viewer.render($parent, image);
    const textarea = $parent.select('.fotoshi-ocr-text').node();
    expect($parent.select('.fotoshi-stage').node().nextElementSibling).toBe(textarea.closest('.fotoshi-ocr-panel'));
    textarea.value = 'Monday 9am-5pm';
    context.systems.l10n.t = key => 'translated:' + key;
    viewer.render();
    expect($parent.select('.fotoshi-close').attr('aria-label')).toBe('translated:fotoshi.viewer.close_photo');
    expect($parent.select('.fotoshi-ocr-toggle').attr('title')).toBe('translated:fotoshi.ocr.read');
    expect($parent.select('.fotoshi-ocr-text').node()).toBe(textarea);
    expect(textarea.value).toBe('Monday 9am-5pm');
  });

  it('does not display an earlier photo when the requested photo is unavailable', () => {
    viewer.render($parent, image);
    viewer.show('missing-photo');
    expect($parent.select('.fotoshi-wrapper').classed('hide')).toBe(true);
    expect($parent.select('.ms-wrapper').classed('hide')).toBe(true);
  });

  it('hides only its own wrapper and prevents controls from bubbling to the map', () => {
    viewer.render($parent, image);
    viewer.show();
    const outerClick = mock();
    document.body.addEventListener('click', outerClick, { once: true });
    $parent.select('.fotoshi-title').node().dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(outerClick).not.toHaveBeenCalled();
    document.body.removeEventListener('click', outerClick);
    $parent.select('.ms-wrapper').classed('hide', false);
    viewer.hide();
    expect($parent.select('.fotoshi-wrapper').classed('hide')).toBe(true);
    expect($parent.select('.ms-wrapper').classed('hide')).toBe(false);
  });
});
