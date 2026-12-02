import { hasFotoshiPhotoTag } from '../../fotoshi/photo_tags.js';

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
      const $buttons = $selection.selectAll('button.fotoshi-id-button').data(actions.filter(d => d.id !== 'photo' || !existingPhoto), d => d.id);
      $buttons.exit().remove();
      $buttons.enter().append('button').merge($buttons)
          .attr('class', d => 'fotoshi-id-button fotoshi-button ' + (d.id === 'photo' ? 'fotoshi-button-solid' : 'fotoshi-button-outline'))
          .attr('title', d => d.key + '=' + d.value)
          .property('disabled', d => !d.value || (entity.tags[d.key] || '').split(';').map(value => value.trim()).includes(d.value))
          .text(d => {
              const present = (entity.tags[d.key] || '').split(';').map(value => value.trim()).includes(d.value);
              return t('fotoshi.actions.' + (present ? 'has_' : 'attach_') + d.id);
          })
          .on('click', (event, d) => d.run());

      uiFotoshiPhotoReferenceWarning($selection, entity.tags, image);
  }

  function uiFotoshiPhotoReferenceWarning($selection, tags, image) {
      const existingPhoto = hasFotoshiPhotoTag(tags);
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

  return { uiFotoshiIdActions, uiFotoshiPhotoReferenceWarning };
}
