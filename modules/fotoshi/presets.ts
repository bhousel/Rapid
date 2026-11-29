import { fotoshiOvertureTags } from './overture.js';
import { withFotoshiPhotoIDs } from './photo_tags.js';
import type { SchemaSystem } from '../core/SchemaSystem.ts';
import type { FotoshiSourcePlace } from '../services/FotoshiService.ts';
import type { OsmTags } from '../data/types.ts';
import type { Preset } from '../lib/Preset.ts';
import type { Vec2 } from '@rapid-sdk/math';

/** Match the same provider category across point, line and area workflows. */
export function fotoshiPreset(schema: SchemaSystem | undefined, tags: OsmTags, loc: Vec2): Preset | null {
  let best: Preset | null = null;
  for (const geometry of ['point', 'vertex', 'line', 'area'] as const) {
    const preset = schema?.matchTags(tags, geometry, loc);
    if (preset && (!best || preset.matchScore(tags) > best.matchScore(tags))) best = preset;
  }
  return best;
}

/** Respect the native preset's available creation geometries. */
export function fotoshiCreationGeometry(preset: Preset | null): 'point' | 'line' | 'area' {
  const geometry = preset?.props.geometry ?? [];
  return geometry.includes('point') || geometry.includes('vertex') ? 'point' : geometry.includes('line') ? 'line' : geometry.includes('area') ? 'area' : 'point';
}

/** Preserve the hosted candidate recipe, including brand-pair and photo-reference safeguards. */
export function fotoshiCandidateTags(place: FotoshiSourcePlace): OsmTags {
  const suggestions = fotoshiOvertureTags({ ...place, overtureId: place.overture_id });
  const native = [place.tags?.primary, place.tags?.secondary];
  if (native.some(tags => tags && Object.keys(tags).some(key => ['brand', 'brand:wikidata', 'nobrand'].includes(key) || key.startsWith('not:brand')))) {
    delete suggestions.brand;
    delete suggestions['brand:wikidata'];
  }
  const tags: OsmTags = { ...suggestions, ...place.tags?.secondary, ...place.tags?.primary };
  if (place.name && place.name_source !== 'inferred_ocr' && !tags.name) tags.name = place.name;
  return withFotoshiPhotoIDs(tags, (place.images ?? []).map(image => image.oid));
}
