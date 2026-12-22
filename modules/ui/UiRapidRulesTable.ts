import { select } from 'd3-selection';
import { EventEmitter } from 'tseep/lib/ee-safe';
import { Expression } from '../lib/Expression.ts';
import { RULE_MAPS, ruleCondition } from '../core/ConflationSystem.ts';
import { uiIcon } from './icon.ts';
import { UiCombobox } from './UiCombobox.ts';
import { utilNoAuto } from '../util/index.ts';

import type { ConflationGeometry, ConflationRule } from '../core/ConflationSystem.ts';
import type { Context } from '../Context.ts';
import type { D3EnterSelection, D3Selection } from 'd3-selection';
import type { ExpressionEnvironment } from '../lib/Expression.ts';
import type { LocalizationSystem } from '../core/LocalizationSystem.ts';


/**
 * A rule (a conflation rule) in a row of a rules table, as the user is editing it: its two
 * geometries, and its condition. The fields hold what was typed, which may not be valid yet: the
 * table's owner validates them (see `UiRapidRulesTable.checkRow`), and notes what isn't valid in `invalid`.
 */
export interface RuleRow {
  /** Unique row identifier for the html table */
  uuid: string;
  /** Source geometry: 'point', 'line', or 'area' */
  source: string;
  /** Candidate (OpenStreetMap) geometry: 'point', 'line', or 'area' */
  candidate: string;
  /** The rule's formula, in CEL (see `ConflationRule.formula`) */
  formula: string;
  /** The fields of this row that aren't valid, if any */
  invalid?: Set<string>;
}

/**
 * One column of a rules table: which field of a row it edits, and with what kind of input.
 * Its heading is the string `fields.<id>.label` of the table's strings.
 */
export interface RuleColumn {
  /** The column's name: its cells have the class `rule-<id>` */
  id: string;
  /** The field of the row that the column edits. For a `side` column, `<field>When` holds its conditions. */
  field: string;
  /**
   * The kind of input:
   * - `geometry` - a geometry: `point`, `line` or `area`
   * - `fx` - the rule's condition, behind a button that opens it (the table fires `edit`)
   * - `text` - free text
   * - `checkbox` - on or off
   * - `number` - a number from 0 up to `max`
   * - `info` - no input: what the owner says of the rule (`info`)
   */
  type: 'geometry' | 'fx' | 'text' | 'checkbox' | 'number' | 'info';
  /** `number`: the largest value allowed (default: no limit) */
  max?: number;
  /** Whether the column's input has a placeholder, the string `fields.<id>.placeholder` */
  hasPlaceholder?: boolean;
  /** `info`: returns what to say of a row, by its uuid (localized), and whether it's a warning */
  info?: (uuid: string) => { text: string, isWarning: boolean };
}

/**
 * What a rules table is made of.
 */
export interface RulesTableProps<R extends RuleRow = RuleRow> {
  /** The class of the table, which tells one rules table from another */
  className: string;
  /** Prefix for the table's own text strings: its columns are `<prefix>.fields.<id>`, and the links under it `<prefix>.add_rule`, `.add_example.<id>`, `.restore_defaults` and `.remove_all` */
  prefix: string;
  /** The table's columns, in order */
  columns: RuleColumn[];
  /** Returns a row for a new rule */
  newRow: () => R;
  /** Rules that are ready to use, each with a link that adds it: its ID, and what returns its new rows (it can take more than one rule) */
  examples: Array<{ id: string, newRows: () => R[] }>;
  /** Returns new rows of the rules that the dataset came with (none if it came with none). A link returns to them, while the rows differ. */
  defaultRows: () => R[];
}


/**
 * `UiRapidRulesTable` is a table of rules that the user can edit, one row per rule. A rule has a
 * source geometry and a candidate geometry, and a condition on the two features' tags (see
 * `ConflationRule` in `ConflationSystem`), which is behind an f(x) button: it's written in an editor
 * of its own. The columns are the owner's: the Match step's, so far.
 *
 * The table holds the rows (`rows`) and changes them as the user types. Its owner validates them
 * before each render, and turns them back into rules.
 *
 * Events available:
 * - `change`:  Fires when the user changed, added or removed a row
 * - `edit`:    Fires with a row's uuid, to open the editor of its condition
 * - `hover`:   Fires with the row's element and its uuid as the pointer comes over a row, and with `null` as it leaves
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

    const { className, prefix, columns, examples } = this.props;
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

    $$headRow
      .append('th')
      .attr('class', 'rule-order shrink');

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

    // update
    $table = $table.merge($$table);

    $table
      .classed('disabled', this.disabled);

    $table.selectAll('thead th.rule-order')
      .text(l10n.t(`${sharedPrefix}.order`));
    for (const column of columns) {
      $table.selectAll(`thead th.rule-${column.id}`)
        .text(l10n.t(`${prefix}.fields.${column.id}.label`));
    }

    // Under the table, links to add a rule, add one that's ready to use, return to the dataset's own, or remove them all
    let $links: D3Selection = $parent.selectAll('.rules-actions')
      .data([0]);

    const $$links: D3EnterSelection = $links.enter()
      .append('div')
      .attr('class', 'rules-actions');

    $$links
      .append('a')
      .attr('href', '#')
      .attr('class', 'rules-add-rule')
      .on('click', (e: PointerEvent) => {
        e.preventDefault();
        this.rows.push(this.props.newRow());
        this.emit('change');
      });

    for (const example of examples) {
      $$links
        .append('a')
        .attr('href', '#')
        .attr('class', `rules-add-${example.id}`)
        .on('click', (e: PointerEvent) => {
          e.preventDefault();
          this.rows.push(...example.newRows());
          this.emit('change');
        });
    }

    $$links
      .append('a')
      .attr('href', '#')
      .attr('class', 'rules-restore-defaults')
      .on('click', (e: PointerEvent) => {
        e.preventDefault();
        this.rows = this.props.defaultRows();
        this.emit('change');
      });

    $$links
      .append('a')
      .attr('href', '#')
      .attr('class', 'rules-remove-all')
      .on('click', (e: PointerEvent) => {
        e.preventDefault();
        this.rows = [];
        this.emit('change');
      });

    $links = $links.merge($$links);

    $links.selectAll('.rules-add-rule')
      .text(l10n.t(`${prefix}.add_rule`));
    for (const example of examples) {
      $links.selectAll(`.rules-add-${example.id}`)
        .text(l10n.t(`${prefix}.add_example.${example.id}`));
    }
    $links.selectAll('.rules-restore-defaults')
      .classed('hide', !this._canRestore())
      .text(l10n.t(`${prefix}.restore_defaults`));
    $links.selectAll('.rules-remove-all')
      .classed('hide', !this.rows.length)
      .text(l10n.t(`${prefix}.remove_all`));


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
      .attr('class', 'rule-row')
      .on('mouseenter', (e: PointerEvent, d: R) => this.emit('hover', e.currentTarget as HTMLElement, d.uuid))
      .on('mouseleave', (e: PointerEvent) => this.emit('hover', e.currentTarget as HTMLElement, null));

    // Sets a field of the row that an input belongs to, from the input.
    const changed = (field: string) => (e: Event, d: R) => {
      const input = e.currentTarget as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
      const row = this.rows.find(row => row.uuid === d.uuid) as Record<string, unknown> | undefined;
      if (row) {
        row[field] = (input instanceof HTMLInputElement && input.type === 'checkbox') ? input.checked : input.value;
      }
      this.emit('change');
    };

    $$rows
      .append('td')
      .attr('class', 'rule-order');

    // Each cell holds the input that edits one field of the row. The condition is behind a button:
    // it opens in an editor of its own.
    for (const column of columns) {
      const $$cell: D3EnterSelection = $$rows
        .append('td')
        .attr('class', `rule-${column.id}`);

      if (column.type === 'info') continue;

      if (column.type === 'fx') {
        $$cell
          .append('button')
          .attr('class', `transform-fx field-${column.field}`)
          .on('click', (e: PointerEvent, d: R) => {
            (e?.currentTarget as HTMLElement | undefined)?.blur();
            this.emit('edit', d.uuid);
          })
          .text('f(x)');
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

      } else if (column.type === 'geometry') {
        $$input.each((d: R, i: number, nodes: ArrayLike<HTMLInputElement>) => {
          const comboData = ['point', 'line', 'area'].map((s: string) => ({ value: s }));
          const combo = new UiCombobox(context, 'rapid-dark').data(comboData);
          select(nodes[i]).call(combo.attach);
        });
      }
    }

    const $$actions: D3EnterSelection = $$rows
      .append('td')
      .attr('class', 'rule-actions')
      .append('div')
      .attr('class', 'rapid-row-actions');

    rapidAppendMoveActions($$actions, (d: R, by: number) => {
      this.rows = rapidMoveRow(this.rows, d.uuid, by);
      this.emit('change');
    });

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

    $rows.select('.rule-order')
      .text((d: R) => String(this.rows.indexOf(d)));

    rapidUpdateMoveActions($rows, this.rows.length, l10n);

    for (const column of columns) {
      if (column.type === 'info') {
        $rows.select(`.rule-${column.id}`)
          .classed('warning', (d: R) => !!column.info?.(d.uuid).isWarning)
          .text((d: R) => column.info?.(d.uuid).text ?? '');
        continue;
      }

      const $inputs: D3Selection = $rows.select(`.field-${column.field}`)
        .classed('invalid', isInvalid(column.field));

      if (column.type === 'fx') {
        $inputs
          .attr('aria-label', l10n.t(`${sharedPrefix}.edit_formula`))
          .attr('title', l10n.t(`${sharedPrefix}.edit_formula`))
          .classed('empty', (d: R) => !String(valueOf(column.field)(d) ?? '').trim());
        continue;
      }

      if (column.type === 'checkbox') {
        $inputs.property('checked', valueOf(column.field));
      } else {
        $inputs.property('value', valueOf(column.field));
      }

      if (column.hasPlaceholder) {
        $inputs.attr('placeholder', l10n.t(`${prefix}.fields.${column.id}.placeholder`));
      }
    }
  }


  /**
   * Whether the dataset came with rules, and the table's rows are different from them.
   * @return `true` if there's something to return to
   */
  protected _canRestore(): boolean {
    const defaults = this.props.defaultRows();
    if (!defaults.length) return false;
    if (defaults.length !== this.rows.length) return true;

    const valueOf = (row: R, field: string) => (row as unknown as Record<string, unknown>)[field];
    const columns = this.props.columns.filter(column => column.type !== 'info');
    return this.rows.some((row, i) => columns.some(({ field }) => valueOf(row, field) !== valueOf(defaults[i], field)));
  }


  /**
   * Returns the fields of a row for a rule: its geometries and its condition.
   * @param rule - The rule
   * @return A row with only those fields: the owner adds its own
   */
  public static rowOf(rule: ConflationRule): RuleRow {
    return {
      uuid: crypto.randomUUID().slice(0, 8),
      source: rule.source.geometry,
      candidate: rule.candidate.geometry,
      formula: ruleCondition(rule)
    };
  }


  /**
   * Checks a rule as typed into its row: its geometries, and that its condition can be read. Notes on
   * the row what isn't valid. (The owner clears `row.invalid` before it checks a row.)
   * @param row - The row
   * @param environment - The environment that its condition is parsed in
   * @return The rule's geometries and condition, or `null` if they aren't valid
   */
  public static checkRow(row: RuleRow, environment?: ExpressionEnvironment): Pick<ConflationRule, 'source' | 'candidate' | 'formula'> | null {
    const invalid = (row.invalid ??= new Set<string>());
    const isGeometry = (s: string): s is ConflationGeometry => (s === 'point' || s === 'line' || s === 'area');
    const source = row.source.trim();
    const candidate = row.candidate.trim();
    const formula = row.formula.trim();

    if (!isGeometry(source)) invalid.add('source');
    if (!isGeometry(candidate)) invalid.add('candidate');
    if (formula && new Expression(formula, { environment: environment, maps: RULE_MAPS }).error) invalid.add('formula');
    if (!isGeometry(source) || !isGeometry(candidate) || invalid.has('formula')) return null;

    return { source: { geometry: source }, candidate: { geometry: candidate }, formula: formula };
  }
}


/**
 * Returns rows with one row moved up or down by one place.
 * @param rows - The rows, in order
 * @param uuid - The uuid of the row to move
 * @param by - -1 to move it up, 1 to move it down
 * @return The rows in their new order (the same rows if it can't move that way)
 */
export function rapidMoveRow<T extends { uuid?: string }>(rows: T[], uuid: Nullable<string>, by: number): T[] {
  const i = rows.findIndex(row => row.uuid === uuid);
  const j = i + by;
  if (i === -1 || j < 0 || j >= rows.length) return rows;

  const moved = rows.slice();
  [moved[i], moved[j]] = [moved[j], moved[i]];
  return moved;
}


/**
 * Adds the buttons that move a row up or down to the actions of new rows. They work by keyboard too.
 * @param $$actions - The actions of the new rows (each row's `.rapid-row-actions`)
 * @param onMove - Called with the row's datum, and -1 to move it up or 1 to move it down
 */
export function rapidAppendMoveActions($$actions: D3EnterSelection, onMove: (d: any, by: number) => void): void {
  for (const [direction, by] of [['up', -1], ['down', 1]] as const) {
    $$actions
      .append('label')
      .attr('class', `rapid-row-move-${direction} rapid-row-action`)
      .attr('role', 'button')
      .attr('tabindex', '0')
      .on('click', (e: PointerEvent, d: unknown) => {
        e.preventDefault();
        onMove(d, by);
      })
      .on('keydown', (e: KeyboardEvent, d: unknown) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        onMove(d, by);
      })
      .call(uiIcon(`#fas-arrow-${direction}`));
  }
}


/**
 * Updates the buttons that move rows: the first row can't move up, nor the last one down.
 * @param $rows - The rows, in order
 * @param count - How many rows there are
 * @param l10n - The localization system, for the buttons' titles
 */
export function rapidUpdateMoveActions($rows: D3Selection, count: number, l10n: LocalizationSystem): void {
  $rows.select('.rapid-row-move-up')
    .classed('unused', (d: unknown, i: number) => i === 0)
    .attr('title', l10n.t('rapid_dataset_settings.rules.move_up'));
  $rows.select('.rapid-row-move-down')
    .classed('unused', (d: unknown, i: number) => i === count - 1)
    .attr('title', l10n.t('rapid_dataset_settings.rules.move_down'));
}
