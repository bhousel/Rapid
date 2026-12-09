

// Hosted Fotoshi presentation; editor-owned operations are injected by the host.
export function createFotoshiFilmstrip({ t }) {


  // Photo navigation only: no OSM editing or source-tag actions.
  function uiFotoshiFilmstrip($wrap, image, onSelect, images = image.place.images) {
      const $cells = $wrap.select('.fotoshi-filmstrip').selectAll('.fotoshi-cell')
          .data(images.length > 1 ? images : [], d => d.id);

      $cells.exit()
          .remove();

      $cells.enter()
          .append('button')
          .attr('class', 'fotoshi-cell')
          .attr('type', 'button')
          .attr('aria-label', d => t('fotoshi.viewer.photo_number', { number: images.indexOf(d) + 1 }))
          .on('click', (d3_event, d) => onSelect(d.id))
          .append('img')
          .attr('alt', '').attr('loading', 'lazy')
          .attr('src', d => d.thumbnailURL || d.displayURL);

      $wrap.select('.fotoshi-filmstrip').selectAll('.fotoshi-cell')
          .attr('aria-label', d => t('fotoshi.viewer.photo_number', { number: images.indexOf(d) + 1 }))
          .classed('active', d => d.id === image.id)
          .attr('aria-current', d => d.id === image.id ? 'true' : null);

      // Coalesce centering after this frame's DOM updates. Measuring scrollWidth
      // inside the arrow handler forced synchronous layout on every photo change.
      const strip = $wrap.select('.fotoshi-filmstrip').node();
      if (strip) {
          if (strip._fotoshiCenterFrame) window.cancelAnimationFrame(strip._fotoshiCenterFrame);
          strip._fotoshiCenterFrame = window.requestAnimationFrame(() => {
              strip._fotoshiCenterFrame = null;
              if (!strip.isConnected) return;
              const overflowing = strip.scrollWidth > strip.clientWidth + 1;
              strip.classList.toggle('scrollable', overflowing);
              const active = strip.querySelector('.fotoshi-cell.active');
              if (active && overflowing) {
                  strip.scrollLeft = Math.max(0, active.offsetLeft - (strip.clientWidth - active.offsetWidth) / 2);
              }
          });
      }
  }

  return { uiFotoshiFilmstrip };
}
