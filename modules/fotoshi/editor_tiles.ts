import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';

import type { FotoshiSourcePlace } from '../services/FotoshiService.ts';

export const fotoshiCoverageURL = 'https://tiles.fotoshi.com/coverage_points';

export interface FotoshiCoverageReference {
  fid: string;
  osm_type: string;
  osm_id: string;
}

export function decodeFotoshiCoverage(buffer: ArrayBuffer, x: number, y: number, z: number) {
  const { layers } = new VectorTile(new PbfReader(buffer));
  const places: FotoshiSourcePlace[] = [];
  const references: FotoshiCoverageReference[] = [];
  const points = layers.coverage;
  if (points) {
    for (let i = 0; i < points.length; i++) {
      const feature = points.feature(i);
      const p = feature.properties;
      if (feature.type !== 1 || p.editor_eligible !== true || typeof p.fid !== 'string') continue;
      const geometry = feature.toGeoJSON(x, y, z).geometry;
      if (geometry.type !== 'Point') continue;
      const osm = p.editor_source === 'osm';
      places.push({
        fid: p.fid, loc: [geometry.coordinates[0], geometry.coordinates[1]],
        osm_type: osm ? String(p.editor_osm_type ?? p.osm_type ?? '') : null,
        osm_id: osm ? String(p.editor_osm_id ?? p.osm_id ?? '') : null,
        name: typeof p.name === 'string' ? p.name : undefined,
        category: typeof p.category === 'string' ? p.category : undefined,
        coverageIcon: typeof p.icon === 'string' ? p.icon : undefined,
        overture_id: p.editor_source === 'overture' && typeof p.overture_id === 'string' ? p.overture_id : null,
        captureDates: typeof p.editor_capture_ms === 'string'
          ? p.editor_capture_ms.split(',').filter(Boolean).map(Number).filter(Number.isFinite) : []
      });
    }
  }
  const refs = layers.coverage_refs;
  if (refs) {
    for (let i = 0; i < refs.length; i++) {
      const { fid, osm_type, osm_id } = refs.feature(i).properties;
      if (typeof fid === 'string' && (osm_type === 'w' || osm_type === 'r') && typeof osm_id === 'string') {
        references.push({ fid, osm_type, osm_id });
      }
    }
  }
  return { places, references };
}
