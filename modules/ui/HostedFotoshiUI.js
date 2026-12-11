import { createFotoshiViewer } from './fotoshi/viewer.js';
import { createFotoshiFilmstrip } from './fotoshi/filmstrip.js';
import { createFotoshiAttribution } from './fotoshi/attribution.js';
import { createFotoshiTagPanel } from './fotoshi/tag_panel.js';
import { createFotoshiIdActions } from './fotoshi/id_actions.ts';
import { createFotoshiSuggestions } from './fotoshi/suggestions.js';
import { createFotoshiMappingCard } from './fotoshi/mapping_card.js';

/**
 * Compose provider components with instance-local localization and native callbacks.
 * @param {import('./fotoshi/types.ts').FotoshiUIOptions} options
 */
export function createHostedFotoshiUI(options) {
  const panel = createFotoshiTagPanel(options);
  return {
    ...createFotoshiViewer(options), ...createFotoshiFilmstrip(options),
    ...createFotoshiAttribution(options), ...panel,
    ...createFotoshiIdActions(options),
    ...createFotoshiSuggestions({ ...options, ...panel }),
    ...createFotoshiMappingCard(options)
  };
}
