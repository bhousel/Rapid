import type { D3Selection } from 'd3-selection';
import type { FotoshiUIOptions, FotoshiViewerPlace } from './types.ts';
import type { FotoshiPhotoType } from '../../fotoshi/photo_types.ts';
import { select as d3_select } from 'd3-selection';

export function uiFotoshiPhotoTypes(wrap: D3Selection, place: FotoshiViewerPlace, options: FotoshiPhotoType[], selected: Set<string> | null, change: (selected: Set<string> | null) => void, empty: boolean, t: FotoshiUIOptions['t']) {
    const stage = wrap.select('.fotoshi-stage').classed('fotoshi-type-empty', empty);
    const root = stage.selectAll<HTMLDivElement, string>('.fotoshi-type-controls').data(options.length > 1 ? [place.placeKey] : [], d => d)
        .join(enter => {
            const group = enter.append('div').attr('class', 'fotoshi-type-controls');
            const button = group.append('button').attr('type', 'button').attr('class', 'fotoshi-capsule fotoshi-type-toggle')
                .attr('aria-expanded', 'false');
            button.append('svg').attr('viewBox', '0 0 16 16').attr('aria-hidden', 'true')
                .append('path').attr('d', 'M1 3h14L9.5 9v3.5l-3 1V9z');
            const panel = group.append('div').attr('class', 'fotoshi-type-panel')
                .attr('role', 'group').attr('id', 'fotoshi-type-panel').property('hidden', true);
            const header = panel.append('div').attr('class', 'fotoshi-type-header');
            header.append('strong');
            header.append('button').attr('type', 'button').attr('class', 'fotoshi-type-reset');
            panel.append('div').attr('class', 'fotoshi-type-list');
            button.attr('aria-controls', 'fotoshi-type-panel').on('click', () => {
                const open = panel.property('hidden');
                panel.property('hidden', !open);
                button.attr('aria-expanded', String(open));
            });
            return group;
        });
    const title = t('fotoshi.viewer.photo_type');
    root.select('.fotoshi-type-toggle').attr('title', title).attr('aria-label', title).classed('active', !!selected);
    const panel = root.select('.fotoshi-type-panel').attr('aria-label', title).classed('fotoshi-type-wide', options.length > 6);
    panel.select('strong').text(title);
    panel.select('.fotoshi-type-reset').text(t('fotoshi.viewer.reset_photo_types')).property('hidden', !selected)
        .on('click', () => {
            change(null);
            root.select<HTMLInputElement>('input').node()?.focus();
        });
    const rows = panel.select('.fotoshi-type-list').selectAll<HTMLLabelElement, FotoshiPhotoType>('label').data(options, d => d.id).join(enter => {
        const row = enter.append('label');
        row.append('input').attr('type', 'checkbox');
        row.append('span');
        return row;
    });
    rows.select('span').text(d => t('fotoshi.photo_types.' + d.id, { default: d.label }));
    rows.select<HTMLInputElement>('input').property('checked', d => !selected || selected.has(d.id)).on('change', function(this: HTMLInputElement) {
        const checked = new Set<string>();
        d3_select(this.closest('.fotoshi-type-panel')).selectAll<HTMLInputElement, FotoshiPhotoType>('input').each(function(this: HTMLInputElement, d) {
            if (this.checked) checked.add(d.id);
        });
        change(checked.size === options.length ? null : checked);
    });
    stage.selectAll('.fotoshi-type-empty-message').data(empty ? [0] : []).join('div')
        .attr('class', 'fotoshi-type-empty-message').attr('role', 'status').text(t('fotoshi.viewer.no_matching_photos'));
}

export function closeFotoshiPhotoTypes(wrap: D3Selection, restoreFocus = true) {
    const panel = wrap.select('.fotoshi-type-panel:not([hidden])');
    if (panel.empty()) return false;
    panel.property('hidden', true);
    const button = wrap.select<HTMLButtonElement>('.fotoshi-type-toggle').attr('aria-expanded', 'false').node();
    if (restoreFocus) button?.focus();
    return true;
}
