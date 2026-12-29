import { AbstractSystem } from './AbstractSystem.ts';
import { utilDeepMerge } from '../util/deep_merge.ts';
import { Style, styleDefaults } from '../lib/Style.ts';
import { StyleSelector } from '../lib/StyleSelector.ts';
import { Variable } from '../lib/Variable.ts';
import { utilIterable } from '../util/iterable.ts';
import { utilExtractValues, utilWildcardDelete } from '../util/string.ts';

import type { Context } from '../Context.ts';
import type { OsmTags } from '../data/types.ts';
import type { Preset } from '../lib/Preset.ts';
import type { PropMatcher } from '../lib/PropMatcher.ts';
import type { StyleProps, FillStyleProps, LineStyleProps, PointStyleProps, LabelStyleProps, ViewfieldStyleProps } from '../lib/Style.ts';
import type { StyleSelectorProps } from '../lib/StyleSelector.ts';
import type { VariableValue, VariableProps } from '../lib/Variable.ts';
import type { OneOrMore } from '../util/iterable.ts';


/** Style Groups supported by the style system */
export type StyleGroup =
  | 'base' | 'fill' | 'casing' | 'stroke' | 'marker' | 'icon'
  | 'viewfield' | 'lineMarker' | 'sidedMarker' | 'label';

/**
 * Input format for data to merge into the `StyleSystem`.
 */
export interface StyleInput {
  /** An asset identifier, e.g. 'rapid_style' (required) */
  assetID: AssetID;
  /** A string version specifier, e.g. '1.0.0' */
  assetVersion?: string;
  /** Array of scoped style input data, each must contain a scope identifier */
  scopes?: StyleInputScope[];
}

/**
 * Input format for a single scope of style data.
 */
export interface StyleInputScope {
  /** Scope identifier that this input data applies to (required - defaults to 'osm') */
  scope: ScopeID;
  /** Object mapping VariableID to Variable value (or null to delete) */
  variables?: Record<VariableID, VariableValue | null>;
  /** Object mapping StyleID to Style props (or null to delete) */
  styles?: Record<StyleID, Partial<StyleProps> | null>;
  /** Object mapping StyleSelectorID to StyleSelector props (or null to delete) */
  selectors?: Record<StyleSelectorID, Partial<StyleSelectorProps> | null>;
}

/**
 * Internal per-scope storage for loaded style data.
 */
export interface StyleScope {
  /** Map of VariableIDs to instantiated Variables */
  variables: Map<VariableID, Variable>;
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
  /** The selectors' matchers that match keys by a pattern */
  patterns: PropMatcher[];
  /** Lifecycle prefixes: they matter as a key, a key's prefix, or a value (see `_hasLifecycleTag`) */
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
 * - A `StyleSelector` defines *when* a style applies, using tag-matching conditions
 *   with AND semantics (all conditions must match). Each selector references one or more
 *   `styleIDs` to apply.
 * - A `Variable` is a named value list that can be referenced from Styles and Selectors
 *   via `var()` syntax, allowing shared values to be defined once.
 *
 * **Scoped Architecture:**
 * Data is organized into scopes (e.g. 'osm', '*'). Each scope has its own Styles,
 * Selectors, and Variables. When matching, the system falls back from the requested scope
 * to the '*' common scope. Data is loaded via `merge()`, which accepts scoped input and
 * processes Variables before Styles/Selectors (since they may contain `var()` references).
 *
 * **Style Matching (`styleMatch`):**
 * All matching selectors are collected and sorted by weight.
 * Styles from matching selectors are deep-merged in order of increasing
 * weight, so higher weighted selectors override lower weighted selectors.
 *
 * **Default assets loaded at init time:**
 * - `rapid_style` — Style declarations, selectors, and variables (from `data/rapid_style.json5`)
 *
 * Custom style data can be merged in to supplement or override the defaults.
 *
 * Properties available:
 * - `defaultAssetIDs` - Default assetIDs that are loaded if no custom assets are requested
 * - `loadedAssetIDs`  - Map<AssetID, string> - assetIDs that have been loaded (maps to version string)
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

  /** Default style file assetIDs */
  protected _defaultAssetIDs: Set<AssetID>;
  /** Currently loaded style file assetIDs, maps to the version string that was loaded, if known */
  protected _loadedAssetIDs: Map<AssetID, string>;
  /** Requested style file assetIDs - optional, these can be different than the default files */
  protected _requestedAssetIDs: Set<AssetID> | null;
  /** Styles already matched, by scope, geometry and tags (see `styleMatch`) */
  protected _matchCache: Map<string, MatchedStyle>;
  /** For each scope, the tags that can change what `styleMatch` returns (see `_getMatchKeys`) */
  protected _matchKeys: Map<ScopeID, MatchKeys>;
  /** The shared variables that the `var()`s were resolved with (see `FormulaSystem.variables`) */
  protected _variables: Map<VariableID, Variable> | null;
  /** Bumped on every change, see `generation` */
  protected _generation: number;
  /** How many style loads are in progress (see `isLoading`) */
  protected _loadingCount: number;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super(context);
    this.id = 'styles';
    this.optionalDependencies = new Set<SystemID>(['assets', 'formulas', 'gfx', 'schema', 'urlhash']);

    this._scopes = new Map<ScopeID, StyleScope>();

    this._defaultAssetIDs = new Set<AssetID>(['rapid_style']);
    this._loadedAssetIDs = new Map<AssetID, string>();
    this._requestedAssetIDs = null;
    this._matchCache = new Map<string, MatchedStyle>();
    this._matchKeys = new Map<ScopeID, MatchKeys>();
    this._variables = null;
    this._generation = 0;
    this._loadingCount = 0;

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
    this._formulasChanged = this._formulasChanged.bind(this);
    this._hashChanged = this._hashChanged.bind(this);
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
    const assets = context.systems.assets;
    const formulas = context.systems.formulas;
    const schema = context.systems.schema;
    const urlhash = context.systems.urlhash;

    return this._initPromise = super.initAsync()
      .then(() => {
        const prerequisites = [
          assets?.initAsync(),
          urlhash?.initAsync()
        ];
        return Promise.all(prerequisites.filter(Boolean));
      })
      .then(() => {
        // Setup event handlers..
        urlhash?.on('hashchange', this._hashChanged);
        formulas?.on('formulachange', this._formulasChanged);
        schema?.on('schemachange', this._schemaChanged);

        // If AssetSystem is available, tell it about default style files and load them.
        // Without AssetSystem, we'll just have empty styles.
        if (assets) {
          assets.registerAsset('rapid_style', { preferred: 'data/rapid_style.min.json5' });
          return this.loadStyleAssetsAsync();
        } else {
          this.resetAll();
          return Promise.resolve();
        }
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
   * Loads the style definitions from the assets system.
   * @return Promise fulfilled when the style assets have been loaded
   */
  public loadStyleAssetsAsync(): Promise<void> {
    const context = this.context;
    const assets = context.systems.assets;
    const gfx = context.systems.gfx;

    // Clear out whatever was loaded before.
    // (While the assets load, the variables aren't settled, see `isLoading`.)
    if (assets) {
      this._loadingCount++;
    }
    this.resetAll();

    // If AssetSystem is not available, we can't load style files.
    // resetAll() has already set up empty maps.
    if (!assets) {
      return Promise.resolve();
    }

    const unpause = gfx?.pause();  // block rendering

    // Load the style files
    const which = this._requestedAssetIDs ?? this._defaultAssetIDs;
    const assetIDs = [...which];

    // Type guard, see https://stackoverflow.com/a/73913774/7620
    const isFulfilled = <T,>(p:PromiseSettledResult<T>): p is PromiseFulfilledResult<T> => p.status === 'fulfilled';
    const isRejected = <T,>(p:PromiseSettledResult<T>): p is PromiseRejectedResult => p.status === 'rejected';

    return Promise.allSettled(
      assetIDs.map(assetID => assets.loadAssetAsync(assetID))
    )
    .then(results => {
      // Process the loaded data
      const fulfilledValues = results.filter(isFulfilled).map(p => p.value);
      for (const value of fulfilledValues as StyleInput[]) {
        if (value.assetID === 'rapid_style') {
          value.assetVersion ||= context.version;
        }
        this.merge(value);
      }

      for (const result of results) {
        if (isRejected(result)) {
          console.error(result.reason);  // eslint-disable-line no-console
        }
      }
    })
    .finally(() => {
      this._loadingCount--;
      this._styleChanged();
      unpause?.();  // resume rendering
      gfx?.scene?.reset();  // throw it all away
    });

  }


  /**
   * This puts the StyleSystem internal data back to its initial state, i.e. no styles.
   */
  public resetAll(): void {
    this._loadedAssetIDs.clear();
    this._scopes.clear();

    this._styleChanged();
  }


  /**
   * A number that changes on every style change (every `stylechange` event).
   * @return  The generation
   * @readonly
   */
  public get generation(): number {
    return this._generation;
  }

  /**
   * Whether a load is in progress: the styles are emptied, and then their files are merged one by one.
   * @return  `true` while the styles aren't all there
   * @readonly
   */
  public get isLoading(): boolean {
    return this._loadingCount > 0;
  }

  /**
   * Returns the default assetIDs. These are the style assets that Rapid will load by default.
   * @return  Default assetIDs
   * @readonly
   */
  public get defaultAssetIDs(): Set<AssetID> {
    return this._defaultAssetIDs;
  }

  /**
   * Returns the loaded assetIDs, along with their version numbers if known.
   * @return  Loaded assetIDs
   * @readonly
   */
  public get loadedAssetIDs(): Map<AssetID, string> {
    return this._loadedAssetIDs;
  }

  /**
   * Allows user to request different style asset files than what Rapid uses by default.
   *
   * If set before init time, these assets will be loaded at init time when init calls `loadStyleAssetsAsync`.
   * You can also change this after init time, but then you'll need to call `loadStyleAssetsAsync` again.
   *
   * The 'default' keyword is special - if found in the list, it will expand to all the default IDs.
   *
   * You can set `requestedAssetIDs` to an empty list ''.  In this case, subsequent calls to
   *   `loadStyleAssetsAsync` will load nothing, you'll have only empty styles.
   * You can also pass `null` - in this case the `requestedAssetIDs` list is not used,
   *   and subsequent calls to `loadStyleAssetsAsync` will use the `defaultAssetIDs` Set.
   * @param vals - A `string`, `Array<string>` or `Set<string>` of assetIDs to load (or `null` to disable)
   */
  public set requestedAssetIDs(vals: OneOrMore<AssetID> | null) {
    if (vals === null || vals === undefined) {
      this._requestedAssetIDs = null;
      return;
    }

    this._requestedAssetIDs = new Set<AssetID>();
    for (const assetID of utilIterable(vals)) {
      if (!assetID) continue;
      if (assetID === 'default') {
        for (const defaultID of this._defaultAssetIDs) {
          this._requestedAssetIDs.add(defaultID);
        }
      } else {
        this._requestedAssetIDs.add(assetID);
      }
    }
  }
  /** Returns the currently requested style asset IDs, or null if using defaults.
   * @return  The requested asset IDs, or `null` when using defaults
   */
  public get requestedAssetIDs(): Set<AssetID> | null {
    return this._requestedAssetIDs;
  }


  /**
   * Accepts an object containing new style data in scoped format:
   * ```ts
   * {
   *   assetID: '',       // A string asset identifier, e.g. 'rapid_style'
   *   assetVersion: '',  // A string version specifier, e.g. '1.0.0'  (defaults to 'unknown' if not present)
   *   scopes: [{
   *     scope: 'osm',       // A string identifier, which scope these declarations apply to.
   *     styles: { … },      // Object<StyleID, Partial<StyleProps>>
   *     selectors: { … }    // Object<SelectorID, Partial<StyleSelectorProps>>
   *   }]
   * }
   * ```
   *
   * When merging:
   *  - Items are processed in the order they appear.
   *  - New items will replace existing items that have the same `id`.
   *     `"motorway": { casing: { color: 0xff0000 }, … }`    <-- `motorway` style replaced
   *  - If no new data supplied (null), this is treated as a delete.
   *     `"motorway": null`                                   <-- `motorway` style deleted
   *  - Wildcard characters '*' and '?' are allowed when deleting.
   *     `"motor*": null`                                     <-- all `motor*` styles deleted
   *
   * @param input - style data to merge into the system
   * @throws Will throw if given data does not contain an `assetID`, or if the `assetID` has already been merged
   */
  public merge(input: StyleInput): void {
    const context = this.context;
    const assetID = input.assetID;
    const assetVersion = input.assetVersion ?? 'unknown';

    if (!assetID) {
      throw new Error('StyleSystem.merge(): data must include assetID');
    }
    if (this._loadedAssetIDs.has(assetID)) {
      throw new Error(`StyleSystem.merge(): assetID '${assetID}' was already merged`);
    }

    this._loadedAssetIDs.set(assetID, assetVersion);

    // Process each scope
    const inputScopes = input.scopes ?? [];
    for (const inputScope of inputScopes) {
      const scopeID = inputScope.scope ?? 'osm';

      // Get or create a data cache for this scopeID
      const scope = this.getScope(scopeID);

      // Merge Variables (before Styles/Selectors, since selectors may reference variables)
      if (inputScope.variables) {
        for (const [variableID, value] of Object.entries(inputScope.variables)) {
          if (value !== null && value !== undefined) {   // add or replace
            const varProps: Partial<VariableProps> = { id: variableID, assetID, scopeID, value };
            const variable = new Variable(context, varProps);
            scope.variables.set(variableID, variable);

          } else {   // remove
            utilWildcardDelete(scope.variables, variableID);
          }
        }
      }

      // Merge Styles
      if (inputScope.styles) {
        for (const [styleID, props] of Object.entries(inputScope.styles)) {
          if (props) {   // add or replace
            const setProps = { ...props, id: styleID, assetID, assetVersion, scopeID } as Partial<StyleProps>;
            const style = new Style(context, setProps);
            scope.styles.set(styleID, style);
          } else {   // remove
            utilWildcardDelete(scope.styles, styleID);
          }
        }
      }

      // Merge StyleSelectors
      if (inputScope.selectors) {
        for (const [selectorID, props] of Object.entries(inputScope.selectors)) {
          if (props) {  // add or replace
            const setProps = { ...props, id: selectorID, assetID, assetVersion, scopeID } as Partial<StyleSelectorProps>;
            const selector = new StyleSelector(context, setProps);
            scope.selectors.set(selectorID, selector);
          } else {   // remove
            utilWildcardDelete(scope.selectors, selectorID);
          }
        }
      }
    }

    this._styleChanged();
  }


  /**
   * Respond to any changes appearing in the url hash
   * @param currParams - The current hash parameters
   * @param prevParams - The previous hash parameters
   */
  protected _hashChanged(currParams: Map<string, string>, prevParams: Map<string, string>): void {
    // style
    // AssetIDs to request, e.g. `style=default,my_presets`
    const newStyle = currParams.get('style');
    const oldStyle = prevParams.get('style');
    if (newStyle !== oldStyle) {
      if (typeof newStyle === 'string') {
        this.requestedAssetIDs = utilExtractValues(newStyle).filter(Boolean);
      } else {
        this.requestedAssetIDs = null;
      }
      this.loadStyleAssetsAsync();
    }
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
        variables:  new Map<VariableID, Variable>(),
        styles:     new Map<StyleID, Style>(),
        selectors:  new Map<StyleSelectorID, StyleSelector>()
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
        (colon !== -1 && lifecycle.has(k.slice(0, colon))) || matchKeys.patterns.some(m => m.looksAt(k))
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
    const matchInfo = { tags, geometry };
    const matchingSelectors = StyleSelector.findAll(scopeSelectors.values(), matchInfo);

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

    // Extract styleKey from most specific selector (for lifecycle handling)
    let styleKey: string | undefined;
    if (matchingSelectors.length > 0) {
      const bestSelector = matchingSelectors[0];
      const tagMatchers = bestSelector.tagMatchers;
      if (tagMatchers.length > 0) {
        const k = tagMatchers[0].key;
        styleKey = Array.isArray(k) ? k[0] : k;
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
    const hasLifecycleTag = this._hasLifecycleTag(tags, styleKey);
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
   * @param styleKey - The primary style key (e.g. 'highway'), if any
   * @return True if a lifecycle tag is found
   * @see Rapid#1312, Rapid#1199, Rapid#791, Rapid#535
   */
  protected _hasLifecycleTag(tags: OsmTags, styleKey: string | undefined): boolean {
    const schema = this.context.systems.schema;
    const lifecyclePrefixes = schema?.getScope('osm')?.variables?.get('lifecycle_prefixes')?.asSet();
    if (!lifecyclePrefixes?.size) return false;

    for (const [k, v] of Object.entries(tags)) {
      // Lifecycle key, e.g. `demolished=yes`
      // (applies to all tags, styleKey doesn't matter)
      if (lifecyclePrefixes.has(k) && v !== 'no') {
        return true;

      // Lifecycle value, e.g. `railway=demolished`
      // (applies only if `k` is styleKey or there is no styleKey controlling styling)
      } else if ((!styleKey || k === styleKey) && lifecyclePrefixes.has(v)) {
        return true;

      // Lifecycle key prefix, e.g. `demolished:railway=rail`
      // (applies only if there is no styleKey controlling the styling)
      } else if (!styleKey && v !== 'no') {
        const colonIdx = k.indexOf(':');
        if (colonIdx !== -1 && lifecyclePrefixes.has(k.substring(0, colonIdx))) {
          return true;
        }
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
    const schema = context.systems.schema;

    const bridge = getTag(tags, 'bridge');
    const cutting = getTag(tags, 'cutting');
    const embankment = getTag(tags, 'embankment');
    const highway = getTag(tags, 'highway');
    const tracktype = getTag(tags, 'tracktype');
    const tunnel = getTag(tags, 'tunnel');
    let surface = getTag(tags, 'surface');

    // Assume unimproved (non-grade1) tracks have 'dirt' surface
    if (highway === 'track' && tracktype !== 'grade1') {
      surface = surface || 'dirt';
    }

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
    if (surface && highway) {
      const osmRulesets = schema?.getScope('osm')?.rulesets;
      const isRoad = osmRulesets?.get('major_vehicular')?.match({ highway }) ||
                     osmRulesets?.get('minor_vehicular')?.match({ highway });
      if (isRoad) {
        const isPaved = osmRulesets?.get('surface_paved')?.match({ surface });
        if (!isPaved) {
          if (!bridge) result.casing.color = 0xcccccc;
          result.casing.cap = 'butt';
          result.casing.dash = [4, 4];
        }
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
   * a matched style takes its icon, lifecycle prefixes and rulesets from it.
   */
  protected _schemaChanged(): void {
    this._matchCache.clear();
    this._matchKeys.clear();
  }


  /**
   * The variables may have changed (`FormulaSystem`'s `formulachange`), and a `var()` can read the
   * schema's: resolve them again if so. (After a change to a style, they have been already.)
   */
  protected _formulasChanged(): void {
    const context = this.context;
    const formulas = context.systems.formulas!;

    if (formulas.variables !== this._variables) {
      this._styleChanged();
    }
  }


  /**
   * Works out which tags can change what `styleMatch` returns for a scope, for its cache key:
   * the keys the scope's selectors read, the keys of the presets that pick an icon (their tags
   * and `addTags`), the keys the overrides read, and the lifecycle prefixes.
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
    const schema = context.systems.schema;

    const keys = new Set<string>(STRUCTURE_KEYS);
    const patterns: PropMatcher[] = [];

    const scope = this.getScope(scopeID);
    const selectors = scope.selectors.size ? scope.selectors : this.getScope('*').selectors;
    for (const selector of selectors.values()) {
      for (const matcher of selector.tagMatchers) {
        if (matcher.keyOp === '~') {
          patterns.push(matcher);
        } else {
          for (const k of (Array.isArray(matcher.key) ? matcher.key : [matcher.key])) keys.add(k);
        }
      }
    }

    // `schema.matchTags()` looks up presets by key, and scores them on their `addTags` too
    const osmScope = schema?.getScope('osm');
    const presets = new Set<Preset>();
    for (const keyIndex of osmScope?.matchIndex.values() ?? []) {
      for (const [k, valueIndex] of Object.entries(keyIndex)) {
        keys.add(k);
        for (const indexed of Object.values(valueIndex)) {
          for (const preset of indexed) presets.add(preset);
        }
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

    const lifecycle = osmScope?.variables?.get('lifecycle_prefixes')?.asSet() ?? new Set<string>();
    const result: MatchKeys = { keys, patterns, lifecycle, gateKeys, gatedKeys };
    this._matchKeys.set(scopeID, result);
    return result;
  }


  /**
   * Called whenever the style changes.
   * Resolves `var()` references in styles and selectors, then dirties all features
   * so they get re-styled, triggers a redraw, and emits a 'stylechange' event.
   */
  protected _styleChanged(): void {
    const context = this.context;
    const formulas = context.systems.formulas;
    const gfx = context.systems.gfx;

    this._generation++;
    this._matchCache.clear();
    this._matchKeys.clear();

    // Resolve var() references in styles and selectors against scope variables,
    // and then those that formulas read, which has the schema's too
    this._variables = formulas?.variables ?? null;
    for (const scope of this._scopes.values()) {
      const variables = new Map<VariableID, Variable>([...(this._variables ?? []), ...scope.variables]);
      for (const style of scope.styles.values()) {
        style.reset();
        style.resolveVariables(variables);
      }
      for (const selector of scope.selectors.values()) {
        selector.reset();
        selector.resolveVariables(variables);
      }
    }

    // Mark all features dirty so they re-fetch their styles on the next render
    gfx?.scene?.dirtyScene();
    gfx?.immediateRedraw();
    this.emit('stylechange');
  }
}
