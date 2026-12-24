import { select as d3_select } from 'd3-selection';

import type { D3Selection } from 'd3-selection';
import type { FotoshiUIOptions, FotoshiViewerPhoto } from './types.ts';

export function createFotoshiIdActions({ t, svgIcon }: FotoshiUIOptions) {
  function uiFotoshiIdActions(selection: D3Selection, image: FotoshiViewerPhoto) {
    const references = [
      { id: 'feature', path: 'place', value: image.place.fid },
      { id: 'photo', path: 'photo', value: image.id }
    ];
    const rows = selection.selectAll<HTMLDivElement, typeof references[number]>('.fotoshi-reference-row')
      .data(references, d => d.id).join(enter => {
        const row = enter.append('div').attr('class', 'fotoshi-reference-row');
        row.append('span').attr('class', 'fotoshi-reference-label');
        const link = row.append('a').attr('class', 'fotoshi-reference-link')
          .attr('target', '_blank').attr('rel', 'noopener noreferrer');
        link.append('span').attr('class', 'fotoshi-reference-head');
        link.append('span').attr('class', 'fotoshi-reference-tail');
        row.append('div').attr('class', 'fotoshi-reference-buttons')
          .append('button').attr('type', 'button').attr('class', 'fotoshi-tag-action fotoshi-reference-id-copy')
          .attr('data-state', 'copy').call(svgIcon('#rapid-operation-copy'));
        return row;
      });
    const status = selection.selectAll('.fotoshi-reference-id-status').data([0]).join('span')
      .attr('class', 'fotoshi-reference-id-status').attr('role', 'status');
    rows.select('.fotoshi-reference-label').text(d => t('fotoshi.viewer.' + d.id));
    const links = rows.select('a')
      .attr('href', d => 'https://fotoshi.com/' + d.path + '/' + encodeURIComponent(d.value))
      .attr('title', d => d.value).attr('aria-label', d => t('fotoshi.viewer.' + d.id + '_id') + ': ' + d.value);
    links.select('.fotoshi-reference-head').text(d => d.value.slice(0, -6));
    links.select('.fotoshi-reference-tail').text(d => d.value.slice(-6));
    rows.each(function(this: HTMLDivElement, item: typeof references[number]) {
      const label = t('icons.copy') + ': ' + t('fotoshi.viewer.' + item.id + '_id');
      d3_select(this).select('button').attr('title', label).attr('aria-label', label)
        .on('click', async () => {
          try {
            await navigator.clipboard.writeText(item.value);
            status.text(t('fotoshi.viewer.' + item.id + '_id_copied'));
          } catch {
            status.text(t('fotoshi.tag_actions.copy_failed'));
          }
        });
    });
  }
  return { uiFotoshiIdActions };
}
