// Canonical public suggestion contract. The iD provider vendors this file unchanged.
// No AI inference, DOM, network or application dependencies belong here.
export const FPI_TAG_MAPPING_VERSION = 'fpi_osm_attributes_v2';
export const FPI_TAG_LEGACY_VERSION = 'fpi_osm_attributes_v1';
export const FPI_REVIEWED_NAME_VERSION = 'photo_name_review_v1';
export const MAX_SUGGESTIONS = 32;
const legacy: Record<string, string[]> = {
    outdoor_seating: ['yes'], shelter: ['yes'], bench: ['yes'], handrail: ['yes'],
    'building:material': ['stone', 'brick', 'wood', 'concrete']
};
export const CONTACT_ALIASES: Record<string, string> = { phone: 'contact:phone', website: 'contact:website', email: 'contact:email' };
export const PAYMENT_METHODS = ['cash', 'coins', 'notes', 'cards', 'credit_cards', 'debit_cards', 'visa', 'mastercard', 'american_express', 'contactless', 'apple_pay', 'google_pay'];
const isTime = '(?:[01]\\d|2[0-3]):[0-5]\\d';
const day = '(?:Mo|Tu|We|Th|Fr|Sa|Su)';
const selector = day + '(?:[-,]' + day + ')*';
const range = isTime + '-(?:' + isTime + '|24:00)';
const rule = selector + ' (?:off|' + range + '(?:,' + range + ')*)';
const hours = new RegExp('^(?:24/7|' + rule + '(?:; ' + rule + ')*)$');

export function validFpiSuggestion(key: unknown, value: unknown, version: unknown) {
    if (typeof key !== 'string' || typeof value !== 'string' || !value || value.length > 255 || [...value].some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)) return false;
    if (version === FPI_REVIEWED_NAME_VERSION) return key === 'name' && value === value.trim();
    if (version === FPI_TAG_LEGACY_VERSION) return (Array.isArray(legacy[key]) && legacy[key].includes(value)) || false;
    if (version !== FPI_TAG_MAPPING_VERSION) return false;
    if ((Array.isArray(legacy[key]) && legacy[key].includes(value))) return true;
    if (key === 'opening_hours') return hours.test(value);
    if (key === 'phone' || key === 'contact:phone') return /^\+[1-9]\d{6,14}$/.test(value);
    if (key === 'email' || key === 'contact:email') return /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,63}$/.test(value);
    if (key === 'website' || key === 'contact:website') {
        try {
            const url = new URL(value);
            return /^https?:$/.test(url.protocol) && !url.username && !url.password && !url.port &&
                /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/i.test(url.hostname) &&
                !/(?:^|\.)(?:localhost|local|internal|invalid|test)$/.test(url.hostname);
        } catch { return false; }
    }
    if (['self_service', 'takeaway', 'delivery'].includes(key)) return ['yes', 'no'].includes(value);
    if (key === 'internet_access') return ['wlan', 'no'].includes(value);
    return PAYMENT_METHODS.some(method => key === 'payment:' + method) && ['yes', 'no'].includes(value);
}
