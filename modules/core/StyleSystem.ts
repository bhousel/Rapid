import { AbstractSystem } from './AbstractSystem.ts';
import { utilDeepMerge } from '../util/deep_merge.ts';
import { Style, styleDefaults } from '../lib/Style.ts';
import { StyleSelector } from '../lib/StyleSelector.ts';

import type { ConfigSection } from './ConfigSystem.ts';
import type { Context } from '../Context.ts';
import type { OsmTags } from '../data/types.ts';
import type { Preset } from '../lib/Preset.ts';
import type { StyleProps, FillStyleProps, LineStyleProps, PointStyleProps, LabelStyleProps, ViewfieldStyleProps } from '../lib/Style.ts';
import type { Variable } from '../lib/Variable.ts';


/** Style Groups supported by the style system */
export type StyleGroup =
  | 'base' | 'fill' | 'casing' | 'stroke' | 'marker' | 'icon'
  | 'viewfield' | 'lineMarker' | 'sidedMarker' | 'label';

/**
 * Internal per-scope storage for loaded style data.
 */
export interface StyleScope {
  /** Map of StyleIDs to instantiated Styles */
  styles: Map<StyleID, Style>;
  /** Map of StyleSelectorIDs to instantiated StyleSelectors */
  selectors: Map<StyleSelectorID, StyleSelector>;
}

/**
 * The resolved style object returned by styleMatch.
 */
export interface MatchedStyle {
  fill: FillStyleProps;
  casing: LineStyleProps;
  stroke: LineStyleProps;
  marker: PointStyleProps;
  icon: PointStyleProps;
  viewfield: ViewfieldStyleProps;
  lineMarker?: PointStyleProps;
  sidedMarker?: PointStyleProps;
  label: LabelStyleProps;
  /** Extra properties are allowed for backward compatibility with PixiFeature styles */
  [key: string]: unknown;
}


/**
 * Returns the value of the tag, but ignores 'no' values.
 * @param tags - OSM tags object
 * @param key - Tag key to look up
 * @return Tag value, or undefined if not present or 'no'
 */
function getTag(tags: OsmTags, key: string): string | undefined {
  return tags[key] === 'no' ? undefined : tags[key];
}

/** How many matched styles `styleMatch` keeps before it starts over */
const MATCH_CACHE_SIZE = 4000;

/** The tags that `_applyStructureOverrides` and `_validateFillPattern` read */
const STRUCTURE_KEYS = ['bridge', 'building', 'cutting', 'embankment', 'highway', 'surface', 'tracktype', 'tunnel'];

/**
 * The tags that can change what `styleMatch` returns for a scope. Its cache key has only these,
 * so that features that differ only in their names, addresses or other details share a match.
 */
interface MatchKeys {
  /** Keys that the scope's selectors, the presets (for the icon) or the overrides read */
  keys: Set<string>;
  /** Whether a selector reads the tags as a whole (`tags.exists(…)`), so that any tag can matter */
  hasWholeTags: boolean;
  /** Lifecycle words: they matter as a key, a key's prefix, or a value (see `FormulaSystem.lifecycleOf`) */
  lifecycle: Set<string | number>;
  /**
   * Keys that only suggestion presets match on (`brand:wikidata`): only a feature with one of these
   * can match a suggestion, so only then do `gatedKeys` matter
   */
  gateKeys: Set<string>;
  /** Keys that suggestion presets score on, in their `addTags` (`name`, `brand`) */
  gatedKeys: Set<string>;
}

/**
 * Returns a copy of a matched style that a caller can change without changing the original:
 * each group is copied, and the arrays in it.
 * @param style - The matched style to copy
 * @return A copy of it
 */
function cloneMatchedStyle(style: MatchedStyle): MatchedStyle {
  const copy: Record<string, unknown> = {};
  for (const group in style) {
    const props = style[group];
    if (Array.isArray(props)) {
      copy[group] = props.slice();
    } else if (props && typeof props === 'object') {
      const groupCopy: Record<string, unknown> = {};
      for (const k in props) {
        const v = (props as Record<string, unknown>)[k];
        groupCopy[k] = Array.isArray(v) ? v.slice() : v;
      }
      copy[group] = groupCopy;
    } else {
      copy[group] = props;
    }
  }
  return copy as MatchedStyle;
}


/**
 * `StyleSystem` maintains the rules about how map data should look.
 *
 * The style system uses a `Style` + `StyleSelector` architecture:
 * - A `Style` defines visual properties (fill color, stroke width, dash patterns, etc.)
 * - A `StyleSelector` defines *when* a style applies, with a formula about a feature's tags
 *   and geometry (see `FormulaSystem`). Each selector references one or more `styleIDs` to apply.
 * - A `Variable` is a named value, allowing shared values to be defined once. Styles reference it
 *   via `var()` syntax, and the selectors' formulas read it from `vars`.
 *
 * **Scoped Architecture:**
 * Data is organized into scopes (e.g. 'osm', '*'). Each scope has its own Styles and
 * Selectors. When matching, the system falls back from the requested scope
 * to the '*' common scope.
 *
 * All of it is made from the `styles` and `selectors` of the config files, which `ConfigSystem` loads and
 * merges: Rapid's own (`data/rapid_style.json5`), then any others. To add to the styles, call `config.merge()`.
 * (The variables in those files are `FormulaSystem`'s.)
 *
 * **Style Matching (`styleMatch`):**
 * All matching selectors are collected and sorted by weight.
 * Styles from matching selectors are deep-merged in order of increasing
 * weight, so higher weighted selectors override lower weighted selectors.
 *
 * Events available:
 * - `stylechange`  Fires on any change in style
 *
 * See `design/style-system.md` for the full design.
 */
export class StyleSystem extends AbstractSystem {

  /** The supported style groups */
  public readonly styleGroups: Set<StyleGroup>;

  /** Protanopia color blindness simulation matrix */
  public protanopiaMatrix: number[];
  /** Deuteranopia color blindness simulation matrix */
  public deuteranopiaMatrix: number[];
  /** Tritanopia color blindness simulation matrix */
  public tritanopiaMatrix: number[];

  /** Per-scope storage */
  protected _scopes: Map<ScopeID, StyleScope>;
  /** List of supported pattern IDs (hardcoded, must match patterns loaded by PixiTextures) */
  public patternIDs: Set<string>;

  /** Styles already matched, by scope, geometry and tags (see `styleMatch`) */
  protected _matchCache: Map<string, MatchedStyle>;
  /** For each scope, the tags that can change what `styleMatch` returns (see `_getMatchKeys`) */
  protected _matchKeys: Map<ScopeID, MatchKeys>;
  /** The shared variables that the `var()`s were resolved with (see `FormulaSystem.variables`) */
  protected _variables: Map<VariableID, Variable> | null;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super(context);
    this.id = 'styles';
    this.requiredDependencies = new Set<SystemID>(['formulas']);
    this.optionalDependencies = new Set<SystemID>(['config', 'gfx', 'schema']);

    this._scopes = new Map<ScopeID, StyleScope>();

    this._matchCache = new Map<string, MatchedStyle>();
    this._matchKeys = new Map<ScopeID, MatchKeys>();
    this._variables = null;

    this.styleGroups = new Set<StyleGroup>([
      'base', 'fill', 'casing', 'stroke', 'marker', 'icon',
      'viewfield', 'lineMarker', 'sidedMarker', 'label']
    );

    // Pattern IDs - hardcoded list that must match the patterns loaded by PixiTextures.
    // (Maybe we will make this dynamic someday, but for now it stays in code.)
    this.patternIDs = new Set<string>([
      'bushes', 'cemetery', 'cemetery_buddhist', 'cemetery_christian', 'cemetery_jewish', 'cemetery_muslim',
      'construction', 'dots', 'farmland', 'farmyard', 'forest', 'forest_broadleaved', 'forest_leafless',
      'forest_needleleaved', 'grass', 'landfill', 'lines', 'orchard', 'pond', 'quarry', 'vineyard',
      'waves', 'wetland', 'wetland_bog', 'wetland_marsh', 'wetland_reedbed', 'wetland_swamp'
    ]);

    // Ensure methods used as callbacks always have `this` bound correctly.
    this.styleMatch = this.styleMatch.bind(this);
    this._configChanged = this._configChanged.bind(this);
    this._formulasChanged = this._formulasChanged.bind(this);
    this._schemaChanged = this._schemaChanged.bind(this);
    this._styleChanged = this._styleChanged.bind(this);

    // Experiment, see Rapid#1230
    // matrix values from https://github.com/maputnik/editor
    this.protanopiaMatrix = [
      0.567,  0.433,  0,     0,  0,
      0.558,  0.442,  0,     0,  0,
      0,      0.242,  0.758, 0,  0,
      0,      0,      0,     1,  0
    ];

    this.deuteranopiaMatrix = [
      0.625,  0.375,  0,     0,  0,
      0.7,    0.3,    0,     0,  0,
      0,      0.3,    0.7,   0,  0,
      0,      0,      0,     1,  0
    ];

    this.tritanopiaMatrix = [
      0.95,   0.05,   0,     0,  0,
      0,      0.433,  0.567, 0,  0,
      0,      0.475,  0.525, 0,  0,
      0,      0,      0,     1,  0
    ];
  }


  /**
   * Called after all core objects have been constructed.
   * @return Promise resolved when this component has completed initialization
   */
  public initAsync(): Promise<void> {
    if (this._initPromise) return this._initPromise;

    const context = this.context;
    const config = context.systems.config;   // optional
    const formulas = context.systems.formulas!;
    const schema = context.systems.schema;   // optional

    return this._initPromise = super.initAsync()
      .then(() => config?.loadedAsync())
      .then(() => {
        // Setup event handlers..
        config?.on('configchange', this._configChanged);
        formulas.on('formulachange', this._formulasChanged);
        schema?.on('schemachange', this._schemaChanged);

        // Without ConfigSystem, we'll just have empty styles.
        this._configChanged(new Set<ConfigSection>(['styles', 'selectors']));
      });
  }

  /**
   * Called after all core objects have been initialized.
   * @return Promise resolved when this component has completed startup
   */
  public startAsync(): Promise<void> {
    return super.startAsync();
  }


  /**
   * Called after completing an edit session to reset any internal state
   * @return Promise resolved when this component has completed resetting
   */
  public resetAsync(): Promise<void> {
    return Promise.resolve();
  }


  /**
   * The config changed (`configchange`): makes the styles and selectors again, if they're what changed.
   * One that can't be used is skipped, with a warning.
   * @param sections - The sections of the config that changed
   */
  protected _configChanged(sections: Set<ConfigSection>): void {
    const context = this.context;
    const config = context.systems.config;   // optional

    if (!sections.has('styles') && !sections.has('selectors')) return;

    const skip = (section: ConfigSection, key: string, err: unknown): void => {
      console.warn(`StyleSystem: skipping ${section} "${key}":`, err);  // eslint-disable-line no-console
    };

    for (const scopeID of new Set<ScopeID>([...this._scopes.keys(), ...(config?.scopeIDs ?? [])])) {
      const scope = this.getScope(scopeID);
      scope.styles = new Map<StyleID, Style>();
      scope.selectors = new Map<StyleSelectorID, StyleSelector>();

      for (const [key, { props, assetID, assetVersion }] of config?.items(scopeID, 'styles') ?? []) {
        try {
          scope.styles.set(key, new Style(context, { ...props, id: key, assetID, assetVersion, scopeID }));
        } catch (err) {
          skip('styles', key, err);
        }
      }
      for (const [key, { props, assetID, assetVersion }] of config?.items(scopeID, 'selectors') ?? []) {
        try {
          scope.selectors.set(key, new StyleSelector(context, { ...props, id: key, assetID, assetVersion, scopeID }));
        } catch (err) {
          skip('selectors', key, err);
        }
      }
    }

    this._styleChanged();
  }


  /**
   * Get the scope data for a specific scope ID.
   * If the scope doesn't exist yet, it is created and cached automatically.
   * @param scopeID - ID of the scope to look up
   * @return The scope data
   */
  public getScope(scopeID: ScopeID): StyleScope {
    let scope = this._scopes.get(scopeID);
    if (!scope) {
      scope = {
        styles:    new Map<StyleID, Style>(),
        selectors: new Map<StyleSelectorID, StyleSelector>()
      };
      this._scopes.set(scopeID, scope);
    }
    return scope;
  }


  /**
   * Resolves the display style for a set of OSM tags and optional geometry.
   * @param tags - OSM tags to match to a display style
   * @param geometry - Optional geometry type (if provided, will look up preset icon from SchemaSystem)
   * @param scopeID - Optional scope ID for scoped matching (defaults to 'osm')
   * @return Styling info for the given tags
   */
  public styleMatch(tags: OsmTags, geometry?: GeometryType, scopeID: ScopeID = 'osm'): MatchedStyle {
    const context = this.context;
    const formulas = context.systems.formulas!;
    const schema = context.systems.schema;

    // Many features have the same tags (sidewalks, trees, untagged vertices), and matching costs
    // 80 µs on a Surface Pro 4. Callers change what they get, so each one gets a copy.
    // The key has only the tags that can change the match: most points have names and addresses.
    // (Of an address, only that there is one: the presets fall back to "Address" for any `addr:*`.)
    const matchKeys = this._getMatchKeys(scopeID);
    const lifecycle = matchKeys.lifecycle;
    const keys = matchKeys.keys;
    const tagKeys = Object.keys(tags).sort();
    const gated = tagKeys.some(k => matchKeys.gateKeys.has(k));
    let cacheKey = `${scopeID}\0${geometry ?? ''}`;
    let hasAddress = false;
    for (const k of tagKeys) {
      const v = tags[k];
      const colon = k.indexOf(':');
      if (keys.has(k) || (gated && matchKeys.gatedKeys.has(k)) || lifecycle.has(v) || lifecycle.has(k) ||
        (colon !== -1 && lifecycle.has(k.slice(0, colon))) || matchKeys.hasWholeTags
      ) {
        cacheKey += `\0${k}\0${v}`;
      } else if (k.startsWith('addr:')) {
        hasAddress = true;
      }
    }
    if (hasAddress) cacheKey += '\0addr:*';
    const cached = this._matchCache.get(cacheKey);
    if (cached) return cloneMatchedStyle(cached);

    // Use per-scope data for the requested scope, falling back to '*' common scope.
    const scope = this.getScope(scopeID);
    const common = this.getScope('*');
    const scopeStyles = scope.styles.size ? scope.styles : common.styles;
    const scopeSelectors = scope.selectors.size ? scope.selectors : common.selectors;

    let defaults = scopeStyles.get('DEFAULTS') ?? common.styles.get('DEFAULTS');

    // If DEFAULTS doesn't exist, construct a minimal default style.
    if (!defaults) {
      defaults = new Style(context, { id: 'DEFAULTS', ...styleDefaults });
    }

    // Find all matching selectors, ordered by weight increasing (higher overrides lower)
    let matchingSelectors = StyleSelector.findAll(scopeSelectors.values(), tags, geometry);

    // What's there now counts over what was there or will be: `highway=cycleway` + `railway=razed` is a cycleway.
    // So if a live selector gives a color, leave out those that go by a tag of the past or the future.
    // One that gives only a pattern (`surface=grass`) or a width doesn't say what the feature is.
    const liveSelectors = matchingSelectors.filter(selector => {
      return !selector.formula.expression.reads.tags.some(k => {
        const form = formulas.lifecycleOf(k, tags[k]);
        return form === 'value' || form === 'prefix';
      });
    });
    const isLive = liveSelectors.some(selector => selector.styleIDs.some(styleID => {
      const props = scopeStyles.get(styleID)?.resolved;
      return [props?.base, props?.fill, props?.casing, props?.stroke, props?.marker].some(group => group?.color !== undefined);
    }));
    if (isLive) {
      matchingSelectors = liveSelectors;
    }

    // Start with an empty style and apply matching selectors in order of increasing weight.
    // (note that `defaults` gets applied later, only to fill in missing values)
    let combinedProps: Partial<StyleProps> = {};
    const combinedIDs = new Set<string>();

    for (const selector of matchingSelectors) {
      for (const styleID of selector.styleIDs) {
        const style = scopeStyles.get(styleID);
        if (style) {
          combinedProps = utilDeepMerge(combinedProps, style.resolved) as StyleProps;
          combinedIDs.add(styleID);
        } else {
          console.error(`invalid styleID: ${styleID}`);  // eslint-disable-line
        }
      }
    }

    // Build result from resolved style properties.
    // Pass defaults so resolvedStyle() can layer it between styleDefaults and fallbacks.
    const combinedID = [...combinedIDs].join(',') || 'empty';
    const matched = new Style(this.context, { id: combinedID, ...combinedProps });
    const result: MatchedStyle = matched.resolvedStyle(defaults);

    // If icon.image is not set by the style, try to get it from the preset
    if (!result.icon.image && geometry) {
      if (schema) {
        let preset = schema.matchTags(tags, geometry);
        let iconName = preset?.props?.icon;

        // If we didn't get an icon for a point, try matching it as a 'vertex'.
        // This is just to choose a better icon for an otherwise empty-looking pin.
        if (!iconName && geometry === 'point') {
          preset = schema.matchTags(tags, 'vertex');
          iconName = preset?.props?.icon;
        }

        if (iconName) {
          result.icon.image = iconName;
        }
      }
    }

    // Apply structure overrides (bridge, tunnel, embankment, surface)
    this._applyStructureOverrides(result, tags);

    // Apply lifecycle overrides if applicable
    const hasLifecycleTag = this._hasLifecycleTag(tags, isLive);
    if (hasLifecycleTag) {
      this._applyLifecycleOverrides(result, scopeStyles);
    }

    // Validate fill pattern
    this._validateFillPattern(result, tags);

    if (this._matchCache.size >= MATCH_CACHE_SIZE) {
      this._matchCache.clear();
    }
    this._matchCache.set(cacheKey, result);

    return cloneMatchedStyle(result);
  }


  /**
   * Scan tags for lifecycle keywords in any of their various forms.
   * @param tags - OSM tags to scan
   * @param isLive - Whether the style is of something that's there now (e.g. `highway=cycleway`)
   * @return True if a lifecycle tag is found
   * @see Rapid#1312, Rapid#1199, Rapid#791, Rapid#535
   */
  protected _hasLifecycleTag(tags: OsmTags, isLive: boolean): boolean {
    const context = this.context;
    const formulas = context.systems.formulas!;

    for (const [k, v] of Object.entries(tags)) {
      const form = formulas.lifecycleOf(k, v);

      // Lifecycle key, e.g. `demolished=yes`
      // (applies to the whole feature, live or not)
      if (form === 'key') {
        return true;

      // Lifecycle value, e.g. `railway=demolished`, or key prefix, e.g. `demolished:railway=rail`
      // (applies only if nothing live is controlling the styling)
      } else if (form && !isLive) {
        return true;
      }
    }
    return false;
  }


  /**
   * Apply casing/stroke overrides for bridges, tunnels, embankments, cuttings, and unpaved surfaces.
   * @param result - The result object to mutate
   * @param tags - OSM tags
   */
  protected _applyStructureOverrides(result: MatchedStyle, tags: OsmTags): void {
    const context = this.context;
    const formulas = context.systems.formulas!;

    const bridge = getTag(tags, 'bridge');
    const cutting = getTag(tags, 'cutting');
    const embankment = getTag(tags, 'embankment');
    const highway = getTag(tags, 'highway');
    const tunnel = getTag(tags, 'tunnel');
    const surface = getTag(tags, 'surface');

    // Bridge/embankment/cutting: wider black casing
    if (bridge || embankment || cutting) {
      result.casing.width ??= 1;  // make sure there is a casing
      result.casing.width += 7;
      result.casing.color = 0x000000;
      result.casing.cap = 'butt';
      if (embankment || cutting) {
        result.casing.dash = [2, 4];
      }
    }

    // Tunnel: reduced stroke opacity
    if (tunnel) {
      result.stroke.opacity = 0.5;
    }

    // Bumpy casing for roads with unpaved surface
    // (Without a `surface`, assume that a road is paved, but a track isn't unless it's `tracktype=grade1`)
    if ((surface || highway === 'track') && formulas.get('road_highway')?.matches(tags)) {
      const isPaved = formulas.get('surface_paved')?.matches(tags);
      if (!isPaved) {
        if (!bridge) result.casing.color = 0xcccccc;
        result.casing.cap = 'butt';
        result.casing.dash = [4, 4];
      }
    }
  }


  /**
   * Apply lifecycle overrides (dashed lines for abandoned, proposed, etc.).
   * @param result - The result object to mutate
   * @param scopeStyles - The scoped styles map to look up LIFECYCLE style from
   */
  protected _applyLifecycleOverrides(result: MatchedStyle, scopeStyles: Map<StyleID, Style>): void {
    const lifecycle = scopeStyles.get('LIFECYCLE');
    if (!lifecycle) return;

    for (const group of ['fill', 'casing', 'stroke'] as const) {
      for (const prop of ['width', 'color', 'opacity', 'cap', 'dash'] as const) {
        const lifecycleGroup = lifecycle[group] as Record<string, unknown> | undefined;
        const value = lifecycleGroup?.[prop];
        if (value !== undefined) {
          (result[group] as unknown as Record<string, unknown>)[prop] = value;
        }
      }
    }
  }


  /**
   * Validate and clear invalid fill patterns.
   * @param result - The result object to validate
   * @param tags - OSM tags (to check for building exception)
   */
  protected _validateFillPattern(result: MatchedStyle, tags: OsmTags): void {
    const building = getTag(tags, 'building');
    if (building) return;  // exception: don't apply patterns to buildings

    if (result.fill.pattern && !this.patternIDs.has(result.fill.pattern)) {
      console.error(`invalid patternID: ${result.fill.pattern}`);  // eslint-disable-line
      result.fill.pattern = undefined;
    }
  }


  /**
   * Forget the styles already matched when the schema changes:
   * a matched style takes its icon from it.
   */
  protected _schemaChanged(): void {
    this._matchCache.clear();
    this._matchKeys.clear();
  }


  /**
   * A variable or a formula changed (`FormulaSystem`'s `formulachange`). A `var()` or a selector's formula can
   * read the variables, so resolve them again. (If the styles changed too, they may have been already.)
   * The overrides ask the formulas, so forget the styles already matched.
   */
  protected _formulasChanged(): void {
    const context = this.context;
    const formulas = context.systems.formulas!;

    if (formulas.variables !== this._variables) {
      this._styleChanged();
    } else {
      this._matchCache.clear();
    }
  }


  /**
   * Works out which tags can change what `styleMatch` returns for a scope, for its cache key:
   * the keys the scope's selectors read, the keys of the presets that pick an icon (their tags
   * and `addTags`), the keys the overrides read, and the lifecycle words.
   * The 41,000 suggestion presets (brands, operators) score on `name` and `brand` in their
   * `addTags`, but only a feature with their `brand:wikidata` (or the like) can match one: those
   * keys count only for such a feature.
   * @param scopeID - The scope being matched
   * @return The tags that matter
   */
  protected _getMatchKeys(scopeID: ScopeID): MatchKeys {
    const cached = this._matchKeys.get(scopeID);
    if (cached) return cached;

    const context = this.context;
    const formulas = context.systems.formulas!;
    const schema = context.systems.schema;

    const keys = new Set<string>(STRUCTURE_KEYS);
    let hasWholeTags = false;

    const scope = this.getScope(scopeID);
    const selectors = scope.selectors.size ? scope.selectors : this.getScope('*').selectors;
    for (const selector of selectors.values()) {
      const expression = selector.formula.expression;
      for (const k of expression.reads.tags) keys.add(k);
      hasWholeTags ||= expression.wholeMaps.has('tags');
    }

    // `schema.matchTags()` looks up presets by key, and scores them on their `addTags` too
    const osmScope = schema?.getScope('osm');
    const presets = new Set<Preset>();
    for (const preset of osmScope?.presets.values() ?? []) {
      if (preset.isFallback()) continue;   // (it isn't matched by its tags)
      for (const k in preset.tags) {
        keys.add(k);
        presets.add(preset);
      }
    }
    const genericKeys = new Set<string>();
    for (const preset of presets) {
      if (!preset.props.suggestion) {
        for (const k of Object.keys(preset.tags)) genericKeys.add(k);
      }
    }
    const gateKeys = new Set<string>();
    const gatedKeys = new Set<string>();
    for (const preset of presets) {
      const extraKeys = Object.keys(preset.addTags).filter(k => !(k in preset.tags));
      if (!extraKeys.length) continue;
      const gates = preset.props.suggestion ? Object.keys(preset.tags).filter(k => !genericKeys.has(k)) : [];
      if (gates.length) {
        for (const k of gates) gateKeys.add(k);
        for (const k of extraKeys) gatedKeys.add(k);
      } else {
        for (const k of extraKeys) keys.add(k);
      }
    }

    const lifecycle = formulas.variables.get('lifecycle_words')?.asSet() ?? new Set<string>();
    const result: MatchKeys = { keys, hasWholeTags, lifecycle, gateKeys, gatedKeys };
    this._matchKeys.set(scopeID, result);
    return result;
  }


  /**
   * Called whenever the style changes.
   * Resolves `var()` references in styles, and forgets the selectors' parsed formulas, then dirties all features
   * so they get re-styled, triggers a redraw, and emits a 'stylechange' event.
   */
  protected _styleChanged(): void {
    const context = this.context;
    const formulas = context.systems.formulas!;
    const gfx = context.systems.gfx;

    this._matchCache.clear();
    this._matchKeys.clear();

    // Resolve var() references in styles against the variables that formulas read
    this._variables = formulas.variables;
    for (const scope of this._scopes.values()) {
      for (const style of scope.styles.values()) {
        style.reset();
        style.resolveVariables(this._variables);
      }
      for (const selector of scope.selectors.values()) {
        selector.reset();
      }
    }

    // Mark all features dirty so they re-fetch their styles on the next render
    gfx?.scene?.dirtyScene();
    gfx?.immediateRedraw();
    this.emit('stylechange');
  }
}
