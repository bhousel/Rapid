// Only server-formatted, photo-backed attributes are actionable. Never infer
// tags or confidence in the editor; raw FPI data is not part of this contract.
import { validFpiSuggestion, MAX_SUGGESTIONS, CONTACT_ALIASES } from './suggestion_contract.js';

// Contact normalization must not turn an already represented value into an edit.
function equivalentContact(key, current, proposed) {
    key = key.replace(/^contact:/, '');
    return String(current).split(';').some(value => {
        value = value.trim();
        if (key === 'phone') return /^\+/.test(value) && value.replace(/[^+\d]/g, '') === proposed;
        if (key === 'email') {
            const at = value.lastIndexOf('@');
            return at > 0 && value.slice(0, at) + '@' + value.slice(at + 1).toLowerCase() === proposed;
        }
        if (key === 'website') {
            try {
                const a = new URL(/^https?:\/\//i.test(value) ? value : 'https://' + value);
                const b = new URL(proposed);
                return a.host === b.host && a.pathname === b.pathname && a.search === b.search;
            } catch { return false; }
        }
        return false;
    });
}

export function fotoshiSuggestedTags(place, entity) {
    const photoIDs = new Set((place.images || []).map(image => image.id));
    const seen = new Set();
    return (Array.isArray(place.tags_suggested) ? place.tags_suggested : []).slice(0, MAX_SUGGESTIONS).filter(s => {
        if (!s || !validFpiSuggestion(s.key, s.value, s.mapping_version) ||
            !Array.isArray(s.evidence) || seen.has(s.key)) return false;
        seen.add(s.key);
        return true;
    }).map(s => ({ ...s, evidence: s.evidence.filter(e => e && photoIDs.has(e.photo_id) && typeof e.text === 'string').slice(0, 100) }))
        .filter(s => s.evidence.length).map(s => {
            const alias = CONTACT_ALIASES[s.key];
            const key = alias && entity?.tags[alias] !== undefined && entity.tags[s.key] === undefined ? alias : s.key;
            const current = entity?.tags[key];
            return { ...s, key, value: current && equivalentContact(key, current, s.value) ? current : s.value };
        });
}
