import { describe, expect, it } from 'bun:test';
import { formatOpeningHours, formatOpeningHoursText } from '../../../modules/fotoshi/opening_hours.ts';
import { withFotoshiPhotoIDs } from '../../../modules/fotoshi/photo_tags.js';
import { fotoshiSuggestedTags } from '../../../modules/fotoshi/suggestions.js';
import { fotoshiOvertureTags } from '../../../modules/fotoshi/overture.js';

describe('hosted Fotoshi mapping safeguards', () => {
  it('formats explicit hours and preserves unrelated OCR text', () => {
    expect(formatOpeningHours('Monday-Friday 9am-5pm').value).toBe('Mo-Fr 09:00-17:00');
    const output = formatOpeningHoursText('Shop telephone +351 123456789\nMonday-Friday 9am-5pm');
    expect(output.value).toContain('Shop telephone +351 123456789');
    expect(output.value).toContain('Mo-Fr 09:00-17:00');
    expect(formatOpeningHours('Mon-Fri 9-5pm').error).toBeTruthy();
  });

  it('formats the reported French sign while rejecting omitted exceptions', () => {
    const sign = 'Ouvert du lundi au samedi\nde 6h30 à 19h30 non-stop';
    expect(formatOpeningHours(sign).value).toBe('Mo-Sa 06:30-19:30');
    expect(formatOpeningHoursText(sign).hours).toBe('Mo-Sa 06:30-19:30');
    expect(formatOpeningHoursText(sign + '\nsauf jours fériés').error).toBeTruthy();
  });

  it('never replaces or expands existing evidence, including legacy and empty tags', () => {
    for (const key of ['fotoshi', 'image:fotoshi', 'fotoshi:photo']) {
      expect(withFotoshiPhotoIDs({ [key]: 'old' }, ['new'])).toEqual({ [key]: 'old' });
      expect(withFotoshiPhotoIDs({ [key]: '' }, ['new'])).toEqual({ [key]: '' });
    }
    expect(withFotoshiPhotoIDs({}, ['a', 'a', 'b'])).toEqual({ fotoshi: 'a;b' });
  });

  it('accepts only supported photo-backed suggestions', () => {
    const suggestion = { key: 'outdoor_seating', value: 'yes', mapping_version: 'fpi_osm_attributes_v2', evidence: [{ photo_id: 'a', text: 'Tables' }] };
    expect(fotoshiSuggestedTags({ images: [{ id: 'a' }], tags_suggested: [suggestion] }, null)).toHaveLength(1);
    expect(fotoshiSuggestedTags({ images: [{ id: 'b' }], tags_suggested: [suggestion] }, null)).toHaveLength(0);
    expect(fotoshiSuggestedTags({ images: [{ id: 'a' }], tags_suggested: [{ ...suggestion, mapping_version: 'unknown' }] }, null)).toHaveLength(0);
  });

  it('keeps Overture address, name and category out of actionable tags', () => {
    const id = '12345678-1234-1234-1234-123456789abc';
    const result = fotoshiOvertureTags({ overtureId: id, overture: { overture_id: id, mapping_version: 1,
      tags: { website: 'https://example.org', name: 'Unverified', amenity: 'cafe', 'addr:street': 'Main' } } });
    expect(result).toEqual({ 'ref:gers': id, website: 'https://example.org' });
  });
});
