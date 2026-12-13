import type { D3Selection } from 'd3-selection';
import type { Context } from '../../Context.ts';
import type { FotoshiUIOptions } from './types.ts';
import { select as d3_select } from 'd3-selection';

// Legend swatches are scaled copies of the marks drawn by
// svg/fotoshi_places.js with the `.layer-fotoshi` styles in
// css/60_photos.css. Keep them in step when the map symbology changes.
const markOrange = '#FF6E00';
const markOverture = '#3a7afb';
const pinYellow = '#FFD400';

function candidateSwatch(color: string) {
    // the map's 32px dashed rounded square with its corner plus badge
    return '<svg viewBox="0 0 26 18" width="30" height="21">' +
        '<rect x="6" y="4" width="12" height="12" rx="3" fill="var(--bg-color)" stroke="' + color + '" stroke-width="1.5" stroke-dasharray="2.6 1.9"/>' +
        '<circle cx="19" cy="4" r="3.6" fill="' + color + '"/>' +
        '<path d="M17.4,4 H20.6 M19,2.4 V5.6" stroke="#FFFFFF" stroke-width="1.1" stroke-linecap="round"/></svg>';
}

function swatch(kind: string, wireframe: boolean) {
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

export function uiFotoshiLegend(footer: D3Selection, body: D3Selection, context: Context, t: FotoshiUIOptions['t']) {
    const info = footer.append('button')
        .attr('type', 'button')
        .attr('class', 'fotoshi-legend-info')
        .attr('aria-expanded', 'false')
        .attr('title', t('fotoshi.hud.legend_show'))
        .attr('aria-label', t('fotoshi.hud.legend_show'))
        .html('<svg viewBox="0 0 20 20" aria-hidden="true"><use href="#rapid-icon-info"/></svg>');
    const wrapper = d3_select(body.node().parentNode);
    const legend = wrapper.append('div').attr('class', 'fotoshi-legend').property('hidden', true);
    legend.append('div').attr('class', 'fotoshi-legend-header');
    const rows = legend.selectAll('.fotoshi-legend-row')
        .data(['capture', 'osm', 'fotoshi', 'overture']).enter()
        .append('div').attr('class', 'fotoshi-legend-row');
    rows.append('span').attr('class', 'fotoshi-legend-swatch');
    rows.append('span').attr('class', 'fotoshi-legend-label');

    info.on('click', () => {
        const open = legend.property('hidden');
        const label = t(open ? 'fotoshi.hud.legend_hide' : 'fotoshi.hud.legend_show');
        info.attr('aria-expanded', String(open)).attr('title', label).attr('aria-label', label);
        legend.property('hidden', !open);
        if (!open) return;
        const bottom = wrapper.node()!.getBoundingClientRect().bottom - footer.node().getBoundingClientRect().top;
        legend.style('--fotoshi-legend-bottom', (bottom + 4) + 'px');
        const wireframe = context.container().classed('fill-wireframe');
        legend.select('.fotoshi-legend-header').text(t('fotoshi.hud.layer'));
        rows.select('.fotoshi-legend-swatch').html(kind => swatch(kind, wireframe));
        rows.select('.fotoshi-legend-label').text(kind => t('fotoshi.legend.' + kind));
    });
}
