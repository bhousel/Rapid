import { select as d3_select } from 'd3-selection';
import { fotoshiPhotoIDs, hasFotoshiPhotoTag } from '../../fotoshi/photo_tags.js';

export function createFotoshiIdActions({ t, uiFotoshiTagAction }) {
  function uiFotoshiIdActions(selection, entity, image, addPhoto, addPlace) {
      const tags = entity?.tags || {};
      const photos = fotoshiPhotoIDs(tags);
      const actions = [
          { id: 'feature', path: 'place', value: image.place.fid, run: addPlace,
              present: (tags['ref:fotoshi'] || '').split(';').map(value => value.trim()).includes(image.place.fid) },
          { id: 'photo', path: 'photo', value: image.id, run: addPhoto, present: photos.includes(image.id) }
      ].filter(item => item.value);
      const rows = selection.selectAll('.fotoshi-reference-row').data(actions, d => d.id).join(enter => {
          const row = enter.append('div').attr('class', 'fotoshi-reference-row');
          row.append('span').attr('class', 'fotoshi-reference-label');
          const link = row.append('a').attr('class', 'fotoshi-reference-link')
              .attr('target', '_blank').attr('rel', 'noopener noreferrer');
          link.append('span').attr('class', 'fotoshi-reference-head');
          link.append('span').attr('class', 'fotoshi-reference-tail');
          const buttons = row.append('div').attr('class', 'fotoshi-reference-buttons');
          buttons.append('button').attr('class', 'fotoshi-tag-action fotoshi-id-button');
          buttons.append('button').attr('class', 'fotoshi-tag-action fotoshi-reference-id-copy');
          return row;
      });
      const status = selection.selectAll('.fotoshi-reference-id-status').data([0]).join('span')
          .attr('class', 'fotoshi-reference-id-status').attr('role', 'status');
      rows.select('.fotoshi-reference-label').text(d => t('fotoshi.viewer.' + d.id));
      const links = rows.select('a').attr('href', d => 'https://fotoshi.com/' + d.path + '/' + encodeURIComponent(d.value))
          .attr('title', d => d.value).attr('aria-label', d => t('fotoshi.viewer.' + d.id + '_id') + ': ' + d.value);
      links.select('.fotoshi-reference-head').text(d => d.value.slice(0, -6));
      links.select('.fotoshi-reference-tail').text(d => d.value.slice(-6));
      rows.each(function(item) {
          const row = d3_select(this);
          const photo = item.id === 'photo';
          const blocked = photo && hasFotoshiPhotoTag(tags) && !item.present;
          const tagButton = row.select('.fotoshi-id-button').property('hidden', !entity || blocked);
          const label = t('fotoshi.actions.' + (item.present ? 'has_' : 'attach_') + (photo ? 'photo' : 'place'));
          uiFotoshiTagAction(tagButton, { key: item.id, value: item.value }, {
              entity: { tags: item.present ? { [item.id]: item.value } : {} },
              accept: item.run, status, icon: item.present ? undefined : '#fas-eye-dropper'
          });
          tagButton.attr('title', label).attr('aria-label', label);
          const copy = t('icons.copy') + ': ' + t('fotoshi.viewer.' + item.id + '_id');
          const copyButton = row.select('.fotoshi-reference-id-copy');
          uiFotoshiTagAction(copyButton, { value: item.value, reference: true }, {
              entity: null, status, copyMessage: t('fotoshi.viewer.' + item.id + '_id_copied')
          });
          copyButton.attr('title', copy).attr('aria-label', copy);
      });
      uiFotoshiPhotoReferenceWarning(selection, tags, image, false);
  }

  function uiFotoshiPhotoReferenceWarning(selection, tags, image, showCopy = true) {
      const existingPhoto = hasFotoshiPhotoTag(tags) && !fotoshiPhotoIDs(tags).includes(image.id);
      const warning = selection.selectAll('.fotoshi-photo-reference-warning').data(existingPhoto ? [image] : []);
      warning.exit().remove();
      const enter = warning.enter().append('div').attr('class', 'fotoshi-photo-reference-warning');
      enter.append('p');
      enter.merge(warning).select('p').text(t('fotoshi.actions.photo_exists'));
      if (!showCopy) return;
      const row = enter.append('div').attr('class', 'fotoshi-photo-reference-copy');
      row.append('code');
      row.append('button').attr('class', 'fotoshi-tag-action');
      enter.append('span').attr('class', 'fotoshi-photo-reference-status').attr('role', 'status');
      const merged = enter.merge(warning);
      merged.select('code').text(image.id);
      if (existingPhoto) {
          uiFotoshiTagAction(merged.select('button'), { key: 'fotoshi', value: image.id, reference: true }, {
              entity: null, status: merged.select('[role=status]')
          });
      }
  }

  return { uiFotoshiIdActions, uiFotoshiPhotoReferenceWarning };
}
