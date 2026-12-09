import { mountPhotoOcr, ocrLabels } from '../../fotoshi/ocr.js';

// Hosted Fotoshi presentation; editor-owned operations are injected by the host.
export function createFotoshiMappingCard({ t, svgIcon, onEdit, ocrEndpoint }) {
  function uiFotoshiMappingHeading($wrap, place, association) {
      // association row: card and map repeat the same solid/dashed rule
      $wrap.select('.fotoshi-body')
          .attr('data-kind', association.kind);

      // Tint fixed-color preset paths inside this card without editing shared sprites.
      const $icon = $wrap.select('.fotoshi-tile-icon');
      const $filter = $icon.selectAll('defs').data([0]).join('defs')
          .selectAll('filter').data([0]).join('filter').attr('id', 'fotoshi-card-icon-tint');
      $filter.selectAll('feFlood').data([0]).join('feFlood').attr('flood-color', 'currentColor').attr('result', 'tint');
      $filter.selectAll('feComposite').data([0]).join('feComposite').attr('in', 'tint').attr('in2', 'SourceAlpha').attr('operator', 'in');
      $icon.select('use').attr('filter', 'url(#fotoshi-card-icon-tint)');

      $wrap.select('.fotoshi-tile-icon use')
          .attr('xlink:href', '#' + association.icon);

      const $title = $wrap.select('.fotoshi-title');
      const $subtitle = $wrap.select('.fotoshi-subtitle');

      if (association.kind === 'osm-unloaded') {
          const loading = place._entityLoadRequested && !association.loadError;
          $title.text(association.name || t('fotoshi.viewer.linked_feature'));
          const source = [t('fotoshi.viewer.in_osm'), association.ref].filter(Boolean).join(': ');
          const status = association.loadError ? t('fotoshi.viewer.load_failed') : loading ? t('fotoshi.viewer.loading') : null;
          $subtitle.text(viewerSubtitle(association.tagString, [source, status].filter(Boolean).join(': ')));
      } else if (association.kind === 'osm') {
          $title.text(association.name ?? '').property('hidden', !association.name);
          $subtitle.text(association.tagString ?? '');
      } else if (association.kind === 'fotoshi') {
          $title.text(place.name || t('fotoshi.viewer.fotoshi_place'));
          $subtitle.text(viewerSubtitle(
              [place.category, t('fotoshi.viewer.from_fotoshi')].filter(Boolean).join(' · '),
              association.tagString
          ) || t('fotoshi.viewer.from_fotoshi'));
      } else if (association.kind === 'overture') {
          $title.text(place.name || t('fotoshi.viewer.overture_place'));
          $subtitle.text(viewerSubtitle(
              [place.category, t('fotoshi.viewer.from_overture')].filter(Boolean).join(' · '),
              association.tagString
          ) || t('fotoshi.viewer.from_overture'));
      } else {
          $title.text(t('fotoshi.viewer.no_place_linked'));
          const detail = place.category || null;
          const overture = place.overtureId ? t('fotoshi.viewer.from_overture') : null;
          $subtitle.text(viewerSubtitle([detail, overture].filter(Boolean).join(' · '), tagString(place)) || t('fotoshi.viewer.no_tags'));
      }

      if (association.kind !== 'osm') $title.property('hidden', false);
      $title.attr('title', $title.text());

  }

  function viewerSubtitle(firstLine, secondLine) { return [firstLine, secondLine].filter(Boolean).join('\n'); }
  function uiFotoshiMappingViewer(context, $$wrap, $stage, state, service, { isFotoshiPreview }) {
      state.photoOcr = mountPhotoOcr($stage.node(), {
          getPhoto: () => state.selectedImage,
          endpoint: ocrEndpoint,
          labels: Object.fromEntries(Object.keys(ocrLabels).map(key => [key, t(key === 'undo' ? 'undo.title' : 'fotoshi.ocr.' + key)]))
      });

      // Keep ID actions and source suggestions in sync with edits and undo/redo without
      // rebuilding the photo stage or resetting its zoom. Match iD's viewer lifecycle.
      onEdit( () => {
          if (state.isViewerOpen) service.refreshPlaceReferences(context);
      });

      // body: association row, one primary action, explanatory note
      const $body = $$wrap
          .append('div')
          .attr('class', 'fotoshi-body');

      const $association = $body
          .append('div')
          .attr('class', 'fotoshi-association');

      const $tile = $association
          .append('div')
          .attr('class', 'fotoshi-tile');

      $tile
          .append('svg')
          .attr('class', 'fotoshi-tile-icon')
          .append('use');

      const $heading = $association
          .append('div')
          .attr('class', 'fotoshi-heading');

      const $titleRow = $heading
          .append('div')
          .attr('class', 'fotoshi-title-row');

      $titleRow
          .append('div')
          .attr('class', 'fotoshi-title');

      const $photoTools = $association.append('div').attr('class', 'fotoshi-photo-tools');
      $photoTools.node().appendChild($stage.node().querySelector('.fotoshi-ocr-toggle'));

      $heading
          .append('div')
          .attr('class', 'fotoshi-subtitle');

      $body
          .append('div')
          .attr('class', 'fotoshi-card-actions');

      $body
          .append('div')
          .attr('class', 'fotoshi-note');

      $body.append('div').attr('class', 'fotoshi-reference-ids');
      const $footer = $body.append('div').attr('class', 'fotoshi-viewer-footer');
      // Same report glyph as Fotoshi web; reports are submitted only on the website.
      $footer.append('a')
          .attr('class', 'fotoshi-report hide')
          .attr('target', '_blank').attr('rel', 'noopener noreferrer')
          .attr('title', t('fotoshi.viewer.report'))
          .attr('aria-label', t('fotoshi.viewer.report'))
          .html('<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M20,2H4C2.9,2 2,2.9 2,4V21.396C2,21.619 2.269,21.731 2.427,21.573L5.78,18.22C5.921,18.079 6.112,18 6.311,18H20C21.1,18 22,17.1 22,16V4C22,2.9 21.1,2 20,2ZM20,15.25C20,15.664 19.664,16 19.25,16H6.311C6.112,16 5.921,16.079 5.78,16.22L4.427,17.573C4.269,17.731 4,17.619 4,17.396V4.75C4,4.336 4.336,4 4.75,4H19.25C19.664,4 20,4.336 20,4.75V15.25Z"/><path fill="currentColor" d="M12.5,12H11.5C11.224,12 11,12.224 11,12.5V13.5C11,13.776 11.224,14 11.5,14H12.5C12.776,14 13,13.776 13,13.5V12.5C13,12.224 12.776,12 12.5,12Z"/><path fill="currentColor" d="M12.5,6H11.5C11.224,6 11,6.224 11,6.5V9.5C11,9.776 11.224,10 11.5,10H12.5C12.776,10 13,9.776 13,9.5V6.5C13,6.224 12.776,6 12.5,6Z"/></svg>');
      const $navigation = $footer.append('div').attr('class', 'fotoshi-place-nav');
      $navigation.append('span').attr('class', 'fotoshi-place-nav-status').attr('role', 'status');
      for (const [direction, icon, label] of [
          [-1, '#rapid-icon-backward', 'fotoshi.hud.previous_title'],
          [1, '#rapid-icon-forward', 'fotoshi.hud.next_title']
      ]) {
          $navigation.append('button')
              .attr('type', 'button')
              .attr('title', t(label))
              .attr('aria-label', t(label))
              .on('click', () => service.stepPlace(context, direction))
              .call(svgIcon(icon));
      }

  }

  return { uiFotoshiMappingViewer, uiFotoshiMappingHeading };
}
