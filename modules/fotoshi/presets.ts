import type { SchemaSystem } from '../core/SchemaSystem.ts';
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
