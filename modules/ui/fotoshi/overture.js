import { fotoshiOvertureTags } from '../../fotoshi/overture.js';

// Hosted Fotoshi presentation; editor-owned operations are injected by the host.
export function createFotoshiOverture({ t, uiFotoshiTagPanel }) {

  function uiFotoshiOverture($selection, place, entity, accept, onExit) {
      const attributes = place.overture;
      const valid = attributes && attributes.overture_id === place.overtureId && attributes.mapping_version === 1;
      const items = Object.entries(fotoshiOvertureTags(place)).map(([key, value]) => ({
          key, value,
          label: t('fotoshi.overture.labels.' + (key === 'ref:gers' ? 'gers' : key === 'brand:wikidata' ? 'brand_wikidata' : key.replace('contact:', '')))
      }));
      if (valid && Array.isArray(attributes.address_text)) {
          attributes.address_text.filter(value => typeof value === 'string').forEach((value, index) => {
              items.push({ id: 'address-' + index, key: 'address', label: t('fotoshi.overture.address_label'), value, reference: true });
          });
      }
      uiFotoshiTagPanel($selection, {
          source: 'overture', placeKey: place.placeKey,
          title: t('fotoshi.overture.count', { n: items.length }), buttonLabel: t('fotoshi.overture.title'),
          guidance: t(entity ? 'fotoshi.overture.guidance' : 'fotoshi.overture.new_place'),
          items, entity, accept, onExit
      });
  }

  return { uiFotoshiOverture };
}
