import type { MatchedStyle } from '../core/StyleSystem.ts';

interface SubjectStyle {
  osm: boolean;
  circular: boolean;
  overture: boolean;
  selected: boolean;
  icon: string;
}

/** Provider styles only; native OSM style rules remain unchanged. */
export function fotoshiSubjectStyle(type: string, options: SubjectStyle): Partial<MatchedStyle> {
  const { osm, circular, overture, selected, icon } = options;
  const color = selected ? 0x57f21e : 0xffd400;
  if (type === 'Polygon') return { fill: { color: selected ? 0x57f21e : 0xff6e00, opacity: 0.22, width: 0.001, type: 'partial' }, casing: { opacity: 0 } };
  if (type === 'LineString') return { stroke: { color, opacity: 0.85, width: 8 }, casing: { opacity: 0 } };
  const source = osm ? 'osm-' + (circular ? 'circle' : 'pin') : overture ? 'overture' : 'new';
  return {
    marker: { image: 'rapid-fotoshi-' + source + (selected ? '-selected' : ''), color: 0xffffff, size: osm ? circular ? 24 : 55 : 36, opacity: 1 },
    icon: { image: icon, color: osm ? 0x222222 : overture ? 0x3a7afb : 0xff6e00, size: osm ? circular ? 9 : 11 : 15, anchor: [0.5, osm && !circular ? 1.91 : 0.5] },
    viewfield: { angles: [] }
  };
}

/** Read selection from the provider's geometry-specific visual state. */
export function fotoshiSubjectIsSelected(style: Partial<MatchedStyle> | null, type: string): boolean {
  if (type === 'Point') return style?.marker?.image?.endsWith('-selected') ?? false;
  if (type === 'Polygon') return style?.fill?.color === 0x57f21e;
  return style?.stroke?.color === 0x57f21e;
}
