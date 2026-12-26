import type { D3Selection } from 'd3-selection';
import type { FotoshiSuggestion } from '../../fotoshi/suggestions.ts';
import type { OsmTags } from '../../data/types.ts';
import type { FotoshiUIOptions } from './types.ts';

interface PanelOptions {
  placeKey: string;
  title: string;
  buttonLabel: string;
  guidance: string;
  items: FotoshiSuggestion[];
  entity?: { tags: OsmTags };
  showEvidence: (ids: PhotoID[]) => void;
  onExit: () => void;
}

export function createFotoshiTagPanel({ t, svgIcon }: FotoshiUIOptions) {
  function renderCards($list: D3Selection, items: FotoshiSuggestion[], options: PanelOptions) {
      const $cards = $list.selectAll<HTMLDivElement, FotoshiSuggestion>('.fotoshi-tag-card').data(items, d => d.key);
      $cards.exit().remove();
      const $$enter = $cards.enter().append('div').attr('class', 'fotoshi-tag-card');
      const $top = $$enter.append('div').attr('class', 'fotoshi-tag-top');
      const $text = $top.append('div').attr('class', 'fotoshi-tag-text');
      $text.append('div').attr('class', 'fotoshi-tag-label');
      $text.append('span').attr('class', 'fotoshi-tag-separator');
      $text.append('span').attr('class', 'fotoshi-tag-value');
      const current = $text.append('div').attr('class', 'fotoshi-tag-current');
      current.append('strong');
      current.append('span');
      $top.append('button').attr('class', 'fotoshi-tag-evidence-toggle').attr('type', 'button').call(svgIcon('#fas-camera-retro')).append('span');
      const $merged = $$enter.merge($cards);
      $merged.select('.fotoshi-tag-label').text(d => d.label || d.key);
      $merged.select('.fotoshi-tag-separator').text(d => d.label ? ': ' : '=');
      $merged.select('.fotoshi-tag-value').text(d => d.value).attr('title', d => d.value);
      $merged.select('.fotoshi-tag-current').property('hidden', d => !options.entity?.tags[d.key] || options.entity.tags[d.key] === d.value);
      $merged.select('.fotoshi-tag-current strong').text(t('fotoshi.tag_actions.current') + ': ');
      $merged.select('.fotoshi-tag-current span').text(d => options.entity?.tags[d.key] || '');
      $merged.select<HTMLButtonElement>('.fotoshi-tag-evidence-toggle')
          .property('hidden', d => !d.evidence?.length)
          .attr('title', d => t('fotoshi.suggestions.view_photo') + ' (' + (d.evidence?.length || 0) + ')')
          .attr('aria-label', d => t('fotoshi.suggestions.view_photo') + ' (' + (d.evidence?.length || 0) + ')')
          .on('click', (_event: MouseEvent, item: FotoshiSuggestion) => options.showEvidence(item.evidence.map(e => e.photo_id)))
          .select('span').text(d => d.evidence?.length || '');
  }

  function uiFotoshiTagPanel($selection: D3Selection, options: PanelOptions) {
      const { placeKey, title, buttonLabel, guidance, items, onExit } = options;
      const $host = $selection.select('.fotoshi-viewer-footer');
      const $roots = $host.selectAll<HTMLDivElement, string>('.fotoshi-tag-panel')
          .data(items.length ? [placeKey] : [], d => d);
      $roots.exit().remove();
      if (!items.length) { $selection.classed('fotoshi-reviewing-tags', false); return; }
      const $$enter = $roots.enter().append('div').attr('class', 'fotoshi-tag-panel').attr('data-source', 'suggestions').attr('data-open', 'false');
      $$enter.append('button').attr('type', 'button').attr('class', 'fotoshi-tag-panel-open').call(svgIcon('#rapid-icon-plus')).append('span');
      const $panel = $$enter.append('div').attr('class', 'fotoshi-tag-panel-body').attr('role', 'region').property('hidden', true);
      const $header = $panel.append('div').attr('class', 'fotoshi-tag-panel-header');
      $header.append('button').attr('type', 'button').attr('class', 'fotoshi-tag-panel-back').call(svgIcon('#rapid-icon-backward')).append('span');
      $header.append('p').attr('class', 'fotoshi-tag-guidance');
      $panel.append('div').attr('class', 'fotoshi-tag-list');
      const $root = $$enter.merge($roots);
      const $body = $root.select('.fotoshi-tag-panel-body').attr('aria-label', title);
      $root.select('.fotoshi-tag-panel-open').attr('title', title).attr('aria-expanded', $root.attr('data-open')).select('span').text(buttonLabel || title);
      $body.select('.fotoshi-tag-panel-back span').text(title);
      $body.select('.fotoshi-tag-guidance').attr('title', guidance).text(guidance);
      function show(open: boolean) {
          onExit();
          $root.attr('data-open', String(open));
          $body.property('hidden', !open);
          $root.select('.fotoshi-tag-panel-open').attr('aria-expanded', String(open));
          $selection.classed('fotoshi-reviewing-tags', open);
          $selection.node().scrollTop = 0;
          $root.select<HTMLButtonElement>(open ? '.fotoshi-tag-panel-back' : '.fotoshi-tag-panel-open').node()?.focus();
      }
      $root.select('.fotoshi-tag-panel-open').on('click', () => show(true));
      $root.select('.fotoshi-tag-panel-back').on('click', () => show(false));
      $selection.classed('fotoshi-reviewing-tags', $root.attr('data-open') === 'true');
      renderCards($body.select('.fotoshi-tag-list'), items, options);
  }

  return { uiFotoshiTagPanel };
}
