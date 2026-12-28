import { cleanLeavesOut, cleanSettings, cleanStretchFields } from '../geo/clean.ts';
import { Expression } from '../lib/Expression.ts';
import { uiIcon } from './icon.ts';
import { rapidManagerName, UiRapidDatasetStep } from './UiRapidDatasetStep.ts';
import { UiRapidTransformRuleEditor } from './UiRapidTransformRuleEditor.ts';
import { utilNoAuto } from '../util/index.ts';

import type { CleanNumberKey, CleanSettings } from '../geo/clean.ts';
import type { Context } from '../Context.ts';
import type { D3EnterSelection, D3Selection } from 'd3-selection';
import type { DatasetStepStatus } from './UiRapidDatasetStep.ts';
import type { ExpressionEnvironment } from '../lib/Expression.ts';
import type { GeoJSONData } from '../data/GeoJSONData.ts';


/** The step's settings, in the order they're shown, with the unit each is typed in */
const FIELDS: Array<{ key: CleanNumberKey; id: string; unit: string }> = [
  { key: 'mergeMeters',   id: 'merge',   unit: 'm' },
  { key: 'minLineMeters', id: 'minline', unit: 'm' },
  { key: 'minAreaMeters', id: 'minarea', unit: 'm²' }
];


/** What a service can do of the Clean step */
interface CleaningService {
  /** `true` if it leaves out the features that the exclude rules are true for */
  canLeaveOut?: boolean;
  /** `true` if it merges points, and leaves out small lines and areas */
  canCleanShapes?: boolean;
  /** Returns the features that the saved exclude rules excluded, without their shapes */
  excludedFeatures?: (datasetID: DatasetID) => GeoJSONData[];
}


/**
 * What the Clean step has, along with whether it has passed validation.
 */
export interface CleanInfo {
  /* `true` if we can continue (no errors), false if not */
  isOk: boolean;
  /* The settings, as they would be saved (only when `isOk`) */
  clean: CleanSettings;
}


/**
 * `UiRapidDatasetClean` is the Clean step of the Dataset Settings screen: how the dataset's
 * features are cleaned as they're loaded, before they're transformed (`RapidDataset.clean`, see
 * `geoCleanFeature`). It has three cards:
 * - **Geometry Cleanups:** points of a line or an area that are too close together are merged,
 *   and lines and areas that are too small are excluded.
 * - **Exclude Rules:** features for which a rule on their source fields is true are excluded
 *   (`CleanSettings.leaveOut`). The rules are formulas, written in the Transform step's formula editor.
 * - **Line Splitting:** a switch: whether a line is split where the values of its fields for
 *   stretches of it change (`CleanSettings.cutByStretch`).
 *
 * "Exclude", not "filter": the Filter step comes after matching.
 *
 * Data that Rapid loads itself, from a file or a URL, is cleaned, and so is an ArcGIS server's. A
 * dataset from a vector tile service can only exclude features and split lines: its tiles are cut up,
 * so their shapes aren't cleaned. For MapWithAI's datasets the step isn't available.
 *
 * The user can't change the switch of a dataset that they don't manage (see `RapidDataset.managedBy`):
 * a piece of a line is named by its stretch, so what was accepted or ignored would be forgotten.
 */
export class UiRapidDatasetClean extends UiRapidDatasetStep {

  /** Each setting as the user has typed it, by key: a number in its unit, or empty for 0 */
  protected _values: Record<CleanNumberKey, string>;
  /** The exclude rules, as the user has typed them */
  protected _exclude: Array<{ uuid: string; text: string }>;
  /** Whether lines are split where their values for stretches of them change */
  protected _cutByStretch: boolean;
  /** Unique ID for field identifiers */
  protected _uuid: string;
  /** Which of the loaded features the formula editor tests an exclude rule on */
  protected _sampleIndex: number;

  /** The editor of an exclude rule, and the rule it's open for (`null` for a new one) */
  public RuleEditor: UiRapidTransformRuleEditor;
  protected _ruleUUID: string | null;
  /** The environment that rules are parsed in when there's no `RapidSystem` (made when it's needed) */
  protected _bareEnvironment: ExpressionEnvironment | null;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super(context, 'clean');
    this._values = { mergeMeters: '', minLineMeters: '', minAreaMeters: '' };
    this._exclude = [];
    this._cutByStretch = false;
    this._uuid = crypto.randomUUID().slice(0, 8);
    this._sampleIndex = 0;

    this.RuleEditor = new UiRapidTransformRuleEditor(context);
    this._ruleUUID = null;
    this._bareEnvironment = null;

    this.RuleEditor.on('save', (value: string) => this._saveRule(value));
    this.RuleEditor.on('sample', (index: number) => { this._sampleIndex = index; });
    this.RuleEditor.on('load', () => this._loadSomeData());
  }


  /**
   * Starts over: copies the dataset's settings, before any changes.
   */
  public reset(): void {
    const clean = cleanSettings(this.dataset?.clean);
    for (const { key } of FIELDS) {
      this._values[key] = clean[key] ? String(clean[key]) : '';
    }
    this._exclude = clean.leaveOut.map(text => ({ uuid: crypto.randomUUID().slice(0, 8), text: text }));
    this._cutByStretch = clean.cutByStretch;
    this._sampleIndex = 0;
    this._stopLoading();
    this.RuleEditor.close();
  }


  /**
   * Whether the dataset's data is cleaned at all: data that Rapid loads itself is, and a service's
   * if the service can exclude features (`canLeaveOut`).
   * @return `true` if the step can be set up for this dataset
   */
  public get isAvailable(): boolean {
    const ds = this.dataset;
    return !!ds && (!ds.serviceID || !!this._cleaner?.canLeaveOut);
  }


  /**
   * Whether the dataset comes from a vector tile service (see `VectorTileService.canLeaveOut`): it
   * can only exclude features and split lines, since its tiles are cut up, so their shapes aren't cleaned.
   * @return `true` if only excluding features and splitting lines apply
   */
  public get isFromTiles(): boolean {
    return !!this._cleaner?.canLeaveOut && !this._cleaner.canCleanShapes;
  }


  /**
   * The dataset's service, by what it can do of this step (see `EsriService`, `VectorTileService`).
   * @return The service, or `undefined` for data that Rapid loads itself
   */
  protected get _cleaner(): CleaningService | undefined {
    const ds = this.dataset;
    const context = this.context;
    return ds?.serviceID ? context.services[ds.serviceID] as CleaningService | undefined : undefined;
  }


  /**
   * Returns why the step can't be set up for this dataset, if it can't (see `isAvailable`).
   * @return The localized note, or `null` if it can
   */
  protected _lockedText(): string | null {
    const ds = this.dataset;
    const context = this.context;
    const l10n = context.systems.l10n!;
    if (this.isAvailable) return null;

    const prefix = 'rapid_dataset_settings.clean';  // prefix for text strings
    return l10n.t(`${prefix}.unavailable`, { name: ds ? rapidManagerName(context, ds) : '' });
  }


  /**
   * Returns the dataset's loaded features, with those that the saved exclude rules excluded as the
   * data loaded (see `RapidDataset.excludedFeatures`), which have no shapes. The rules here are tried
   * on all of them: a rule that's saved still says how many features it excludes, not 0.
   * @return The features (none if no data is loaded)
   */
  protected override _loaded(): GeoJSONData[] {
    const ds = this.dataset;
    if (!ds) return [];

    const excluded = ds.serviceID ? (this._cleaner?.excludedFeatures?.(ds.id) ?? []) : ds.excludedFeatures;
    return excluded.length ? [...super._loaded(), ...excluded] : super._loaded();
  }


  /**
   * Parses an exclude rule, as the dataset's Clean does (see `cleanConditions`).
   * @param  text - The rule's formula
   * @return The expression
   */
  protected _condition(text: string): Expression {
    return new Expression(text, { environment: this._environment() });
  }


  /**
   * Returns the environment that exclude rules are parsed in: `RapidSystem`'s, with the schema's
   * lists and the lookup tables (see `RapidSystem.environment`).
   * @return The environment, or one with neither if there's no `RapidSystem` (in tests)
   */
  protected _environment(): ExpressionEnvironment {
    const context = this.context;
    const rapid = context.systems.rapid;   // (not in every test)

    this._bareEnvironment ??= Expression.environment({});
    return rapid?.environment ?? this._bareEnvironment;
  }


  /**
   * Checks the step: each setting must be a number, 0 or more (or empty, for 0), and each exclude
   * rule must be one that can be parsed (an empty one is dropped).
   * @return a CleanInfo result set
   */
  public check(): CleanInfo {
    const clean = cleanSettings(this.dataset?.clean);
    let isOk = true;
    if (!this.isFromTiles) {
      for (const { key } of FIELDS) {
        const val = this._parse(key);
        if (val === null) {
          isOk = false;
        } else {
          clean[key] = val;
        }
      }
    }
    clean.leaveOut = [];
    for (const { text } of this._exclude) {
      const condition = text.trim();
      if (!condition) continue;
      if (this._condition(condition).error) isOk = false;
      clean.leaveOut.push(condition);
    }
    clean.cutByStretch = this._cutByStretch;
    return { isOk, clean };
  }


  /**
   * Returns how the step is set up now, for its box in the flow chart.
   * @return The step's status
   */
  public status(): DatasetStepStatus {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const prefix = 'rapid_dataset_settings.clean.summary';  // prefix for text strings
    if (!this.isAvailable) {
      return { isOk: true, isOff: true, summary: l10n.t(`${prefix}.unavailable`) };
    }

    const { isOk, clean } = this.check();
    const isFromTiles = this.isFromTiles;
    const isMerging = !isFromTiles && clean.mergeMeters > 0;
    const isSizing = !isFromTiles && (clean.minLineMeters > 0 || clean.minAreaMeters > 0);
    const isExcluding = isSizing || clean.leaveOut.length > 0;
    const isSplitting = clean.cutByStretch;
    const summary = (
      isMerging && isExcluding ? 'both' :
      isMerging ? 'merge' :
      clean.leaveOut.length ? 'excludes' :
      isSizing ? 'excludes_small' :
      isSplitting ? 'splits' :
      'off'
    );
    return {
      isOk: isOk,
      isOff: !isMerging && !isExcluding && !isSplitting,
      summary: l10n.t(`${prefix}.${summary}`)
    };
  }


  /**
   * Renders the step's panel: its three cards, side by side (see the class's JSDoc).
   * (The screen hands over the selection on every render: see `UiRapidDatasetStep.render`.)
   * @param $parent - Parent D3Selection that this content should render itself into
   */
  public render($parent: D3Selection): void {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const prefix = 'rapid_dataset_settings.clean';  // prefix for text strings
    const isAvailable = this.isAvailable;

    let $clean: D3Selection = $parent.selectAll('.dataset-clean')
      .data([0]);

    // enter
    const $$clean: D3EnterSelection = $clean
      .enter()
      .append('div')
      .attr('class', 'dataset-step dataset-clean');

    $$clean
      .call(this._renderAbout);

    $$clean
      .call($selection => this._renderNote($selection, 'clean-locked', null));

    // The cards, in the order the step does them: shapes, then which features there are, then lines split
    const $$cards: D3EnterSelection = $$clean
      .append('div')
      .attr('class', 'clean-cards');

    for (const card of ['geometry', 'exclude', 'split']) {
      const $$card = $$cards
        .append('div')
        .attr('class', `transform-column clean-card clean-${card}`);

      $$card
        .append('div')
        .attr('class', 'transform-column-head')
        .append('h4')
        .attr('class', 'transform-column-heading');

      $$card
        .append('div')
        .attr('class', 'transform-column-body');
    }

    // update
    $clean = $clean.merge($$clean);

    const locked = this._lockedText();
    $clean
      .call(this._renderAbout)
      .call($selection => this._renderNote($selection, 'clean-locked', locked));

    for (const card of ['geometry', 'exclude', 'split']) {
      $clean.select(`.clean-${card} .transform-column-heading`)
        .text(l10n.t(`${prefix}.${card}.heading`));
    }

    this._renderGeometry($clean.select('.clean-geometry .transform-column-body'), isAvailable && !this.isFromTiles);
    this._renderExclude($clean.select('.clean-exclude .transform-column-body'), isAvailable);
    this._renderSplit($clean.select('.clean-split .transform-column-body'), isAvailable);

    // The editor of an exclude rule shows what changed here too (the data loaded).
    if (this.RuleEditor.isShown) {
      const features = this._triedFeatures();
      this.RuleEditor.update({ features: features, allFeatures: this._loaded(), loaded: this._loadedCount(features), loadState: this._loadState() });
    }
  }


  /**
   * Renders the Geometry Cleanups card: the numbers that say which points to merge, and which lines
   * and areas are too small to keep, each with what it does under it.
   * @param $parent - Parent D3Selection that this content should render itself into
   * @param isSizable - `true` if they apply, and can be changed (not for a dataset from tiles)
   */
  protected _renderGeometry($parent: D3Selection, isSizable: boolean): void {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const prefix = 'rapid_dataset_settings.clean';  // prefix for text strings
    const uuid = this._uuid;

    // (A dataset from tiles: its shapes are cut at the tiles' edges, so they aren't cleaned.)
    this._renderNote($parent, 'clean-tiles', (this.isAvailable && this.isFromTiles) ? l10n.t(`${prefix}.geometry.tiles`) : null);

    let $fields: D3Selection = $parent.selectAll('.clean-field')
      .data(FIELDS, (d: { id: string }) => d.id);

    // enter
    const $$fields: D3EnterSelection = $fields
      .enter()
      .append('div')
      .attr('class', (d: { id: string }) => `clean-field field-${d.id}`);

    const $$row: D3EnterSelection = $$fields
      .append('div')
      .attr('class', (d: { id: string }) => `clean-row row-${d.id}`);

    $$row
      .append('label')
      .attr('for', (d: { id: string }) => `clean-${d.id}-${uuid}`)
      .attr('class', 'field-label');

    $$row
      .append('input')
      .attr('id', (d: { id: string }) => `clean-${d.id}-${uuid}`)
      .attr('class', 'field-input')
      .attr('type', 'number')
      .attr('min', '0')
      .attr('step', 'any')
      .attr('placeholder', '0')
      .call(utilNoAuto)
      .on('input', (e: InputEvent, d: { key: CleanNumberKey }) => {
        this._values[d.key] = (e.currentTarget as HTMLInputElement).value;
        this.emit('change');
      });

    $$row
      .append('span')
      .attr('class', 'clean-unit')
      .text((d: { unit: string }) => d.unit);

    $$fields
      .append('p')
      .attr('class', (d: { id: string }) => `field-help ${d.id}-help`);

    // update
    $fields = $fields.merge($$fields);

    $fields.select('.clean-row')
      .classed('disabled', !isSizable);
    $fields.select('.field-label')
      .text((d: { id: string }) => l10n.t(`${prefix}.fields.${d.id}.label`));
    $fields.select('.field-input')
      .property('disabled', !isSizable)
      .classed('invalid', (d: { key: CleanNumberKey }) => this._parse(d.key) === null)
      .each((d: { key: CleanNumberKey }, i: number, nodes: HTMLInputElement[]) => {
        const node = nodes[i];
        if (node !== globalThis.document?.activeElement) node.value = this._values[d.key];   // (not while it's being typed in)
      });
    $fields.select('.field-help')
      .text((d: { id: string }) => l10n.t(`${prefix}.fields.${d.id}.help`));
  }


  /**
   * Renders the Exclude Rules card: the rules, in a table like the Transform step's rules. For each,
   * the fields it reads, a button that opens it in the formula editor, and how many of the loaded
   * features it would exclude. Under it, links to add a rule, or remove them all.
   * @param $parent - Parent D3Selection that this content should render itself into
   * @param isAvailable - `true` if the rules can be changed
   */
  protected _renderExclude($parent: D3Selection, isAvailable: boolean): void {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const prefix = 'rapid_dataset_settings.clean.exclude';  // prefix for text strings
    const columns = ['order', 'sources', 'value', 'count'];
    const rules = this._exclude;
    const loaded = this._loaded();

    $parent.selectAll('.clean-card-about')
      .data([0])
      .join('p')
      .attr('class', 'clean-card-about')
      .text(l10n.t(`${prefix}.about`));

    $parent.selectAll('.exclude-none')
      .data([0])
      .join('p')
      .attr('class', 'exclude-none')
      .classed('hide', rules.length > 0)
      .text(l10n.t(`${prefix}.none`));

    let $table: D3Selection = $parent.selectAll('.exclude-table')
      .data([0]);

    // enter
    const $$table: D3EnterSelection = $table
      .enter()
      .append('table')
      .attr('class', 'transform-table exclude-table');

    const $$headRow: D3EnterSelection = $$table
      .append('thead')
      .append('tr');

    for (const column of columns) {
      $$headRow
        .append('th')
        .attr('class', `transform-${column}` + ((column === 'order' || column === 'value') ? ' shrink' : ''));
    }

    $$headRow
      .append('th')
      .attr('class', 'transform-actions shrink');

    $$table
      .append('tbody');

    // update
    $table = $table.merge($$table);

    $table
      .classed('disabled', !isAvailable)
      .classed('hide', !rules.length);
    $table.selectAll('thead th.transform-order')
      .text(l10n.t('rapid_dataset_settings.transform.fields.order.label'));
    $table.selectAll('thead th.transform-sources')
      .text(l10n.t('rapid_dataset_settings.transform.fields.sources.label'));
    $table.selectAll('thead th.transform-value')
      .text(l10n.t('rapid_dataset_settings.transform.fields.value.label'));
    $table.selectAll('thead th.transform-count')
      .text(l10n.t(`${prefix}.fields.count.label`));
    $table.selectAll('thead th.transform-actions')
      .classed('hide', !isAvailable);

    let $rows: D3Selection = $table.select('tbody').selectAll('.exclude-row')
      .data(rules, (d: { uuid: string }) => d.uuid);

    // exit
    $rows.exit()
      .remove();

    // enter
    const $$rows: D3EnterSelection = $rows
      .enter()
      .append('tr')
      .attr('class', 'transform-row exclude-row');

    $$rows
      .append('td')
      .attr('class', 'transform-order');

    $$rows
      .append('td')
      .attr('class', 'transform-sources');

    // The rule is behind a button: it opens in the formula editor.
    $$rows
      .append('td')
      .attr('class', 'transform-value')
      .append('button')
      .attr('class', 'transform-fx exclude-fx')
      .on('click', (e: PointerEvent, d: { uuid: string }) => {
        (e?.currentTarget as HTMLElement | undefined)?.blur();
        this._openRule(d.uuid);
      })
      .text('f(x)');

    $$rows
      .append('td')
      .attr('class', 'transform-count exclude-count');

    $$rows
      .append('td')
      .attr('class', 'transform-actions')
      .append('div')
      .attr('class', 'rapid-row-actions')
      .append('label')
      .attr('class', 'exclude-action-trash rapid-row-action')
      .on('click', (e: PointerEvent, d: { uuid: string }) => {
        e.preventDefault();
        this._exclude = this._exclude.filter(row => row.uuid !== d.uuid);
        this.emit('change');
      })
      .call(uiIcon('#fas-xmark'));

    // update
    $rows = $rows.merge($$rows).order();

    const expressionOf = (d: { text: string }): Expression | null => d.text.trim() ? this._condition(d.text.trim()) : null;

    $rows.select('.transform-order')
      .text((d: { uuid: string }) => String(rules.findIndex(row => row.uuid === d.uuid)));

    const readsNothing = (d: { text: string }): boolean => {
      const expr = expressionOf(d);
      return !!expr && !expr.error && !expr.wholeMaps.has('source') && !expr.reads.source.length;
    };

    $rows.select('.transform-sources')
      .classed('empty', readsNothing)
      .text((d: { text: string }) => {
        const expr = expressionOf(d);
        if (expr && !expr.error && expr.wholeMaps.has('source')) return l10n.t('rapid_dataset_settings.transform.fields.sources.every');
        if (readsNothing(d)) return l10n.t('rapid_dataset_settings.transform.fields.sources.none');
        return expr?.reads.source.join(', ') ?? '';
      });

    const fxLabel = l10n.t(isAvailable ? 'rapid_dataset_settings.rules.edit_formula' : 'rapid_dataset_settings.rules.see_formula');
    $rows.select('.exclude-fx')
      .attr('aria-label', fxLabel)
      .attr('title', fxLabel)
      .classed('invalid', (d: { text: string }) => !!expressionOf(d)?.error)
      .classed('empty', (d: { text: string }) => !d.text.trim());

    // How many of the loaded features each would exclude (with those the saved rules excluded)
    $rows.select('.exclude-count')
      .text((d: { text: string }) => {
        const expr = expressionOf(d);
        if (!expr || expr.error || !loaded.length) return '';
        const n = loaded.reduce((count, feature) => count + (cleanLeavesOut([expr], feature.properties) ? 1 : 0), 0);
        return l10n.t(`${prefix}.count`, { n: n.toLocaleString(l10n.localeCode), total: loaded.length.toLocaleString(l10n.localeCode) });
      });

    $rows.select('.transform-actions')
      .classed('hide', !isAvailable);

    // Under the table, links to add a rule, or remove them all
    let $links: D3Selection = $parent.selectAll('.rules-actions')
      .data(isAvailable ? [0] : []);

    $links.exit()
      .remove();

    const $$links: D3EnterSelection = $links
      .enter()
      .append('div')
      .attr('class', 'rules-actions');

    $$links
      .append('a')
      .attr('href', '#')
      .attr('class', 'exclude-add')
      .on('click', (e: PointerEvent) => {
        e.preventDefault();
        this._openRule(null);
      });

    $$links
      .append('a')
      .attr('href', '#')
      .attr('class', 'exclude-remove-all')
      .on('click', (e: PointerEvent) => {
        e.preventDefault();
        this._exclude = [];
        this.emit('change');
      });

    $links = $links.merge($$links);

    $links.select('.exclude-add')
      .text(l10n.t(`${prefix}.add`));
    $links.select('.exclude-remove-all')
      .classed('hide', !rules.length)
      .text(l10n.t(`${prefix}.remove_all`));
  }


  /**
   * Renders the Line Splitting card: the switch (see `CleanSettings.cutByStretch`), and while it's
   * off, the fields of the loaded features that hold values for stretches of a line. (While it's
   * on, the loaded lines are split already, so their fields don't say.)
   * @param $parent - Parent D3Selection that this content should render itself into
   * @param isAvailable - `true` if the step can be set up for this dataset
   */
  protected _renderSplit($parent: D3Selection, isAvailable: boolean): void {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const prefix = 'rapid_dataset_settings.clean.split';  // prefix for text strings
    const uuid = this._uuid;
    const isOn = this._cutByStretch;
    const found = isOn ? [] : cleanStretchFields(this._loaded().map(d => d.properties));
    const ds = this.dataset;
    const isManaged = !!ds?.managedBy;
    const canChange = isAvailable && !isManaged;

    this._renderNote($parent, 'split-locked', (isAvailable && isManaged) ? l10n.t(`${prefix}.locked`, { name: rapidManagerName(context, ds) }) : null);

    $parent.selectAll('.clean-card-about')
      .data([0])
      .join('p')
      .attr('class', 'clean-card-about')
      .text(l10n.t(`${prefix}.about`));

    let $row: D3Selection = $parent.selectAll('.split-row')
      .data([0]);

    // enter
    const $$row: D3EnterSelection = $row
      .enter()
      .append('div')
      .attr('class', 'field-row split-row');

    $$row
      .append('input')
      .attr('id', `clean-split-${uuid}`)
      .attr('class', 'field-input')
      .attr('type', 'checkbox')
      .call(utilNoAuto)
      .on('input', (e: InputEvent) => {
        this._cutByStretch = (e.currentTarget as HTMLInputElement).checked;
        this.emit('change');
      });

    $$row
      .append('label')
      .attr('for', `clean-split-${uuid}`)
      .attr('class', 'field-label');

    // update
    $row = $row.merge($$row);

    $row
      .classed('disabled', !canChange);
    $row.select('.field-input')
      .property('disabled', !canChange)
      .property('checked', isOn);
    $row.select('.field-label')
      .text(l10n.t(`${prefix}.label`));

    $parent.selectAll('.split-found')
      .data([0])
      .join('p')
      .attr('class', 'split-found')
      .classed('hide', !found.length || !canChange)
      .text(found.length ? l10n.t(`${prefix}.found`, { fields: found.join(', ') }) : '');
  }


  /**
   * Opens an exclude rule in the Transform step's formula editor, on top of the screen. It shows
   * whether the rule excludes the feature shown, and whether each of its parts holds, as it's
   * written. OK puts the rule in the table.
   * @param uuid - The rule's uuid, or `null` to write a new one
   */
  protected _openRule(uuid: string | null): void {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const prefix = 'rapid_dataset_settings.clean.exclude.rule';  // prefix for text strings
    const index = uuid ? this._exclude.findIndex(row => row.uuid === uuid) : -1;
    const row = this._exclude[index];
    const features = this._triedFeatures();
    const locked = this._lockedText();

    this._ruleUUID = row ? row.uuid : null;
    this.RuleEditor.show({
      subtitle: row ? l10n.t(`${prefix}.heading`, { order: index }) : l10n.t(`${prefix}.heading_new`),
      value: row?.text ?? '',
      isLocked: !this.isAvailable,
      lockedNote: locked,
      dict: null,
      environment: this._environment(),
      features: features,
      allFeatures: this._loaded(),
      loaded: this._loadedCount(features),
      loadState: this._loadState(),
      sampleIndex: Math.min(this._sampleIndex, Math.max(features.length - 1, 0))
    });
  }


  /**
   * Puts the exclude rule written in the formula editor in the table.
   * @param value - The rule
   */
  protected _saveRule(value: string): void {
    const uuid = this._ruleUUID;
    const row = uuid ? this._exclude.find(row => row.uuid === uuid) : undefined;
    if (row) {
      row.text = value;
    } else if (value.trim()) {
      this._exclude.push({ uuid: crypto.randomUUID().slice(0, 8), text: value });
    }
    this.emit('change');
  }


  /**
   * Reads a setting as the user has typed it.
   * @param key - The setting
   * @return The number, 0 if it's empty, or `null` if it isn't a number of 0 or more
   */
  protected _parse(key: CleanNumberKey): number | null {
    const text = this._values[key].trim();
    if (!text) return 0;
    const val = Number(text);
    return (isFinite(val) && val >= 0) ? val : null;
  }
}
