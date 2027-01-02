import JSON5 from 'json5';
import { AbstractSystem } from './AbstractSystem.ts';
import { FetchTimeoutError } from '../util/fetch_response.ts';
import { utilCDNPath, utilDependencyVersion } from '../util/dependencies.ts';
import { utilExtractValues, utilWildcardDelete } from '../util/string.ts';

import type { AssetLoadOptions } from './AssetSystem.ts';
import type { CategoryProps } from '../lib/Category.ts';
import type { Context } from '../Context.ts';
import type { DatasetInputProps } from './RapidSystem.ts';
import type { DeprecationRule } from './SchemaSystem.ts';
import type { FieldProps } from '../lib/Field.ts';
import type { ImagerySourceProps } from '../lib/ImagerySource.ts';
import type { PresetProps } from '../lib/Preset.ts';
import type { RapidDataset } from '../lib/RapidDataset.ts';
import type { RapidLookupTableProps } from '../lib/RapidLookupTable.ts';
import type { StyleProps } from '../lib/Style.ts';
import type { StyleSelectorProps } from '../lib/StyleSelector.ts';
import type { VariableValue } from '../lib/Variable.ts';


/** The sections that a scope of a config file can have, and what an item of each one is */
export interface ConfigSectionProps {
  /** A named value that formulas and styles can read */
  variables: VariableValue;
  /** A formula in CEL, where a long one can be an array of its lines */
  formulas: string | string[];
  /** A Rapid dataset's definition, or the dataset itself if a service made it */
  datasets: DatasetInputProps | RapidDataset;
  /** A lookup table, for data mappings */
  tables: Omit<RapidLookupTableProps, 'id'>;
  /** An imagery source's definition (its key ignores case) */
  imagery: Partial<ImagerySourceProps>;
  /** How something looks */
  styles: Partial<StyleProps>;
  /** Which features get which styles */
  selectors: Partial<StyleSelectorProps>;
  /** A field for editing a tag or tags */
  fields: Partial<FieldProps>;
  /** A type of feature, by its tags */
  presets: Partial<PresetProps>;
  /** A group of presets */
  categories: Partial<CategoryProps>;
  /** By geometry type: the presets and categories offered for a new feature */
  defaults: (PresetID | CategoryID)[];
  /** Old tags, and what to replace them with. The key is made from the old tags, see `deprecatedKey`. */
  deprecated: DeprecationRule;
  /** By tag key: a tag to leave out of uploads */
  discarded: true;
}

/** One kind of thing in a scope of a config file */
export type ConfigSection = keyof ConfigSectionProps;

/** All of the sections */
export const configSections: readonly ConfigSection[] = [
  'variables', 'formulas', 'datasets', 'tables', 'imagery', 'styles', 'selectors',
  'fields', 'presets', 'categories', 'defaults', 'deprecated', 'discarded'
];

/**
 * One scope of a config file. Each section is an object of items by their key: a value adds the item, or
 * replaces all of it, and `null` removes it (and its key can have wildcards).
 */
export type ConfigInputScope = {
  /** Which kind of map data the sections are about, e.g. 'osm', or '*' (defaults to 'osm') */
  scope?: ScopeID;
} & {
  [section in ConfigSection]?: Record<string, ConfigSectionProps[section] | null>;
};

/** The content of a config file, or data in the same format (see `data/schema/main.schema.json`) */
export interface ConfigInput {
  /** Unique identifier for this input */
  assetID: AssetID;
  /** A version string, if known */
  assetVersion?: string;
  /** The scopes, applied in order */
  scopes?: ConfigInputScope[];
}

/**
 * Which part of the config `merge()` adds to, from the first one applied to the last:
 * - 'service' - what Rapid's services provide (their datasets), which goes under Rapid's own files
 * - 'builtin' - Rapid's own, which goes on top of its files
 * - 'app'     - an embedding app's
 */
export type ConfigPart = 'service' | 'builtin' | 'app';

/** One thing in a section. It's the same object until the input it comes from changes. */
export interface ConfigItem<P = unknown> {
  /** The item's key, as it's written in the input */
  id: string;
  /** What the input has for it. Don't change it: it belongs to the input. */
  props: P;
  /** The input that it comes from */
  assetID: AssetID;
  /** The input's version, or 'unknown' */
  assetVersion: string;
}

/** The items of a section, by their key (in lower case for `imagery`) */
export type ConfigItems<P = unknown> = ReadonlyMap<string, ConfigItem<P>>;

/** An input that has been checked, with its items made. An item that's `null` is a delete. */
interface ParsedInput {
  assetID: AssetID;
  sections: {
    scopeID: ScopeID;
    section: ConfigSection;
    items: [string, ConfigItem | null][];
  }[];
}

/** What came of loading some files */
interface LoadedFiles {
  /** The ones that can be used, in order */
  files: ParsedInput[];
  /** Why each of the others can't, by its assetID or URL */
  errors: Map<AssetID, unknown>;
}

/** The items by section, for each scope */
type MergedConfig = Map<ScopeID, Map<ConfigSection, Map<string, ConfigItem>>>;

/** The answer for a section that has no items */
const NO_ITEMS: ConfigItems<any> = new Map<string, ConfigItem<any>>();

/** Startup waits for a link's files, so a slow server gets one try, of this many milliseconds */
const LINK_LOAD_OPTIONS: AssetLoadOptions = { timeout: 10_000, retryWaits: [] };


/**
 * The `ConfigSystem` loads the config files, and merges them into one tree: the presets, styles,
 * imagery, datasets, formulas and so on, by scope, section and key. Other systems (the "owners")
 * make things from its items.
 *
 * It keeps one list of inputs, and a later one counts over an earlier one:
 *  1. Rapid's own: what its services provide (merged as 'service'), then the files in
 *     `defaultAssetIDs`, then what code merged as 'builtin'
 *  2. The embedding app's: what it merged with `merge()`
 *  3. The link's: the files in the `config=` url parameter
 *
 * An item is replaced whole, or removed. Nothing here looks inside one.
 *
 * For the plan, and the words used here, see [`design/config-system.md`](../../design/config-system.md).
 *
 * Properties available:
 * - `defaultAssetIDs` - The assetIDs of Rapid's own files (change it before init)
 * - `allowLink`       - `false` to ignore the `config=` url parameter (set it before init)
 * - `scopeIDs`        - The scopes that have any items
 * - `generation`      - A number that changes each time that any items do
 * - `linkErrors`      - The files in the `config=` url parameter that can't be used
 *
 * Events available:
 * - `configchange`     - Fires when any items changed, receives a `Set<ConfigSection>` of the sections they're in
 * - `linkerrorschange` - Fires when there are new `linkErrors`, or none anymore
 */
export class ConfigSystem extends AbstractSystem {

  /** The assetIDs of Rapid's own files, in order (must be changed before init) */
  public defaultAssetIDs: Set<AssetID>;
  /** Whether the `config=` url parameter is used (must be set before init) */
  public allowLink: boolean;

  /** The assetIDs (or URLs) in the `config=` url parameter, in order */
  protected _linkAssetIDs: AssetID[];

  /** Rapid's own files */
  protected _builtinFiles: ParsedInput[];
  /** What code merged, by the part it's in */
  protected _inputs: Record<ConfigPart, Map<AssetID, ParsedInput>>;
  /** The link's files */
  protected _linkFiles: ParsedInput[];
  /** The link's files that can't be used, see `linkErrors` */
  protected _linkErrors: Map<AssetID, unknown>;

  /** The files already parsed, by their content, so that a file keeps its items when others change */
  protected _parsedFiles: Map<unknown, ParsedInput>;
  /** All the inputs merged */
  protected _merged: MergedConfig;

  /** The newest load, or `null` before the first */
  protected _loading: Promise<void> | null;
  /** Whether a load has finished. Until then, nothing is merged. */
  protected _hasLoaded: boolean;
  /** Bumped when any items change, see `generation` */
  protected _generation: number;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super(context);
    this.id = 'config';
    this.optionalDependencies = new Set<SystemID>(['assets', 'urlhash']);

    // The order matters: 'rapid_schema' changes some of the presets in 'id_tagging_schema'.
    this.defaultAssetIDs = new Set<AssetID>([
      'id_tagging_schema', 'rapid_config', 'rapid_schema', 'rapid_style', 'editor_layer_index', 'rapid_imagery',
      'rapid_datasets'
    ]);
    this.allowLink = true;

    this._linkAssetIDs = [];
    this._builtinFiles = [];
    this._inputs = {
      service: new Map<AssetID, ParsedInput>(),
      builtin: new Map<AssetID, ParsedInput>(),
      app: new Map<AssetID, ParsedInput>()
    };
    this._linkFiles = [];
    this._linkErrors = new Map<AssetID, unknown>();
    this._parsedFiles = new Map<unknown, ParsedInput>();
    this._merged = new Map();
    this._loading = null;
    this._hasLoaded = false;
    this._generation = 0;

    // Ensure methods used as callbacks always have `this` bound correctly.
    this._hashChanged = this._hashChanged.bind(this);
  }


  /**
   * Called after all core objects have been constructed.
   * This starts loading the files, and doesn't wait for them (see `loadedAsync`).
   * @return  Promise resolved when this component has completed initialization
   */
  public override initAsync(): Promise<void> {
    if (this._initPromise) return this._initPromise;

    const context = this.context;
    const assets = context.systems.assets;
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
        urlhash?.on('hashchange', this._hashChanged);

        this._registerDefaultAssets();
        this._linkAssetIDs = this._parseLink(urlhash?.initialHashParams.get('config'));
        this._load();
      });
  }


  /**
   * Waits for the files that are wanted now. If that changes while they load, it waits for the new ones.
   * A file that can't be loaded is skipped, so this doesn't reject because of one.
   * @return  Promise resolved when the files have been loaded and merged
   */
  public loadedAsync(): Promise<void> {
    return this.initAsync()
      .then(() => {
        const loading = this._loading;
        return loading?.then(() => (this._loading === loading) ? undefined : this.loadedAsync());
      });
  }


  /**
   * The scopes that have any items.
   * @return  Array of scopeIDs
   * @readonly
   */
  public get scopeIDs(): ScopeID[] {
    return [...this._merged.keys()];
  }


  /**
   * A number that changes each time that any items do (every `configchange` event).
   * @return  The config's generation
   * @readonly
   */
  public get generation(): number {
    return this._generation;
  }


  /**
   * The files in the `config=` url parameter that couldn't be loaded, or aren't config files.
   * Each load makes a new Map.
   * @return  The errors, by the file's assetID or URL as it's written in the link
   * @readonly
   */
  public get linkErrors(): ReadonlyMap<AssetID, unknown> {
    return this._linkErrors;
  }


  /**
   * Returns the items of a section, with all the inputs merged.
   * It's the same Map until something in the section changes.
   * @param scopeID - The scope to look in
   * @param section - The section to get
   * @return  The items by their key. For `imagery` the keys are in lower case.
   */
  public items<S extends ConfigSection>(scopeID: ScopeID, section: S): ConfigItems<ConfigSectionProps[S]> {
    return (this._merged.get(scopeID)?.get(section) ?? NO_ITEMS) as ConfigItems<ConfigSectionProps[S]>;
  }


  /**
   * Adds data to the config, or replaces the data that was merged before with the same `assetID`.
   * ```ts
   * config.merge({
   *   assetID: 'my_city',
   *   scopes: [{
   *     scope: 'osm',
   *     presets: {
   *       'amenity/cafe': { … },    // adds this preset, or replaces all of it
   *       'natural/tree/*': null    // removes these
   *     }
   *   }]
   * });
   * ```
   * This works before init too. The data is merged once the first files are in.
   *
   * @param input - The data to merge
   * @param part - The part of the config to merge it into: 'app' for an embedding app's data (see `ConfigPart`)
   * @throws Will throw if the input isn't in the config format, and then nothing changes
   */
  public merge(input: ConfigInput, part: ConfigPart = 'app'): void {
    const parsed = parseInput(input);

    this._inputs[part].set(parsed.assetID, parsed);
    this._mergeAll();
  }


  /**
   * Takes out data that was added with `merge()`.
   * @param assetID - The assetID it was merged with
   * @param part - The part of the config it was merged into
   * @return  `true` if there was any, `false` if not
   */
  public remove(assetID: AssetID, part: ConfigPart = 'app'): boolean {
    if (!this._inputs[part].delete(assetID)) return false;

    this._mergeAll();
    return true;
  }


  /**
   * Loads all the files that are wanted now (AssetSystem keeps the ones it already has).
   * The config stays as it is until they're all in. If another load starts first, these are ignored.
   */
  protected _load(): void {
    const loading = Promise.all([
      this._loadFilesAsync([...this.defaultAssetIDs]),
      this._loadFilesAsync(this._linkAssetIDs, LINK_LOAD_OPTIONS)
    ])
    .then(([builtin, link]) => {
      if (this._loading !== loading) return;

      const hadErrors = this._linkErrors.size > 0;
      this._builtinFiles = builtin.files;
      this._linkFiles = link.files;
      this._linkErrors = link.errors;
      this._hasLoaded = true;
      this._mergeAll();

      if (hadErrors || link.errors.size) {
        this.emit('linkerrorschange');
      }
    });

    this._loading = loading;
  }


  /**
   * Loads and checks some files. One that can't be used is skipped, with a warning.
   * @param assetIDs - The files' assetIDs, or URLs
   * @param options - How to load them
   * @return  Promise resolved with the files that can be used, in the same order, and the errors of the others
   */
  protected _loadFilesAsync(assetIDs: AssetID[], options?: AssetLoadOptions): Promise<LoadedFiles> {
    const context = this.context;
    const assets = context.systems.assets;
    const loaded: LoadedFiles = { files: [], errors: new Map<AssetID, unknown>() };
    if (!assets) return Promise.resolve(loaded);

    return Promise.allSettled(
      assetIDs.map(assetID => assets.loadAssetAsync(assetID, options))
    )
    .then(results => {
      results.forEach((result, i) => {
        try {
          if (result.status === 'rejected') throw result.reason;

          const data = result.value;
          const file = this._parsedFiles.get(data) ?? parseInput(this._prepareFile(readFile(data)));
          this._parsedFiles.set(data, file);
          loaded.files.push(file);

        } catch (err) {
          if ((err as Error)?.name === 'AbortError' && !(err instanceof FetchTimeoutError)) return;  // a cancelled request isn't worth logging
          loaded.errors.set(assetIDs[i], err);
          console.warn(`ConfigSystem: skipping '${assetIDs[i]}':`, err);  // eslint-disable-line no-console
        }
      });
      return loaded;
    });
  }


  /**
   * Returns a file's content in the config format, with a version if Rapid knows it.
   * @param data - The file's content
   * @return  The content to use (the original isn't changed)
   */
  protected _prepareFile(data: ConfigInput): ConfigInput {
    const context = this.context;
    const assetID = data?.assetID;

    // This is a bundle of files in a format of their own: each is a section, and `deprecated` is an array.
    if (assetID === 'id_tagging_schema' && !data.scopes) {
      const { fields, presets, categories, defaults, deprecated, discarded } = data as unknown as IDTaggingSchema;
      const rules = (deprecated ?? []).map((rule): [string, DeprecationRule] => [deprecatedKey(rule), rule]);
      return {
        assetID: assetID,
        assetVersion: data.assetVersion ?? utilDependencyVersion('@openstreetmap/id-tagging-schema'),
        scopes: [{
          scope: 'osm',
          fields, presets, categories, defaults, discarded,
          deprecated: Object.fromEntries(rules)
        }]
      };
    }

    if (/^rapid_/.test(assetID) && !data.assetVersion) {
      return { ...data, assetVersion: context.version };
    }
    return data;
  }


  /**
   * Tells the AssetSystem where to find Rapid's own files. One that's there already is left alone:
   * the `assets=` url parameter or an embedding app has replaced it.
   */
  protected _registerDefaultAssets(): void {
    const context = this.context;
    const assets = context.systems.assets;
    if (!assets) return;

    const isRegistered = (assetID: AssetID): boolean => !!(assets.sources[assetID] || assets.bundles[assetID]);

    // 'id_tagging_schema' is a bundle: several files that are fetched together
    if (!isRegistered('id_tagging_schema')) {
      const latestPath = utilCDNPath('@openstreetmap/id-tagging-schema', 'dist');
      const localPath = 'data/modules/id-tagging-schema';
      const parts = {
        categories: 'preset_categories.min.json',
        defaults:   'preset_defaults.min.json',
        presets:    'presets.min.json',
        fields:     'fields.min.json',
        deprecated: 'deprecated.min.json',
        discarded:  'discarded.min.json'
      };
      assets.registerBundleAsset('id_tagging_schema', Object.fromEntries(
        Object.entries(parts).map(([part, file]) => [part, { latest: `${latestPath}/${file}`, local: `${localPath}/${file}` }])
      ));
    }

    // The community's index of imagery
    if (!isRegistered('editor_layer_index')) {
      assets.registerAsset('editor_layer_index', { preferred: 'data/editor_layer_index.min.json' });
    }

    // 'rapid_config' = variables and formulas about OSM tags
    // 'rapid_schema' = customizations to merge in after the id-tagging-schema
    // 'rapid_style'  = styles, and the selectors that say what gets them
    // 'rapid_imagery' = imagery to merge in after the editor-layer-index
    // 'rapid_datasets' = public domain datasets, and lookup tables
    for (const assetID of ['rapid_config', 'rapid_schema', 'rapid_style', 'rapid_imagery', 'rapid_datasets']) {
      if (!isRegistered(assetID)) {
        assets.registerAsset(assetID, { preferred: `data/${assetID}.min.json5` });
      }
    }
  }


  /**
   * Merges all the inputs again, in order, and emits `configchange` if that changed anything.
   */
  protected _mergeAll(): void {
    if (!this._hasLoaded) return;   // don't show an app's data without the files it goes on top of

    const inputs = [
      ...this._inputs.service.values(),
      ...this._builtinFiles,
      ...this._inputs.builtin.values(),
      ...this._inputs.app.values(),
      ...this._linkFiles
    ];

    const prev = this._merged;
    const next: MergedConfig = new Map();

    for (const input of inputs) {
      for (const { scopeID, section, items } of input.sections) {
        let scope = next.get(scopeID);
        if (!scope) next.set(scopeID, scope = new Map());

        let merged = scope.get(section);
        if (!merged) scope.set(section, merged = new Map());

        for (const [key, item] of items) {
          if (item) {
            merged.set(key, item);
          } else {
            utilWildcardDelete(merged, key);
          }
        }
      }
    }

    // See what changed, and keep the Maps that didn't.
    const changed = new Set<ConfigSection>();
    for (const scopeID of new Set([...prev.keys(), ...next.keys()])) {
      const prevScope = prev.get(scopeID);
      const nextScope = next.get(scopeID);

      for (const section of configSections) {
        const prevItems = prevScope?.get(section);
        const nextItems = nextScope?.get(section);

        if (!isSameItems(prevItems ?? NO_ITEMS, nextItems ?? NO_ITEMS)) {
          changed.add(section);
        } else if (prevItems) {
          nextScope?.set(section, prevItems);
        }
        if (!nextItems?.size) nextScope?.delete(section);
      }
      if (!nextScope?.size) next.delete(scopeID);
    }

    if (!changed.size) return;

    this._merged = next;
    this._generation++;
    this.emit('configchange', changed);
  }


  /**
   * Respond to any changes appearing in the url hash.
   * @param currParams - The current hash parameters and values
   */
  protected _hashChanged(currParams: Map<string, string>): void {
    const linkAssetIDs = this._parseLink(currParams.get('config'));
    const current = this._linkAssetIDs;
    if (linkAssetIDs.length === current.length && linkAssetIDs.every((assetID, i) => assetID === current[i])) return;

    this._linkAssetIDs = linkAssetIDs;
    this._load();
  }


  /**
   * Gets the assetIDs (or URLs) from the value of the `config=` url parameter.
   * @param val - The parameter's value, if it has one
   * @return  The assetIDs in order, without any repeats
   */
  protected _parseLink(val: Nullable<string>): AssetID[] {
    if (!this.allowLink || !val) return [];
    const vals = utilExtractValues(val, /[,;|]/).filter(Boolean);  // keep slashes
    return [...new Set<AssetID>(vals)];
  }

}


/** The files of the id-tagging-schema, as `AssetSystem` bundles them. One that couldn't be loaded isn't there. */
interface IDTaggingSchema {
  fields?: Record<FieldID, Partial<FieldProps>>;
  presets?: Record<PresetID, Partial<PresetProps>>;
  categories?: Record<CategoryID, Partial<CategoryProps>>;
  defaults?: Record<GeometryType, (PresetID | CategoryID)[]>;
  deprecated?: DeprecationRule[];
  discarded?: Record<string, true>;
}


/**
 * Returns the key of a deprecation rule in a config file: its old tags, in the order of their keys.
 * @param rule - The deprecation rule
 * @return  The key, e.g. 'amenity=bench|capacity=*'
 */
export function deprecatedKey(rule: DeprecationRule): string {
  return Object.keys(rule.old).sort().map(k => `${k}=${rule.old[k]}`).join('|');
}


/**
 * Reads a config file that its server didn't say is JSON. Raw files on GitHub are `text/plain`,
 * and other servers may not know what a `.json5` is.
 * @param data - The file as it was loaded: parsed already, or a string or ArrayBuffer
 * @return  The file's content
 * @throws  Will throw if it isn't JSON or JSON5
 */
function readFile(data: unknown): ConfigInput {
  const text = (data instanceof ArrayBuffer) ? new TextDecoder().decode(data) : data;
  return (typeof text === 'string') ? JSON5.parse(text) : text as ConfigInput;
}


/**
 * Checks an input, and makes its items.
 * @param input - The content of a config file, or data in the same format
 * @return  The input's items, in order
 * @throws  Will throw if it isn't in the config format
 */
function parseInput(input: ConfigInput): ParsedInput {
  if (!isObject(input)) {
    throw new Error('Config is not an object');
  }

  const assetID = input.assetID;
  if (!assetID || typeof assetID !== 'string') {
    throw new Error('Config missing assetID property');
  }

  const inputScopes = input.scopes ?? [];
  if (!Array.isArray(inputScopes)) {
    throw new Error(`Config "${assetID}": scopes is not an array`);
  }

  const assetVersion = input.assetVersion ?? 'unknown';
  const parsed: ParsedInput = { assetID, sections: [] };

  for (const inputScope of inputScopes) {
    if (!isObject(inputScope)) {
      throw new Error(`Config "${assetID}": a scope is not an object`);
    }

    const { scope: scopeID = 'osm', ...sections } = inputScope;
    for (const [name, values] of Object.entries(sections)) {
      if (!configSections.includes(name as ConfigSection)) {
        console.warn(`Config "${assetID}": ignoring unknown section "${name}"`);  // eslint-disable-line no-console
        continue;
      }
      if (values === null || values === undefined) continue;
      if (!isObject(values)) {
        throw new Error(`Config "${assetID}": ${name} is not an object`);
      }

      const section = name as ConfigSection;
      const items = Object.entries(values).map(([id, props]): [string, ConfigItem | null] => {
        const key = (section === 'imagery') ? id.toLowerCase() : id;   // imagery IDs ignore case
        const isDelete = (props === null || props === undefined);
        return [key, isDelete ? null : { id, props, assetID, assetVersion }];
      });
      parsed.sections.push({ scopeID, section, items });
    }
  }

  return parsed;
}


/**
 * Whether a value is an object, and not an array.
 * @param val - The value to check
 * @return  `true` if it is
 */
function isObject(val: unknown): val is object {
  return !!val && typeof val === 'object' && !Array.isArray(val);
}


/**
 * Whether two sections have the same items, in the same order.
 * @param a - The items of one
 * @param b - The items of the other
 * @return  `true` if they do
 */
function isSameItems(a: ConfigItems, b: ConfigItems): boolean {
  if (a.size !== b.size) return false;

  const others = b.entries();
  for (const [key, item] of a) {
    const [otherKey, otherItem] = others.next().value!;
    if (key !== otherKey || item !== otherItem) return false;
  }
  return true;
}
