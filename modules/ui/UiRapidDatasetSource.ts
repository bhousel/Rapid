import { select } from 'd3-selection';
import { UiCombobox } from './UiCombobox.ts';
import { rapidProviderName, rapidServiceName, UiRapidDatasetStep } from './UiRapidDatasetStep.ts';
import { UiRapidColorpicker } from './UiRapidColorpicker.ts';
import { utilNoAuto, utilSafeURL } from '../util/index.ts';

import type { Context } from '../Context.ts';
import type { D3EnterSelection, D3Selection } from 'd3-selection';
import type { DatasetStepStatus } from './UiRapidDatasetStep.ts';


/**
 * The values collected in the Source step, along with information about whether
 * the field values are all present and have passed validation.
 */
export interface SourceInfo {
  /* `true` if we can continue (no errors), false if not */
  isOk: boolean

  /** Dataset ID */
  id?: DatasetID;
  /** Name */
  name?: string;
  /** ServiceID (e.g. 'esri', 'overture', 'mapwithai') */
  serviceID?: ServiceID;
  /** Description */
  description?: string;
  /** Source Url */
  sourceUrl?: string;
  /** Source FileID */
  sourceFileID?: FileID;
  /** Thumbnail Url */
  thumbnailUrl?: string;
  /** Color */
  color?: string;
}


/**
 * `UiRapidDatasetSource` is the Source step of the Dataset Settings screen, where the data flow
 * begins: where the dataset comes from, what it's called, and how it looks in the list of datasets
 * (its thumbnail and color).
 * Only a custom dataset's name, description and thumbnail can be changed. Any dataset's color can.
 */
export class UiRapidDatasetSource extends UiRapidDatasetStep {

  // Child components
  public ThumbnailCombo: UiCombobox;
  public Colorpicker: UiRapidColorpicker;

  /** The dataset's name, as typed */
  protected _name: string;
  /** The dataset's description, as typed */
  protected _description: string;
  /** The url of the dataset's thumbnail, as typed */
  protected _thumbnailUrl: string;
  /** Unique ID for field identifiers */
  protected _uuid: string;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super(context, 'source');

    this._name = '';
    this._description = '';
    this._thumbnailUrl = '';
    this._uuid = crypto.randomUUID().slice(0, 8);

    // Child components
    this.ThumbnailCombo = new UiCombobox(context, 'rapid-dark');
    this.Colorpicker = new UiRapidColorpicker(context);

    // Ensure methods used as callbacks always have `this` bound correctly.
    // (This is also necessary when using `d3-selection.call`)
    this._renderFields = this._renderFields.bind(this);
    this._renderThumbnail = this._renderThumbnail.bind(this);

    // Setup event handlers
    this.Colorpicker.on('change', () => { this.emit('change'); });
  }


  /**
   * Starts over: copies the dataset's details, before any changes.
   */
  public reset(): void {
    const ds = this.dataset;
    this._name = ds?.getLabel() || '';
    this._description = ds?.getDescription() || '';
    this._thumbnailUrl = ds?.thumbnailUrl || '';
    if (ds) this.Colorpicker.color = ds.color;
  }


  /**
   * Run all field validations.  Returns an object containing the current field values
   * and information about whether validation has passed or failed.
   * @return a SourceInfo result set
   */
  public check(): SourceInfo {
    const result: SourceInfo = { isOk: false };

    const ds = this.dataset;
    if (!ds) return result;   // need a dataset to do anything

    // These can not be changed
    result.id = ds.id;
    result.serviceID = ds.serviceID;
    result.sourceUrl = ds.sourceUrl;
    result.sourceFileID = ds.sourceFileID;

    result.name = this._name.trim();
    result.description = this._description.trim();
    result.thumbnailUrl = this._thumbnailUrl.trim();
    result.color = (this.Colorpicker.color || '').trim();

    // required values must be present
    result.isOk = !!(result.id && result.name && (result.sourceUrl || result.sourceFileID));
    return result;
  }


  /**
   * Returns how the step is set up now, for its box in the flow chart: where the data comes from.
   * @return The step's status
   */
  public status(): DatasetStepStatus {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const prefix = 'rapid_dataset_settings.source.summary';  // prefix for text strings
    const ds = this.dataset;

    let summary = '';
    if (ds?.serviceID && ds.custom) {
      summary = l10n.t(`${prefix}.server`);
    } else if (ds?.serviceID) {
      summary = rapidProviderName(context, ds);
    } else if (ds?.sourceFileID) {
      summary = l10n.t(`${prefix}.file`);
    } else if (ds?.sourceUrl) {
      summary = l10n.t(`${prefix}.url`);
    }
    return { isOk: this.check().isOk, isOff: false, summary: summary };
  }


  /**
   * Renders the step's panel: the fields, and the thumbnail beside them.
   * (The screen hands over the selection on every render: see `UiRapidDatasetStep.render`.)
   * @param $parent - Parent D3Selection that this content should render itself into
   */
  public render($parent: D3Selection): void {
    const ds = this.dataset;
    if (!ds) return;   // need a dataset to do anything

    const context = this.context;
    const l10n = context.systems.l10n!;

    const prefix = 'rapid_dataset_settings.source';  // prefix for text strings

    let $source: D3Selection = $parent.selectAll('.dataset-source')
      .data([0]);

    // enter
    const $$source: D3EnterSelection = $source
      .enter()
      .append('div')
      .attr('class', 'dataset-step dataset-source');

    $$source
      .call(this._renderAbout)
      .call($selection => this._renderNote($selection, 'source-locked', null));

    $$source
      .append('div')
      .attr('class', 'dataset-details');

    // update
    $source = $source.merge($$source);

    const locked = ds.custom ? null : l10n.t(`${prefix}.locked`, { name: rapidProviderName(context, ds) });
    $source
      .call(this._renderAbout)
      .call($selection => this._renderNote($selection, 'source-locked', locked));

    $source.selectAll('.dataset-details')
      .call(this._renderFields)
      .call(this._renderThumbnail);
  }


  /**
   * Renders the fields section.
   * @param $parent - Parent D3Selection that this content should render itself into
   */
  protected _renderFields($parent: D3Selection): void {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const ds = this.dataset;
    if (!ds) return;   // need a dataset to do anything

    const prefix = 'rapid_dataset_settings.source';  // prefix for text strings
    const isLocked = !ds.custom;     // Can only change these details for custom datasets
    const uuid = this._uuid;

    let $wrap: D3Selection = $parent.selectAll('.dataset-details-wrap')
      .data([0]);

    const $$wrap: D3EnterSelection = $wrap
      .enter()
      .append('div')
      .attr('class', 'dataset-details-wrap');


    // Create the fields. The ones that can't be changed get `.property('value', …)` here, from the
    // dataset. The rest get what the user has typed, on every render.
    // We'll avoid D3.js metaprogramming here, as each field has unique needs.

    /* serviceID */
    const $$service: D3EnterSelection = $$wrap
      .append('div')
      .attr('class', 'field-row row-serviceid')
      .classed('hide', !ds.serviceID);   // only show if a value exists

    $$service
      .append('label')
      .attr('for', `serviceid-${uuid}`)
      .attr('class', 'field-label');
    $$service
      .append('input')
      .attr('id', `serviceid-${uuid}`)
      .attr('class', 'field-input')
      .call(utilNoAuto)
      .property('disabled', true)
      .classed('disabled', true)
      .property('value', rapidServiceName(context, ds.serviceID));

    /* sourceURL */
    const $$sourceUrl: D3EnterSelection = $$wrap
      .append('div')
      .attr('class', 'field-row row-sourceurl')
      .classed('hide', !ds.sourceUrl);   // only show if a value exists

    $$sourceUrl
      .append('label')
      .attr('for', `sourceurl-${uuid}`)
      .attr('class', 'field-label');
    $$sourceUrl
      .append('input')
      .attr('id', `sourceurl-${uuid}`)
      .attr('class', 'field-input')
      .call(utilNoAuto)
      .property('disabled', true)
      .classed('disabled', true)
      .property('value', ds.sourceUrl || '');

    /* sourceLayers (chosen when the dataset was added, see `UiRapidAddDataset`) */
    const $$sourceLayers: D3EnterSelection = $$wrap
      .append('div')
      .attr('class', 'field-row row-sourcelayers')
      .classed('hide', !ds.sourceLayers.length);   // only show if a value exists

    $$sourceLayers
      .append('label')
      .attr('for', `sourcelayers-${uuid}`)
      .attr('class', 'field-label');
    $$sourceLayers
      .append('input')
      .attr('id', `sourcelayers-${uuid}`)
      .attr('class', 'field-input')
      .call(utilNoAuto)
      .property('disabled', true)
      .classed('disabled', true)
      .property('value', ds.sourceLayers.map(layer => layer.name ?? layer.id).join(', '));

    /* sourceFileID */
    const $$sourceFileID: D3EnterSelection = $$wrap
      .append('div')
      .attr('class', 'field-row row-sourcefileid')
      .classed('hide', !ds.sourceFileID);   // only show if a value exists

    $$sourceFileID
      .append('label')
      .attr('for', `sourcefileid-${uuid}`)
      .attr('class', 'field-label');
    $$sourceFileID
      .append('input')
      .attr('id', `sourcefileid-${uuid}`)
      .attr('class', 'field-input')
      .call(utilNoAuto)
      .property('disabled', true)
      .classed('disabled', true)
      .property('value', ds.sourceFileID || '');


    /* DatasetID */
    const $$datasetID: D3EnterSelection = $$wrap
      .append('div')
      .attr('class', 'field-row row-datasetid');

    $$datasetID
      .append('label')
      .attr('for', `datasetid-${uuid}`)
      .attr('class', 'field-label');
    $$datasetID
      .append('input')
      .attr('id', `datasetid-${uuid}`)
      .attr('class', 'field-input')
      .call(utilNoAuto)
      .property('disabled', true)
      .classed('disabled', true)
      .property('value', ds.id || '');

    /* ID field (picked when the dataset was added, see `RapidDataset.idField`) */
    const $$idField: D3EnterSelection = $$wrap
      .append('div')
      .attr('class', 'field-row row-idfield')
      .classed('hide', !!ds.serviceID && !ds.custom);   // a service's own datasets have ids of their own

    $$idField
      .append('label')
      .attr('for', `idfield-${uuid}`)
      .attr('class', 'field-label');
    $$idField
      .append('input')
      .attr('id', `idfield-${uuid}`)
      .attr('class', 'field-input')
      .call(utilNoAuto)
      .property('disabled', true)
      .classed('disabled', true)
      .property('value', ds.idField ?? '');

    /* Name */
    const $$name: D3EnterSelection = $$wrap
      .append('div')
      .attr('class', 'field-row row-name');

    $$name
      .append('label')
      .attr('for', `name-${uuid}`)
      .attr('class', 'field-label');
    $$name
      .append('input')
      .attr('id', `name-${uuid}`)
      .attr('class', 'field-input')
      .call(utilNoAuto)
      .property('disabled', isLocked)
      .classed('disabled', isLocked)
      .on('input', (e: InputEvent) => {
        this._name = (e.currentTarget as HTMLInputElement).value;
        this.emit('change');
      });

    /* Thumbnail URL */
    // Set data for thumbnail combo:  a fixed list of thumbnails + the current value if any.
    const thumbOptions = new Set<string>();
    for (const s of ['buildings', 'footways', 'roads', 'points']) {
      thumbOptions.add(`img/data-${s}.png`);
    }
    if (ds.thumbnailUrl) {
      thumbOptions.add(ds.thumbnailUrl);
    }
    const comboData = [...thumbOptions].map((s: string) => ({ value: s }));
    this.ThumbnailCombo.data(comboData);

    const $$thumbnailUrl: D3EnterSelection = $$wrap
      .append('div')
      .attr('class', 'field-row row-thumbnailurl');

    $$thumbnailUrl
      .append('label')
      .attr('for', `thumbnailurl-${uuid}`)
      .attr('class', 'field-label');
    $$thumbnailUrl
      .append('input')
      .attr('id', `thumbnailurl-${uuid}`)
      .attr('class', 'field-input')
      .call(utilNoAuto)
      .property('disabled', isLocked)
      .classed('disabled', isLocked);

    if (!isLocked) {   // Add thumbnail url picker, if not locked.
      $$thumbnailUrl.select(`#thumbnailurl-${uuid}`)
        .call(this.ThumbnailCombo.attach)
        .on('change', (e: Event) => {
          this._thumbnailUrl = (e.currentTarget as HTMLInputElement).value;
          this.emit('change');
        });
    }

    /* Description */
    const $$description: D3EnterSelection = $$wrap
      .append('div')
      .attr('class', 'field-row row-description');

    $$description
      .append('label')
      .attr('for', `description-${uuid}`)
      .attr('class', 'field-label');
    $$description
      .append('textarea')
      .attr('id', `description-${uuid}`)
      .attr('class', 'field-input')
      .call(utilNoAuto)
      .property('disabled', isLocked)
      .classed('disabled', isLocked)
      .on('input', (e: InputEvent) => {
        this._description = (e.currentTarget as HTMLTextAreaElement).value;
        this.emit('change');
      });

    // update
    $wrap = $wrap.merge($$wrap);

    $wrap.selectAll('.row-serviceid .field-label')
      .text(l10n.t(`${prefix}.fields.serviceid.label`));
    $wrap.selectAll('.row-sourceurl .field-label')
      .text(l10n.t(`${prefix}.fields.sourceurl.label`));
    $wrap.selectAll('.row-sourcelayers .field-label')
      .text(l10n.t(`${prefix}.fields.sourcelayers.label`));
    $wrap.selectAll('.row-sourcefileid .field-label')
      .text(l10n.t(`${prefix}.fields.sourcefileid.label`));
    $wrap.selectAll('.row-datasetid .field-label')
      .text(l10n.t(`${prefix}.fields.datasetid.label`));
    $wrap.selectAll('.row-idfield .field-label')
      .text(l10n.t(`${prefix}.fields.idfield.label`));
    $wrap.selectAll('.row-name .field-label')
      .text(l10n.t(`${prefix}.fields.name.label`));
    $wrap.selectAll('.row-thumbnailurl .field-label')
      .text(l10n.t(`${prefix}.fields.thumbnailurl.label`));
    $wrap.selectAll('.row-description .field-label')
      .text(l10n.t(`${prefix}.fields.description.label`));

    // What the user has typed. (A field is only written to when it differs: writing to the one
    // being typed in would move the caret.)
    const setValue = (id: string, value: string): void => {
      const node = $wrap.selectAll(`#${id}-${uuid}`).node() as HTMLInputElement | HTMLTextAreaElement | null;
      if (node && node.value !== value) node.value = value;
    };
    setValue('name', this._name);
    setValue('thumbnailurl', this._thumbnailUrl);
    setValue('description', this._description);

    $wrap.selectAll(`#name-${uuid}`)
      .classed('invalid', !isLocked && !this._name.trim())
      .attr('placeholder', l10n.t(`${prefix}.fields.name.placeholder`));
    $wrap.selectAll(`#description-${uuid}`)
      .attr('placeholder', l10n.t(`${prefix}.fields.description.placeholder`));
    $wrap.selectAll(`#thumbnailurl-${uuid}`)
      .attr('placeholder', l10n.t(`${prefix}.fields.thumbnailurl.placeholder`));
    $wrap.selectAll(`#idfield-${uuid}`)
      .attr('placeholder', l10n.t(`${prefix}.fields.idfield.placeholder`));
  }


  /**
   * Renders the thumbnail section.
   * @param $parent - Parent D3Selection that this content should render itself into
   */
  protected _renderThumbnail($parent: D3Selection): void {
    const ds = this.dataset;
    if (!ds) return;   // need a dataset to do anything

    let $wrap: D3Selection = $parent.selectAll('.dataset-thumbnail-wrap')
      .data([0]);

    const $$wrap: D3EnterSelection = $wrap
      .enter()
      .append('div')
      .attr('class', 'dataset-thumbnail-wrap');

    $$wrap
      .append('img')
      .attr('class', 'dataset-thumbnail');

    $$wrap
      .append('div')
      .attr('class', 'rapid-colorpicker-wrap');

    // update
    const info = this.check();

    $wrap = $wrap.merge($$wrap);

    $wrap.selectAll('.dataset-thumbnail')
      .classed('inverted', ds.categories.has('esri'))  // invert colors from light->dark
      .on('load', (e: Event) => {  // rewire this on update, so it captures the current info closure
        const $selection = select(e.currentTarget as HTMLImageElement);
        const img = $selection.node() as HTMLImageElement;
        const isLoaded = (img.complete && img.naturalWidth !== 0);
        $selection.style('background', () => isLoaded ? info.color : null);
      })
      .attr('src', utilSafeURL(info.thumbnailUrl))
      .each((d: unknown, i: number, nodes: ArrayLike<HTMLImageElement>) => {   // a new color shows on an image that's loaded already
        const img = nodes[i];
        if (img.complete && img.naturalWidth !== 0) img.style.background = info.color ?? '';
      });

    $wrap.selectAll('.rapid-colorpicker-wrap')
      .call(this.Colorpicker.render);
  }
}
