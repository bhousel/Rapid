import { EventEmitter } from 'tseep/lib/ee-safe';
import { Expression } from '../lib/Expression.ts';
import { RapidLookupTable } from '../lib/RapidLookupTable.ts';
import { select } from 'd3-selection';
import { uiHighlight, uiHighlightScroll } from './highlight.ts';
import { uiIcon } from './icon.ts';
import { UiModal } from './UiModal.ts';
import { utilNoAuto } from '../util/index.ts';

import type { Context } from '../Context.ts';
import type { D3EnterSelection, D3Selection } from 'd3-selection';
import type { ExpressionToken } from '../lib/Expression.ts';


/** What the editor needs to know about the screen under it */
export interface LookupTableEditorOptions {
  /** `true` if the tables can't be changed (they can still be read) */
  isLocked: boolean;
  /** Why they can't be changed, localized, or `null` */
  lockedNote: string | null;
  /** How many of the loaded features look up each value of a table */
  countValues: (tableID: TableID) => Map<string, number>;
  /** The names of the other datasets that use a table */
  usersOf: (tableID: TableID) => string[];
}


// How many values a table gets from the loaded features at once
const MAX_TABLE_VALUES = 200;


/**
 * Returns a group of tags as text, as a JSON map, as a formula writes them: one tag on one line,
 * `{ "key": "value" }`, and more than one with each on a line of its own, between the braces.
 * @param  tags - The tags
 * @return The text (empty for no tags)
 */
export function tagsToText(tags: Record<string, string>): string {
  const entries = Object.entries(tags).map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`);
  if (!entries.length) return '';
  if (entries.length === 1) return `{ ${entries[0]} }`;
  return `{\n  ${entries.join(',\n  ')}\n}`;
}


/**
 * Returns `true` if a line of text of tags is one written the old way, `key=value` (not JSON).
 * @param  line - The line
 * @return `true` if it is
 */
function isKeyValue(line: string): boolean {
  const i = line.indexOf('=');
  return !/^\s*["{}]/.test(line) && i > 0 && !!line.slice(0, i).trim() && !!line.slice(i + 1).trim();
}


/**
 * Reads a group of tags from text, as `tagsToText` writes them: a JSON map, `{ "key": "value" }`,
 * with its tags on one line or more. The commas, and the braces around them, can be there or not.
 * A line written the old way, `key=value`, is read too, and so is a number or `true` as a value.
 * Empty lines are skipped.
 * @param  text - The text
 * @return The tags, or `null` if a line isn't tags (or a key or a value is empty)
 */
export function textToTags(text: string): Record<string, string> | null {
  const tags: Record<string, string> = {};
  for (const raw of text.split('\n')) {
    if (isKeyValue(raw)) {
      const i = raw.indexOf('=');
      tags[raw.slice(0, i).trim()] = raw.slice(i + 1).trim();
      continue;
    }

    // (the braces and the commas around the entries are left off, so they can be there or not)
    const line = raw.trim().replace(/^\{\s*/, '').replace(/[\s,}]+$/, '');
    if (!line) continue;

    let entries: unknown;
    try {
      entries = JSON.parse(`{${line}}`);
    } catch {
      return null;
    }
    for (const [k, v] of Object.entries(entries as Record<string, unknown>)) {
      if (!['string', 'number', 'boolean'].includes(typeof v)) return null;
      const value = String(v);
      if (!k.trim() || !value.trim()) return null;
      tags[k] = value;
    }
  }
  return tags;
}


/**
 * Splits text of tags (see `textToTags`) into pieces to color as a formula's are: each tag's key,
 * the `:` after it, and its value. A line written the old way, `key=value`, is colored too.
 * @param  text - The text
 * @return The pieces, in order: all of them together are the text
 */
export function tagsTokens(text: string): ExpressionToken[] {
  const tokens: ExpressionToken[] = [];
  const lines = text.split('\n');
  lines.forEach((line, n) => {
    if (isKeyValue(line)) {
      const i = line.indexOf('=');
      tokens.push({ text: line.slice(0, i), kind: 'key' });
      tokens.push({ text: '=', kind: 'punctuation' });
      tokens.push({ text: line.slice(i + 1), kind: 'string' });
    } else {
      // Each line as if it were in a map, so its first string is a key too: `{"highway": …`
      const pieces = Expression.tokens(`{${line}`);
      tokens.push(...pieces.slice(1));
    }
    if (n < lines.length - 1) {
      tokens.push({ text: '\n', kind: 'space' });
    }
  });
  return tokens.filter(token => token.text);
}


/**
 * `UiRapidLookupTableEditor` is where a lookup table is changed, on top of the Dataset Settings
 * screen: its values, the tags each gives, and how many of the loaded features have each (see
 * `RapidLookupTable` and `UiRapidDatasetTransform`). A table made on the screen, or one of the
 * user's own, can be renamed.
 *
 * It keeps the changes to the tables, made in it or on the screen under it, until they're saved
 * (Dataset Settings saves them on OK): copies of the tables that were changed or made, which
 * of the user's tables were deleted, and which were renamed.
 *
 * Events available:
 * - `change`:  Fires when a table was changed
 * - `rename`:  Fires when a table was renamed, with its old ID and its new one
 */
export class UiRapidLookupTableEditor extends EventEmitter {
  public context: Context;
  public Modal: UiModal | null;

  /** Copies of the tables that were changed or made, by their ID, until they're saved */
  public readonly tables: Map<TableID, RapidLookupTable>;
  /** The tables made here, or renamed here, which haven't been saved under their ID yet */
  protected _newTables: Set<TableID>;
  /** The user's saved tables that were renamed here: the ID each is saved under, and its ID now */
  protected _renamed: Map<TableID, TableID>;
  /** The name that was last typed for a table and couldn't be its name, by the table's ID */
  protected _badName: Map<TableID, string>;
  /** The user's tables that were deleted, until that's saved */
  protected _deletedTables: Set<TableID>;
  /** The text of a value's tags that can't be read yet, by `${tableID}\n${value}` (it's kept as typed) */
  protected _badTags: Map<string, string>;
  /** The table the editor is open for */
  protected _tableID: TableID | null;
  /** What the editor needs to know about the screen under it, while it's open */
  protected _options: LookupTableEditorOptions | null;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super();
    this.context = context;
    this.Modal = null;
    this.tables = new Map<TableID, RapidLookupTable>();
    this._newTables = new Set<TableID>();
    this._renamed = new Map<TableID, TableID>();
    this._badName = new Map<TableID, string>();
    this._deletedTables = new Set<TableID>();
    this._badTags = new Map<string, string>();
    this._tableID = null;
    this._options = null;

    this.close = this.close.bind(this);
  }


  /**
   * Forgets the changes, and closes the editor.
   */
  public reset(): void {
    this.tables.clear();
    this._newTables.clear();
    this._renamed.clear();
    this._badName.clear();
    this._deletedTables.clear();
    this._badTags.clear();
    this.close();
  }


  /**
   * @return `true` if the tags of every value can be read
   */
  public get isOk(): boolean {
    return !this._badTags.size;
  }


  /**
   * @return `true` if the editor is open
   */
  public get isShown(): boolean {
    return !!this.Modal?.isShown;
  }


  /**
   * Returns the tables that were changed or made, to save.
   * @return The tables (without a value that isn't filled in)
   */
  public changedTables(): RapidLookupTable[] {
    return [...this.tables.values()].map(table => new RapidLookupTable(table.id, [...table.rows].filter(([value]) => value !== '')));
  }


  /**
   * Returns the user's tables that were deleted, to delete.
   * @return Their IDs
   */
  public deletedTableIDs(): TableID[] {
    return [...this._deletedTables].filter(tableID => !this.tables.has(tableID) && !this._renamed.has(tableID));
  }


  /**
   * Returns the user's saved tables that were renamed, to rename before the changed tables are
   * saved (see `RapidSystem.renameTableAsync`).
   * @return For each, the ID it's saved under and its new ID
   */
  public renamedTables(): Array<[TableID, TableID]> {
    return [...this._renamed];
  }


  /**
   * Returns a table as it is now: the copy being changed, or the saved one.
   * @param  tableID - The table
   * @return The table, or `undefined` if there's no such table (or it was deleted)
   */
  public table(tableID: TableID): RapidLookupTable | undefined {
    const context = this.context;
    const rapid = context.systems.rapid;   // (not on every screen in the tests)

    const table = this.tables.get(tableID);
    if (table) return table;
    if (this._deletedTables.has(tableID)) return undefined;
    return rapid?.tables.get(tableID);
  }


  /**
   * Returns `true` if a table was made here, and isn't saved yet.
   * @param  tableID - The table
   * @return `true` if it's new
   */
  public isNew(tableID: TableID): boolean {
    return this._newTables.has(tableID);
  }


  /**
   * Returns `true` if a table can be renamed: one made here, or one of the user's own. (Rapid's
   * own tables keep their names: the datasets that Rapid provides look up in them.)
   * @param  tableID - The table
   * @return `true` if it can be renamed
   */
  public canRename(tableID: TableID): boolean {
    return this.canDelete(tableID);
  }


  /**
   * Returns `true` if a table can be deleted: one made here, or one of the user's own.
   * @param  tableID - The table
   * @return `true` if it can be deleted
   */
  public canDelete(tableID: TableID): boolean {
    const context = this.context;
    const rapid = context.systems.rapid;

    return !!this.table(tableID) && (this._newTables.has(tableID) || !!rapid?.isUserTable(tableID));
  }


  /**
   * Adds a table made here.
   * @param table - The table
   */
  public addTable(table: RapidLookupTable): void {
    this.tables.set(table.id, table);
    this._newTables.add(table.id);
    this._deletedTables.delete(table.id);
  }


  /**
   * Deletes a table: one made here is forgotten, and one of the user's is deleted when the changes
   * are saved.
   * @param tableID - The table
   */
  public deleteTable(tableID: TableID): void {
    this.tables.delete(tableID);
    if (!this._newTables.delete(tableID)) {
      this._deletedTables.add(tableID);
    }
    // (A saved table that was renamed here is deleted under the ID it's saved by, which `rename` saw to.)
    for (const [savedID, newID] of [...this._renamed]) {
      if (newID === tableID) this._renamed.delete(savedID);
    }
    this._badName.delete(tableID);
    for (const key of [...this._badTags.keys()]) {
      if (key.startsWith(`${tableID}\n`)) this._badTags.delete(key);
    }
  }


  /**
   * Returns the copy of a table that is changed here, made from the saved one the first time it's
   * asked for (or made empty, if there's no such table).
   * @param  tableID - The table
   * @return The copy
   */
  public editTable(tableID: TableID): RapidLookupTable {
    let table = this.tables.get(tableID);
    if (!table) {
      const saved = this.table(tableID);
      table = new RapidLookupTable(tableID, saved ? structuredClone([...saved.rows]) : []);
      this.tables.set(tableID, table);
      this._deletedTables.delete(tableID);
    }
    return table;
  }


  /**
   * Renames a table: one made here, or one of the user's own. Emits `rename`, so that the rules
   * that look up in it can be renamed too. A saved table is renamed when the changes are saved
   * (see `renamedTables`), in the other datasets that use it too.
   * @param  oldID - The table's ID
   * @param  newID - Its new ID
   * @return `true` if it was renamed (the new ID is a good one, and no other table has it)
   */
  public rename(oldID: TableID, newID: TableID): boolean {
    if (!newID || newID === oldID || !Expression.isIdentifier(newID) || this.table(newID)) return false;
    if (!this.canRename(oldID)) return false;

    // The ID that the table is saved under, if it's saved: its own, or the one it was renamed from here
    const wasRenamed = [...this._renamed].find(([, id]) => id === oldID);
    const savedID = wasRenamed ? wasRenamed[0] : (this._newTables.has(oldID) ? null : oldID);

    const table = this.editTable(oldID);
    this.tables.delete(oldID);
    this.tables.set(newID, new RapidLookupTable(newID, table.rows));
    this._newTables.delete(oldID);
    this._badName.delete(oldID);
    if (savedID === null) {            // not saved yet
      this._newTables.add(newID);
    } else if (savedID === newID) {    // its saved name again
      this._renamed.delete(savedID);
      this._deletedTables.delete(savedID);
    } else {
      this._renamed.set(savedID, newID);
      this._deletedTables.add(savedID);
      this._newTables.add(newID);
    }

    for (const key of [...this._badTags.keys()]) {
      if (!key.startsWith(`${oldID}\n`)) continue;
      this._badTags.set(`${newID}\n${key.slice(oldID.length + 1)}`, this._badTags.get(key)!);
      this._badTags.delete(key);
    }
    if (this._tableID === oldID) this._tableID = newID;

    this.emit('rename', oldID, newID);
    return true;
  }


  /**
   * Opens the editor for a table (or shows another table in it, if it's open).
   * @param tableID - The table
   * @param options - What the editor needs to know about the screen under it
   */
  public show(tableID: TableID, options: LookupTableEditorOptions): void {
    const context = this.context;

    this._tableID = tableID;
    this._options = options;
    if (!this.isShown) {
      this.Modal = new UiModal(context).show();
      this.Modal.$modal!
        .attr('class', 'modal rapid-modal scroll-middle modal-transform-table');

      this.Modal.once('close', () => {
        this.Modal = null;
        this._tableID = null;
        this._options = null;
        this._badName.clear();
      });
    }
    this.render();
  }


  /**
   * Shows what changed on the screen under the editor.
   * @param options - What the editor needs to know about it now
   */
  public update(options: LookupTableEditorOptions): void {
    if (!this.isShown) return;
    this._options = options;
    this.render();
  }


  /**
   * Closes the editor. (Its changes are kept until they're saved, or `reset`.)
   */
  public close(): void {
    this.Modal?.close();
  }


  /**
   * Renders the editor, if it's open: the table's name (which can be changed until it's saved), its
   * values and their tags, and a Done button.
   * (It renders into its own modal, which `show` makes.)
   */
  public render(): void {
    const tableID = this._tableID;
    const options = this._options;
    const $content: D3Selection | null | undefined = this.Modal?.$content;
    if (!tableID || !options || !$content) return;

    const context = this.context;
    const l10n = context.systems.l10n!;

    const prefix = 'rapid_dataset_settings.transform.tables';  // prefix for text strings

    /* Heading */
    let $heading: D3Selection = $content.selectAll('.modal-heading')
      .data([0]);

    const $$heading: D3EnterSelection = $heading
      .enter()
      .append('div')
      .attr('class', 'modal-section modal-heading');

    $$heading
      .append('h1')
      .attr('class', 'modal-heading-text');

    $heading = $heading.merge($$heading);

    $heading.select('.modal-heading-text')
      .text(l10n.t(`${prefix}.heading`, { id: tableID }));

    /* Body */
    let $body: D3Selection = $content.selectAll('.table-body')
      .data([0]);

    const $$body: D3EnterSelection = $body
      .enter()
      .append('div')
      .attr('class', 'modal-section modal-scroll table-body');

    $$body
      .append('div')
      .attr('class', 'step-note table-locked');

    const $$name: D3EnterSelection = $$body
      .append('div')
      .attr('class', 'table-name-row');

    $$name
      .append('label')
      .attr('class', 'rule-label table-name-label');

    $$name
      .append('input')
      .attr('class', 'field-input table-name')
      .call(utilNoAuto)
      .on('change', (e: Event) => {
        const oldID = this._tableID;
        const newID = ((e.currentTarget as HTMLInputElement).value).trim();
        if (oldID && this.rename(oldID, newID)) {
          $content.selectAll('.transform-lookup').remove();   // (its rows are keyed by the old table)
        } else if (oldID && newID && newID !== oldID) {
          this._badName.set(oldID, newID);                    // (kept as typed, with why it can't be the name)
        } else if (oldID) {
          this._badName.delete(oldID);
        }
        this.emit('change');
      });

    $$name
      .append('span')
      .attr('class', 'table-name-note');

    $body = $body.merge($$body);

    $body.select('.table-locked')
      .classed('hide', !options.lockedNote)
      .text(options.lockedNote ?? '');
    const badName = this._badName.get(tableID);
    $body.select('.table-name-row')
      .classed('hide', options.isLocked || !this.canRename(tableID));
    $body.select('.table-name-label')
      .text(l10n.t(`${prefix}.name`));
    $body.select('.table-name')
      .classed('invalid', badName !== undefined)
      .property('value', badName ?? tableID);
    $body.select('.table-name-note')
      .classed('hide', badName === undefined)
      .text((badName === undefined) ? '' : l10n.t(`${prefix}.${this.table(badName) ? 'name_taken' : 'name_invalid'}`));

    this._renderTable($body, tableID, options);

    /* Buttons */
    let $buttons: D3Selection = $content.selectAll('.modal-section.buttons')
      .data([0]);

    const $$buttons: D3EnterSelection = $buttons
      .enter()
      .append('div')
      .attr('class', 'modal-section buttons');

    $$buttons
      .append('button')
      .attr('class', 'button ok-button action')
      .on('click', this.close);

    $buttons = $buttons.merge($$buttons);

    $buttons.select('.ok-button')
      .text(l10n.t(`${prefix}.done`));
  }


  /**
   * Renders a table's values and the tags each gives, and how many of the loaded features have
   * each value. A value's tags are written as a JSON map, `{ "key": "value" }` (see `tagsToText`).
   * @param $parent - Parent D3Selection that this content should render itself into
   * @param tableID - The table
   * @param options - What the editor needs to know about the screen under it
   */
  protected _renderTable($parent: D3Selection, tableID: TableID, options: LookupTableEditorOptions): void {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const prefix = 'rapid_dataset_settings.transform.tables';  // prefix for text strings
    const isLocked = options.isLocked;

    let $table: D3Selection = $parent.selectAll('.transform-lookup')
      .data([tableID], (d: TableID) => d);

    // exit
    $table.exit()
      .remove();

    // enter
    const $$table: D3EnterSelection = $table
      .enter()
      .append('div')
      .attr('class', 'transform-lookup');

    $$table
      .append('p')
      .attr('class', 'transform-lookup-about');

    const $$grid: D3EnterSelection = $$table
      .append('table')
      .attr('class', 'transform-lookup-table');

    const $$headRow: D3EnterSelection = $$grid
      .append('thead')
      .append('tr');

    for (const column of ['value', 'tags', 'count']) {
      $$headRow
        .append('th')
        .attr('class', `lookup-${column}`);
    }
    $$headRow
      .append('th')
      .attr('class', 'lookup-actions shrink');

    $$grid
      .append('tbody');

    // Under the table, links to add a value, or the values that are missing
    const $$links: D3EnterSelection = $$table
      .append('div')
      .attr('class', 'rules-actions');

    $$links
      .append('a')
      .attr('href', '#')
      .attr('class', 'lookup-add-value')
      .on('click', (e: PointerEvent, tableID: TableID) => {
        e.preventDefault();
        const table = this.editTable(tableID);
        if (!table.rows.has('')) table.rows.set('', {});   // (a value to fill in)
        this.emit('change');
      });

    $$links
      .append('a')
      .attr('href', '#')
      .attr('class', 'lookup-add-missing')
      .on('click', (e: PointerEvent, tableID: TableID) => {
        e.preventDefault();
        const counts = this._options?.countValues(tableID) ?? new Map<string, number>();
        const table = this.editTable(tableID);
        const missing = [...counts.entries()].filter(([value]) => !table.rows.has(value)).sort((a, b) => b[1] - a[1]);
        for (const [value] of missing.slice(0, MAX_TABLE_VALUES)) {
          table.rows.set(value, {});
        }
        this.emit('change');
      });

    // update
    $table = $table.merge($$table);

    const table = this.table(tableID);
    const counts = options.countValues(tableID);
    const users = options.usersOf(tableID);
    const missing = table ? [...counts.keys()].filter(value => !table.rows.has(value)).length : counts.size;

    let about = table ? l10n.t(`${prefix}.about`) : l10n.t(`${prefix}.no_table`);
    if (users.length) {
      about += ' ' + l10n.t(`${prefix}.also_used`, { names: users.join(', ') });
    }
    $table.select('.transform-lookup-about')
      .classed('step-note', !table)
      .text(about);

    for (const column of ['value', 'tags', 'count']) {
      $table.selectAll(`thead th.lookup-${column}`)
        .text(l10n.t(`${prefix}.${column}`));
    }

    $table.select('.rules-actions')
      .classed('hide', isLocked);
    $table.select('.lookup-add-value')
      .text(l10n.t(`${prefix}.add_value`));
    $table.select('.lookup-add-missing')
      .classed('hide', !missing)
      .text(l10n.t(`${prefix}.add_missing`, { n: missing }));

    this._renderRows($table.select('tbody'), tableID, table, counts, isLocked);
  }


  /**
   * Renders the rows of a table: each value, its tags, and how many features have it.
   * @param $parent - The table's body, which this content should render itself into
   * @param tableID - The table
   * @param table - The table as it is now, or `undefined` if there's no such table
   * @param counts - How many of the features look up each value
   * @param isLocked - `true` if the table can't be changed
   */
  protected _renderRows($parent: D3Selection, tableID: TableID, table: RapidLookupTable | undefined, counts: Map<string, number>, isLocked: boolean): void {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const prefix = 'rapid_dataset_settings.transform.tables';  // prefix for text strings
    const values = table ? [...table.rows.keys()] : [];
    const badKey = (value: string) => `${tableID}\n${value}`;

    let $rows: D3Selection = $parent.selectAll('.lookup-row')
      .data(values, (d: string) => d);

    // exit
    $rows.exit()
      .remove();

    // enter
    const $$rows: D3EnterSelection = $rows
      .enter()
      .append('tr')
      .attr('class', 'lookup-row');

    // A value renamed: its tags go with it (unless the new value is empty, or is in the table already).
    $$rows
      .append('td')
      .attr('class', 'lookup-value')
      .append('input')
      .attr('class', 'field-input')
      .call(utilNoAuto)
      .on('change', (e: Event, value: string) => {
        const next = (e.currentTarget as HTMLInputElement).value.trim();
        const edited = this.editTable(tableID);
        if (next && next !== value && !edited.rows.has(next)) {
          const rows = [...edited.rows].map(([k, tags]): [string, Record<string, string>] => [k === value ? next : k, tags]);
          edited.rows.clear();
          for (const [k, tags] of rows) edited.rows.set(k, tags);
          const bad = this._badTags.get(badKey(value));
          if (bad !== undefined) {
            this._badTags.delete(badKey(value));
            this._badTags.set(badKey(next), bad);
          }
        }
        this.emit('change');
      });

    // The tags, in colors: the textarea's text is clear, over the same text in colors
    const $$tags: D3EnterSelection = $$rows
      .append('td')
      .attr('class', 'lookup-tags')
      .append('div')
      .attr('class', 'highlight-wrap');

    $$tags
      .append('pre')
      .attr('class', 'highlight lookup-tags-highlight')
      .attr('aria-hidden', 'true');

    $$tags
      .append('textarea')
      .attr('class', 'field-input lookup-tags-text')
      .attr('rows', '1')
      .call(utilNoAuto)
      .on('input', (e: Event) => {
        const textarea = e.currentTarget as HTMLTextAreaElement;
        uiHighlight(select(textarea.previousElementSibling), tagsTokens(textarea.value), true);
      })
      .on('scroll', (e: Event) => {
        const textarea = e.currentTarget as HTMLTextAreaElement;
        uiHighlightScroll(textarea, textarea.previousElementSibling as HTMLElement | null);
      })
      .on('change', (e: Event, value: string) => {
        const text = (e.currentTarget as HTMLTextAreaElement).value;
        const tags = textToTags(text);
        if (tags) {
          this.editTable(tableID).rows.set(value, tags);
          this._badTags.delete(badKey(value));
        } else {
          this._badTags.set(badKey(value), text);
        }
        this.emit('change');
      });

    $$rows
      .append('td')
      .attr('class', 'lookup-count');

    $$rows
      .append('td')
      .attr('class', 'lookup-actions')
      .append('div')
      .attr('class', 'rapid-row-actions')
      .append('label')
      .attr('class', 'lookup-action-trash rapid-row-action')
      .on('click', (e: PointerEvent, value: string) => {
        e.preventDefault();
        this.editTable(tableID).rows.delete(value);
        this._badTags.delete(badKey(value));
        this.emit('change');
      })
      .call(uiIcon('#fas-xmark'));

    // update
    $rows = $rows.merge($$rows).order();

    $rows.select('.lookup-value .field-input')
      .property('disabled', isLocked)
      .attr('placeholder', l10n.t(`${prefix}.value_placeholder`))
      .property('value', (value: string) => value);

    $rows.select('.lookup-tags .highlight-wrap')
      .classed('locked', isLocked);

    $rows.select('.lookup-tags-text')
      .property('disabled', isLocked)
      .classed('invalid', (value: string) => this._badTags.has(badKey(value)))
      .attr('placeholder', l10n.t(`${prefix}.tags_placeholder`))
      .property('value', (value: string) => this._badTags.get(badKey(value)) ?? tagsToText(table?.rows.get(value) ?? {}));

    $rows.select('.lookup-tags-highlight')
      .each((_value: string, i: number, nodes: HTMLElement[]) => {
        const textarea = nodes[i].nextElementSibling as HTMLTextAreaElement;
        uiHighlight(select(nodes[i]), tagsTokens(textarea.value), true);
      });

    $rows.select('.lookup-count')
      .text((value: string) => (counts.get(value) ?? 0).toLocaleString(l10n.localeCode));

    $rows.select('.lookup-actions .rapid-row-actions')
      .classed('hide', isLocked);
  }
}
