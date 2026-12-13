import { select as d3_select } from 'd3-selection';

// Hosted Fotoshi presentation; editor-owned operations are injected by the host.
export function createFotoshiTagPanel({ t, svgIcon }) {

  const icons = { add: '#rapid-icon-plus', replace: '#fas-right-left', copy: '#rapid-operation-copy', applied: '#rapid-icon-apply' };

  function fotoshiTagActionState(item, entity) {
      if (item.reference || !entity) return 'copy';
      const current = entity.tags[item.key];
      return current === item.value ? 'applied' : current ? 'replace' : 'add';
  }

  // One action implementation for both sources: state, icon, accessibility,
  // clipboard feedback and disabled/applied behavior cannot drift independently.
  function uiFotoshiTagAction($button, item, { entity, accept, status, icon, copyMessage }) {
      const state = fotoshiTagActionState(item, entity);
      const label = t(state === 'copy' ? 'icons.copy' : 'fotoshi.tag_actions.' + state);
      $button.attr('type', 'button').attr('data-state', state)
          .attr('title', label).attr('aria-label', label)
          .property('disabled', state === 'applied')
          .on('click', async () => {
              if (state === 'applied') return;
              if (state !== 'copy') { accept(item.key, item.value); return; }
              try {
                  await navigator.clipboard.writeText(item.reference ? item.value : item.key + '=' + item.value);
                  status.text(copyMessage || t('fotoshi.tag_actions.copied'));
                if (copyMessage) {
                    const node = status.node();
                    window.clearTimeout(node._fotoshiCopyTimer);
                    node._fotoshiCopyTimer = window.setTimeout(() => status.text(''), 2000);
                }
              } catch {
                  status.text(t('fotoshi.tag_actions.copy_failed'));
              }
          });
      $button.call(svgIcon(icon || icons[state]));
  }

  function renderCards($list, items, options) {
      const $cards = $list.selectAll('.fotoshi-tag-card').data(items, d => d.id || d.key);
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
      $top.append('button').attr('class', 'fotoshi-tag-action');
      const $merged = $$enter.merge($cards);
      $merged.select('.fotoshi-tag-label').text(d => d.label || d.key);
      $merged.select('.fotoshi-tag-separator').text(d => d.label ? ': ' : '=');
      $merged.select('.fotoshi-tag-value').text(d => d.value).attr('title', d => d.value);
      $merged.select('.fotoshi-tag-current').property('hidden', d => fotoshiTagActionState(d, options.entity) !== 'replace');
      $merged.select('.fotoshi-tag-current strong').text(t('fotoshi.tag_actions.current') + ': ');
      $merged.select('.fotoshi-tag-current span').text(d => options.entity?.tags[d.key] || '');
      $merged.each(function(item) {
          const $card = d3_select(this);
          const $action = $card.select('.fotoshi-tag-action').property('hidden', !!item.review_only)
              .style('display', item.review_only ? 'none' : null);
          if (!item.review_only) uiFotoshiTagAction($action, item, options);
      });
      $merged.select('.fotoshi-tag-evidence-toggle')
          .property('hidden', d => !d.evidence?.length)
          .attr('title', d => t('fotoshi.suggestions.view_photo') + ' (' + (d.evidence?.length || 0) + ')')
          .attr('aria-label', d => t('fotoshi.suggestions.view_photo') + ' (' + (d.evidence?.length || 0) + ')')
          .on('click', (event, item) => options.showEvidence?.(item.evidence.map(e => e.photo_id)))
          .select('span').text(d => d.evidence?.length || '');
  }

  // Both providers supply only their data/labels and callbacks. Panel lifecycle,
  // mutual exclusion, tag cards, icons, status and focus handling are shared.
  function uiFotoshiTagPanel($selection, { source, placeKey, title, buttonLabel, guidance, items, entity, accept, showEvidence, onExit }) {
      const $footer = $selection.select('.fotoshi-viewer-footer');
      const $host = $footer.empty() ? $selection : $footer;
      const $roots = $host.selectAll('.fotoshi-tag-panel[data-source=' + source + ']')
          .data(items.length ? [placeKey] : [], d => d);
      $roots.exit().remove();
      function syncBody() {
          $selection.classed('fotoshi-reviewing-tags', !$selection.selectAll('.fotoshi-tag-panel[data-open=true]').empty());
      }
      if (!items.length) { syncBody(); return; }
      const $$enter = $roots.enter().append('div').attr('class', 'fotoshi-tag-panel').attr('data-source', source).attr('data-open', 'false');
      $$enter.append('button').attr('type', 'button').attr('class', 'fotoshi-tag-panel-open').call(svgIcon('#rapid-icon-plus')).append('span');
      const $panel = $$enter.append('div').attr('class', 'fotoshi-tag-panel-body').attr('role', 'region').property('hidden', true);
      const $header = $panel.append('div').attr('class', 'fotoshi-tag-panel-header');
      $header.append('button').attr('type', 'button').attr('class', 'fotoshi-tag-panel-back').call(svgIcon('#rapid-icon-backward')).append('span');
      $header.append('p').attr('class', 'fotoshi-tag-guidance');
      $panel.append('div').attr('class', 'fotoshi-tag-list');
      $panel.append('div').attr('class', 'fotoshi-tag-status').attr('role', 'status');
      const $root = $$enter.merge($roots);
      const $body = $root.select('.fotoshi-tag-panel-body').attr('aria-label', title);
      $root.select('.fotoshi-tag-panel-open').attr('title', title).attr('aria-expanded', $root.attr('data-open')).select('span').text(buttonLabel || title);
      $body.select('.fotoshi-tag-panel-back span').text(title);
      $body.select('.fotoshi-tag-guidance').attr('title', source === 'suggestions' ? guidance : null).text(guidance);
      function show(open) {
          onExit?.();
          if (open) {
              $selection.selectAll('.fotoshi-tag-panel').attr('data-open', 'false');
              $selection.selectAll('.fotoshi-tag-panel-body').property('hidden', true);
              $selection.selectAll('.fotoshi-tag-panel-open').attr('aria-expanded', 'false');
          }
          $root.attr('data-open', String(open));
          $body.property('hidden', !open);
          $root.select('.fotoshi-tag-panel-open').attr('aria-expanded', String(open));
          syncBody();
          $selection.node().scrollTop = 0;
          $root.select(open ? '.fotoshi-tag-panel-back' : '.fotoshi-tag-panel-open').node().focus();
      }
      $root.select('.fotoshi-tag-panel-open').on('click', () => show(true));
      $root.select('.fotoshi-tag-panel-back').on('click', () => show(false));
      syncBody();
      renderCards($body.select('.fotoshi-tag-list'), items, { entity, accept, showEvidence, status: $body.select('.fotoshi-tag-status') });
  }

  return { uiFotoshiTagPanel, uiFotoshiTagAction };
}
