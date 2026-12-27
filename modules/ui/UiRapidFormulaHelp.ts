import { EventEmitter } from 'tseep/lib/ee-safe';
import { Expression } from '../lib/Expression.ts';
import { marked } from 'marked';
import { select, selection } from 'd3-selection';
import { uiHighlight } from './highlight.ts';
import { utilSanitizeHTML } from '../util/sanitize.ts';

import type { Context } from '../Context.ts';
import type { D3EnterSelection, D3Selection } from 'd3-selection';


/** What the Formula Editor writes formulas for: a step of a dataset's flow, or a filter of the user's own (`filter`) */
export type FormulaStep = 'clean' | 'transform' | 'match' | 'filter';

/** An item of the list, as `data/formula_help.json5` has it */
export interface FormulaHelpItem {
  /** A function, macro or operator of CEL: its id in `data/cel/<locale>.json` (from cel.dev) */
  cel?: string;
  /** Something Rapid adds: its id under `rapid_dataset_settings.formula.functions` in core.yaml */
  rapid?: string;
  /** The steps whose formulas can use it (all of them, if it's left out) */
  steps?: FormulaStep[];
  /** What "Insert into formula" puts in the formula (`''` for none); for a `cel` function, `name()` or `.name()` if it's left out */
  insert?: string;
  /** `true` for a function that Rapid adds to CEL (or changes): it's shown with a "*" */
  extension?: boolean;
}

/** A group of the list, as `data/formula_help.json5` has it */
export interface FormulaHelpGroup {
  id: string;
  /** The string ID of its heading */
  text: string;
  items: FormulaHelpItem[];
}

/** What the Formula Help panel lists (`data/formula_help.json5`) */
export interface FormulaHelpData {
  /** The page that the docs of CEL are from */
  source: string;
  /** Their license */
  license: string;
  groups: FormulaHelpGroup[];
}

/** What an item says, in inline Markdown (`code`, **bold**, [links](url)), as `data/cel/<locale>.json` has it */
interface FormulaHelpDoc {
  title: string;
  description: string;
  /** One per line */
  signatures: string;
  /** One per line */
  examples: string;
}

/** The docs of CEL in one language, as `data/cel/<locale>.json` has them */
interface CelDocsFile {
  /** Where they're from: in the English file, with the languages there are files for */
  _meta?: { locales: string[] };
  [locale: string]: Record<string, FormulaHelpDoc> | { locales: string[] } | undefined;
}

/** What the panel shows, from the Formula Editor */
export interface FormulaHelpOptions {
  /** The step whose formula is written: the list has only what its formulas can use */
  step: FormulaStep;
  /** `false` while the formula can't be changed (there's no Insert) */
  canInsert: boolean;
}

/** An item that the list shows, with what it says */
interface ShownItem {
  /** `cel:contains`, `rapid:lookup` */
  key: string;
  item: FormulaHelpItem;
  /** Its name in the list, in inline Markdown */
  label: string;
  doc: FormulaHelpDoc;
  /** What "Insert into formula" puts in the formula, or `''` for none */
  insert: string;
}


/**
 * Returns some inline Markdown as HTML that's safe to show.
 * @param  text - The Markdown
 * @return The HTML
 */
function markdownHTML(text: string): string {
  return utilSanitizeHTML(marked.parseInline(text) as string);
}


/**
 * Returns an item's name as HTML: with a "*" after it, outside its code, if Rapid adds it to CEL.
 * @param  d - The item
 * @return The HTML
 */
function labelHTML(d: ShownItem): string {
  return markdownHTML(d.label) + (d.item.extension ? '<span class="formula-help-extension">*</span>' : '');
}


/**
 * `UiRapidFormulaHelp` is the Formula Help panel of the Formula Editor (see `UiRapidFormulaEditor`):
 * a list of topics, what a formula can use, grouped, and what the chosen one does. It starts on the
 * first that the step lists, its formula. CEL's functions are
 * described as cel.dev describes them (gathered by `bun run cel-docs`), in the user's language if
 * cel.dev has it; what Rapid adds is described in core.yaml. `data/formula_help.json5` says
 * what's listed, in which order, and in which steps.
 *
 * Events available:
 * - `insert`:  Fires with some text to put in the formula, at the cursor
 */
export class UiRapidFormulaHelp extends EventEmitter {
  public context: Context;
  public $parent: D3Selection | null;

  /** What the panel shows, from the editor */
  protected _options: FormulaHelpOptions | null;
  /** What it lists, once it's loaded */
  protected _data: FormulaHelpData | null;
  /** The docs of CEL, by language, once they're loaded */
  protected _docs: Map<string, Record<string, FormulaHelpDoc>>;
  /** The languages that cel.dev has docs in (from the English file), once it's loaded */
  protected _locales: Set<string> | null;
  /** The languages being loaded */
  protected _loading: Set<string>;
  /** The item chosen, by key, or `null` for the first */
  protected _selected: string | null;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super();
    this.context = context;
    this.$parent = null;
    this._options = null;
    this._data = null;
    this._docs = new Map();
    this._locales = null;
    this._loading = new Set();
    this._selected = null;

    this.render = this.render.bind(this);
  }


  /**
   * Accepts a parent selection, and renders the content under it.
   * (The parent selection and the options are required the first time, but can be inferred on
   * subsequent renders: the editor passes them down each time it renders.)
   * @param $parent - A d3-selection to a HTMLElement that this component should render itself into
   * @param options - What the panel shows
   */
  public render($parent: D3Selection | null = this.$parent, options: FormulaHelpOptions | null = this._options): void {
    if ($parent instanceof selection) {
      this.$parent = $parent;
    } else {
      return;   // no parent - called too early?
    }
    if (!options) return;
    this._options = options;

    const context = this.context;
    const assets = context.systems.assets;   // (without it, there's nothing to list)
    const l10n = context.systems.l10n!;

    const prefix = 'rapid_dataset_settings.formula.help';  // prefix for text strings
    this._loadAsync();

    let $help: D3Selection = $parent.selectAll('.formula-help')
      .data([0]);

    const $$help: D3EnterSelection = $help
      .enter()
      .append('div')
      .attr('class', 'formula-help');

    $$help
      .append('h3')
      .attr('class', 'formula-help-heading');

    $$help
      .append('div')
      .attr('class', 'formula-help-intro');

    const $$panes: D3EnterSelection = $$help
      .append('div')
      .attr('class', 'formula-help-panes');

    $$panes
      .append('div')
      .attr('class', 'formula-help-list');

    $$panes
      .append('div')
      .attr('class', 'formula-help-details');

    const $$credit: D3EnterSelection = $$help
      .append('div')
      .attr('class', 'formula-help-credit');

    $$credit
      .append('img')
      .attr('class', 'formula-help-logo')
      .attr('alt', 'CEL');

    const $$creditText: D3EnterSelection = $$credit
      .append('div');

    $$creditText
      .append('span')
      .attr('class', 'formula-help-credit-text');

    $$creditText
      .append('span')
      .attr('class', 'formula-help-extensions-note');

    $help = $help.merge($$help);

    $help.select('.formula-help-heading')
      .text(l10n.t(`${prefix}.heading`));
    $help.select('.formula-help-intro')
      .text(l10n.t(`${prefix}.intro`));

    const data = this._data;
    $help.select('.formula-help-credit')
      .classed('hide', !data);
    $help.select('.formula-help-logo')
      .attr('src', assets?.getFileURL('img/cel-logo.png') ?? null);
    $help.select('.formula-help-credit-text')
      .html(data ? markdownHTML(l10n.t(`${prefix}.credit`, { source: data.source, license: data.license })) : '')
      .selectAll('a')
      .attr('target', '_blank')
      .attr('rel', 'noopener noreferrer');
    $help.select('.formula-help-extensions-note')
      .text(' ' + l10n.t(`${prefix}.extensions`));

    // What the step's formulas can use, by group
    const groups = this._shownGroups();
    const shown = groups.flatMap(group => group.items);
    let chosen = shown.find(d => d.key === this._selected);
    if (!chosen) {
      chosen = shown[0];
      this._selected = chosen?.key ?? null;
    }

    this._renderList($help.select('.formula-help-list'), groups, chosen);
    this._renderDetails($help.select('.formula-help-details'), chosen);
  }


  /**
   * Renders the list: a heading for each group, and a button for each item in it.
   * @param $list - The list's element
   * @param groups - What it lists, by group
   * @param chosen - The item chosen, if any
   */
  protected _renderList($list: D3Selection, groups: Array<{ group: FormulaHelpGroup, items: ShownItem[] }>, chosen: ShownItem | undefined): void {
    const context = this.context;
    const l10n = context.systems.l10n!;

    let $groups: D3Selection = $list.selectAll('.formula-help-group')
      .data(groups, (d: { group: FormulaHelpGroup }) => d.group.id);

    $groups.exit()
      .remove();

    const $$groups: D3EnterSelection = $groups
      .enter()
      .append('div')
      .attr('class', 'formula-help-group');

    $$groups
      .append('div')
      .attr('class', 'formula-help-group-heading');

    $groups = $groups.merge($$groups).order();

    $groups.select('.formula-help-group-heading')
      .text((d: { group: FormulaHelpGroup }) => l10n.t(d.group.text));

    let $items: D3Selection = $groups.selectAll('.formula-help-item')
      .data((d: { items: ShownItem[] }) => d.items, (d: any) => d.key);

    $items.exit()
      .remove();

    const $$items: D3EnterSelection = $items
      .enter()
      .append('button')
      .attr('type', 'button')
      .attr('class', 'formula-help-item')
      .on('click', (_e: PointerEvent, d: ShownItem) => {
        this._selected = d.key;
        this.render();
      })
      .on('dblclick', (_e: MouseEvent, d: ShownItem) => this._insert(d));

    $items = $items.merge($$items).order();

    $items
      .classed('selected', (d: ShownItem) => d.key === chosen?.key)
      .attr('aria-pressed', (d: ShownItem) => String(d.key === chosen?.key))
      .html((d: ShownItem) => labelHTML(d));
  }


  /**
   * Renders what the chosen item does: its description, its signatures and examples, and a
   * button to put it in the formula.
   * @param $details - The details' element
   * @param chosen - The item chosen, if any
   */
  protected _renderDetails($details: D3Selection, chosen: ShownItem | undefined): void {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const prefix = 'rapid_dataset_settings.formula.help';  // prefix for text strings
    const canInsert = !!this._options?.canInsert;

    let $doc: D3Selection = $details.selectAll('.formula-help-doc')
      .data(chosen ? [chosen] : [], (d: ShownItem) => d.key);

    $doc.exit()
      .remove();

    const $$doc: D3EnterSelection = $doc
      .enter()
      .append('div')
      .attr('class', 'formula-help-doc');

    const $$title: D3EnterSelection = $$doc
      .append('div')
      .attr('class', 'formula-help-title');

    $$title
      .append('h5')
      .attr('class', 'formula-help-name');

    $$title
      .append('a')
      .attr('href', '#')
      .attr('class', 'formula-help-insert')
      .on('click', (e: PointerEvent, d: ShownItem) => {
        e.preventDefault();
        this._insert(d);
      });

    $$doc
      .append('div')
      .attr('class', 'formula-help-description');

    for (const part of ['signatures', 'examples']) {
      const $$part: D3EnterSelection = $$doc
        .append('div')
        .attr('class', `formula-help-part formula-help-${part}`);

      $$part
        .append('div')
        .attr('class', 'formula-help-label');

      $$part
        .append('ul')
        .attr('class', 'formula-help-lines');
    }

    $doc = $doc.merge($$doc);

    $doc.select('.formula-help-name')
      .html((d: ShownItem) => labelHTML(d));
    $doc.select('.formula-help-insert')
      .classed('hide', (d: ShownItem) => !canInsert || !d.insert)
      .attr('title', l10n.t(`${prefix}.insert_title`))
      .text(l10n.t(`${prefix}.insert`));
    $doc.select('.formula-help-description')
      .html((d: ShownItem) => markdownHTML(d.doc.description))
      .selectAll('a')
      .attr('target', '_blank')
      .attr('rel', 'noopener noreferrer');

    for (const part of ['signatures', 'examples'] as const) {
      const $part: D3Selection = $doc.select(`.formula-help-${part}`)
        .classed('hide', (d: ShownItem) => !d.doc[part]);

      $part.select('.formula-help-label')
        .text(l10n.t(`${prefix}.${part}`));

      // An example that's all code is in the colors of a formula
      $part.select('.formula-help-lines')
        .selectAll('li')
        .data((d: ShownItem) => d.doc[part].split('\n').filter(Boolean))
        .join('li')
        .html((d: string) => markdownHTML(d))
        .each((d: string, i: number, nodes: HTMLElement[]) => {
          const code = (part === 'examples') ? d.match(/^`([^`]+)`$/)?.[1] : undefined;
          if (code) {
            uiHighlight(select(nodes[i]).select('code').text(''), Expression.tokens(code));
          }
        });
    }
  }


  /**
   * Returns the groups of the list, with the items that the step's formulas can use, and what each says.
   * @return The groups that have any such items, in order
   */
  protected _shownGroups(): Array<{ group: FormulaHelpGroup, items: ShownItem[] }> {
    const data = this._data;
    const step = this._options?.step;
    if (!data || !step) return [];

    const groups = [];
    for (const group of data.groups) {
      const items: ShownItem[] = [];
      for (const item of group.items) {
        if (item.steps && !item.steps.includes(step)) continue;
        const shown = this._shownItem(item);
        if (shown) items.push(shown);
      }
      if (items.length) {
        groups.push({ group, items });
      }
    }
    return groups;
  }


  /**
   * Returns an item as the list shows it: its name, what it says, and what Insert puts in the formula.
   * @param  item - The item, as `data/formula_help.json5` has it
   * @return It, or `null` if there's nothing that describes it
   */
  protected _shownItem(item: FormulaHelpItem): ShownItem | null {
    const context = this.context;
    const l10n = context.systems.l10n!;

    if (item.rapid) {
      const stringID = `rapid_dataset_settings.formula.functions.${item.rapid}`;
      if (!l10n.hasTextForStringID(`${stringID}.title`)) return null;

      const doc: FormulaHelpDoc = {
        title: l10n.t(`${stringID}.title`),
        description: l10n.t(`${stringID}.description`, { default: '' }),
        signatures: l10n.t(`${stringID}.signatures`, { default: '' }),
        examples: l10n.t(`${stringID}.examples`, { default: '' })
      };
      return { key: `rapid:${item.rapid}`, item: item, label: doc.title, doc: doc, insert: item.insert ?? '' };
    }

    const id = item.cel;
    const doc = id ? this._celDoc(id) : null;
    if (!id || !doc) return null;

    // An operator goes by its title (`Logical (!, &&, ||, ? :)`), a function by its name: `contains()`
    if (id.startsWith('operator.')) {
      return { key: `cel:${id}`, item: item, label: doc.title, doc: doc, insert: item.insert ?? '' };
    }

    // A function called on a value (`string.contains(string) -> bool`) is put in as `.contains()`
    const name = id.split('.').at(-1);
    const signature = doc.signatures.split('\n')[0];
    const isMethod = signature.includes(`.${name}(`) && !signature.startsWith(`\`${id}(`);
    const insert = item.insert ?? (isMethod ? `.${name}()` : `${id}()`);
    return { key: `cel:${id}`, item: item, label: `\`${id}()\``, doc: doc, insert: insert };
  }


  /**
   * Returns what cel.dev says about a function, in the user's language if it has it, else in English.
   * @param  id - The function's id in `data/cel/<locale>.json`
   * @return What it says, or `null` if it isn't there (or isn't loaded yet)
   */
  protected _celDoc(id: string): FormulaHelpDoc | null {
    const locale = this._celLocale();
    const docs = locale ? this._docs.get(locale) : undefined;
    return docs?.[id] ?? this._docs.get('en')?.[id] ?? null;
  }


  /**
   * Returns the user's language, of those that cel.dev has docs in.
   * @return Its code, or `null` if cel.dev has none of the user's languages (or that isn't known yet)
   */
  protected _celLocale(): string | null {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const locales = this._locales;
    if (!locales) return null;

    for (const code of l10n.localeCodes) {
      const locale = (code.toLowerCase() === 'en-us') ? 'en' : code;
      if (locales.has(locale)) return locale;
    }
    return null;
  }


  /**
   * Loads what the panel needs, if it isn't loaded: what it lists, the docs of CEL in English, and
   * in the user's language. It renders again when they're loaded.
   */
  protected _loadAsync(): void {
    const context = this.context;
    const assets = context.systems.assets;
    if (!assets) return;

    const load = (key: string, promise: Promise<void>): void => {
      if (this._loading.has(key)) return;
      this._loading.add(key);
      promise
        .then(() => this.render())
        .catch(() => { /* (the AssetSystem has said what failed) */ });
    };

    if (!this._data) {
      load('data', assets.loadAssetAsync('formula_help')
        .then(data => { this._data = data as FormulaHelpData; }));
    }

    if (!this._docs.has('en')) {
      load('en', this._loadDocsAsync('en'));
      return;   // (the English file says which languages there are)
    }

    const locale = this._celLocale();
    if (locale && !this._docs.has(locale)) {
      load(locale, this._loadDocsAsync(locale));
    }
  }


  /**
   * Loads the docs of CEL in a language (from `data/cel/<locale>.json`).
   * @param  locale - The language
   * @return Promise resolved when they're loaded
   */
  protected _loadDocsAsync(locale: string): Promise<void> {
    const context = this.context;
    const assets = context.systems.assets!;

    const assetID = `cel_${locale}`;
    assets.registerAsset(assetID, { preferred: `data/cel/${locale}.min.json` });
    return assets.loadAssetAsync(assetID)
      .then(data => {
        const file = data as CelDocsFile;
        this._docs.set(locale, (file[locale] ?? {}) as Record<string, FormulaHelpDoc>);
        if (file._meta) {
          this._locales = new Set(file._meta.locales);
        }
      });
  }


  /**
   * Puts an item in the formula, at the cursor, if it can be.
   * @param d - The item
   */
  protected _insert(d: ShownItem): void {
    if (!this._options?.canInsert || !d.insert) return;
    this.emit('insert', d.insert);
  }
}
