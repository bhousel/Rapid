import type { D3Selection } from 'd3-selection';
import type { Context } from '../../Context.ts';
import type { FotoshiUIOptions, FotoshiViewerBridge, FotoshiViewerState } from './types.ts';
import { select as d3_select } from 'd3-selection';
import { zoom as d3_zoom } from 'd3-zoom';
import { closeFotoshiPhotoTypes } from './photo_types.ts';

/**
 * Provider-owned presentation with editor operations injected by the host.
 * @param {import('./types.ts').FotoshiUIOptions} options
 */
export function createFotoshiViewer({ t, svgIcon, closeViewer }: FotoshiUIOptions) {
  /** @type {($selection: import('d3-selection').D3Selection, x: number, y: number, k: number) => void} */
  const utilSetTransform = ($selection: D3Selection, x: number, y: number, k: number) => $selection.style('transform', 'translate(' + x + 'px,' + y + 'px) scale(' + k + ')');


  // Build provider-owned viewer DOM and bind its controls. Service state remains
  // authoritative; accessors read the current image when an event fires.
  /**
   * @param {import('../../Context.ts').Context} context
   * @param {import('./types.ts').FotoshiViewerBridge} service
   * @param {import('./types.ts').FotoshiViewerState} state
   * @param {{ resetZoom: () => void, spinnerSVG: (size: number) => string: boolean }} options
   */
  function uiFotoshiViewer(context: Context, service: FotoshiViewerBridge, state: FotoshiViewerState, { resetZoom, spinnerSVG }: { resetZoom: () => void; spinnerSVG: (size: number) => string }) {
      const $wrap = context.container().select('.photoviewer').selectAll('.fotoshi-wrapper')
          .data([0]);

      // Reset clears provider data, not its mounted viewer (as with the other
      // photo services). Reuse controls and listeners instead of mounting twice.
      $wrap.attr('aria-label', t('fotoshi.viewer.dialog_label'));
      $wrap.select('.fotoshi-image').attr('alt', t('fotoshi.viewer.photo_alt'));
      $wrap.select('.fotoshi-image-unavailable').text(t('fotoshi.viewer.unavailable'));
      for (const [selector, title, label] of [
          ['.fotoshi-minimize', 'minimize', 'minimize_photo'],
          ['.fotoshi-expand', 'enlarge', 'enlarge_photo'],
          ['.fotoshi-close', 'close', 'close_photo'],
          ['.fotoshi-nav-prev', 'previous', 'previous'],
          ['.fotoshi-nav-next', 'next', 'next']
      ]) {
          $wrap.select(selector).attr('title', t('fotoshi.viewer.' + title))
              .attr('aria-label', t('fotoshi.viewer.' + label));
      }
      $wrap.select('.fotoshi-report').attr('title', t('fotoshi.viewer.report')).attr('aria-label', t('fotoshi.viewer.report'));
      $wrap.selectAll('.fotoshi-place-nav button').each(/** @this {HTMLButtonElement} */ function(this: HTMLButtonElement, _datum: unknown, index: number) {
          const label = t(index === 0 ? 'fotoshi.hud.previous_title' : 'fotoshi.hud.next_title');
          d3_select(this).attr('title', label).attr('aria-label', label);
      });
      if (!$wrap.enter().size()) return;

      const $$wrap = $wrap.enter()
          .append('div')
          .attr('class', 'photo-wrapper fotoshi-wrapper')
          .attr('role', 'dialog')
          .attr('aria-modal', 'true')
          .attr('aria-label', t('fotoshi.viewer.dialog_label'))
          .classed('hide', true);

      // photo stage: fixed 380x254 so nothing reflows while the image loads
      const $stage = $$wrap
          .append('div')
          .attr('class', 'fotoshi-stage');

      // pan/zoom frame: the zoom transform lives on a wrapper so the
      // photo reveal animation on the img itself is untouched
      const $frame = $stage
          .append('div')
          .attr('class', 'fotoshi-photo-frame');

      const $zoom = $frame
          .append('div')
          .attr('class', 'fotoshi-zoom');

      // the cached thumbnail, blurred, until the full photo arrives
      $zoom
          .append('img')
          .attr('class', 'fotoshi-image-preview hide')
          .attr('alt', '')
          .attr('aria-hidden', 'true')
          .attr('draggable', 'false');

      $zoom
          .append('img')
          .attr('class', 'fotoshi-image')
          .attr('alt', t('fotoshi.viewer.photo_alt'))
          .attr('draggable', 'false')
          .on('load', /** @this {HTMLImageElement} */ function(this: HTMLImageElement) {
              d3_select(this).classed('fotoshi-revealed', true);
              $stage.select('.fotoshi-stage-spinner').classed('hide', true);
              $stage.select('.fotoshi-image-preview').classed('faded', true);
          })
          .on('error', /** @this {HTMLImageElement} */ function(this: HTMLImageElement) {
              // a derivative the CDN does not have: fall back to the
              // size the API handed us
              const node = d3_select(this);
              const full = state.selectedImage && state.selectedImage.displayURL;
              if (full && node.attr('src') !== full) {
                  node.attr('src', full);
              } else {
                  $stage.select('.fotoshi-stage-spinner').classed('hide', true);
              }
          });

      $stage
          .append('div')
          .attr('class', 'fotoshi-stage-spinner hide')
          .html(spinnerSVG(36));

      state.photoFrame = $frame;
      state.photoZoom = d3_zoom<HTMLDivElement, number>()
          .scaleExtent([1, 8])
          .on('start', () => $frame.classed('grabbing', true))
          .on('end', () => $frame.classed('grabbing', false))
          .on('zoom', (d3_event) => {
              const t = d3_event.transform;
              $zoom.call(utilSetTransform, t.x, t.y, t.k);
              $frame.classed('zoomed', t.k > 1.01);
              // magnifying a signpost deserves the full-size photo
              if (t.k > 1.5 && state.selectedImage) service.upgradeStageImage();
          });
      $frame.call(state.photoZoom);


      $stage
          .append('div')
          .attr('class', 'fotoshi-image-unavailable hide')
          .text(t('fotoshi.viewer.unavailable'));

      $stage
          .append('button')
          .attr('class', 'fotoshi-capsule fotoshi-minimize')
          .attr('title', t('fotoshi.viewer.minimize'))
          .attr('aria-label', t('fotoshi.viewer.minimize_photo'))
          .on('click', () => {
              context.container().select('.photoviewer')
                  .classed('fotoshi-expanded', false);
              resetZoom();
          })
          .call(svgIcon('#rapid-icon-collapse-screen'));

      $stage
          .append('button')
          .attr('class', 'fotoshi-capsule fotoshi-expand')
          .attr('title', t('fotoshi.viewer.enlarge'))
          .attr('aria-label', t('fotoshi.viewer.enlarge_photo'))
          .on('click', () => {
              context.container().select('.photoviewer')
                  .classed('fotoshi-expanded', true);
              resetZoom();
              service.upgradeStageImage();
          })
          .call(svgIcon('#rapid-icon-full-screen'));

      $stage
          .append('button')
          .attr('class', 'fotoshi-capsule fotoshi-close')
          .attr('title', t('fotoshi.viewer.close'))
          .attr('aria-label', t('fotoshi.viewer.close_photo'))
          .on('click', () => {
              closeViewer();
          })
          .call(svgIcon('#rapid-icon-close'));

      $stage
          .append('button')
          .attr('class', 'fotoshi-capsule fotoshi-nav fotoshi-nav-prev hide')
          .attr('title', t('fotoshi.viewer.previous'))
          .attr('aria-label', t('fotoshi.viewer.previous'))
          .html('<svg viewBox="0 0 16 16" width="16" height="16" fill="none"><path d="M10.5 3 L5.5 8 L10.5 13" stroke="#FFFFFF" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>')
          .on('click', () => service.stepPhoto(context, -1));

      $stage
          .append('button')
          .attr('class', 'fotoshi-capsule fotoshi-nav fotoshi-nav-next hide')
          .attr('title', t('fotoshi.viewer.next'))
          .attr('aria-label', t('fotoshi.viewer.next'))
          .html('<svg viewBox="0 0 16 16" width="16" height="16" fill="none"><path d="M5.5 3 L10.5 8 L5.5 13" stroke="#FFFFFF" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>')
          .on('click', () => service.stepPhoto(context, 1));

      // arrow keys step photos while the viewer is open; captured ahead
      // of iD's map-panning bindings, and ignored while typing
      if (!state.photoKeysBound) {
          state.photoKeysBound = true;
          document.addEventListener('pointerdown', event => {
              if (state.isViewerOpen && event.target instanceof Element && !event.target.closest('.fotoshi-type-controls')) {
                  closeFotoshiPhotoTypes(context.container(), false);
              }
          }, true);
          document.addEventListener('keydown', (e) => {
              if (!state.isViewerOpen) return;
              if (/^(draw-|add-)/.test(context.mode?.id || '')) return;
              if (e.key === 'Escape' && state.photoOcr?.cancel()) {
                  e.preventDefault(); e.stopPropagation(); return;
              }
              if (e.key === 'Escape' && closeFotoshiPhotoTypes(context.container())) {
                  e.preventDefault(); e.stopPropagation(); return;
              }
              if (e.metaKey || e.ctrlKey || e.altKey) return;
              const t = e.target instanceof HTMLElement ? e.target : null;
              if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)) return;

              if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  closeViewer();
                  return;
              }

              if (e.key === 'Tab') {
                  const dialog = context.container().select('.photoviewer .fotoshi-wrapper').node();
                  const focusable = dialog instanceof HTMLElement && Array.from(dialog.querySelectorAll('button:not([disabled]), input:not([disabled]), textarea:not([hidden]), a[href], [tabindex]:not([tabindex="-1"])')).filter(el => el instanceof HTMLElement && el.getClientRects().length);
                  if (focusable && focusable.length) {
                      const first = focusable[0];
                      const last = focusable[focusable.length - 1];
                      if (e.shiftKey && document.activeElement === first && last instanceof HTMLElement) {
                          e.preventDefault();
                          last.focus();
                      } else if (!e.shiftKey && document.activeElement === last && first instanceof HTMLElement) {
                          e.preventDefault();
                          first.focus();
                      }
                  }
                  return;
              }

              if (e.shiftKey) return;
              if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
              const photos = context.systems.photos;
              if (photos?.arrowKeysMoveSelection?.() && !$$wrap.node()?.contains(document.activeElement)) return;
              e.preventDefault();
              e.stopPropagation();
              service.stepPhoto(context, e.key === 'ArrowLeft' ? -1 : 1);
          }, true);
      }

      $stage
          .append('div')
          .attr('class', 'fotoshi-filmstrip');

      $stage
          .append('div')
          .attr('class', 'fotoshi-capsule fotoshi-attribution');

      // Optional editor tools mount beside the core photo controls. A photo-only
      // provider can omit this hook and retains viewing/navigation/attribution.
      service.mountViewerTools?.(context, $$wrap, $stage, state);

  }

  return { uiFotoshiViewer };
}
