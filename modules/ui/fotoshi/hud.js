export function createFotoshiHud(context, { t, prefs }) {


  // Shared Fotoshi navigation and map key. Layer visibility belongs to iD's
  // Photo Overlays controls, rather than a second set of toggles on the map.
  const _enabledLayers = {};
  let _context;

  function uiFotoshiHud(context) {
      _context = context;
      return { enabled: enabled, update: update, toast: toast };
  }


  // A transient provider note, in the layer's own voice. Used to
  // say that the Fotoshi layers came on by themselves, so nobody wonders
  // where the orange marks came from.
  let _toastTimer;

  function toast(message) {
      const $hud = ensureDom();
      if (!$hud) return;

      const $note = $hud.selectAll('.fotoshi-toast')
          .data([message]);

      const $$note = $note.enter()
          .append('div')
          .attr('class', 'fotoshi-toast')
          .attr('role', 'status');

      $$note.merge($note)
          .text(message)
          .classed('fade-out', false);

      window.clearTimeout(_toastTimer);
      _toastTimer = window.setTimeout(() => {
          $hud.selectAll('.fotoshi-toast').classed('fade-out', true);
          _toastTimer = window.setTimeout(() => {
              $hud.selectAll('.fotoshi-toast').remove();
          }, 600);
      }, 4200);
  }


  function anyEnabled() {
      return Object.values(_enabledLayers).some(Boolean);
  }


  // Legend swatches are scaled copies of the marks drawn by
  // svg/fotoshi_places.js with the `.layer-fotoshi` styles in
  // css/60_photos.css. Keep them in step when the map symbology changes.
  const markOrange = '#FF6E00';
  const markOverture = '#3a7afb';
  const pinYellow = '#FFD400';

  function candidateSwatch(color) {
      // the map's 32px dashed rounded square with its corner plus badge
      return '<svg viewBox="0 0 26 18" width="30" height="21">' +
          '<rect x="6" y="4" width="12" height="12" rx="3" fill="var(--bg-color)" stroke="' + color + '" stroke-width="1.5" stroke-dasharray="2.6 1.9"/>' +
          '<circle cx="19" cy="4" r="3.6" fill="' + color + '"/>' +
          '<path d="M17.4,4 H20.6 M19,2.4 V5.6" stroke="#FFFFFF" stroke-width="1.1" stroke-linecap="round"/></svg>';
  }

  function swatch(kind, wireframe) {
      if (kind === 'capture') {
          return '<svg viewBox="0 0 26 18" width="30" height="21">' +
              // Keep the cone and capture dot visually centered on the same
              // line as the HUD and legend labels; the larger radius makes the
              // bearing easier to read without changing the map marker.
              '<path d="M13,11 L9,4.1 A8,8 0 0 1 17,4.1 Z" fill="' + pinYellow + '" fill-opacity="0.5" stroke="' + pinYellow + '" stroke-width="1.5" stroke-linejoin="round"/>' +
              '<circle cx="13" cy="11" r="3.4" fill="#FFB52B" stroke="#FFFFFF" stroke-width="1.4"/></svg>';
      }
      if (kind === 'osm') {
          // A mapped point keeps iD's own marker with its preset icon: the
          // tagged-vertex circle in wireframe mode, otherwise iD's pin.  A
          // generic marker icon stands in for the preset icon here.
          if (wireframe) {
              return '<svg viewBox="0 0 26 18" width="30" height="21">' +
                  '<circle cx="13" cy="9" r="8" fill="' + markOrange + '" stroke="#FFFFFF" stroke-width="1.2"/>' +
                  '<use href="#fas-map" xlink:href="#fas-map" x="9" y="5" width="8" height="8" fill="#FFFFFF" color="#FFFFFF"/></svg>';
          }
          return '<svg viewBox="0 0 26 18" width="30" height="21">' +
              '<path transform="translate(6.82,0.15) scale(0.76)" d="M 17,8 C 17,13 11,21 8.5,23.5 C 6,21 0,13 0,8 C 0,4 4,-0.5 8.5,-0.5 C 13,-0.5 17,4 17,8 z" fill="' + pinYellow + '" stroke="' + markOrange + '" stroke-width="2.4"/>' +
              // Keep the map glyph inside the pin's circular head, centered on
              // the same x-axis as the pin and above its bottom point.
              '<use href="#fas-map" xlink:href="#fas-map" x="9.75" y="3.5" width="7" height="7" fill="#333333" color="#333333"/></svg>';
      }
      if (kind === 'fotoshi') return candidateSwatch(markOrange);
      return candidateSwatch(markOverture);
  }


  function ensureDom() {
      const $overMap = _context.container().select('.over-map');
      if ($overMap.empty()) return null;

      let $hud = $overMap.select('.fotoshi-hud');
      if (!$hud.empty()) return $hud;

      $hud = $overMap
          .append('div')
          .attr('class', 'fotoshi-hud');


      // Open in full by default; the info button collapses it to just
      // itself in the corner, and the choice is remembered.
      const collapsed = prefs('fotoshi.legend') === 'collapsed';

      const $legend = $hud
          .append('div')
          .attr('class', 'fotoshi-legend')
          .classed('collapsed', collapsed);

      const $legendHeader = $legend
          .append('div')
          .attr('class', 'fotoshi-legend-header');

      $legendHeader
          .append('span')
          .attr('class', 'fotoshi-legend-title')
          .text(t('fotoshi.hud.layer'));

      $legendHeader
          .append('button')
          .attr('class', 'fotoshi-legend-info')
          .attr('type', 'button')
          .html('<svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">' +
              '<use href="#rapid-icon-minus" xlink:href="#rapid-icon-minus"/></svg>')
          .on('click', function() {
              setLegendCollapsed(!$legend.classed('collapsed'));
          });

      function setLegendCollapsed(val) {
          $legend.classed('collapsed', val);
          const label = t(val ? 'fotoshi.hud.legend_show' : 'fotoshi.hud.legend_hide');
          $legend.select('.fotoshi-legend-info')
              .attr('title', label)
              .attr('aria-label', label)
              .attr('aria-expanded', val ? 'false' : 'true')
              .select('use')
              .attr('href', val ? '#rapid-icon-info' : '#rapid-icon-minus')
              .attr('xlink:href', val ? '#rapid-icon-info' : '#rapid-icon-minus');
          prefs('fotoshi.legend', val ? 'collapsed' : null);
      }
      setLegendCollapsed(collapsed);

      const rows = [
          {
              id: 'capture',
              label: t('fotoshi.legend.capture')
          },
          {
              id: 'osm',
              label: t('fotoshi.legend.osm')
          },
          {
              id: 'fotoshi',
              label: t('fotoshi.legend.fotoshi')
          },
          {
              id: 'overture',
              label: t('fotoshi.legend.overture')
          }
      ];

      const $row = $legend.selectAll('.fotoshi-legend-row')
          .data(rows)
          .enter()
          .append('div')
          .attr('class', d => 'fotoshi-legend-row fotoshi-legend-row-' + d.id);

      $row
          .append('span')
          .attr('class', 'fotoshi-legend-swatch')
          .html(d => swatch(d.id));

      $row
          .append('span')
          .attr('class', 'fotoshi-legend-label')
          .text(d => d.label);

      return $hud;
  }


  function enabled(layerID, isEnabled) {
      _enabledLayers[layerID] = isEnabled;
      update();
  }


  function update() {
      const $hud = ensureDom();
      if (!$hud) return;

      $hud.select('.fotoshi-legend-title').text(t('fotoshi.hud.layer'));
      $hud.selectAll('.fotoshi-legend-label').text(d => t('fotoshi.legend.' + d.id));
      const label = t($hud.select('.fotoshi-legend').classed('collapsed') ? 'fotoshi.hud.legend_show' : 'fotoshi.hud.legend_hide');
      $hud.select('.fotoshi-legend-info').attr('title', label).attr('aria-label', label);

      const show = anyEnabled();
      $hud.classed('hide', !show);

      if (!show) return;

      // mapped points follow iD's wireframe toggle (W), so the swatch does too
      const wireframe = _context.container().classed('fill-wireframe');
      const $osmSwatch = $hud.select('.fotoshi-legend-row-osm .fotoshi-legend-swatch');
      if ($osmSwatch.attr('data-wireframe') !== String(wireframe)) {
          $osmSwatch
              .attr('data-wireframe', String(wireframe))
              .html(swatch('osm', wireframe));
      }
      $hud.select('.fotoshi-legend-row-fotoshi')
          .classed('emphasis', true);
  }

  return uiFotoshiHud(context);
}
