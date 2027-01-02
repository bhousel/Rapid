# Core

Core contains the fundamental systems that power Rapid. These are singleton components owned by the `Context` that manage different aspects of the application.

## Overview

All systems extend `AbstractSystem` and follow a standard lifecycle:
1. `constructor()` - Called once, systems should not interact with each other yet
2. `initAsync()` - Called after all systems are constructed, set up dependencies
3. `startAsync()` - Called after initialization, start doing work
4. `resetAsync()` - Called to reset state (e.g., after completing an edit session)
5. `pause()` - Temporarily pause system activity; returns a release token, and the system resumes once all outstanding pauses are released

Systems declare `requiredDependencies` and `optionalDependencies`; an optional system (e.g. `DatabaseSystem`, `DragAndDropSystem`) may be absent, so callers should branch on its presence and keep a working fallback.

## Scoped Architecture

Three major systems — `SchemaSystem`, `StyleSystem`, and `ImagerySystem` — share a
**scoped architecture** that supports customizable, layered data loading:

- Data is organized into **scopes** identified by a `ScopeID` string (e.g. `'osm'`, `'*'`).
- The `'*'` common scope holds fallback items that are always available.
- Each scope has its own Maps of domain objects (e.g. `Preset`, `Style`, `ImagerySource`).
- The `getScope(scopeID)` method auto-creates a scope if it doesn't exist.
- All the config files have the same scoped format. `ConfigSystem` loads and merges them, and `SchemaSystem` and `StyleSystem` make their
  objects from its items when it says that they changed (`configchange`). To add to them, call `config.merge()`. `ImagerySystem` still loads its
  own files, and has its own `merge()`.

### Variables and `var()` References

**Variables** (`Variable` class) are named values: often lists, but any JSON. They decouple
shared domain strings from the rules that reference them:

```json5
// In rapid_config.json5
variables: {
  lifecycle_words: ["abandoned", "construction", "demolished", "disused", "proposed"],
  major_highway_values: ["motorway", "trunk", "primary", "secondary", "tertiary"],
}
```

Formulas read them from `vars` (see below), and `Style` properties using `var()` syntax:

```json5
stroke: { color: "var(road_color)" }
```

`FormulaSystem` has the variables of all the config files. `StyleSystem._styleChanged()` resolves the `var()` references in all styles,
when the styles or the variables change.

### Formulas (FormulaSystem)

**Formulas** are yes or no questions about a feature's `tags` and `geometry`, in CEL, used for tag classification and by
the map filters (the ones named `filter_*`). They read the variables, as `vars`:

```json5
// In rapid_config.json5
formulas: {
  surface_paved: 'tags.surface in ["asphalt", "concrete"]',
  sided_right:   'tags.natural in ["cliff", "coastline"] && tags.two_sided != "yes"',
  filter_paths:  'geometry != "vertex" && tags.highway in vars.path_highway_values'
}
```

`ConfigSystem` keeps the text, and `FormulaSystem` parses it and says what a formula can read.
Consumers ask one by its name: `formulas.get('surface_paved')?.matches(tags)`.
See [`design/formula-system.md`](../../design/formula-system.md) and [`design/filter-system.md`](../../design/filter-system.md).

### Style Selectors (StyleSystem)

**StyleSelectors** (`StyleSelector` class) say which features get which visual styles, with a formula:

```json5
// In rapid_style.json5
selectors: {
  "highway-motorway": {
    styleIDs: ["motorway"],
    formula: 'tags.highway == "motorway"'
  }
}
```

All matching selectors are collected, sorted by `weight`, and their referenced styles are deep-merged.

## Key Files

| File | Description |
|------|-------------|
| `AbstractSystem.ts` | Base class for all systems with lifecycle management |
| `AssetSystem.ts` | Manages loading and caching of assets (images, data files), trying a lost request again |
| `ConfigSystem.ts` | Loads the config files and merges them, in order, into one tree of items, which the schema, styles, formulas and imagery are made from (see [`design/config-system.md`](../../design/config-system.md)) |
| `ConflationSystem.ts` | Matches Rapid dataset features against OSM and triages them (already mapped or new) |
| `DatabaseSystem.ts` | Durable storage wrapping IndexedDB (stores for sessions, files, datasets, lookup tables and filters), with an in-memory fallback |
| `DragAndDropSystem.ts` | Owns file drag-and-drop and routes dropped files to registered consumers |
| `EditSystem.ts` | Manages edit history, undo/redo, and staging changes; owns the OSM spatial indexes, and searches them for any graph (`entitiesInBox`, `segmentsInBox`) |
| `FilterSystem.ts` | Controls visibility filtering of map features |
| `FormulaSystem.ts` | What formulas (CEL) can read: the environment of each kind, the variables, and the functions Rapid adds (see [`design/formula-system.md`](../../design/formula-system.md)) |
| `GraphicsSystem.ts` | Manages Pixi.js rendering pipeline |
| `ImagerySystem.ts` | Manages background imagery layers |
| `KeyboardSystem.ts` | Keyboard shortcuts, dispatched through enable/disable-able binding scopes |
| `LocalizationSystem.ts` | Handles internationalization (i18n) and translations |
| `LocationSystem.ts` | Resolves locationSets and tracks blocked regions (wraps location-conflation) |
| `Map3dSystem.ts` | Manages the 3D map view (MapLibre) |
| `MapSystem.ts` | Core map state (zoom, pan, projection) |
| `NetworkSystem.ts` | Central fetch lifecycle — inflight tracking, dedup, timeout, concurrency, worker dispatch |
| `NetworkSystem.worker.ts` | Worker-side listener for `network:fetchAndParse` and related messages |
| `PhotoSystem.ts` | Manages street-level photo integration |
| `RapidSystem.ts` | Manages Rapid AI features and datasets |
| `SchedulerSystem.ts` | Game-loop, task queues, timers, and backpressure for deferred work |
| `SchemaSystem.ts` | Presets, fields and categories, and which one a feature matches |
| `SettingsSystem.ts` | Durable user preferences, stored as a tree of string settings |
| `SpatialSystem.ts` | Data-agnostic spatial caches (RBush) for fast geographic queries |
| `StorageSystem.ts` | Small synchronous storage (localStorage wrapper) |
| `StyleSystem.ts` | Manages feature styling: styles and selectors |
| `UiSystem.ts` | Manages the user interface components |
| `UploaderSystem.ts` | Handles uploading changes to OSM, and checking and resolving conflicts (see [`design/uploader-system.md`](../../design/uploader-system.md)) |
| `UrlHashSystem.ts` | Manages URL hash state (bookmarkable URLs) |
| `ValidationSystem.ts` | Runs validation checks on map data |
| `WorkerSystem.ts` | Worker pool (lazy spawn, round-robin), task dispatch, and listener registry |
| `index.ts` | Barrel export and the `systems.available` registry |
| `index.worker.ts` | Barrel that collects core worker listeners for bundling into `worker.ts` |
| `types.ts` | TypeScript type definitions for core systems |

Design notes for most core systems are in [`design/`](../../design/); [`design/README.md`](../../design/README.md) lists them with their status.

## Accessing Systems

Systems are accessed through the application context:

```typescript
const editor = context.systems.editor;
const l10n = context.systems.l10n;
const gfx = context.systems.gfx;
```
