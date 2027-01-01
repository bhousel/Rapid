# Style System Design

This document describes the design for Rapid's map styling system, including the data model, matching logic, and external style file format.

## Overview

The StyleSystem manages how map features are visually rendered. It determines colors, line widths, dash patterns, and fill patterns based on feature properties (tags), geometry type, and dataset source.

**Goals:**
- Externalize style definitions to JSON5 files for easy customization
- Support dataset-aware styling (e.g., OSM vs Rapid AI suggestions)
- Composable styles via multi-selector matching
- Lightweight, testable classes with minimal dependencies

## Core Concepts

### Style

A **Style** describes *what something looks like*. It contains visual properties for rendering.

Styles have property groups for each visual element: fill (areas), casing/stroke (lines), marker/icon (points), viewfield (photo directions), lineMarker/sidedMarker (line decorations), and label (text).

```typescript
interface StyleProps {
  id: StyleID;
  assetID?: AssetID;         // The asset this style came from
  assetVersion?: string;     // Version of the asset

  base?: BaseStyleProps;     // Base properties (fallback color)
  fill?: FillStyleProps;     // Area fill properties
  casing?: LineStyleProps;   // Line casing (draws below stroke)
  stroke?: LineStyleProps;   // Line stroke (draws above casing)
  marker?: PointStyleProps;  // Point marker (background shape)
  icon?: PointStyleProps;    // Icon (rendered inside marker)
  viewfield?: ViewfieldStyleProps;  // Viewfield (photo directions)
  lineMarker?: PointStyleProps;     // Repeating line markers (e.g. oneway arrows)
  sidedMarker?: PointStyleProps;    // One-sided markers (e.g. cliffs)
  label?: LabelStyleProps;   // Label properties
}

interface BaseStyleProps {
  color?: number;            // Fallback color, used if fill/stroke don't specify one
  opacity?: number;
}

interface FillStyleProps {
  color?: number;            // Hex color, e.g. 0xcf2081
  opacity?: number;          // Opacity: 0 = transparent, 1 = opaque
  width?: number;            // Outline width in pixels
  pattern?: string;          // Fill pattern ID, e.g. 'grass', 'waves'
  type?: 'full' | 'partial'; // Fill type
}

interface LineStyleProps {
  color?: number;            // Hex color
  opacity?: number;          // Opacity
  width?: number;            // Line width in pixels
  cap?: 'butt' | 'round' | 'square';
  join?: 'bevel' | 'miter' | 'round';
  dash?: number[];           // Dash pattern, e.g. [10, 5] for 10px on, 5px off
}

interface PointStyleProps {
  color?: number;            // Display color applied to the graphic
  opacity?: number;          // Opacity
  image?: string;            // Image identifier (symbol name from spritesheet)
  size?: number;             // Size in pixels
  anchor?: Vec2;             // Anchor position [x, y] where [0.5, 0.5] = centered
  scale?: number | Vec2;     // Scale multiplier: uniform or per-axis [x, y]
}

interface ViewfieldStyleProps extends PointStyleProps {
  angles?: number[];         // Angles (degrees) that viewfields extend from the point
}

interface LabelStyleProps {
  color?: number;            // Display color
  opacity?: number;          // Opacity
  size?: number;             // Size in pixels
}
```

**Examples:**
```json5
// A simple fill color
"green": {
  "fill": { "color": 0x8cd05f, "opacity": 0.3 }
}

// A road with casing and stroke
"motorway": {
  "casing": { "width": 10, "color": 0x70372f },
  "stroke": { "width": 8, "color": 0xcf2081 }
}

// A dashed path
"footway": {
  "casing": { "width": 5, "color": 0xffffff },
  "stroke": { "width": 3, "color": 0x998888, "dash": [6, 6], "cap": "butt" }
}

// A point style with marker and icon properties
"poi_pin": {
  "marker": { "image": "pin", "color": 0xffffff },
  "icon": { "color": 0x111111, "size": 11 },
  "label": { "color": 0xdddddd }
}
```

### StyleSelector

A **StyleSelector** describes *when to apply a style*. It has a formula that says which features match, and references one or more Styles.

```typescript
interface StyleSelectorProps {
  id: StyleSelectorID;
  styleIDs: StyleID[];   // Styles to apply (merged in order)
  weight?: number;       // Override cascade order (default: 1)
  formula: string | string[];  // Which features match, in CEL (a long one can be a list of its lines)
}
```

**Weight** determines which selectors win when multiple match. Selectors
with a higher `weight` are applied later and override lower-weighted ones.
The default weight is `1`. Selectors with the same weight preserve their
insertion order (stable sort).

**Examples:**
```json5
// Match all buildings (weight: default 1)
"building-default": {
  "styleIDs": ["building_red"],
  "formula": '!(tags.building in [null, "no"])'
}

// Match motorways (weight: default 1)
"highway-motorway": {
  "styleIDs": ["motorway"],
  "formula": 'tags.highway == "motorway"'
}

// Higher weight overrides other selectors
"building-override": {
  "styleIDs": ["building_red"],
  "weight": 10,
  "formula": '!(tags.building in [null, "no"])'
}

// Compose color + pattern (weight: default 1)
"landuse-forest": {
  "styleIDs": ["green", "pattern-forest"],
  "formula": 'tags.landuse == "forest"'
}
```

**The formula** reads the feature's `tags` and `geometry`, and the variables, as a map filter's does (the kind `tags`, see
[`formula-system.md`](formula-system.md)):

```
tags.highway == "motorway"
tags.surface in vars.paved_surfaces
geometry == "line" && !(tags.railway in [null, "no"])
```

- **"Has a value" is `!(tags.building in [null, "no"])`,** since `building=no` says that it isn't one.
- **`StyleSelector.formula` parses it the first time it's asked for,** and `reset()` forgets it, when the style or the variables change.
- **One that's missing or can't be read matches nothing,** and says why in the console. For every feature, write `true`.

### Variables

A property of a style can be `var(name)`, which is replaced by what the variable holds. A selector's formula reads it as `vars.name`.

- **It reads the style file's own `variables`, and the schema's.** The style's counts over the schema's (`FormulaSystem.variables`, see "Variables" in
  [`formula-system.md`](formula-system.md)). None of the styles that come with Rapid have variables of their own yet.
- **`StyleSystem` resolves them after each merge** (and forgets the selectors' parsed formulas), and again on `formulachange`, if the variables aren't the ones it used last.
- **`FormulaSystem` reads the styles' variables too, so each listens to the other.** `StyleSystem.generation` says whether the styles changed, and `isLoading`
  whether to wait for them. It ends there because `formulachange` is emitted only if a variable's content is different.

## Matching Algorithm

When determining the style for a feature, **all matching selectors are applied** (not just the best one). This enables style composition where base selectors provide color and refinement selectors add patterns.

1. **Collect matching selectors**: Iterate through all StyleSelectors and find those whose `formula` gives `true` for the feature.

2. **Sort by weight**: Lower weight applies first, higher weight applies later (and wins).

3. **Merge all styles**: Starting from an empty style, merge all matching selectors in order of increasing weight. DEFAULTS is applied later only to fill in missing values.

```typescript
function styleMatch(tags: OsmTags, geometry?: GeometryType): MatchedStyle {
  const matchingSelectors = StyleSelector.findAll(selectors.values(), tags, geometry);

  // Start empty, merge all matching selectors in weight order (ascending)
  let combinedProps = {};

  for (const selector of matchingSelectors) {
    for (const styleID of selector.styleIDs) {
      combinedProps = deepMerge(combinedProps, styles.get(styleID));
    }
  }

  return new Style(combinedProps).resolvedStyle(defaults);
}
```

**Matches are cached** by scope, geometry and tags, since many features have the same tags
(sidewalks, trees, untagged vertices). On a Surface Pro 4 a match costs 80 µs and a cached one
6 µs; in Seattle 4,400 matches had 1,700 different tag sets. The cache is cleared when the style
changes (`_styleChanged`) or the schema does (a match takes a preset's icon, the lifecycle words
and formulas from it), and when it holds 4,000. Callers change what they get (a oneway arrow, a
marker's image), so each gets its own copy (`cloneMatchedStyle`).

**The cache key has only the tags that can change the match** (`_getMatchKeys`), so that features
that differ in their names, addresses or websites share one. Those are the keys the scope's
selectors read (`Expression.reads`; all of them, if a selector reads the tags as a whole, which none of Rapid's do), the keys of the presets that can pick the icon (their `tags` and `addTags`), the
keys the structure overrides read, and any tag with a lifecycle word as its key, its key's prefix
or its value. Of the `addr:*` tags, only that there is one: the presets fall back to "Address" for
any. The 41,000 suggestion presets score on `name` and `brand` in their `addTags`, but only a
feature with their `brand:wikidata` (or `operator:`, `network:`, `flag:wikidata`) can match one, so
those keys count only for such a feature. The keys are worked out again when the style or the
schema changes. In Seattle, 6,000 features have 2,500 different tag sets and 920 different keys;
in Staten Island 19,000 have 3,800 and 570. Every feature in both matched the same with the cache
as without it.

### Lifecycle tags

A feature of the past or the future (`railway=abandoned`, `highway=proposed`) is drawn with dashes: `styleMatch` puts the style `LIFECYCLE` over
the others.

**What's there now counts over what was there or will be.** `highway=cycleway` + `railway=razed` looks like any cycleway, and `building=yes` +
`landuse=construction` like any building:

1. A selector goes by the past or the future if a tag that it reads has a lifecycle value (`railway=razed`) or prefix
   (`disused:railway=rail`). The others are live.
2. If a live one gives a color, the ones that aren't live are left out, whatever their weight, and there are no dashes.
3. If none does, all of them apply, with the dashes. A selector that gives only a pattern or a width doesn't say what the feature is, so
   `railway=abandoned` + `surface=grass` is an abandoned railway.

- **Weight can't do this,** because the same selector matches `railway=rail` and `railway=abandoned`.
- **A lifecycle word as the key always adds the dashes** (`disused=yes`, `intermittent=yes`, `construction=primary`), since it's mostly about the whole feature.
- **A tag with the value `no` doesn't count** (`disused=no`).
- **`FormulaSystem.lifecycleOf()` says which of these a tag is.** `pastFuture()` goes by the same rules.

### Style Resolution

After matching, `resolvedStyle()` applies defaults using a three-layer deep merge:

```
result = defaults ← fallbacks ← matched props
```

- **Defaults** (`styleDefaults`): Reasonable values for every property group
- **Fallbacks**: Properties that cascade — e.g. `base.color` falls back to `stroke.color` or `fill.color`
- **Matched props**: The style properties from all matching selectors

This ensures every property group is fully populated in the output.

### MatchedStyle

The resolved style object returned to renderers:

```typescript
interface MatchedStyle {
  fill: FillStyleProps;
  casing: LineStyleProps;
  stroke: LineStyleProps;
  marker: PointStyleProps;
  icon: PointStyleProps;
  viewfield: ViewfieldStyleProps;
  lineMarker?: PointStyleProps;   // optional — deleted for area features
  sidedMarker?: PointStyleProps;  // optional — deleted for area features
  label: LabelStyleProps;
}
```

`lineMarker` and `sidedMarker` are optional because they are removed from area features (areas don't need oneway arrows or cliff markers).

### Style Composition Example

A feature with `landuse=forest` and `leaf_type=needleleaved` matches two selectors:

```json5
// Base selector (weight: default 1)
"landuse-forest": {
  "styleIDs": ["green", "pattern-forest"],
  "formula": 'tags.landuse == "forest"'
}

// Refinement selector (weight: default 1)
"leaf_type-needleleaved": {
  "styleIDs": ["pattern-forest_needleleaved"],
  "formula": 'tags.leaf_type == "needleleaved"'
}
```

Both selectors are applied. The final style has the green fill color from `landuse-forest` and the needleleaved pattern from `leaf_type-needleleaved`.

This approach is analogous to how SchemaSystem's `matchTags()` calculates scores based on tag matches and uses `matchScore` to weight presets.

## File Format

Style data is stored in JSON5 format for human readability (supports comments, trailing commas, hex literals).

```json5
{
  "assetID": "rapid_style",
  "assetVersion": "2.0.0",

  // Styles: visual properties
  "styles": {
    "DEFAULTS": { ... },
    "motorway": { ... },
    "building_red": { ... },
    "pattern-forest": { "fill": { "pattern": "forest" } }
  },

  // StyleSelectors: matching rules
  "selectors": {
    "highway-motorway": {
      "styleIDs": ["motorway"],
      "formula": 'tags.highway == "motorway"'
    },
    "landuse-forest": {
      "styleIDs": ["green", "pattern-forest"],
      "formula": 'tags.landuse == "forest"'
    },
    ...
  }
}
```

## Migration Path

### Phase 1 (Complete)
- Extract hardcoded styles to `data/rapid_style.json5`
- StyleSystem loads and merges style assets
- Current flat selector format (`osmKey: { osmValue: styleID }`)

### Phase 2 (Complete)
- Create `Style` and `StyleSelector` classes in `modules/lib/` (and `PropMatcher`, for tag conditions, until phase 6)
- Comprehensive unit test coverage
- Classes are lightweight "props bundles" with optional methods

### Phase 3 (Complete)
- Migrate StyleSystem to use new classes
- Update `rapid_style.json5` to new selector format
- Add dataset-aware matching

### Phase 4 (Complete)
- Multi-selector matching: all matching selectors applied, not just best
- Replaced `priority` with calculated specificity (Phase 4), then replaced specificity with `weight` property (Phase 5)
- Style composition via `styleIDs` array
- Refinement selectors for patterns (e.g., `leaf_type=needleleaved`)

### Phase 5 (Complete)
- Replaced auto-computed specificity with explicit `weight` property
- Default weight is 1; higher weight selectors override lower weight
- Removed `findBest()`, `specificity()`, `toString()`, and `StyleGeometry` type

### Phase 6 (Complete)
- Selectors say what they match with a formula in CEL (`formula`) instead of `match`, as the map's filters do. `PropMatcher` went. Files with `match`
  aren't read.

### Phase 7 (Future)
- MapCSS import tool (transforms subset of MapCSS → Rapid style format)
- UI for editing styles in-app
- Style "themes" (complete swappable style sets)

## Comparison with Other Systems

| System | Entity | Data vs Class |
|--------|--------|---------------|
| ImagerySystem | `ImagerySource` | Class with methods (URL templating, attribution) |
| SchemaSystem | `Preset`, `Field`, `Category` | Classes with methods (localization, matching) |
| StyleSystem | `Style`, `StyleSelector` | Classes with methods (`resolvedStyle`, `merge`, `clone`) |

The Style class has `resolvedStyle()` for applying defaults and fallbacks, `merge()` for composing styles, and `clone()` for copying. StyleSelector has `findAll()` for matching and `weight` for controlling cascade order.

## Inspiration

- **CSS**: Selectors + declarations model
- **MapCSS**: Tag matching syntax (`[highway=motorway]`)

The goal is to be simpler than MapCSS while supporting the most useful subset of its features.

## Related Issues

- [Rapid#451](https://github.com/facebook/Rapid/issues/451) - Custom styling support

## Open Questions

1. ~~**Pattern handling**: Should patterns move into `fill.pattern` in declarations, or stay as separate pattern selectors?~~ **Resolved**: Patterns are now in `fill.pattern` and composed via multi-selector matching.
2. **Lifecycle styles**: How do `new`, `modified`, `deleted` states interact with selectors? Currently handled via tag scanning after style match.
3. ~~**Caching**: Should we cache selector matches per feature, or is matching fast enough?~~ **Resolved**: matches are cached by scope, geometry and tags (see "Matching Algorithm").
4. ~~**matchScore**: If specificity alone isn't sufficient, we could add an optional `matchScore` property (like Preset) to weight specific selectors.~~ **Resolved**: Added `weight` property to StyleSelector.
