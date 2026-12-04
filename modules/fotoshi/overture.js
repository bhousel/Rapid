// Provider-owned GERS reference, contact and native brand suggestions. Never merge addresses, category or names
// into candidate tags. Existing Fotoshi tags win over Overture suggestions.
const suggestionKeys = new Set([
    'website', 'phone', 'email', 'contact:facebook', 'contact:instagram',
    'contact:twitter', 'contact:linkedin', 'contact:youtube', 'contact:tiktok', 'brand', 'brand:wikidata'
]);

/** @returns {Record<string, string>} */
export function fotoshiOvertureTags(place) {
    const attributes = place && place.overture;
    const id = place && place.overtureId;
    if (!id) return {};
    const identity = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id || '') ? { 'ref:gers': id } : {};
    if (!attributes || attributes.overture_id !== id || attributes.mapping_version !== 1) return identity;
    return { ...identity, ...Object.fromEntries(Object.entries(attributes.tags || {}).filter(([key, value]) =>
        suggestionKeys.has(key) && typeof value === 'string' && value.length > 0 &&
        value.length <= 255 && (key !== 'brand:wikidata' || /^Q[1-9][0-9]*$/.test(value)) &&
        (key !== 'brand' || !value.includes(';')) && !Array.from(value).some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127))) };
}
