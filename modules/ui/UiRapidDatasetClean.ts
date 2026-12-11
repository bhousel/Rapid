import { cleanConditions, cleanLeavesOut, cleanSettings, cleanStretchFields } from '../geo/clean.ts';
import { Expression } from '../lib/Expression.ts';
import { uiIcon } from './icon.ts';
import { rapidServiceName, UiRapidDatasetStep } from './UiRapidDatasetStep.ts';
import { utilNoAuto } from '../util/index.ts';

import type { CleanNumberKey, CleanSettings } from '../geo/clean.ts';
import type { GeoJSONData } from '../data/GeoJSONData.ts';
import type { Context } from '../Context.ts';
import type { D3EnterSelection, D3Selection } from 'd3-selection';
import type { DatasetStepStatus } from './UiRapidDatasetStep.ts';


/** The step's settings, in the order they're shown, with the unit each is typed in */
const FIELDS: Array<{ key: CleanNumberKey; id: string; unit: string }> = [
  { key: 'mergeMeters',   id: 'merge',   unit: 'm' },
  { key: 'minLineMeters', id: 'minline', unit: 'm' },
  { key: 'minAreaMeters', id: 'minarea', unit: 'm²' }
];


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
 * `geoCleanFeature`). Points of a line or an area that are too close together are merged, and
 * lines and areas that are too small can be left out. So can features for which a condition on
 * their source fields is true, written in CEL like the Transform step's f(x) (`leaveOut`). And a
 * line can be cut where the values of fields for stretches of it change (`cutAt`).
 *
 * Data that Rapid loads itself, from a file or a URL, is cleaned. A dataset from a vector tile
 * service can only leave features out and cut lines: its tiles are cut up, so their shapes aren't
 * cleaned. For a dataset from another service the step is locked.
 */
export class UiRapidDatasetClean extends UiRapidDatasetStep {

  /** Each setting as the user has typed it, by key: a number in its unit, or empty for 0 */
  protected _values: Record<CleanNumberKey, string>;
  /** The conditions that leave features out, as the user has typed them */
  protected _leaveOut: Array<{ uuid: string; text: string }>;
  /** The fields to cut lines at, as the user has typed them (separated by commas) */
  protected _cutAt: string;
  /** Unique ID for field identifiers */
  protected _uuid: string;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super(context, 'clean');
    this._values = { mergeMeters: '', minLineMeters: '', minAreaMeters: '' };
    this._leaveOut = [];
    this._cutAt = '';
    this._uuid = crypto.randomUUID().slice(0, 8);
  }


  /**
   * Starts over: copies the dataset's settings, before any changes.
   */
  public reset(): void {
    const clean = cleanSettings(this.dataset?.clean);
    for (const { key } of FIELDS) {
      this._values[key] = clean[key] ? String(clean[key]) : '';
    }
    this._leaveOut = clean.leaveOut.map(text => ({ uuid: crypto.randomUUID().slice(0, 8), text: text }));
    this._cutAt = clean.cutAt.join(', ');
  }


  /**
   * Whether the dataset's data is cleaned at all: data that Rapid loads itself is, and a vector
   * tile service's can leave features out (see `isFromTiles`).
   * @return `true` if the step can be set up for this dataset
   */
  public get isAvailable(): boolean {
    return !!this.dataset && (!this.dataset.serviceID || this.isFromTiles);
  }


  /**
   * Whether the dataset comes from a vector tile service (see `VectorTileService.canLeaveOut`): it
   * can only leave features out and cut lines, since its tiles are cut up, so their shapes aren't cleaned.
   * @return `true` if only leaving features out and cutting lines apply
   */
  public get isFromTiles(): boolean {
    const ds = this.dataset;
    const context = this.context;
    if (!ds?.serviceID) return false;
    const service = context.services[ds.serviceID] as { canLeaveOut?: boolean } | undefined;
    return !!service?.canLeaveOut;
  }


  /**
   * Checks the step: each setting must be a number, 0 or more (or empty, for 0), and each condition
   * that leaves features out must be one that can be parsed (an empty one is left out).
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
    for (const { text } of this._leaveOut) {
      const condition = text.trim();
      if (!condition) continue;
      if (new Expression(condition).error) isOk = false;
      clean.leaveOut.push(condition);
    }
    clean.cutAt = this._cutAt.split(',').map(field => field.trim()).filter(Boolean);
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
    const isLeavingOut = isSizing || clean.leaveOut.length > 0;
    const isCutting = clean.cutAt.length > 0;
    const summary = (
      isMerging && isLeavingOut ? 'both' :
      isMerging ? 'merge' :
      clean.leaveOut.length ? 'drops' :
      isSizing ? 'leave_out' :
      isCutting ? 'cuts' :
      'off'
    );
    return {
      isOk: isOk,
      isOff: !isMerging && !isLeavingOut && !isCutting,
      summary: l10n.t(`${prefix}.${summary}`)
    };
  }


  /**
   * Renders the step's panel.
   * (The screen hands over the selection on every render: see `UiRapidDatasetStep.render`.)
   * @param $parent - Parent D3Selection that this content should render itself into
   */
  public render($parent: D3Selection): void {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const prefix = 'rapid_dataset_settings.clean';  // prefix for text strings
    const uuid = this._uuid;
    const ds = this.dataset;
    const isAvailable = this.isAvailable;
    const isSizable = isAvailable && !this.isFromTiles;   // (the settings of shapes and sizes)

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
      .call($selection => this._renderNote($selection, 'clean-locked', null))
      .call($selection => this._renderNote($selection, 'clean-tiles', null));

    for (const field of FIELDS) {
      const $$row: D3EnterSelection = $$clean
        .append('div')
        .attr('class', `clean-row row-${field.id}`);

      $$row
        .append('label')
        .attr('for', `clean-${field.id}-${uuid}`)
        .attr('class', 'field-label');

      $$row
        .append('input')
        .attr('id', `clean-${field.id}-${uuid}`)
        .attr('class', 'field-input')
        .attr('type', 'number')
        .attr('min', '0')
        .attr('step', 'any')
        .attr('placeholder', '0')
        .call(utilNoAuto)
        .on('input', (e: InputEvent) => {
          this._values[field.key] = (e.currentTarget as HTMLInputElement).value;
          this.emit('change');
        });

      $$row
        .append('span')
        .attr('class', 'clean-unit')
        .text(field.unit);

      $$clean
        .append('p')
        .attr('class', `field-help ${field.id}-help`);
    }

    $$clean
      .append('div')
      .attr('class', 'clean-leaveout');

    $$clean
      .append('div')
      .attr('class', 'clean-cutat');

    // update
    $clean = $clean.merge($$clean);

    const locked = isAvailable ? null : l10n.t(`${prefix}.locked`, { name: rapidServiceName(context, ds?.serviceID ?? '') });
    const tiles = this.isFromTiles ? l10n.t(`${prefix}.tiles`) : null;
    $clean
      .call(this._renderAbout)
      .call($selection => this._renderNote($selection, 'clean-locked', locked))
      .call($selection => this._renderNote($selection, 'clean-tiles', tiles));

    for (const field of FIELDS) {
      $clean.selectAll(`.row-${field.id}`)
        .classed('disabled', !isSizable);
      $clean.selectAll(`.row-${field.id} .field-label`)
        .text(l10n.t(`${prefix}.fields.${field.id}.label`));
      $clean.selectAll(`#clean-${field.id}-${uuid}`)
        .property('disabled', !isSizable)
        .classed('invalid', this._parse(field.key) === null)
        .each((d: unknown, i: number, nodes: HTMLInputElement[]) => {
          const node = nodes[i];
          if (node !== globalThis.document?.activeElement) node.value = this._values[field.key];   // (not while it's being typed in)
        });
      $clean.selectAll(`.${field.id}-help`)
        .text(l10n.t(`${prefix}.fields.${field.id}.help`));
    }

    this._renderLeaveOut($clean.selectAll('.clean-leaveout'), isAvailable);
    this._renderCutAt($clean.selectAll('.clean-cutat'), isAvailable);
  }


  /**
   * Renders the fields to cut lines at (see `CleanSettings.cutAt`), and the fields of the loaded
   * features that hold values for stretches of a line, which a click adds.
   * @param $parent - Parent D3Selection that this content should render itself into
   * @param isAvailable - `true` if they can be changed
   */
  protected _renderCutAt($parent: D3Selection, isAvailable: boolean): void {
    const ds = this.dataset;
    const context = this.context;
    const l10n = context.systems.l10n!;
    const spatial = context.systems.spatial;   // (not on a screen without a map)

    const prefix = 'rapid_dataset_settings.clean.cut_at';  // prefix for text strings
    const uuid = this._uuid;
    const loaded = (ds && spatial) ? spatial.getAllItems<GeoJSONData>(ds.spatialID).slice(0, 1000) : [];
    const chosen = new Set<string>(this._cutAt.split(',').map(field => field.trim()).filter(Boolean));
    const found = cleanStretchFields(loaded.map(d => d.properties)).filter(field => !chosen.has(field));

    let $row: D3Selection = $parent.selectAll('.cutat-row')
      .data([0]);

    // enter
    const $$row: D3EnterSelection = $row
      .enter()
      .append('div')
      .attr('class', 'clean-row cutat-row');

    $$row
      .append('label')
      .attr('for', `clean-cutat-${uuid}`)
      .attr('class', 'field-label');

    $$row
      .append('input')
      .attr('id', `clean-cutat-${uuid}`)
      .attr('class', 'field-input cutat-fields')
      .attr('type', 'text')
      .call(utilNoAuto)
      .on('change', (e: Event) => {
        this._cutAt = (e.currentTarget as HTMLInputElement).value;
        this.emit('change');
      });

    $parent
      .selectAll('.cutat-found')
      .data([0])
      .enter()
      .append('div')
      .attr('class', 'cutat-found');

    $parent
      .selectAll('.cutat-help')
      .data([0])
      .enter()
      .append('p')
      .attr('class', 'field-help cutat-help');

    // update
    $row = $row.merge($$row);

    $row.select('.field-label')
      .text(l10n.t(`${prefix}.label`));
    $row.select('.cutat-fields')
      .property('disabled', !isAvailable)
      .attr('placeholder', l10n.t(`${prefix}.placeholder`))
      .property('value', this._cutAt);

    // The fields of the loaded features that hold stretches, and aren't chosen yet: a click adds one
    const $found: D3Selection = $parent.selectAll('.cutat-found')
      .classed('hide', !isAvailable || !found.length);
    $found.html('');
    if (isAvailable && found.length) {
      $found
        .append('span')
        .text(l10n.t(`${prefix}.found`));
      for (const field of found) {
        $found
          .append('button')
          .attr('class', 'minor cutat-add')
          .text(field)
          .on('click', (e: PointerEvent) => {
            (e?.currentTarget as HTMLElement | undefined)?.blur();
            this._cutAt = [...chosen, field].join(', ');
            this.emit('change');
          });
      }
    }

    $parent.selectAll('.cutat-help')
      .text(l10n.t(`${prefix}.help`));
  }


  /**
   * Renders the conditions that leave features out: each in CEL, with how many of the loaded
   * features it would leave out.
   * @param $parent - Parent D3Selection that this content should render itself into
   * @param isAvailable - `true` if the conditions can be changed
   */
  protected _renderLeaveOut($parent: D3Selection, isAvailable: boolean): void {
    const ds = this.dataset;
    const context = this.context;
    const l10n = context.systems.l10n!;
    const spatial = context.systems.spatial;   // (not on a screen without a map)

    const prefix = 'rapid_dataset_settings.clean.leave_out';  // prefix for text strings
    const loaded = (ds && spatial) ? spatial.getAllItems<GeoJSONData>(ds.spatialID) : [];

    // enter
    let $label: D3Selection = $parent.selectAll('.leaveout-label')
      .data([0]);
    const $$label: D3EnterSelection = $label
      .enter()
      .append('h4')
      .attr('class', 'leaveout-label');
    $label = $label.merge($$label);
    $label
      .text(l10n.t(`${prefix}.label`));

    let $list: D3Selection = $parent.selectAll('.leaveout-list')
      .data([0]);
    const $$list: D3EnterSelection = $list
      .enter()
      .append('div')
      .attr('class', 'leaveout-list');
    $list = $list.merge($$list);

    let $rows: D3Selection = $list.selectAll('.leaveout-row')
      .data(this._leaveOut, (d: { uuid: string }) => d.uuid);

    // exit
    $rows.exit()
      .remove();

    // enter
    const $$rows: D3EnterSelection = $rows
      .enter()
      .append('div')
      .attr('class', 'leaveout-row');

    $$rows
      .append('textarea')
      .attr('class', 'field-input leaveout-condition')
      .attr('rows', '1')
      .call(utilNoAuto)
      .on('change', (e: Event, d: { uuid: string }) => {
        const row = this._leaveOut.find(row => row.uuid === d.uuid);
        if (row) row.text = (e.currentTarget as HTMLTextAreaElement).value;
        this.emit('change');
      });

    $$rows
      .append('span')
      .attr('class', 'leaveout-count');

    $$rows
      .append('div')
      .attr('class', 'rapid-row-actions')
      .append('label')
      .attr('class', 'leaveout-action-trash rapid-row-action')
      .on('click', (e: PointerEvent, d: { uuid: string }) => {
        e.preventDefault();
        this._leaveOut = this._leaveOut.filter(row => row.uuid !== d.uuid);
        this.emit('change');
      })
      .call(uiIcon('#fas-xmark'));

    // update
    $rows = $rows.merge($$rows).order();

    const errorOf = (d: { text: string }): string | null => d.text.trim() ? new Expression(d.text.trim()).error : null;
    $rows.select('.leaveout-condition')
      .property('disabled', !isAvailable)
      .classed('invalid', (d: { text: string }) => !!errorOf(d))
      .attr('title', (d: { text: string }) => errorOf(d))
      .attr('placeholder', l10n.t(`${prefix}.placeholder`))
      .property('value', (d: { text: string }) => d.text);

    // How many of the loaded features each would leave out (those it left out already aren't loaded)
    $rows.select('.leaveout-count')
      .text((d: { text: string }) => {
        const conditions = errorOf(d) ? [] : cleanConditions([d.text.trim()]);
        if (!conditions.length || !loaded.length) return '';
        const n = loaded.reduce((count, feature) => count + (cleanLeavesOut(conditions, feature.properties) ? 1 : 0), 0);
        return l10n.t(`${prefix}.count`, { n: n, total: loaded.length });
      });

    $rows.select('.rapid-row-actions')
      .classed('hide', !isAvailable);

    // A button to add a condition
    let $add: D3Selection = $parent.selectAll('.leaveout-add')
      .data(isAvailable ? [0] : []);
    $add.exit()
      .remove();
    const $$add: D3EnterSelection = $add
      .enter()
      .append('button')
      .attr('class', 'minor leaveout-add')
      .on('click', (e: PointerEvent) => {
        (e?.currentTarget as HTMLElement | undefined)?.blur();
        this._leaveOut.push({ uuid: crypto.randomUUID().slice(0, 8), text: '' });
        this.emit('change');
      });
    $add = $add.merge($$add);
    $add
      .text(l10n.t(`${prefix}.add`));

    let $help: D3Selection = $parent.selectAll('.leaveout-help')
      .data([0]);
    const $$help: D3EnterSelection = $help
      .enter()
      .append('p')
      .attr('class', 'field-help leaveout-help');
    $help = $help.merge($$help);
    $help
      .text(l10n.t(`${prefix}.help`));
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
