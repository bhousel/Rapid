import { AbstractSystem } from './AbstractSystem.ts';
import { FetchTimeoutError } from '../util/fetch_response.ts';
import { utilExtractValues, utilWildcardDelete } from '../util/string.ts';

import type { AssetLoadOptions } from './AssetSystem.ts';
import type { Context } from '../Context.ts';


/** The sections that a scope of a config file can have */
export const configSections = [
  'variables', 'formulas', 'datasets', 'tables', 'imagery', 'styles', 'selectors',
  'fields', 'presets', 'categories', 'defaults', 'deprecated', 'discarded'
] as const;

/** One kind of thing in a scope of a config file */
export type ConfigSection = typeof configSections[number];

/**
 * One scope of a config file. Each section is an object of items by their key: a value adds the item, or
 * replaces all of it, and `null` removes it (and its key can have wildcards).
 */
export type ConfigInputScope = {
  /** Which kind of map data the sections are about, e.g. 'osm', or '*' (defaults to 'osm') */
  scope?: ScopeID;
} & Partial<Record<ConfigSection, Record<string, unknown>>>;

/** The content of a config file, or data in the same format (see `data/schema/main.schema.json`) */
export interface ConfigInput {
  /** Unique identifier for this input */
  assetID: AssetID;
  /** A version string, if known */
  assetVersion?: string;
  /** The scopes, applied in order */
  scopes?: ConfigInputScope[];
}

/** One thing in a section. It's the same object until the input it comes from changes. */
export interface ConfigItem {
  /** The item's key, as it's written in the input */
  id: string;
  /** What the input has for it. Don't change it: it belongs to the input. */
  props: unknown;
  /** The input that it comes from */
  assetID: AssetID;
  /** The input's version, or 'unknown' */
  assetVersion: string;
}

/** The items of a section, by their key (in lower case for `imagery`) */
export type ConfigItems = ReadonlyMap<string, ConfigItem>;

/** An input that has been checked, with its items made. An item that's `null` is a delete. */
interface ParsedInput {
  assetID: AssetID;
  sections: {
    scopeID: ScopeID;
    section: ConfigSection;
    items: [string, ConfigItem | null][];
  }[];
}

/** The items by section, for each scope */
type MergedConfig = Map<ScopeID, Map<ConfigSection, Map<string, ConfigItem>>>;

/** The answer for a section that has no items */
const NO_ITEMS: ConfigItems = new Map<string, ConfigItem>();

/** Startup waits for a link's files, so a slow server gets one try, of this many milliseconds */
const LINK_LOAD_OPTIONS: AssetLoadOptions = { timeout: 10_000, retryWaits: [] };


/**
 * The `ConfigSystem` loads the config files, and merges them into one tree: the presets, styles,
 * imagery, datasets, formulas and so on, by scope, section and key. Other systems (the "owners")
 * make things from its items.
 *
 * It keeps one list of inputs, and a later one counts over an earlier one:
 *  1. Rapid's own: the files in `defaultAssetIDs`, then what code merged as 'builtin'
 *  2. The embedding app's: what it merged with `merge()`
 *  3. The link's: the files in the `config=` url parameter
 *
 * An item is replaced whole, or removed. Nothing here looks inside one.
 *
 * No system uses this yet: for now the owners still load their own files. For the plan, and the words used
 * here, see [`design/config-system.md`](../../design/config-system.md).
 *
 * Properties available:
 * - `defaultAssetIDs` - The assetIDs of Rapid's own files (change it before init)
 * - `allowLink`       - `false` to ignore the `config=` url parameter (set it before init)
 * - `scopeIDs`        - The scopes that have any items
 *
 * Events available:
 * - `configchange` - Fires when any items changed, receives a `Set<ConfigSection>` of the sections they're in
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
  /** What code merged as 'builtin' */
  protected _builtinInputs: Map<AssetID, ParsedInput>;
  /** What the embedding app merged */
  protected _appInputs: Map<AssetID, ParsedInput>;
  /** The link's files */
  protected _linkFiles: ParsedInput[];

  /** The files already parsed, by their content, so that a file keeps its items when others change */
  protected _parsedFiles: WeakMap<object, ParsedInput>;
  /** All the inputs merged */
  protected _merged: MergedConfig;

  /** The newest load, or `null` before the first */
  protected _loading: Promise<void> | null;
  /** Whether a load has finished. Until then, nothing is merged. */
  protected _hasLoaded: boolean;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super(context);
    this.id = 'config';
    this.optionalDependencies = new Set<SystemID>(['assets', 'urlhash']);

    // An owner's files move here when it starts to use this system.
    this.defaultAssetIDs = new Set<AssetID>();
    this.allowLink = true;

    this._linkAssetIDs = [];
    this._builtinFiles = [];
    this._builtinInputs = new Map<AssetID, ParsedInput>();
    this._appInputs = new Map<AssetID, ParsedInput>();
    this._linkFiles = [];
    this._parsedFiles = new WeakMap<object, ParsedInput>();
    this._merged = new Map();
    this._loading = null;
    this._hasLoaded = false;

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
   * Returns the items of a section, with all the inputs merged.
   * It's the same Map until something in the section changes.
   * @param scopeID - The scope to look in
   * @param section - The section to get
   * @return  The items by their key. For `imagery` the keys are in lower case.
   */
  public items(scopeID: ScopeID, section: ConfigSection): ConfigItems {
    return this._merged.get(scopeID)?.get(section) ?? NO_ITEMS;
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
   * @param part - 'app' for an embedding app's data, 'builtin' for Rapid's own, which is merged before any app's
   * @throws Will throw if the input isn't in the config format, and then nothing changes
   */
  public merge(input: ConfigInput, part: 'app' | 'builtin' = 'app'): void {
    const parsed = parseInput(input);
    const inputs = (part === 'builtin') ? this._builtinInputs : this._appInputs;

    inputs.set(parsed.assetID, parsed);
    this._mergeAll();
  }


  /**
   * Takes out data that was added with `merge()`.
   * @param assetID - The assetID it was merged with
   * @param part - The part of the config it was merged into
   * @return  `true` if there was any, `false` if not
   */
  public remove(assetID: AssetID, part: 'app' | 'builtin' = 'app'): boolean {
    const inputs = (part === 'builtin') ? this._builtinInputs : this._appInputs;
    if (!inputs.delete(assetID)) return false;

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
    .then(([builtinFiles, linkFiles]) => {
      if (this._loading !== loading) return;

      this._builtinFiles = builtinFiles;
      this._linkFiles = linkFiles;
      this._hasLoaded = true;
      this._mergeAll();
    });

    this._loading = loading;
  }


  /**
   * Loads and checks some files. One that can't be used is skipped, with a warning.
   * @param assetIDs - The files' assetIDs, or URLs
   * @param options - How to load them
   * @return  Promise resolved with the files that can be used, in the same order
   */
  protected _loadFilesAsync(assetIDs: AssetID[], options?: AssetLoadOptions): Promise<ParsedInput[]> {
    const context = this.context;
    const assets = context.systems.assets;
    if (!assets) return Promise.resolve([]);

    return Promise.allSettled(
      assetIDs.map(assetID => assets.loadAssetAsync(assetID, options))
    )
    .then(results => {
      const files: ParsedInput[] = [];
      results.forEach((result, i) => {
        try {
          if (result.status === 'rejected') throw result.reason;

          const data = result.value as ConfigInput;
          const file = this._parsedFiles.get(data) ?? parseInput(data);
          this._parsedFiles.set(data, file);
          files.push(file);

        } catch (err) {
          if ((err as Error)?.name === 'AbortError' && !(err instanceof FetchTimeoutError)) return;  // a cancelled request isn't worth logging
          console.warn(`ConfigSystem: skipping '${assetIDs[i]}':`, err);  // eslint-disable-line no-console
        }
      });
      return files;
    });
  }


  /**
   * Merges all the inputs again, in order, and emits `configchange` if that changed anything.
   */
  protected _mergeAll(): void {
    if (!this._hasLoaded) return;   // don't show an app's data without the files it goes on top of

    const inputs = [
      ...this._builtinFiles,
      ...this._builtinInputs.values(),
      ...this._appInputs.values(),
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
