import { UiPane } from '../UiPane.ts';

import { UiSectionDataLayers } from '../sections/UiSectionDataLayers.ts';
import { UiSectionMapStyleOptions } from '../sections/UiSectionMapStyleOptions.ts';
import { UiSectionPhotoOverlays } from '../sections/UiSectionPhotoOverlays.ts';

import type { Context } from '../../Context.ts';


export class UiPaneLayers extends UiPane {
  public constructor(context: Context) {
    super(context, 'layers');

    const l10n = context.systems.l10n!;

    this.key = l10n.t('shortcuts.command.toggle_layers.key');
    this.label = l10n.t('layers.title');
    this.description = l10n.t('layers.description');
    this.iconName = 'fas-layer-group';
    this.sections = [
      new UiSectionDataLayers(context),
      new UiSectionPhotoOverlays(context),
      new UiSectionMapStyleOptions(context)
    ];
  }
}
