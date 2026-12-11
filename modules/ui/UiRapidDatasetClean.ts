import { DEFAULT_CLEAN, cleanSettings } from '../geo/clean.ts';
import { rapidServiceName, UiRapidDatasetStep } from './UiRapidDatasetStep.ts';
import { utilNoAuto } from '../util/index.ts';

import type { CleanSettings } from '../geo/clean.ts';
import type { Context } from '../Context.ts';
import type { D3EnterSelection, D3Selection } from 'd3-selection';
import type { DatasetStepStatus } from './UiRapidDatasetStep.ts';


/** The step's settings, in the order they're shown, with the unit each is typed in */
const FIELDS: Array<{ key: keyof CleanSettings; id: string; unit: string }> = [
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
 * lines and areas that are too small can be left out.
 *
 * Only data that Rapid loads itself, from a file or a URL, is cleaned: for a dataset from a
 * service the step is locked.
 */
export class UiRapidDatasetClean extends UiRapidDatasetStep {

  /** Each setting as the user has typed it, by key: a number in its unit, or empty for 0 */
  protected _values: Record<keyof CleanSettings, string>;
  /** Unique ID for field identifiers */
  protected _uuid: string;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super(context, 'clean');
    this._values = { mergeMeters: '', minLineMeters: '', minAreaMeters: '' };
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
  }


  /**
   * Whether the dataset's data is cleaned at all: only data that Rapid loads itself is.
   * @return `true` if the step can be set up for this dataset
   */
  public get isAvailable(): boolean {
    return !!this.dataset && !this.dataset.serviceID;
  }


  /**
   * Checks the step: each setting must be a number, 0 or more (or empty, for 0).
   * @return a CleanInfo result set
   */
  public check(): CleanInfo {
    const clean = { ...DEFAULT_CLEAN };
    let isOk = true;
    for (const { key } of FIELDS) {
      const val = this._parse(key);
      if (val === null) {
        isOk = false;
      } else {
        clean[key] = val;
      }
    }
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
    const isMerging = clean.mergeMeters > 0;
    const isLeavingOut = clean.minLineMeters > 0 || clean.minAreaMeters > 0;
    const summary = (
      isMerging && isLeavingOut ? 'both' :
      isMerging ? 'merge' :
      isLeavingOut ? 'leave_out' :
      'off'
    );
    return {
      isOk: isOk,
      isOff: !isMerging && !isLeavingOut,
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

    // update
    $clean = $clean.merge($$clean);

    const locked = isAvailable ? null : l10n.t(`${prefix}.locked`, { name: rapidServiceName(context, ds?.serviceID ?? '') });
    $clean
      .call(this._renderAbout)
      .call($selection => this._renderNote($selection, 'clean-locked', locked));

    for (const field of FIELDS) {
      $clean.selectAll(`.row-${field.id}`)
        .classed('disabled', !isAvailable);
      $clean.selectAll(`.row-${field.id} .field-label`)
        .text(l10n.t(`${prefix}.fields.${field.id}.label`));
      $clean.selectAll(`#clean-${field.id}-${uuid}`)
        .property('disabled', !isAvailable)
        .classed('invalid', this._parse(field.key) === null)
        .each((d: unknown, i: number, nodes: HTMLInputElement[]) => {
          const node = nodes[i];
          if (node !== globalThis.document?.activeElement) node.value = this._values[field.key];   // (not while it's being typed in)
        });
      $clean.selectAll(`.${field.id}-help`)
        .text(l10n.t(`${prefix}.fields.${field.id}.help`));
    }
  }


  /**
   * Reads a setting as the user has typed it.
   * @param key - The setting
   * @return The number, 0 if it's empty, or `null` if it isn't a number of 0 or more
   */
  protected _parse(key: keyof CleanSettings): number | null {
    const text = this._values[key].trim();
    if (!text) return 0;
    const val = Number(text);
    return (isFinite(val) && val >= 0) ? val : null;
  }
}
