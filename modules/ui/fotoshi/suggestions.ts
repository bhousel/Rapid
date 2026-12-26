import type { D3Selection } from 'd3-selection';
import type { OsmTags } from '../../data/types.ts';
import type { FotoshiUIOptions, FotoshiViewerPlace } from './types.ts';
import type { createFotoshiTagPanel } from './tag_panel.ts';
import { fotoshiSuggestedTags } from '../../fotoshi/suggestions.ts';

// Hosted Fotoshi presentation; editor-owned operations are injected by the host.
export function createFotoshiSuggestions({ t, uiFotoshiTagPanel }: FotoshiUIOptions & ReturnType<typeof createFotoshiTagPanel>) {

  function uiFotoshiSuggestions($selection: D3Selection, place: FotoshiViewerPlace, entity: { tags: OsmTags } | undefined, showEvidence: (ids: PhotoID[]) => void, onExit: () => void) {
      uiFotoshiTagPanel($selection, {
          placeKey: place.placeKey,
          title: t('fotoshi.suggestions.title'), buttonLabel: t('fotoshi.suggestions.button'),
          guidance: t('fotoshi.suggestions.guidance'),
          items: fotoshiSuggestedTags(place, entity).map(item => ({
              ...item,
              label: item.key === 'opening_hours'
                  ? t('fotoshi.suggestions.opening_hours')
                  : item.label?.replace(/^Possible\s+(.)/i, (_, first) => first.toUpperCase())
          })),
          entity, showEvidence, onExit
      });
  }

  return { uiFotoshiSuggestions };
}
