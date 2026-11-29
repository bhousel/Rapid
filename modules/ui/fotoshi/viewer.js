import { select as d3_select } from 'd3-selection';
import { zoom as d3_zoom } from 'd3-zoom';

// Hosted Fotoshi presentation; editor-owned operations are injected by the host.
export function createFotoshiViewer({ t, svgIcon, closeViewer }) {
const utilSetTransform = (selection, x, y, k) => selection.style('transform', 'translate(' + x + 'px,' + y + 'px) scale(' + k + ')');


// Build provider-owned viewer DOM and bind its controls. Service state remains
// authoritative; accessors read the current image when an event fires.
function uiFotoshiViewer(context, service, state, { resetZoom, spinnerSVG, isFotoshiPreview }) {
    const wrap = context.container().select('.photoviewer').selectAll('.fotoshi-wrapper')
        .data([0]);

    // Reset clears provider data, not its mounted viewer (as with the other
    // photo services). Reuse controls and listeners instead of mounting twice.
    if (!wrap.enter().size()) return;

    const wrapEnter = wrap.enter()
        .append('div')
        .attr('class', 'photo-wrapper fotoshi-wrapper')
        .attr('role', 'dialog')
        .attr('aria-modal', 'true')
        .attr('aria-label', t('fotoshi.viewer.dialog_label'))
        .classed('hide', true);

    // photo stage: fixed 380x254 so nothing reflows while the image loads
    const stage = wrapEnter
        .append('div')
        .attr('class', 'fotoshi-stage');

    // pan/zoom frame: the zoom transform lives on a wrapper so the
    // photo reveal animation on the img itself is untouched
    const frame = stage
        .append('div')
        .attr('class', 'fotoshi-photo-frame');

    const zoomEl = frame
        .append('div')
        .attr('class', 'fotoshi-zoom');

    // the cached thumbnail, blurred, until the full photo arrives
    zoomEl
        .append('img')
        .attr('class', 'fotoshi-image-preview hide')
        .attr('alt', '')
        .attr('aria-hidden', 'true')
        .attr('draggable', 'false');

    zoomEl
        .append('img')
        .attr('class', 'fotoshi-image')
        .attr('alt', t('fotoshi.viewer.photo_alt'))
        .attr('draggable', 'false')
        .on('load', function() {
            d3_select(this).classed('fotoshi-revealed', true);
            stage.select('.fotoshi-stage-spinner').classed('hide', true);
            stage.select('.fotoshi-image-preview').classed('faded', true);
        })
        .on('error', function() {
            // a derivative the CDN does not have: fall back to the
            // size the API handed us
            const node = d3_select(this);
            const full = state.selectedImage && state.selectedImage.displayURL;
            if (full && node.attr('src') !== full) {
                node.attr('src', full);
            } else {
                stage.select('.fotoshi-stage-spinner').classed('hide', true);
            }
        });

    stage
        .append('div')
        .attr('class', 'fotoshi-stage-spinner hide')
        .html(spinnerSVG(36));

    state.photoFrame = frame;
    state.photoZoom = d3_zoom()
        .scaleExtent([1, 8])
        .on('start', () => frame.classed('grabbing', true))
        .on('end', () => frame.classed('grabbing', false))
        .on('zoom', (d3_event) => {
            const t = d3_event.transform;
            zoomEl.call(utilSetTransform, t.x, t.y, t.k);
            frame.classed('zoomed', t.k > 1.01);
            // magnifying a signpost deserves the full-size photo
            if (t.k > 1.5 && state.selectedImage) service.upgradeStageImage(context);
        });
    frame.call(state.photoZoom);


    stage
        .append('div')
        .attr('class', 'fotoshi-image-unavailable hide')
        .text(t('fotoshi.viewer.unavailable'));

    stage
        .append('button')
        .attr('class', 'fotoshi-capsule fotoshi-minimize')
        .attr('title', t('fotoshi.viewer.minimize'))
        .attr('aria-label', t('fotoshi.viewer.minimize_photo'))
        .on('click', () => {
            context.container().select('.photoviewer')
                .classed('fotoshi-expanded', false);
            resetZoom();
        })
        .call(svgIcon('#iD-icon-collapse-screen'));

    stage
        .append('button')
        .attr('class', 'fotoshi-capsule fotoshi-expand')
        .attr('title', t('fotoshi.viewer.enlarge'))
        .attr('aria-label', t('fotoshi.viewer.enlarge_photo'))
        .on('click', () => {
            context.container().select('.photoviewer')
                .classed('fotoshi-expanded', true);
            resetZoom();
            service.upgradeStageImage(context);
        })
        .call(svgIcon('#iD-icon-full-screen'));

    stage
        .append('button')
        .attr('class', 'fotoshi-capsule fotoshi-close')
        .attr('title', t('fotoshi.viewer.close'))
        .attr('aria-label', t('fotoshi.viewer.close_photo'))
        .on('click', () => {
            closeViewer();
        })
        .call(svgIcon('#iD-icon-close'));

    stage
        .append('button')
        .attr('class', 'fotoshi-capsule fotoshi-nav fotoshi-nav-prev hide')
        .attr('title', t('fotoshi.viewer.previous'))
        .attr('aria-label', t('fotoshi.viewer.previous'))
        .html('<svg viewBox="0 0 16 16" width="16" height="16" fill="none"><path d="M10.5 3 L5.5 8 L10.5 13" stroke="#FFFFFF" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>')
        .on('click', () => service.stepPhoto(context, -1));

    stage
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
        document.addEventListener('keydown', (e) => {
            if (!state.isViewerOpen) return;
            if (/^(draw-|add-)/.test(context.mode?.id || '')) return;
            if (e.key === 'Escape' && state.photoOcr?.cancel()) {
                e.preventDefault(); e.stopPropagation(); return;
            }
            if (e.metaKey || e.ctrlKey || e.altKey) return;
            const t = e.target;
            if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)) return;

            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                service.hideViewer(context);
                return;
            }

            if (e.key === 'Tab') {
                const dialog = context.container().select('.photoviewer .fotoshi-wrapper').node();
                const focusable = dialog && Array.from(dialog.querySelectorAll('button:not([disabled]), textarea:not([hidden]), a[href], [tabindex]:not([tabindex="-1"])'));
                if (focusable && focusable.length) {
                    const first = focusable[0];
                    const last = focusable[focusable.length - 1];
                    if (e.shiftKey && document.activeElement === first) {
                        e.preventDefault();
                        last.focus();
                    } else if (!e.shiftKey && document.activeElement === last) {
                        e.preventDefault();
                        first.focus();
                    }
                }
                return;
            }

            if (e.shiftKey) return;
            if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
            const photos = context.systems.photos;
            if (photos.arrowKeysMoveSelection?.() && !wrapEnter.node().contains(document.activeElement)) return;
            e.preventDefault();
            e.stopPropagation();
            service.stepPhoto(context, e.key === 'ArrowLeft' ? -1 : 1);
        }, true);
    }

    stage
        .append('div')
        .attr('class', 'fotoshi-filmstrip');

    stage
        .append('div')
        .attr('class', 'fotoshi-capsule fotoshi-attribution');

    // Optional editor tools mount beside the core photo controls. A photo-only
    // provider can omit this hook and retains viewing/navigation/attribution.
    service.mountViewerTools?.(context, wrapEnter, stage, state, { isFotoshiPreview });

}

return { uiFotoshiViewer };
}
