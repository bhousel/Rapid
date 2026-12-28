import { UiPane } from '../UiPane.ts';
import { UiSectionDateFilters } from '../sections/UiSectionDateFilters.ts';
import { UiSectionFilters } from '../sections/UiSectionFilters.ts';
import { UiSectionLayerFilters } from '../sections/UiSectionLayerFilters.ts';

import type { Context } from '../../Context.ts';


export class UiPaneFilters extends UiPane {
  public constructor(context: Context) {
    super(context, 'filters');

    const l10n = context.systems.l10n!;

    this.key = l10n.t('shortcuts.command.toggle_filters.key');
    this.label = l10n.t('filters.title');
    this.description = l10n.t('filters.description');
    this.iconName = 'fas-filter';
    this.sections = [
      new UiSectionFilters(context),
      new UiSectionLayerFilters(context),
      new UiSectionDateFilters(context)
    ];
  }
}
