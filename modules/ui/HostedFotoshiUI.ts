import type { FotoshiUIOptions } from './fotoshi/types.ts';
import { createFotoshiViewer } from './fotoshi/viewer.ts';
import { createFotoshiFilmstrip } from './fotoshi/filmstrip.ts';
import { createFotoshiAttribution } from './fotoshi/attribution.ts';
import { createFotoshiTagPanel } from './fotoshi/tag_panel.ts';
import { createFotoshiIdActions } from './fotoshi/id_actions.ts';
import { createFotoshiSuggestions } from './fotoshi/suggestions.ts';
import { createFotoshiMappingCard } from './fotoshi/mapping_card.ts';

/**
 * Compose provider components with instance-local localization and native callbacks.
 */
export function createHostedFotoshiUI(options: FotoshiUIOptions) {
  const panel = createFotoshiTagPanel(options);
  return {
    ...createFotoshiViewer(options), ...createFotoshiFilmstrip(options),
    ...createFotoshiAttribution(options), ...panel,
    ...createFotoshiIdActions(options),
    ...createFotoshiSuggestions({ ...options, ...panel }),
    ...createFotoshiMappingCard(options)
  };
}
