import { createFotoshiViewer } from './fotoshi/viewer.js';
import { createFotoshiFilmstrip } from './fotoshi/filmstrip.js';
import { createFotoshiAttribution } from './fotoshi/attribution.js';
import { createFotoshiTagPanel } from './fotoshi/tag_panel.js';
import { createFotoshiIdActions } from './fotoshi/id_actions.js';
import { createFotoshiSuggestions } from './fotoshi/suggestions.js';
import { createFotoshiOverture } from './fotoshi/overture.js';
import { createFotoshiMappingCard } from './fotoshi/mapping_card.js';

/** Compose the hosted components with instance-local localization and native editor callbacks. */
export function createHostedFotoshiUI(options) {
  const panel = createFotoshiTagPanel(options);
  return {
    ...createFotoshiViewer(options), ...createFotoshiFilmstrip(options),
    ...createFotoshiAttribution(options), ...panel,
    ...createFotoshiIdActions({ ...options, ...panel }),
    ...createFotoshiSuggestions({ ...options, ...panel }),
    ...createFotoshiOverture({ ...options, ...panel }),
    ...createFotoshiMappingCard(options)
  };
}
