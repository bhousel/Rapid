import { Extent } from '../geo/Extent.ts';
import { geoSphericalDistance } from '../geo/geo.ts';
import { projWgs84ToWorld } from '../geo/proj.ts';
import { utilEditDistance } from '../util/string.ts';
import type { EditSystem } from '../core/EditSystem.ts';
import type { FotoshiSourcePlace } from '../services/FotoshiService.ts';
import type { OsmEntity } from '../data/OsmEntity.ts';
import type { OsmTags } from '../data/types.ts';

function names(tags: OsmTags): string[] {
  return Object.entries(tags).filter(([key]) => ['name', 'alt_name', 'int_name'].includes(key) || key.startsWith('name:'))
    .map(([, value]) => value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()).filter(Boolean);
}

/** Apply the hosted 30m name/category duplicate guard to the native graph index. */
export function fotoshiNearbyMatch(editor: EditSystem, place: FotoshiSourcePlace): { entity: OsmEntity; dist: number } | null {
  const graph = editor.staging.graph;
  const extent = new Extent(place.loc).padByMeters(35);
  const box = new Extent(projWgs84ToWorld(extent.min), projWgs84ToWorld(extent.max)).bbox();
  const labels = names({ ...(place.name ? { name: place.name } : {}), ...place.tags?.secondary });
  const primary = Object.entries(place.tags?.primary ?? {}).filter(([key]) => key !== 'name' && key !== 'ref:gers');
  if (!labels.length || !primary.length) return null;
  let best: { entity: OsmEntity; dist: number } | null = null;
  for (const entity of editor.entitiesInBox(box)) {
    if (entity.type === 'relation' || !entity.hasInterestingTags() || !primary.every(([key, value]) => entity.tags[key] === value)) continue;
    const bounds = graph.extent(entity);
    if (!bounds) continue;
    const loc = bounds.center();
    const dist = geoSphericalDistance(place.loc, loc);
    if (dist > 30) continue;
    if (!labels.some(a => names(entity.tags).some(b => a === b || Math.min(a.length, b.length) >= 12 && utilEditDistance(a, b) <= 1))) continue;
    if (!best || dist < best.dist) best = { entity, dist };
  }
  return best;
}
