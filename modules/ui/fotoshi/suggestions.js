import { fotoshiSuggestedTags } from '../../fotoshi/suggestions.js';

// Hosted Fotoshi presentation; editor-owned operations are injected by the host.
export function createFotoshiSuggestions({ t, uiFotoshiTagPanel }) {

  function uiFotoshiSuggestions($selection, place, entity, showEvidence, onExit) {
      uiFotoshiTagPanel($selection, {
          source: 'suggestions', placeKey: place.placeKey,
          title: t('fotoshi.suggestions.title'), buttonLabel: t('fotoshi.suggestions.button'),
          guidance: t('fotoshi.suggestions.guidance'),
          items: fotoshiSuggestedTags(place, entity).map(item => ({
              ...item, review_only: true,
              label: item.key === 'opening_hours'
                  ? t('fotoshi.suggestions.opening_hours')
                  : item.label?.replace(/^Possible\s+(.)/i, (_, first) => first.toUpperCase())
          })),
          entity, showEvidence, onExit
      });
  }

  return { uiFotoshiSuggestions };
}
