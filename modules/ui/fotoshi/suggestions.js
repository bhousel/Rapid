import { fotoshiSuggestedTags } from '../../fotoshi/suggestions.js';

// Hosted Fotoshi presentation; editor-owned operations are injected by the host.
export function createFotoshiSuggestions({ t, uiFotoshiTagPanel }) {

  function uiFotoshiSuggestions($selection, place, entity, accept, showEvidence, onExit) {
      uiFotoshiTagPanel($selection, {
          source: 'suggestions', placeKey: place.placeKey,
          title: t('fotoshi.suggestions.title'), buttonLabel: t('fotoshi.suggestions.button'),
          guidance: t('fotoshi.suggestions.guidance'), items: fotoshiSuggestedTags(place, entity),
          entity, accept, showEvidence, onExit
      });
  }

  return { uiFotoshiSuggestions };
}
