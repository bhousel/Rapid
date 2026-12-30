import { AbstractSystem } from './AbstractSystem.ts';
import { numClamp, numWrap } from '../geo/number.ts';
import { TreeStore } from '../lib/TreeStore.ts';
import { utilDate } from '../util/date.ts';
import { utilDetect } from '../util/detect.ts';
import { utilExtractValues } from '../util/string.ts';

import type { D3Selection } from 'd3-selection';
import type { Context } from '../Context.ts';
import type { Graph } from '../lib/Graph.ts';
import type { OsmEntity, OsmTags } from '../data/index.ts';
import type { Vec2 } from '../geo/types.ts';


/** Convenience type for string identifiers for transifex resources */
type ResourceID = string;

/** Information about a language */
export interface LanguageInfo {
  /** Native name of the language (e.g. "Deutsch" for German) */
  nativeName?: string;
  /** Base language code for derived languages */
  base?: LanguageCode;
  /** Script code for the language */
  script?: ScriptCode;
}

/** Information about a locale */
export interface LocaleInfo {
  /** Whether the locale uses right-to-left text direction */
  rtl?: boolean;
}

/** Result of resolving a localized string */
interface ResolvedString {
  /** The resolved text */
  text: string;
  /** The locale the text was found in, or null if using default */
  locale: LocaleCode | null;
}

/** Replacement tokens for localized strings */
export interface StringReplacements {
  /** Default value if string is not found */
  default?: string;
  /** Prefix to prepend to the result */
  prefix?: string;
  /** Suffix to append to the result */
  suffix?: string;
  /** Any other replacement tokens */
  [key: string]: string | number | undefined;
}

/**
 * Recursively renames all object keys that use the legacy `<TX_DOT>` sentinel
 * back to literal dots. Transifex can't use dots in translation keys, so older
 * data files used `<TX_DOT>` as a stand-in; normalizing at load time means the
 * resolver never needs to know about the old encoding.
 * @param obj - The object to normalize
 * @return A new object with `<TX_DOT>` replaced by `.` in all keys (deeply)
 */
function normalizeTxDotKeys(obj: Record<string, any>): Record<string, any> {
  const result: Record<string, any> = {};
  for (const [key, value] of Object.entries(obj)) {
    const normalKey = key.replace(/<TX_DOT>/g, '.');
    result[normalKey] = TreeStore.isPlainObject(value) ? normalizeTxDotKeys(value) : value;
  }
  return result;
}


/** Function that appends localized text to a D3 selection */
export interface AppendFunction {
  (selection: D3Selection): D3Selection;
  /** The string ID that was used */
  stringID: StringID;
}


/**
 * `LocalizationSystem` manages language and locale parameters including translated strings.
 *
 * Events available:
 * - `localechange` - Fires on any change in the current locale
 */
export class LocalizationSystem extends AbstractSystem {

  /** Hardcoded list of language packs that can be loaded - they correspond to Transifex "resources" */
  protected readonly _resources: Set<ResourceID>;

  /** All known language codes and their local name */
  protected _languages: Record<LanguageCode, LanguageInfo>;
  /** All supported locale codes */
  protected _locales: Record<LocaleCode, LocaleInfo>;
  /** Language codes per territory, sorted by population */
  protected _territoryLanguages: Record<string, LanguageCode[]>;

  /** Preferred locale codes can be used to override the detected locale */
  protected _preferredLocaleCodes: LocaleCode[];

  // Current locale state
  /** The BCP47 code of the active locale (e.g. 'en-US', 'de') */
  protected _currLocaleCode: LocaleCode;
  /** Active locale code followed by fallback codes (most specific first) */
  protected _currLocaleCodes: LocaleCode[];
  /** The plural rules of each locale that was asked about (see `pluralRule`), or `null` where there's no `Intl.PluralRules` */
  protected _pluralRules: Map<string, Intl.PluralRules | null>;
  /** Two-letter language code for the current locale (e.g. 'en', 'de') */
  protected _currLanguageCode: LanguageCode;
  /** Text direction for the current locale: 'ltr' or 'rtl' */
  protected _currTextDirection: 'ltr' | 'rtl';
  /** Whether the current locale uses metric measurement units */
  protected _currIsMetric: boolean;
  /** Localized display names for all language codes in the current locale */
  protected _currLanguageNames: Record<LanguageCode, string>;
  /** Localized display names for all script codes in the current locale */
  protected _currScriptNames: Record<ScriptCode, string>;

  /** Cache for loaded string data, organized by locale and resource id */
  protected _store: TreeStore;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super(context);
    this.id = 'l10n';
    this.optionalDependencies = new Set<SystemID>(['assets', 'gfx', 'schema', 'urlhash']);

    // These are the different language packs that can be loaded..
    this._resources = new Set<ResourceID>(['core', 'tagging', 'imagery', 'community']);

    // Preferred locale codes can be used to override the detected locale, if they are set before init
    this._preferredLocaleCodes = [];

    // Some notes on language and locale codes.
    // Browsers provide the locale codes in BCP47 format in the `navigator.languages` property.
    // So we expect locale codes to look like `['en-US', 'en']`  (with hyphens).
    // Our source language in Transifex is `en` however we treat it like `en-US`.

    // A few defaults:
    this._currLocaleCode = 'en-US';            // The current locale
    this._pluralRules = new Map<string, Intl.PluralRules | null>();
    this._currLocaleCodes = ['en-US', 'en'];   // Must contain `_currLocaleCode` first, followed by fallbacks
    this._currLanguageCode = 'en';
    this._currTextDirection = 'ltr';
    this._currIsMetric = false;
    this._currLanguageNames = {};
    this._currScriptNames = {};


    // `_languages`
    // All known language codes and their local name. This is used for the language pickers.
    // {
    //   "ar": { "nativeName": "العربية" },
    //   "de": { "nativeName": "Deutsch" },
    //   "en": { "nativeName": "English" },
    //   …
    // }
    this._languages = {};

    // `_locales`
    // All supported locale codes that we can fetch translated strings for.
    // We generate this based on the data that we fetch from Transifex.
    //
    // * `rtl` - right-to-left or left-to-right text direction
    //
    // {
    //   "ar":    { "rtl": true },
    //   "ar-AA": { "rtl": true },
    //   "en":    { "rtl": false },
    //   "en-AU": { "rtl": false },
    //   "en-GB": { "rtl": false },
    //   "de":    { "rtl": false },
    //   …
    // }
    this._locales = {};

    // `_territoryLanguages`
    // Language codes per territory, sorted by population (most spoken first).
    // This is used by UI components to suggest relevant languages for a location.
    // {
    //   "us": ["en", "es", "zh", ...],
    //   "de": ["de", "en", "tr", ...],
    //   …
    // }
    this._territoryLanguages = {};

    // `_strings`
    // A `TreeStore` holding all loaded string data, organized by "locale" then "resourceID":
    // {
    //   en: {
    //     core:    { icons: {…}, toolbar: {…}, modes: {…}, operations: {…}, … },
    //     tagging: { presets: {…}, fields: {…}, … },
    //     …
    //   },
    //   de: {
    //     core:    { icons: {…}, toolbar: {…}, modes: {…}, operations: {…}, … },
    //     tagging: { presets: {…}, fields: {…}, … },
    //     …
    //   },
    // }
    this._store = new TreeStore();

    // Ensure methods used as callbacks always have `this` bound correctly.
    this._hashChanged = this._hashChanged.bind(this);
    this._localeChanged = this._localeChanged.bind(this);
    this.t = this.t.bind(this);
    this.tHtml = this.tHtml.bind(this);
    this.tAppend = this.tAppend.bind(this);
  }


  /**
   * The current locale code (e.g. 'en-US', 'de', 'zh-CN')
   * @return  Current locale code
   */
  public get localeCode(): LocaleCode {
    return this._currLocaleCode;
  }

  /**
   * Array of locale codes in priority order, with the current locale first followed by fallbacks
   * @return  Priority-ordered array of locale codes
   */
  public get localeCodes(): LocaleCode[] {
    return this._currLocaleCodes;
  }

  /**
   * The language portion of the current locale (e.g. 'en' from 'en-US')
   * @return  Language code (e.g. 'en', 'de', 'zh')
   */
  public get languageCode(): LanguageCode {
    return this._currLanguageCode;
  }

  /**
   * The text direction for the current locale ('ltr' or 'rtl')
   * @return  `'ltr'` or `'rtl'`
   */
  public get textDirection(): 'ltr' | 'rtl' {
    return this._currTextDirection;
  }

  /**
   * Whether the current locale uses metric units (true for most locales, false for 'en-US')
   * @return  `true` if the locale uses metric units
   */
  public get isMetric(): boolean {
    return this._currIsMetric;
  }

  /**
   * Map of language codes to their localized display names
   * @return  Record mapping `LanguageCode` to display name string
   */
  public get languageNames(): Record<LanguageCode, string> {
    return this._currLanguageNames;
  }

  /**
   * Map of script codes to their localized display names
   * @return  Record mapping `ScriptCode` to display name string
   */
  public get scriptNames(): Record<ScriptCode, string> {
    return this._currScriptNames;
  }

  /**
   * All known language codes and their info (native name, base, script).
   * This is used for language pickers in the UI.
   * @return  Record mapping `LanguageCode` to `LanguageInfo`
   */
  public get languages(): Record<LanguageCode, LanguageInfo> {
    return this._languages;
  }

  /**
   * Map of territory/country codes to arrays of language codes, sorted by population.
   * Used to suggest relevant languages based on geographic location.
   * @return  Record mapping territory code to sorted array of `LanguageCode`
   */
  public get territoryLanguages(): Record<string, LanguageCode[]> {
    return this._territoryLanguages;
  }

  /**
   * Whether the current locale uses right-to-left text direction
   * @return  `true` if current locale is RTL
   */
  public get isRTL(): boolean {
    return this._currTextDirection === 'rtl';
  }

  /**
   * Allows the user to manually set the locale, overriding the locales specified by the browser
   * If you're going to use this, you must call it before `initAsync` starts fetching data.
   * @param codes - Array or String of preferred locales
   */
  public set preferredLocaleCodes(codes: LocaleCode | LocaleCode[]) {
    if (typeof codes === 'string') {
      // Be generous and accept delimited strings as input
      this._preferredLocaleCodes = codes.split(/,|;| /gi).filter(Boolean);
    } else {
      this._preferredLocaleCodes = codes || [];
    }
  }
  /** Returns the ordered list of user-preferred locale codes.
   * @return  The ordered preferred locale codes
   */
  public get preferredLocaleCodes(): LocaleCode[] {
    return this._preferredLocaleCodes;
  }


  /**
   * Called after all core objects have been constructed.
   * @return Promise resolved after the files have been loaded
   */
  public initAsync(): Promise<void> {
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
        // Setup event handlers..
        urlhash?.on('hashchange', this._hashChanged);

        // If no AssetSystem, bootstrap with minimal English-only defaults.
        // This allows LocalizationSystem to work independently for testing or minimal deployments.
        if (!assets) {
          this._languages = { en: { nativeName: 'English' } };
          this._locales = { en: { rtl: false } };
          this._territoryLanguages = {};

        } else {
          return Promise.all([
            assets.loadAssetAsync('languages'),
            assets.loadAssetAsync('locales'),
            assets.loadAssetAsync('territory_languages')
          ])
          .then((results) => {
            const langResult = results[0] as { languages: Record<LanguageCode, LanguageInfo> };
            const localeResult = results[1] as { locales: Record<LocaleCode, LocaleInfo> };
            const territoryResult = results[2] as { territoryLanguages: Record<string, LanguageCode[]> };
            this._languages = langResult.languages;
            this._locales = localeResult.locales;
            this._territoryLanguages = territoryResult.territoryLanguages;
          });
        }
      })
      .then(() => this.selectLocaleAsync());
//      .catch(e => console.error(e));  // eslint-disable-line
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
   * Returns a Promise to select the locale.
   * @return Promise resolved when the locale has been selected and strings loaded
   */
  public selectLocaleAsync(): Promise<void> {
    const context = this.context;
    const urlhash = context.systems.urlhash;

    const urlLocale = urlhash?.getParam('locale');
    let urlLocaleCodes: LocaleCode[] = [];
    if (typeof urlLocale === 'string') {
      urlLocaleCodes = utilExtractValues(urlLocale).filter(Boolean);
    }

    // Choose the preferred locales in this order:
    //   1. Locales stored in `_preferredLocaleCodes`
    //   2. Locales included in the url hash
    //   3. Locales detected by the browser
    //   4. English (always fallback)
    const requestedLocales = (this._preferredLocaleCodes || [])
      .concat(urlLocaleCodes)
      .concat(utilDetect().locales)   // Locales preferred by the browser in priority order.
      .concat(['en']);                // Fallback to English since it's the only guaranteed complete language

    this._currLocaleCodes = this._getSupportedLocales(requestedLocales);
    this._currLocaleCode = this._currLocaleCodes[0];   // First is highest priority locale; the rest are fallbacks

    const loadPromises = this._currLocaleCodes.map(locale => this._loadStringsAsync(locale));
    return Promise.all(loadPromises)
      .then(() => this._localeChanged());
  }


  /**
   * Returns a Promise to load the strings for the requested locale
   * Note that this returns a `Promise.allSettled` because some of these may
   *   fail/reject if a particular language pack doesn't exist.
   * (For example `core.zh-CN.min.json` exists but `imagery.zh-CC.min.json` doesn't)
   *
   * @param locale - locale code to load
   * @return Promise resolved when all string loading has settled
   */
  protected _loadStringsAsync(locale: string): Promise<void | PromiseSettledResult<void>[]> {
    const context = this.context;
    const assets = context.systems.assets;
    const store = this._store;

    // If no AssetSystem, we can't load strings - just use an empty cache for the locale
    if (!assets) {
      store.set(locale, {});
      return Promise.resolve();
    }

    if (locale.toLowerCase() === 'en-us') {  // `en-US` strings are stored as `en`
      locale = 'en';
    }

    if (store.has(locale)) {  // already loaded
      return Promise.resolve();
    }
    store.set(locale, {});  // mark present so concurrent calls don't re-register

    const loadPromises: Promise<void>[] = [];
    for (const resource of this._resources) {   // 'core', 'tagging', 'imagery', 'community'
      const assetID = `l10n_${resource}_${locale}`;
      const assetSource = { preferred: `data/l10n/${resource}.${locale}.min.json` };
      assets.registerAsset(assetID, assetSource);

      const prom = assets.loadAssetAsync(assetID)
        .then((data) => {
          const resourceStrings = (data as Record<string, any>)[locale];
          if (resourceStrings !== undefined) {
            store.set([locale, resource], normalizeTxDotKeys(resourceStrings));
          }
        });

      loadPromises.push(prom);
    }

    return Promise.allSettled(loadPromises);
  }


  /**
   * Respond to any changes appearing in the url hash
   * @param currParams - The current hash parameters
   * @param prevParams - The previous hash parameters
   */
  protected _hashChanged(currParams: Map<string, string>, prevParams: Map<string, string>): void {
    // `locale` and `rtl` override the locale and text direction picked automatically.
    // They're read from the url as they are (see `selectLocaleAsync`, `_localeChanged`), never written.
    // When one goes away, Rapid goes back to what it picks automatically.

    // rtl
    if (currParams.get('rtl') !== prevParams.get('rtl')) {
      this._localeChanged();
    }

    // locale
    if ((currParams.get('locale') || '') !== (prevParams.get('locale') || '')) {
      this.selectLocaleAsync();
    }
  }


  /**
   * Returns the plural rule for the given `number` with the given `code`.
   * see: https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Intl/PluralRules/select
   *
   * @param num - number to get the plural rule
   * @param locale - locale to use (defaults to currentLocale)
   * @return One of: `zero`, `one`, `two`, `few`, `many`, `other`
   */
  public pluralRule(num: number, locale: string = this._currLocaleCode): Intl.LDMLPluralRule {
    // modern browsers have this functionality built-in
    // (The rules of a locale are kept: making them costs far more than asking them.)
    let rules = this._pluralRules.get(locale);
    if (rules === undefined) {
      rules = ('Intl' in globalThis && Intl.PluralRules) ? new Intl.PluralRules(locale) : null;
      this._pluralRules.set(locale, rules);
    }
    if (rules) {
      return rules.select(num);
    }
    // fallback to basic one/other, as in English
    return (num === 1) ? 'one' : 'other';
  }


  /**
   * Try to find a localized string matching the given `stringID`.
   * This function will recurse through all `searchLocales` until a string is found.
   * or until we run out of locales, then we will return a special "Missing translation" string.
   *
   * Note: If the `stringID` starts with an underscore, the first part is used as the "resourceID".
   * Otherwise, the default `core` resource will be used.
   *
   * @param origStringID    - string identifier
   * @param [replacements]  - token replacements and default string
   * @param [searchLocales] - locales to search (defaults to currentLocales)
   * @return result containing the localized string and chosen locale
   */
  protected _resolveString(
    origStringID: StringID,
    replacements: StringReplacements = {},
    searchLocales?: LocaleCode[]
  ): ResolvedString {

    const decodeSegment = (segment: string): string => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    };

    const isTestEnvironment = (): boolean => (!('window' in globalThis)) || ('assert' in globalThis) || ('expect' in globalThis);

    if (!Array.isArray(searchLocales)) {
      searchLocales = this._currLocaleCodes.slice();  // copy
    }
    const locale = searchLocales.shift();  // remove first one
    if (!locale) {
      // (No locale yet: its strings may have failed to load, and the caller's default is all there is.)
      if (replacements && ('default' in replacements) && (replacements.default !== undefined)) {
        return { text: replacements.default, locale: null };
      }
      const missing = `Missing translation: ${origStringID}`;
      if (!isTestEnvironment()) {
        console.error(missing);  // eslint-disable-line
      }
      return { text: missing, locale: 'en' };
    }

    // Note that we don't overwrite `locale` because that `en-US` value
    // might be used later by the pluralRule or number formatter.
    let tryLocale: string = locale;
    if (locale.toLowerCase() === 'en-us') {  // `en-US` strings are stored as `en`
      tryLocale = 'en';
    }

    let stringID = origStringID.trim();
    let resourceID = 'core';

    if (stringID[0] === '_') {
      const parts = stringID.split('.');
      resourceID = parts[0].slice(1);
      stringID = parts.slice(1).join('.');
    }

    // Split the stringID into path segments.
    // Dot-containing IDs may arrive percent-encoded (e.g. `%2E` → `.`) or, for
    // old callers, as `<TX_DOT>`. Both are decoded here. Data-side `<TX_DOT>`
    // keys are normalized to dots at load time, so no data fallback is needed.
    const rawSegments = stringID.split('.');
    const segments = rawSegments.map(s => decodeSegment(s.replace(/<TX_DOT>/g, '.')));

    // `peek` returns a copy-free live reference — this is the hot read path, and
    // we only read (never mutate) the result below.
    let result: any = this._store.peek([tryLocale, resourceID, ...segments]);

    if (result !== undefined) {
      // If we found an 'object', look for plural forms one level deeper.
      if (typeof result === 'object' && Object.keys(result).length) {
        // Look in replacements object for a numeric value, use that as the cardianality, fallback to 1.
        const number = Object.values(replacements).find(val => (typeof val === 'number')) ?? 1;
        const rule = this.pluralRule(number, locale);  // 'one', 'other', 'many', etc.
        if (result[rule]) {
          result = result[rule];
        } else {
          // No string avaible for the current plural rule.
          // Just pick the first string and hope it makes sense.
          result = Object.values(result)[0];
        }
      }

      // We have a string to localize - replace tokens here
      if (typeof result === 'string') {
        for (const [key, value] of Object.entries(replacements)) {
          let strValue: string;
          if (typeof value === 'number') {
            if (value.toLocaleString) {
              // format numbers for the locale
              strValue = value.toLocaleString(locale, {
                style: 'decimal',
                useGrouping: true,
                minimumFractionDigits: 0
              });
            } else {
              strValue = value.toString();
            }
          } else if (typeof value === 'string') {
            strValue = value;
          } else {
            continue;  // skip undefined values
          }
          const token = `{${key}}`;
          const regex = new RegExp(token, 'g');
          result = result.replace(regex, strValue);
        }
      }

      if (typeof result === 'string') {  // found a localized string!
        return { text: result, locale: locale };
      }
    }

    // no localized string found...

    // Attempt to fallback to a lower-priority language
    if (searchLocales.length) {
      return this._resolveString(origStringID, replacements, searchLocales);
    }

    // Fallback to a default value if one is specified in `replacements`
    if (replacements && ('default' in replacements) && (replacements.default !== undefined)) {
      return { text: replacements.default, locale: null };
    }

    const missing = `Missing ${locale} translation: ${origStringID}`;
    if (!isTestEnvironment()) {
      console.error(missing);  // eslint-disable-line
    }

    return { text: missing, locale: 'en' };
  }


  /**
   * Returns true if the given string id will return a string
   *
   * @param stringID - string identifier
   * @return true if the given string id will return a string
   */
  public hasTextForStringID(stringID: StringID): boolean {
    return !!this._resolveString(stringID, { default: 'nothing found' }).locale;
  }


  /**
   * Returns only the localized text, discarding the locale info
   * @param stringID        - string identifier
   * @param [replacements]  - token replacements and default string
   * @param [locale]        - locale to use (defaults to currentLocale)
   * @return the localized string
   */
  public t(stringID: StringID, replacements: StringReplacements = {}, locale?: string | string[]): string {
    let localeParam: string[] | undefined;
    if (typeof locale === 'string') localeParam = [locale];
    else if (Array.isArray(locale)) localeParam = locale;

    return this._resolveString(stringID, replacements, localeParam).text;
  }


  /**
   * t.html
   * Returns the localized text wrapped in an HTML span element encoding the locale info
   * @param stringID        - string identifier
   * @param [replacements]  - token replacements and default string
   * @param [locale]        - locale to use (defaults to currentLocale)
   * @return localized string wrapped in a HTML span, or empty string ''
   */
  public tHtml(stringID: StringID, replacements: StringReplacements = {}, locale?: string | string[]): string {
    let localeParam: string[] | undefined;
    if (typeof locale === 'string') localeParam = [locale];
    else if (Array.isArray(locale)) localeParam = locale;

    const info = this._resolveString(stringID, replacements, localeParam);
    // text may be empty or undefined depending on `replacements.default`
    return info.text ? this.htmlForLocalizedText(info.text, info.locale) : '';
  }


  /**
   * t.append
   * Safer version of t.html that instead uses a function that appends the localized text to the given d3 selection
   * @param stringID        - string identifier
   * @param [replacements]  - token replacements and default string
   * @param [locale]        - locale to use (defaults to currentLocale)
   * @return Function that accepts a d3 selection and appends the localized text
   */
  public tAppend(stringID: StringID, replacements: StringReplacements = {}, locale?: string | string[]): AppendFunction {
    let localeParam: string[] | undefined;
    if (typeof locale === 'string') localeParam = [locale];
    else if (Array.isArray(locale)) localeParam = locale;

    const result = ((selection: D3Selection) => {
      const info = this._resolveString(stringID, replacements, localeParam);
      return selection.append('span')
        .attr('class', 'localized-text')
        .attr('lang', info.locale || 'und')
        .text((replacements.prefix || '') + info.text + (replacements.suffix || ''));
    }) as AppendFunction;

    result.stringID = stringID;
    return result;
  }


  /**
   * Just returns the given text wrapped in an HTML span element encoding the locale
   * @param text         - the text content for the span
   * @param [localeCode] - the locale code for the span
   * @return text wrapped in a HTML span
   */
  public htmlForLocalizedText(text: string, localeCode?: string | null): string {
    return `<span class="localized-text" lang="${localeCode || 'unknown'}">${text}</span>`;
  }


  /**
   * Returns a display-ready string for a given language code
   * @param code    - the language code (e.g. 'de')
   * @param [options] - options object with optional `localOnly` property
   * @param [options.localOnly]
   * @return the language string to display (e.g. "Deutsch (de)")
   */
  public languageName(code: LanguageCode, options?: { localOnly?: boolean }): string | null {
    if (this._currLanguageNames[code]) {      // name in locale language
      // e.g. "German"
      return this._currLanguageNames[code];
    }

    // sometimes we only want the local name
    if (options && options.localOnly) return null;

    const langInfo = this._languages[code];
    if (langInfo) {
      if (langInfo.nativeName) {  // name in native language
        // e.g. "Deutsch (de)"
        return this.t('translate.language_and_code', { language: langInfo.nativeName, code: code });

      } else if (langInfo.base && langInfo.script) {
        const base = langInfo.base;  // the code of the language this is based on

        if (this._currLanguageNames[base]) {   // base language name in locale language
          const scriptCode = langInfo.script;
          const script = this._currScriptNames[scriptCode] || scriptCode;
          // e.g. "Serbian (Cyrillic)"
          return this.t('translate.language_and_code', { language: this._currLanguageNames[base], code: script });

        } else if (this._languages[base] && this._languages[base].nativeName) {
          // e.g. "српски (sr-Cyrl)"
          return this.t('translate.language_and_code', { language: this._languages[base].nativeName, code: code });
        }
      }
    }

    return code;  // if not found, use the code
  }


  /**
   * Get a localized display name for a map feature
   * @param tags  - OSM tags object
   * @param [hideNetwork=false] - If true, the `network` tag will not be used in the name to prevent
   *   it being shown twice (see PR iD#8707#discussion_r712658175)
   * @return A name string suitable for display
   */
  public displayName(tags: OsmTags, hideNetwork?: boolean): string {
    const code = this._currLanguageCode.toLowerCase();

    const route = tags.route;
    const name = tags[`name:${code}`] ?? tags.name ?? '';

    // Gather the properties we may use to construct a display name
    const props = {
      name: name,
      direction: tags.direction,
      from: tags.from,
      network: hideNetwork ? undefined : (tags.cycle_network ?? tags.network),
      ref: tags.ref,
      to: tags.to,
      via: tags.via
    };

    // For routes, prefer `network+ref+name` or `ref+name` over `name`
    if (route && props.ref && props.name) {
      return props.network ?
        this.t('inspector.display_name.network_ref_name', props) :
        this.t('inspector.display_name.ref_name', props);
    }

    // If we have a name, return it
    if (name) {
      return name;
    }

    // Construct a name from other tags.
    const keyComponents: string[] = [];
    if (props.network) {
      keyComponents.push('network');
    }
    if (props.ref) {
      keyComponents.push('ref');
    }

    // Routes may need more disambiguation based on direction or destination
    if (route) {
      if (props.direction) {
        keyComponents.push('direction');
      } else if (props.from && props.to) {
        keyComponents.push('from');
        keyComponents.push('to');
        if (props.via) {
          keyComponents.push('via');
        }
      }
    }

    if (keyComponents.length) {
      return this.t('inspector.display_name.' + keyComponents.join('_'), props);
    }

    // bhousel 3/28/22 - no labels for addresses for now
    // // if there's still no name found, try addr:housename
    // if (tags['addr:housename']) {
    //   return tags['addr:housename'];
    // }
    //
    // // as a last resort, use the street address as a name
    // if (tags['addr:housenumber'] && tags['addr:street']) {
    //   return tags['addr:housenumber'] + ' ' + tags['addr:street'];
    // }

    return '';
  }


  /**
   * This is like `displayName`, but more useful for POI display names (includes brand)
   * @param tags - OSM tags object
   * @return A name string suitable for display
   */
  public displayPOIName(tags: OsmTags): string {
    const code = this._currLanguageCode.toLowerCase();
    return tags[`name:${code}`] ?? tags.name ??
      tags[`brand:${code}`] ?? tags.brand ??
      tags[`operator:${code}`] ?? tags.operator ??
      '';
  }


  /**
   * Returns the localized entity type name for an OSM-like ID.
   * @param entityID - OSM-like ID that starts with 'n', 'w', or 'r'
   * @return Localized string for 'Node', 'Way', or 'Relation'
   */
  public displayType(entityID: EntityID): string {
    return ({
      n: this.t('text.node'),
      w: this.t('text.way'),
      r: this.t('text.relation')
    } as Record<string, string>)[entityID.charAt(0)];
  }


  /**
   * Returns a string suitable for display
   * By default returns something like name/ref, fallback to preset type, fallback to OSM type
   *   "Main Street" or "Tertiary Road"
   * If `verbose=true`, include both preset name and feature name.
   *   "Tertiary Road Main Street"
   * @param entity          - The entity to get the label for
   * @param entity.id
   * @param entity.tags
   * @param graphOrGeometry  - Either a Graph or geometry string
   * @param [verbose=false]  - Whether to include both preset and feature name
   * @return A name string suitable for display
   */
  public displayLabel(entity: { id: EntityID; tags: OsmTags }, graphOrGeometry: Graph | string, verbose?: boolean): string {
    const context = this.context;
    const schema = context.systems.schema;

    // Choose the display name, if possible
    const displayName = this.displayName(entity.tags);

    // Choose the preset name, if possible.
    let presetName;
    if (schema) {
      const preset = typeof graphOrGeometry === 'string' ?
        schema.matchTags(entity.tags, graphOrGeometry as any) :
        schema.match(entity as OsmEntity, graphOrGeometry);
      presetName = preset && (preset.props.suggestion ? preset.subtitle() : preset.name);
    }

    let result;
    if (verbose) {
      result = [presetName, displayName].filter(Boolean).join(' ');
    } else {
      result = displayName || presetName;
    }

    // Fallback to the OSM type (node/way/relation)
    return result ?? this.displayType(entity.id);
  }


  /**
   * Returns a localized representation of the given length measurement.
   * A length under a foot is given in inches, and one under a meter in centimeters (or millimeters,
   * under a centimeter).
   * @param meters     - length in meters
   * @param isImperial - true for U.S. customary units; false for metric
   * @return Text to display
   */
  public displayLength(meters: number, isImperial: boolean): string {
    let n = meters * (isImperial ? 3.28084 : 1);
    let unit;

    if (isImperial) {
      if (n >= 5280) {
        n /= 5280;
        unit = 'miles';
      } else if (n >= 1 || n === 0) {
        unit = 'feet';
      } else {
        n *= 12;
        unit = 'inches';
      }
    } else {
      if (n >= 1000) {
        n /= 1000;
        unit = 'kilometers';
      } else if (n >= 1 || n === 0) {
        unit = 'meters';
      } else if (n >= 0.01) {
        n *= 100;
        unit = 'centimeters';
      } else {
        n *= 1000;
        unit = 'millimeters';
      }
    }

    return this.t(`units.${unit}`, { quantity: this._displayQuantity(n) });
  }


  /**
   * Returns a measurement's number as text, for `displayLength` and `displayArea`: 4 significant
   * digits, and no more than 2 after the decimal point. With 3 there, "3.089 ft" reads like 3,089 ft.
   * @param n - The number, in the unit it's shown in
   * @return Text to display
   */
  protected _displayQuantity(n: number): string {
    return n.toLocaleString(this._currLocaleCode, {
      maximumSignificantDigits: 4,
      maximumFractionDigits: 2,
      roundingPriority: 'lessPrecision'   // whichever of the two rounds more
    });
  }


  /**
   * Returns a localized representation of the given area measurement.
   *
   * @param meters2    - area in square meters
   * @param isImperial - true for U.S. customary units; false for metric
   * @return Text to display
   */
  public displayArea(meters2: number, isImperial: boolean): string {
    const locale = this._currLocaleCode;
    const n = meters2 * (isImperial ? 10.7639111056 : 1);
    let n1: number;
    let n2: number | undefined;
    let unit1: string;
    let unit2: string | undefined;

    if (isImperial) {
      if (n >= 6969600) {  // > 0.25mi² show mi²
        n1 = n / 27878400;
        unit1 = 'square_miles';
      } else {
        n1 = n;
        unit1 = 'square_feet';
      }

      if (n > 4356 && n < 43560000) {  // 0.1 - 1000 acres
        n2 = n / 43560;
        unit2 = 'acres';
      }

    } else {
      if (n >= 250000) {  // > 0.25km² show km²
        n1 = n / 1000000;
        unit1 = 'square_kilometers';
      } else {
        n1 = n;
        unit1 = 'square_meters';
      }

      if (n > 1000 && n < 10000000) {   // 0.1 - 1000 hectares
        n2 = n / 10000;
        unit2 = 'hectares';
      }
    }

    const area = this.t(`units.${unit1}`, { quantity: this._displayQuantity(n1) });

    if (unit2 && n2 !== undefined) {
      const area2 = this.t(`units.${unit2}`, {
        quantity: n2.toLocaleString(locale, { maximumSignificantDigits: 2 })
      });

      return this.t('units.area_pair', { area1: area, area2: area2 });
    } else {
      return area;
    }
  }


  /**
   * Displays a date in its localized short format, for example in US would be 'Jan 01, 2025'.
   * It treats dates as UTC, to avoid timezone surprises.
   * Accepts a date, a numeric timestamp, or a string that looks like a Date.
   * @param val - the Date-like value to display.
   * @return Text to display
   */
  public displayShortDate(val: string | number | Date): string {
    const d = utilDate(val);
    if (!d) return '';

    const options: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' };
    return d.toLocaleDateString(this._currLocaleCode, options);
  }


  /**
   * Returns given coordinate pair in degree-minute-second format.
   * @param coord - longitude and latitude as [lon, lat]
   * @return Text to display
   */
  public dmsCoordinatePair(coord: Vec2): string {
    return this.t('units.coordinate_pair', {
      latitude: this._displayCoordinate(numClamp(coord[1], -90, 90), 'north', 'south'),
      longitude: this._displayCoordinate(numWrap(coord[0], -180, 180), 'east', 'west')
    });
  }


  /**
   * Return some parsed values in DMS formats that @mapbox/sexagesimal can't parse, see iD#10066
   * Note that `@mapbox/sexagesimal` returns [lat,lon], so this code does too.
   * @param q - string to attempt to parse
   * @return The location formatted as `[lat,lon]`, or `null` it can't be parsed
   */
  public dmsMatcher(q: string): Vec2 | null {
    let match;

    // DD MM SS , DD MM SS  ex: 35 11 10.1 , 136 49 53.8
    const DMS_DMS = /^\s*(-?)\s*(\d+)\s+(\d+)\s+(\d+\.?\d*)\s*\,\s*(-?)\s*(\d+)\s+(\d+)\s+(\d+\.?\d*)\s*$/;
    match = q.match(DMS_DMS);
    if (match) {
      let lat = (+match[2]) + (+match[3]) / 60 + (+match[4]) / 3600;
      let lon = (+match[6]) + (+match[7]) / 60 + (+match[8]) / 3600;
      if (match[1] === '-') lat *= -1;
      if (match[5] === '-') lon *= -1;
      return [lat, lon];
    }

    // DD MM , DD MM  ex: 35 11 10.1 , 136 49 53.8
    const DM_DM = /^\s*(-?)\s*(\d+)\s+(\d+\.?\d*)\s*\,\s*(-?)\s*(\d+)\s+(\d+\.?\d*)\s*$/;
    match = q.match(DM_DM);
    if (match) {
      let lat = +match[2] + (+match[3]) / 60;
      let lon = +match[5] + (+match[6]) / 60;
      if (match[1] === '-') lat *= -1;
      if (match[4] === '-') lon *= -1;
      return [lat, lon];
    }

    return null;
  }


  /**
   * Returns the given coordinate pair in decimal format.
   * note: unlocalized to avoid comma ambiguity - see iD#4765
   * @param coord - longitude and latitude as [lon, lat]
   * @return Text to display
   */
  public decimalCoordinatePair(coord: Vec2): string {
    const OSM_PRECISION = 7;
    return this.t('units.coordinate_pair', {
      latitude: numClamp(coord[1], -90, 90).toFixed(OSM_PRECISION),
      longitude: numWrap(coord[0], -180, 180).toFixed(OSM_PRECISION)
    });
  }


  /**
   * Format a degree coordinate as DMS (degree minute second)for display
   * @param deg - degrees to convert to DMS
   * @param pos - string to use for positive values (either 'north' or 'east')
   * @param neg - string to use for negative values (either 'south' or 'west')
   * @return Text to display
   */
  protected _displayCoordinate(deg: number, pos: string, neg: string): string {
    const EPSILON = 0.01;
    const locale = this._currLocaleCode;
    const min = (Math.abs(deg) - Math.floor(Math.abs(deg))) * 60;
    let sec = (min - Math.floor(min)) * 60;

    // If you input 45°,90°0'0.5" , sec should be 0.5 instead 0.499999…
    // To mitigate precision errors after calculating, round again, see iD#10066
    sec = +sec.toFixed(8);   // 0.499999… => 0.5

    const displayDegrees = this.t('units.arcdegrees', {
      quantity: Math.floor(Math.abs(deg)).toLocaleString(locale)
    });

    let displayCoordinate;

    if (Math.abs(sec) > EPSILON) {
      displayCoordinate = displayDegrees +
        this.t('units.arcminutes', { quantity: Math.floor(min).toLocaleString(locale) }) +
        this.t('units.arcseconds', { quantity: Math.round(sec).toLocaleString(locale) });
    } else if (Math.abs(min) > EPSILON) {
      displayCoordinate = displayDegrees +
        this.t('units.arcminutes', { quantity: Math.round(min).toLocaleString(locale) });
    } else {
      displayCoordinate = displayDegrees;
    }

    if (deg === 0) {
      return displayCoordinate;
    } else {
      return this.t('units.coordinate', {
        coordinate: displayCoordinate,
        direction: this.t('units.' + (deg > 0 ? pos : neg))
      });
    }
  }


  /**
   * Returns the locales from `requestedLocales` that are actually supported
   * In here we also correct the capitalization/hyphenation to make the locales look like BCP47.
   * @param requested - locale codes to consider, in priority order
   * @return The locales that we can actually support
   */
  protected _getSupportedLocales(requested: Iterable<LocaleCode>): LocaleCode[] {
    const results = new Set<LocaleCode>();

    for (const locale of requested) {
      if (!locale) continue;

      // Note: Replace CLDR-style underscores with BCP47-style hypens to make things easier.
      let fullCode = locale.replace(/_/g, '-');

      // Split it apart, fix capitalization, put back together
      let [languageCode, territoryCode] = fullCode.split('-', 2);
      languageCode = languageCode.toLowerCase();
      fullCode = languageCode;

      if (territoryCode) {
        territoryCode = territoryCode.toUpperCase();
        fullCode = fullCode + '-' + territoryCode;
      }

      // If it's in the locales list, or 'en-US', it's supported
      if (this._locales[fullCode] || fullCode === 'en-US') {
        results.add(fullCode);
      }

      // For a locale with a territory code `zh-CN`, also fallback to the base locale `zh`
      if (territoryCode) {
        if (this._locales[languageCode]) {
          results.add(languageCode);
        }
      }
    }

    return Array.from(results) as LocaleCode[];
  }


  /**
   * Called whenever something about the locale has changed.
   * This should happen after all locale files have been fetched.
   * This will trigger a redraw, and emit a 'localechange' event.
   */
  protected _localeChanged(): void {
    const context = this.context;
    const gfx = context.systems.gfx;
    const urlhash = context.systems.urlhash;

    if (!this._currLocaleCode) {       // no current locale?  shouldn't happen, reset to defaults
      this._currLocaleCode = 'en-US';
      this._currLocaleCodes = ['en-US', 'en'];
    }

    const [languageCode, territoryCode] = this._currLocaleCode.toLowerCase().split('-', 2);
    this._currLanguageCode = languageCode;
    this._currIsMetric = (territoryCode !== 'us');

    // Determine text direction
    // If an `rtl` param is present in the urlhash, use that instead
    const urlRTL = urlhash?.getParam('rtl')?.trim().toLowerCase();
    if (urlRTL === 'true') {
      this._currTextDirection = 'rtl';
    } else if (urlRTL === 'false') {
      this._currTextDirection = 'ltr';
    } else {
      const supported = this._locales[this._currLocaleCode] || this._locales[this._currLanguageCode];
      this._currTextDirection = supported && supported.rtl ? 'rtl' : 'ltr';
    }

    // Language and Script names will appear in the local language
    // Like other strings, these names follow fallback rules, e.g. `zh-CN` -> `zh` -> `en`
    let currLocale = this._currLocaleCode;
    if (currLocale.toLowerCase() === 'en-us') {  // `en-US` strings are stored as `en`
      currLocale = 'en';
    }

    const store = this._store;
    const langNamesCurr = store.peek<Record<LanguageCode, string>>([currLocale, 'core', 'languageNames']) ?? {};
    const langNamesLang = store.peek<Record<LanguageCode, string>>([languageCode, 'core', 'languageNames']) ?? {};
    const langNamesEn = store.peek<Record<LanguageCode, string>>(['en', 'core', 'languageNames']) ?? {};
    this._currLanguageNames = Object.assign({}, langNamesEn, langNamesLang, langNamesCurr);

    const scriptNamesCurr = store.peek<Record<ScriptCode, string>>([currLocale, 'core', 'scriptNames']) ?? {};
    const scriptNamesLang = store.peek<Record<ScriptCode, string>>([languageCode, 'core', 'scriptNames']) ?? {};
    const scriptNamesEn = store.peek<Record<ScriptCode, string>>(['en', 'core', 'scriptNames']) ?? {};
    this._currScriptNames = Object.assign({}, scriptNamesEn, scriptNamesLang, scriptNamesCurr);

    gfx?.immediateRedraw();
    this.emit('localechange');
  }

}
