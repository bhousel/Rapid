import { select as d3_select } from 'd3-selection';
import { fotoshiPhotoIDs, hasFotoshiPhotoTag } from '../../fotoshi/photo_tags.js';

// Hosted Fotoshi presentation; editor-owned operations are injected by the host.
export function createFotoshiIdActions({ t, uiFotoshiTagAction }) {

  // Independent, undo-aware reference actions. Adding one ID leaves the other
  // action available. Existing photo references require manual editing.
  function uiFotoshiIdActions($selection, entity, image, addPhoto, addPlace) {
      const actions = [
          { id: 'photo', key: 'fotoshi', value: image.id, run: addPhoto },
          { id: 'place', key: 'ref:fotoshi', value: image.place.fid, run: addPlace }
      ];
      const existingPhoto = hasFotoshiPhotoTag(entity.tags);
      const currentPhoto = fotoshiPhotoIDs(entity.tags).includes(image.id);
      const $buttons = $selection.selectAll('button.fotoshi-id-button').data(actions.filter(d => d.id !== 'photo' || !existingPhoto || currentPhoto), d => d.id);
      $buttons.exit().remove();
      $buttons.enter().append('button').merge($buttons)
          .attr('class', d => 'fotoshi-id-button fotoshi-button ' + (d.id === 'photo' ? 'fotoshi-button-solid' : 'fotoshi-button-outline'))
          .attr('title', d => d.key + '=' + d.value)
          .property('disabled', d => !d.value || (d.id === 'photo' ? currentPhoto : (entity.tags[d.key] || '').split(';').map(value => value.trim()).includes(d.value)))
          .text(d => {
              const present = d.id === 'photo' ? currentPhoto : (entity.tags[d.key] || '').split(';').map(value => value.trim()).includes(d.value);
              return t('fotoshi.actions.' + (present ? 'has_' : 'attach_') + d.id);
          })
          .on('click', (event, d) => d.run());

      uiFotoshiPhotoReferenceWarning($selection, entity.tags, image);
  }

  function uiFotoshiPhotoReferenceWarning($selection, tags, image) {
      const existingPhoto = hasFotoshiPhotoTag(tags) && !fotoshiPhotoIDs(tags).includes(image.id);
      const $warning = $selection.selectAll('.fotoshi-photo-reference-warning').data(existingPhoto ? [image] : []);
      $warning.exit().remove();
      const $$warning = $warning.enter().append('div').attr('class', 'fotoshi-photo-reference-warning');
      $$warning.append('p');
      const $row = $$warning.append('div').attr('class', 'fotoshi-photo-reference-copy');
      $row.append('code');
      $row.append('button').attr('class', 'fotoshi-tag-action');
      $$warning.append('span').attr('class', 'fotoshi-photo-reference-status').attr('role', 'status');
      const $merged = $$warning.merge($warning);
      $merged.select('p').text(t('fotoshi.actions.photo_exists'));
      $merged.select('code').text(image.id);
      if (existingPhoto) {
          uiFotoshiTagAction($merged.select('button'), { key: 'fotoshi', value: image.id, reference: true }, {
              entity: null, status: $merged.select('[role=status]')
          });
      }
  }

  // The footer owns this disclosure; copying never changes an OSM tag.
  function uiFotoshiReferenceIds($wrap, image) {
    const $menu = $wrap.select('.fotoshi-viewer-footer').selectAll('details.fotoshi-reference-ids').data([image]);
    const $$menu = $menu.enter().append('details').attr('class', 'fotoshi-reference-ids');
    $$menu.append('summary');
    const $$panel = $$menu.append('div').attr('class', 'fotoshi-reference-id-panel');
    $$panel.append('div').attr('class', 'fotoshi-reference-id-rows');
    $$panel.append('span').attr('role', 'status');
    const $merged = $$menu.merge($menu);
    // Host viewer handlers may cancel the native details default action.
    $merged.select('summary').text(t('fotoshi.viewer.ids')).on('click', function(event) {
      event.preventDefault();
      event.stopPropagation();
      this.parentNode.open = !this.parentNode.open;
    });
    const $rows = $merged.select('.fotoshi-reference-id-rows').selectAll('.fotoshi-reference-id-row')
      .data([{ id: 'photo_id', value: image.id }, { id: 'place_id', value: image.place.fid }].filter(d => d.value), d => d.id);
    $rows.exit().remove();
    const $$row = $rows.enter().append('div').attr('class', 'fotoshi-reference-id-row');
    $$row.append('span');
    $$row.append('code');
    $$row.append('button').attr('class', 'fotoshi-tag-action');
    $$row.merge($rows).each(function(item) {
      const $row = d3_select(this);
      $row.select('span').text(t('fotoshi.viewer.' + item.id));
      $row.select('code').text(item.value).attr('title', item.value);
      uiFotoshiTagAction($row.select('button'), { value: item.value, reference: true }, { entity: null, status: $merged.select('[role=status]') });
      $row.select('button').attr('aria-label', t('icons.copy') + ': ' + t('fotoshi.viewer.' + item.id));
    });
  }

  return { uiFotoshiIdActions, uiFotoshiPhotoReferenceWarning, uiFotoshiReferenceIds };
}
