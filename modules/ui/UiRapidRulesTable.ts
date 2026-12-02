import { select } from 'd3-selection';
import { EventEmitter } from 'tseep/lib/ee-safe';
import { PropMatcher } from '../lib/PropMatcher.ts';
import { uiIcon } from './icon.ts';
import { UiCombobox } from './UiCombobox.ts';
import { utilNoAuto } from '../util/index.ts';

import type { ConflationGeometry, ConflationSide } from '../core/ConflationSystem.ts';
import type { Context } from '../Context.ts';
import type { D3EnterSelection, D3Selection } from 'd3-selection';


/**
 * The two sides of a rule (a conflation rule or a join rule) in a row of a rules table, as the user
 * is editing them. The fields hold what was typed, which may not be valid yet: the table's owner
 * validates them (see `UiRapidRulesTable.checkSide`), and notes what isn't valid in `invalid`.
 */
export interface RuleRow {
  /** Unique row identifier for the html table */
  uuid: string;
  /** Source geometry: 'point', 'line', or 'area' */
  source: string;
  /** The conditions on the source's tags, as text (see `PropMatcher.conditionsToText`) */
  sourceProps: string;
  /** Target (OpenStreetMap) geometry: 'point', 'line', or 'area' */
  target: string;
  /** The conditions on the target's tags, as text */
  targetProps: string;
  /** The fields of this row that aren't valid, if any */
  invalid?: Set<string>;
}

/**
 * One column of a rules table: which field of a row it edits, and with what kind of input.
 * Its heading is the string `fields.<id>.label` of the table's strings.
 */
export interface RuleColumn<R extends RuleRow = RuleRow> {
  /** The column's name: its cells have the class `rule-<id>` */
  id: string;
  /** The field of the row that the column edits. For a `side` column, `<field>Props` holds its conditions. */
  field: string;
  /**
   * The kind of input:
   * - `side` - one side of the rule: a geometry, and the conditions on the tags (see `PropMatcher.conditionsToText`)
   * - `text` - free text
   * - `checkbox` - on or off
   * - `number` - a number from 0 up to `max`
   * - `choice` - one of `options`
   */
  type: 'side' | 'text' | 'checkbox' | 'number' | 'choice';
  /** `number`: the largest value allowed (default: no limit) */
  max?: number;
  /** `choice`: the values to choose from. Their labels are the strings `fields.<id>.options.<value>`. */
  options?: string[];
  /** Whether the column has a tooltip, the string `fields.<id>.title` */
  hasTitle?: boolean;
  /** Whether the column's input has a placeholder, the string `fields.<id>.placeholder` */
  hasPlaceholder?: boolean;
  /** Returns `true` for a row whose input in this column is switched off: the field means nothing for that row */
  isDisabled?: (row: R) => boolean;
}

/**
 * What a rules table is made of.
 */
export interface RulesTableProps<R extends RuleRow = RuleRow> {
  /** The class of the table, which tells one rules table from another */
  className: string;
  /** Prefix for the table's own text strings: its columns are `<prefix>.fields.<id>` */
  prefix: string;
  /** The table's columns, in order */
  columns: RuleColumn<R>[];
  /** Returns a row for a new rule */
  newRow: () => R;
  /** Returns the rows of the default rules */
  defaultRows: () => R[];
}


/**
 * `UiRapidRulesTable` is a table of rules that the user can edit, one row per rule. A dataset has
 * two kinds of rule, for matching and for joining (see `ConflationSystem`). Both have a source side
 * and a target side, each a geometry and conditions on the tags, so both are edited with this
 * table: it draws the two sides the same way, and the rest of the columns are the owner's.
 *
 * The table holds the rows (`rows`) and changes them as the user types. Its owner validates them
 * before each render, and turns them back into rules.
 *
 * Events available:
 * - `change`:  Fires when the user changed, added or removed a row
 */
export class UiRapidRulesTable<R extends RuleRow = RuleRow> extends EventEmitter {
  public context: Context;
  /** What the table is made of */
  public props: RulesTableProps<R>;
  /** The table's rows, as the user is editing them */
  public rows: R[];
  /** Whether the table is drawn as switched off (its rules don't apply right now). It can still be edited. */
  public disabled: boolean;


  /**
   * @param context - Global shared application context
   * @param props - What the table is made of
   */
  public constructor(context: Context, props: RulesTableProps<R>) {
    super();
    this.context = context;
    this.props = props;
    this.rows = [];
    this.disabled = false;

    // Ensure methods used as callbacks always have `this` bound correctly.
    // (This is also necessary when using `d3-selection.call`)
    this.render = this.render.bind(this);
  }


  /**
   * Renders the table.
   * (The owner hands over the selection on every render: the table is part of the owner's panel,
   * which is replaced when the user goes to another step.)
   * @param $parent - Parent D3Selection that this content should render itself into
   */
  public render($parent: D3Selection): void {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const { className, prefix, columns } = this.props;
    const sharedPrefix = 'rapid_dataset_settings.rules';  // prefix for the strings that every rules table uses

    let $table: D3Selection = $parent.selectAll(`.${className}`)
      .data([0]);

    // enter
    const $$table: D3EnterSelection = $table.enter()
      .append('table')
      .attr('class', `rules-table ${className}`);

    /* Table Heading */
    const $$headRow: D3EnterSelection = $$table
      .append('thead')
      .append('tr');

    for (const column of columns) {
      $$headRow
        .append('th')
        .attr('class', `rule-${column.id}`);
    }
    $$headRow
      .append('th')
      .attr('class', 'rule-actions shrink');

    /* Table Body */
    $$table
      .append('tbody');

    /* Table Footer */
    const $$tableActions: D3EnterSelection = $$table
      .append('tfoot')
      .append('tr')
      .append('td')
      .attr('colspan', '9999');   // span all columns

    $$tableActions
      .append('button')
      .attr('class', 'minor rules-add-rule')
      .on('click', (e: PointerEvent) => {
        (e?.currentTarget as HTMLElement | undefined)?.blur();    // avoid keeping focus on the button - iD#4641
        this.rows.push(this.props.newRow());
        this.emit('change');
      });

    $$tableActions
      .append('button')
      .attr('class', 'minor rules-restore-defaults')
      .on('click', (e: PointerEvent) => {
        (e?.currentTarget as HTMLElement | undefined)?.blur();    // avoid keeping focus on the button - iD#4641
        this.rows = this.props.defaultRows();
        this.emit('change');
      });

    // update
    $table = $table.merge($$table);

    $table
      .classed('disabled', this.disabled);

    for (const column of columns) {
      $table.selectAll(`thead th.rule-${column.id}`)
        .text(l10n.t(`${prefix}.fields.${column.id}.label`))
        .attr('title', column.hasTitle ? l10n.t(`${prefix}.fields.${column.id}.title`) : null);
    }
    $table.selectAll('tfoot .rules-add-rule')
      .text(l10n.t(`${sharedPrefix}.add_rule`));
    $table.selectAll('tfoot .rules-restore-defaults')
      .text(l10n.t(`${sharedPrefix}.restore_defaults`));


    // Render the rows of the table..
    const $tbody: D3Selection = $table.selectAll('tbody');
    let $rows: D3Selection = $tbody.selectAll('.rule-row')
      .data(this.rows, (d: R) => d.uuid);

    // exit
    $rows.exit()
      .remove();

    // enter
    const $$rows: D3EnterSelection = $rows
      .enter()
      .append('tr')
      .attr('class', 'rule-row');

    // Sets a field of the row that an input belongs to, from the input.
    const changed = (field: string) => (e: Event, d: R) => {
      const input = e.currentTarget as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
      const row = this.rows.find(row => row.uuid === d.uuid) as Record<string, unknown> | undefined;
      if (row) {
        row[field] = (input instanceof HTMLInputElement && input.type === 'checkbox') ? input.checked : input.value;
      }
      this.emit('change');
    };

    // Each cell holds the input that edits one field of the row. A side of the rule has two:
    // a combobox for the geometry, and under it the conditions on the tags, as text.
    // (A line break in that text is a space to `PropMatcher.conditionsFromText`.)
    for (const column of columns) {
      const $$cell: D3EnterSelection = $$rows
        .append('td')
        .attr('class', `rule-${column.id}`);

      if (column.type === 'choice') {
        $$cell
          .append('select')
          .attr('class', `field-input field-${column.field}`)
          .on('change', changed(column.field))
          .selectAll('option')
          .data(column.options ?? [])
          .enter()
          .append('option')
          .attr('value', (d: string) => d);
        continue;
      }

      const $$input: D3EnterSelection = $$cell
        .append('input')
        .attr('class', `field-input field-${column.field}`)
        .call(utilNoAuto)
        .on('change', changed(column.field));

      if (column.type === 'checkbox') {
        $$input
          .attr('type', 'checkbox');

      } else if (column.type === 'number') {
        $$input
          .attr('type', 'number')
          .attr('min', '0')
          .attr('max', column.max ?? null);

      } else if (column.type === 'side') {
        $$input.each((d: R, i: number, nodes: ArrayLike<HTMLInputElement>) => {
          const comboData = ['point', 'line', 'area'].map((s: string) => ({ value: s }));
          const combo = new UiCombobox(context, 'rapid-dark').data(comboData);
          select(nodes[i]).call(combo.attach);
        });

        // (A textarea, so that a long list of conditions wraps, and all of it can be read.)
        $$cell
          .append('textarea')
          .attr('class', `field-input field-${column.field}Props rule-conditions`)
          .attr('rows', '1')
          .call(utilNoAuto)
          .on('change', changed(`${column.field}Props`));
      }
    }

    const $$actions: D3EnterSelection = $$rows
      .append('td')
      .attr('class', 'rule-actions')
      .append('div')
      .attr('class', 'rapid-row-actions');

    $$actions
      .append('label')
      .attr('class', 'rule-action-trash rapid-row-action')
      .on('click', (e: PointerEvent, d: R) => {
        e.preventDefault();
        this.rows = this.rows.filter(row => row.uuid !== d.uuid);   // remove current row
        this.emit('change');
      })
      .call(uiIcon('#fas-xmark'));

    // update
    $rows = $rows.merge($$rows).order();

    // (An input finds its row through the table row it's in: `select` hands the row's datum down,
    // and it's a new object whenever the rows are replaced.)
    const valueOf = (field: string) => (d: R) => (d as unknown as Record<string, unknown>)[field];
    const isInvalid = (field: string) => (d: R) => !!d.invalid?.has(field);

    for (const column of columns) {
      const $inputs: D3Selection = $rows.select(`.field-${column.field}`)
        .classed('invalid', isInvalid(column.field))
        .property('disabled', (d: R) => !!column.isDisabled?.(d));

      if (column.type === 'checkbox') {
        $inputs.property('checked', valueOf(column.field));
      } else {
        $inputs.property('value', valueOf(column.field));
      }

      if (column.hasPlaceholder) {
        $inputs.attr('placeholder', l10n.t(`${prefix}.fields.${column.id}.placeholder`));
      }

      if (column.type === 'choice') {
        $rows.selectAll(`.field-${column.field} option`)
          .text((d: string) => l10n.t(`${prefix}.fields.${column.id}.options.${d}`));

      } else if (column.type === 'side') {
        $rows.select(`.field-${column.field}Props`)
          .classed('invalid', isInvalid(`${column.field}Props`))
          .property('value', valueOf(`${column.field}Props`))
          .attr('placeholder', l10n.t(`${sharedPrefix}.conditions.placeholder`))
          .attr('title', l10n.t(`${sharedPrefix}.conditions.title`));
      }
    }
  }


  /**
   * Returns the fields of a row for the two sides of a rule.
   * @param source - The rule's source side
   * @param target - The rule's target side
   * @return A row with only those fields: the owner adds its own
   */
  public static rowOf(source: ConflationSide, target: ConflationSide): RuleRow {
    return {
      uuid: crypto.randomUUID().slice(0, 8),
      source: source.geometry,
      sourceProps: PropMatcher.conditionsToText(source.props ?? []),
      target: target.geometry,
      targetProps: PropMatcher.conditionsToText(target.props ?? [])
    };
  }


  /**
   * Checks one side of a rule, as typed into its row, and notes on the row what isn't valid.
   * (The owner clears `row.invalid` before it checks a row.)
   * @param row - The row
   * @param which - The side to check
   * @param original - That side of the rule that the row started from
   * @return The side, or `null` if it isn't valid
   */
  public static checkSide(row: RuleRow, which: 'source' | 'target', original: ConflationSide): ConflationSide | null {
    const invalid = (row.invalid ??= new Set<string>());
    const geometry = row[which].trim();
    const text = row[`${which}Props`].trim();
    let isValid = true;

    if (geometry !== 'point' && geometry !== 'line' && geometry !== 'area') {
      invalid.add(which);
      isValid = false;
    }

    // Conditions that weren't changed are kept as they were, not read back from their text.
    let props = original.props;
    if (text !== PropMatcher.conditionsToText(original.props ?? [])) {
      try {
        props = PropMatcher.conditionsFromText(text);
      } catch {
        invalid.add(`${which}Props`);
        isValid = false;
      }
    }
    if (!isValid) return null;

    const side: ConflationSide = { geometry: geometry as ConflationGeometry };
    if (props?.length) side.props = structuredClone(props);
    return side;
  }
}
