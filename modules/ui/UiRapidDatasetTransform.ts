import { select } from 'd3-selection';
import { uiIcon } from './icon.ts';
import { UiCombobox } from './UiCombobox.ts';
import { rapidServiceName, UiRapidDatasetStep } from './UiRapidDatasetStep.ts';
import { utilHashcode } from '@rapid-sdk/util';
import { utilNoAuto } from '../util/index.ts';

import type { Context } from '../Context.ts';
import type { D3EnterSelection, D3Selection } from 'd3-selection';
import type { DatasetStepStatus } from './UiRapidDatasetStep.ts';
import type { GeoJSONData } from '../data/GeoJSONData.ts';
import type { RapidDataTransform } from '../lib/RapidDataDictionary.ts';


/**
 * We create a "partial" type because on this screen the values may not be filled in completely.
 * The 'order' and 'key' fields are guaranteed by running the transforms through `check` */
interface PartialDataTransform extends Partial<RapidDataTransform> {
  /** Unique row identifier for the html table */
  uuid?:  string | undefined;
}

/**
 * Information about the transforms, along with information about whether
 * the field values are all present and have passed validation.
 */
export interface TransformInfo {
  /* `true` if we can continue (no errors), false if not */
  isOk: boolean
  /* `true` if this is a "default" dictionary that simply copies all source data to target tags */
  isDefault: boolean
  /* The transforms, in order. None means the dataset has no data dictionary. */
  transforms: RapidDataTransform[];
}


/**
 * `UiRapidDatasetTransform` is the Transform step of the Dataset Settings screen: the table that
 * says how the dataset's attributes become OSM tags (its data dictionary, see `RapidDataDictionary`).
 * Only a custom dataset's can be changed.
 */
export class UiRapidDatasetTransform extends UiRapidDatasetStep {

  /** A copy of the dataset dictionary transforms */
  protected _transforms: PartialDataTransform[];


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super(context, 'transform');
    this._transforms = [];
  }


  /**
   * Starts over: copies the dataset's transforms, before any changes.
   */
  public reset(): void {
    const orig = this.dataset?.dictionary?.transforms;
    this._transforms = (orig ? structuredClone(orig) : []);
  }


  /**
   * Checks the transforms: puts the rows in order, and fills in what a row's function implies.
   * @return a TransformInfo result set
   */
  public check(): TransformInfo {
    // Sort the rows by order ascending, then check each row.
    let counter = 0;
    const seen = new Set<number>();
    const rows = this._transforms   // sort in-place, send unordered rows to the end
      .sort((a: PartialDataTransform, b: PartialDataTransform) => (a.order ?? 9999) - (b.order ?? 9999));

    for (const row of rows) {
      // recompute order
      row.order = counter++;

      // generate row uuid
      if (!row.uuid) {
        row.uuid = crypto.randomUUID().slice(0, 8);
      }

      // check function
      if (row.function === 'copy') {
        // "copy" should have a 'source' and 'target'
        // default target = source if needed
        if (!row.target) {
          row.target = row.source;
        }

      } else if (row.function === 'ignore') {
        // "ignore" should have a 'source' only
        // remove target and params if present
        row.target = '';
        row.params = '';

      } else if (row.function === 'constant') {
        // "constant" should have no source,
        // and a 'target' and 'params'
        row.source = '';
      }

      // check for duplicate rows
      const template = `${row.source ?? ''}:${row.function ?? ''}:${row.target ?? ''}`;
      const hash = utilHashcode(template);
      if (seen.has(hash)) {
        // warn
      } else {
        seen.add(hash);
      }
    }

    // Is this a "default" data dictionary (one that copies source attributes directly to target tags)?
    const isDefault = (
      rows.length === 1
      && rows[0].source === '*'
      && rows[0].function === 'copy'
      && rows[0].target === '*'
    );

    return {
      isOk: true,  // for now
      isDefault: isDefault,
      transforms: rows as RapidDataTransform[]   // assume the rows are valid, for now
    };
  }


  /**
   * Returns how the step is set up now, for its box in the flow chart.
   * @return The step's status
   */
  public status(): DatasetStepStatus {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const prefix = 'rapid_dataset_settings.transform.summary';  // prefix for text strings
    const info = this.check();
    const n = info.transforms.length;

    let summary: string;
    if (!n) {
      summary = l10n.t(`${prefix}.none`);
    } else if (info.isDefault) {
      summary = l10n.t(`${prefix}.default`);
    } else {
      summary = l10n.t(`${prefix}.rows`, { n: n });
    }
    return { isOk: info.isOk, isOff: !n, summary: summary };
  }


  /**
   * Renders the step's panel.
   * (The screen hands over the selection on every render: see `UiRapidDatasetStep.render`.)
   * @param $parent - Parent D3Selection that this content should render itself into
   */
  public render($parent: D3Selection): void {
    const ds = this.dataset;
    if (!ds) return;   // need a dataset to do anything

    const context = this.context;
    const l10n = context.systems.l10n!;

    const prefix = 'rapid_dataset_settings.transform';  // prefix for text strings
    const isLocked = !ds.custom;     // Can only change these details for custom datasets

    // Check the transforms (this puts them in order).
    const info = this.check();
    const transforms = this._transforms;
    const hasTransforms = transforms.length > 0;

    let $transform: D3Selection = $parent.selectAll('.dataset-transform')
      .data([0]);

    // enter
    const $$transform: D3EnterSelection = $transform
      .enter()
      .append('div')
      .attr('class', 'dataset-step dataset-transform');

    $$transform
      .call(this._renderAbout);

    $$transform
      .append('div')
      .attr('class', 'transform-instructions-wrap');

    // update
    $transform = $transform.merge($$transform);

    $transform
      .call(this._renderAbout);

    // Render what there is to say about the transforms as they are now.
    // Replace content on each render (makes control flow and localization easier)
    const $instructionsWrap: D3Selection = $transform.selectAll('.transform-instructions-wrap');
    $instructionsWrap.html('');  // clear

    if (isLocked) {
      $instructionsWrap
        .append('div')
        .attr('class', 'step-note')
        .text(l10n.t(`${prefix}.locked`, { name: rapidServiceName(context, ds.serviceID) }));
    }

    if (!hasTransforms) {
      $instructionsWrap
        .append('div')
        .attr('class', 'step-note')
        .text(l10n.t(`${prefix}.is_missing`));

      if (!isLocked) {
        $instructionsWrap
          .append('div')
          .text(l10n.t(`${prefix}.add_transform`));

        const $list: D3Selection = $instructionsWrap
          .append('ul');

        $list
          .append('li')
          .append('a')
          .attr('href', '#')
          .attr('class', 'transform-create-default')
          .on('click', (e: PointerEvent) => {
            e.preventDefault();
            this._createDefault();
            this.emit('change');
          })
          .text(l10n.t(`${prefix}.default_transform`));

        $list
          .append('li')
          .append('a')
          .attr('href', '#')
          .attr('class', 'transform-detect')
          .on('click', (e: PointerEvent) => {
            e.preventDefault();
            this._detect();
            this.emit('change');
          })
          .text(l10n.t(`${prefix}.detect_transform`));
      }

    } else if (info.isDefault) {
      $instructionsWrap
        .append('p')
        .text(l10n.t(`${prefix}.is_default`));
    }


    // Render the table of transforms..
    let $table: D3Selection = $transform.selectAll('.transform-table')
      .data(hasTransforms ? [0] : []);

    // exit
    $table.exit()
      .remove();

    // enter
    const $$table: D3EnterSelection = $table.enter()
      .append('table')
      .attr('class', 'transform-table')
      .classed('disabled', isLocked);

    /* Table Heading */
    const $$headRow: D3EnterSelection = $$table
      .append('thead')
      .append('tr');

    $$headRow
      .append('th')
      .attr('class', 'transform-order shrink');
    $$headRow
      .append('th')
      .attr('class', 'transform-isid shrink');
    $$headRow
      .append('th')
      .attr('class', 'transform-source');
    $$headRow
      .append('th')
      .attr('class', 'transform-function');
    $$headRow
      .append('th')
      .attr('class', 'transform-target');
    $$headRow
      .append('th')
      .attr('class', 'transform-params');

    if (!isLocked) {
      $$headRow
        .append('th')
        .attr('class', 'transform-actions shrink');
    }

    /* Table Body */
    $$table
      .append('tbody');

    /* Table Footer */
    if (!isLocked) {   // Add "Add More", "Remove All" buttons, if not locked.
      const $$tableActions: D3EnterSelection = $$table
        .append('tfoot')
        .append('tr')
        .append('td')
        .attr('colspan', '9999');   // span all columns

      $$tableActions
        .append('button')
        .attr('class', 'minor transform-add-more')
        .on('click', (e: PointerEvent) => {
          (e?.currentTarget as HTMLElement | undefined)?.blur();    // avoid keeping focus on the button - iD#4641
          this._transforms.push({ order: 9999 } as PartialDataTransform);
          this.emit('change');
        });

      $$tableActions
        .append('button')
        .attr('class', 'minor transform-remove-all')
        .on('click', (e: PointerEvent) => {
          (e?.currentTarget as HTMLElement | undefined)?.blur();    // avoid keeping focus on the button - iD#4641
          this._transforms = [];
          this.emit('change');
        });
    }

    // update
    $table = $table.merge($$table);

    $table.selectAll('thead th.transform-order')
      .text(l10n.t(`${prefix}.fields.order.label`));
    $table.selectAll('thead th.transform-isid')
      .text(l10n.t(`${prefix}.fields.isid.label`));
    $table.selectAll('thead th.transform-source')
      .text(l10n.t(`${prefix}.fields.source.label`));
    $table.selectAll('thead th.transform-function')
      .text(l10n.t(`${prefix}.fields.function.label`));
    $table.selectAll('thead th.transform-target')
      .text(l10n.t(`${prefix}.fields.target.label`));
    $table.selectAll('thead th.transform-params')
      .text(l10n.t(`${prefix}.fields.params.label`));

    $table.selectAll('tfoot .transform-add-more')
      .text(l10n.t(`${prefix}.add_more`));
    $table.selectAll('tfoot .transform-remove-all')
      .text(l10n.t(`${prefix}.remove_all`));


    // Render the rows of the table..
    const $tbody: D3Selection = $table.selectAll('tbody');
    let $rows: D3Selection = $tbody.selectAll('.transform-row')
      .data(transforms, (d: PartialDataTransform) => d.uuid!);

    // exit
    $rows.exit()
      .remove();

    // enter
    const $$rows: D3EnterSelection = $rows
      .enter()
      .append('tr')
      .attr('class', 'transform-row');

    $$rows
      .append('td')
      .attr('class', 'transform-order');

    $$rows
      .append('td')
      .attr('class', 'transform-isid')
      .append('input')
      .attr('id', (d: PartialDataTransform) => `transform-isid-${d.uuid}`)
      .attr('class', 'field-input')
      .attr('type', 'checkbox')
      .call(utilNoAuto)
      .on('change', (e: Event, d: PartialDataTransform) => {
        const isChecked = (e.currentTarget as HTMLInputElement).checked;
        for (const row of this._transforms) {  // uncheck all other rows
          row.isID = (isChecked && row.uuid === d.uuid);
        }
        this.emit('change');
      });

    // Sets a field of the row that an input belongs to, from the input.
    const changed = (field: 'source' | 'function' | 'target' | 'params') => (e: Event, d: PartialDataTransform) => {
      const val = (e.currentTarget as HTMLInputElement).value;
      const row = this._transforms.find(row => row.uuid === d.uuid);
      if (row) row[field] = val;
      this.emit('change');
    };

    $$rows
      .append('td')
      .attr('class', 'transform-source')
      .append('input')
      .attr('id', (d: PartialDataTransform) => `transform-source-${d.uuid}`)
      .attr('class', 'field-input')
      .call(utilNoAuto)
      .on('change', changed('source'));

    $$rows
      .append('td')
      .attr('class', 'transform-function')
      .append('input')
      .attr('id', (d: PartialDataTransform) => `transform-function-${d.uuid}`)
      .attr('class', 'field-input')
      .call(utilNoAuto)
      .each((d: PartialDataTransform, i: number, nodes: ArrayLike<HTMLInputElement>) => {
        const comboData = ['ignore','copy','constant'].map((s: string) => ({ value: s }));
        const combo = new UiCombobox(context, 'rapid-dark').data(comboData);
        select(nodes[i])
          .call(combo.attach)
          .on('change', changed('function'));
      });

    $$rows
      .append('td')
      .attr('class', 'transform-target')
      .append('input')
      .attr('id', (d: PartialDataTransform) => `transform-target-${d.uuid}`)
      .attr('class', 'field-input')
      .call(utilNoAuto)
      .on('change', changed('target'));

    $$rows
      .append('td')
      .attr('class', 'transform-params')
      .append('input')
      .attr('id', (d: PartialDataTransform) => `transform-params-${d.uuid}`)
      .attr('class', 'field-input')
      .call(utilNoAuto)
      .on('change', changed('params'));

    if (!isLocked) {
      const $$actions: D3EnterSelection = $$rows
        .append('td')
        .attr('class', 'transform-actions')
        .append('div')
        .attr('class', 'rapid-row-actions');

      $$actions
        .append('label')
        .attr('class', 'transform-action-trash rapid-row-action')
        .on('click', (e: PointerEvent, d: PartialDataTransform) => {
          e.preventDefault();
          this._transforms = this._transforms
            .filter((row: PartialDataTransform) => row.uuid !== d.uuid);   // remove current row
          this.emit('change');
        })
        .call(uiIcon('#fas-xmark'));
    }

    // update
    $rows = $rows.merge($$rows).order();

    $rows.selectAll('.transform-order')
      .text((d: PartialDataTransform) => d.order);

    $rows.selectAll('.transform-isid .field-input')
      .property('disabled', (d: PartialDataTransform) => isLocked || d.source === '*')
      .classed('disabled', (d: PartialDataTransform) => isLocked || d.source === '*')
      .property('checked', (d: PartialDataTransform) => d.isID)
      .property('value', (d: PartialDataTransform) => d.isID ? 'true': 'false');

    $rows.selectAll('.transform-source .field-input')
      .property('disabled', (d: PartialDataTransform) => isLocked || d.function === 'constant')
      .classed('disabled', (d: PartialDataTransform) => isLocked || d.function === 'constant')
      .property('value', (d: PartialDataTransform) => d.source);

    $rows.selectAll('.transform-function .field-input')
      .property('disabled', isLocked)
      .classed('disabled', isLocked)
      .property('value', (d: PartialDataTransform) => d.function);

    $rows.selectAll('.transform-target .field-input')
      .property('disabled', (d: PartialDataTransform) => isLocked || d.function === 'ignore')
      .classed('disabled', (d: PartialDataTransform) => isLocked || d.function === 'ignore')
      .property('value', (d: PartialDataTransform) => d.target);

    $rows.selectAll('.transform-params .field-input')
      .property('disabled', (d: PartialDataTransform) => isLocked || d.function !== 'constant')
      .classed('disabled', (d: PartialDataTransform) => isLocked || d.function !== 'constant')
      .property('value', (d: PartialDataTransform) => d.params);


    // Under the table, what its columns mean.
    $transform.call($selection => this._renderHelp($selection, 'transform-help', hasTransforms ? [
      `${prefix}.help.copy`,
      `${prefix}.help.constant`,
      `${prefix}.help.ignore`,
      `${prefix}.help.order`,
      `${prefix}.help.isid`
    ] : []));
  }


  /**
   * Create a default transform.
   * This just adds a row that copies all source attributes directly to target tags.
   */
  protected _createDefault(): void {
    if (this._transforms.length > 0) return;   // there are transforms already
    this._transforms.push({ order: 0, source: '*', function: 'copy', target: '*' });
  }


  /**
   * Detect the transforms by scanning the data to look for whatever attributes are present.
   * Add a transform row for each source data attribute that we find.
   * By default, each source attribute will be copied directly to a target tag.
   * We also look for common "identifier" fields, and set the `isID` flag if we find one.
   * Note that this currently only works with "GeoJSON"-like data.
   */
  protected _detect(): void {
    const ds = this.dataset;
    if (!ds) return;   // need a dataset to do anything

    if (this._transforms.length > 0) return;   // there are transforms already

    const context = this.context;
    const spatial = context.systems.spatial!;
    const data = spatial.getAllItems<GeoJSONData>(ds.spatialID);
    if (!data.length) return;  // no data to look at

    // We have data, so we'll take a look at it.
    // Gather whatever fields we find in the data.
    const seen = new Set<string>();
    let identifier = '';
    let counter = 0;
    let iterSinceChange = 0;

    for (const d of data) {
      // First, look for an identifier property if we haven't found one yet..
      if (!identifier) {
        // Make lowercased versions of all the property keys: `Map<lowercase, original>`
        const lowerKeys = new Map<string, string>(Object.keys(d.properties).map(k => [k.toLowerCase(), k]));
        // Try common identifier field names - pick the first one that we find, in this order.
        for (const k of ['objectid', 'oid', 'fid', 'guid', 'id']) {
          const found = lowerKeys.get(k);
          if (found) {
            identifier = found;
            break;
          }
        }
      }

      // Next, create transform rows for each property key that we haven't seen yet..
      const startSize = seen.size;
      for (const k of Object.keys(d.properties)) {
        if (seen.has(k)) continue;
        seen.add(k);

        const transform: RapidDataTransform = {
          order: counter++,
          function: 'copy',
          source: k,
          target: k,
          isID: (k === identifier)
        };
        this._transforms.push(transform);
      }

      // Have we gathered any new fields on this iteration?
      const endSize = seen.size;
      if (startSize !== endSize) {
        iterSinceChange = 0;
      } else {
        iterSinceChange++;
      }

      // Stop looking - don't need to look at 1000s of features if they are all the same.
      if (iterSinceChange > 50) {
        break;
      }
    }
  }
}
