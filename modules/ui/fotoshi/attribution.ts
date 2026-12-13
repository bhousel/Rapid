import type { D3Selection } from 'd3-selection';
import type { FotoshiUIOptions, FotoshiViewerPhoto } from './types.ts';
// Hosted Fotoshi presentation; editor-owned operations are injected by the host.
export function createFotoshiAttribution({ t, svgIcon }: FotoshiUIOptions) {

  // Photo credit owns its DOM and one-shot overflow motion. User/date/logo share
  // the original-photo link; the compact license label retains its own link.
  function uiFotoshiAttribution($selection: D3Selection, image: FotoshiViewerPhoto) {
      if ($selection.empty()) return;
      const username = image.username ? '@' + String(image.username).replace(/^@/, '') : image.creator_name;
      const date = /^\d{4}-\d{2}-\d{2}/.exec(String(image.captured_at || ''));
      const text = [username, date && date[0]].filter(Boolean).join('·');
      const license = image.license ? String(image.license).replace(/-\d+(?:\.\d+)*$/, '') : '';
      $selection.classed('hide', !text && !license);

      const $track = $selection.selectAll<HTMLSpanElement, number>('.fotoshi-attribution-track').data([0]);
      const $$track = $track.enter().append('span').attr('class', 'fotoshi-attribution-track');
      const $link = $$track.append('a').attr('class', 'fotoshi-attribution-source')
          .attr('target', '_blank').attr('rel', 'noopener');
      $link.call(svgIcon('#rapid-icon-fotoshi', 'fotoshi-attribution-mark'));
      $link.select('svg').attr('aria-hidden', 'true');
      $link.append('span').attr('class', 'fotoshi-attribution-label');
      $$track.append('span').attr('class', 'fotoshi-attribution-separator').text('·');
      $$track.append('a').attr('class', 'fotoshi-attribution-license')
          .attr('target', '_blank').attr('rel', 'noopener');
      const $content = $$track.merge($track);
      $content.select('.fotoshi-attribution-source')
          .classed('hide', !text).attr('href', image.fotoshiURL || null)
          .attr('title', [image.creator_name, t('fotoshi.viewer.view_on_fotoshi')].filter(Boolean).join('·'))
          .select('.fotoshi-attribution-label').text(text);
      $content.select('.fotoshi-attribution-separator').classed('hide', !text || !license);
      $content.select('.fotoshi-attribution-license').classed('hide', !license)
          .attr('href', image.license_url || null).attr('title', image.license || null).text(license);

      const node = $selection.node();
      $selection.on('focusout.fotoshi-credit', (event: FocusEvent) => {
          if (!node.contains(event.relatedTarget)) node.scrollLeft = 0;
      });
      const key = [image.id, text, license].join('|');
      if (node._fotoshiCreditKey === key) return;
      node._fotoshiCreditKey = key;
      node.scrollLeft = 0;
      $content.classed('fotoshi-credit-overflow', false);
      // Selection normally precedes showViewer; measure after the card is visible.
      window.requestAnimationFrame(() => {
          if (!node.isConnected || node._fotoshiCreditKey !== key || !node.clientWidth) return;
          if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
          const style = window.getComputedStyle(node);
          const width = node.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
          const overflow = ($content.node()?.scrollWidth ?? 0) - width;
          if (overflow <= 1) return;
          node.style.setProperty('--fotoshi-credit-shift', -Math.ceil(overflow) + 'px');
          $content.classed('fotoshi-credit-overflow', true);
      });
  }

  return { uiFotoshiAttribution };
}
