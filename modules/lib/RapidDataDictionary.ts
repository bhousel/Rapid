import { Expression, NO_LISTS, NO_TABLES } from './Expression.ts';
import { TreeStore } from '../lib/TreeStore.ts';

import type { Context } from '../Context.ts';
import type { ExpressionEnvironment, ExpressionTables } from './Expression.ts';
import type { RapidLookupTable } from './RapidLookupTable.ts';


/**
 * A `RapidDataTransform` is a row of a data mapping: it reads some source fields, computes, and
 * gives some target tags (see `design/transform.md`).
 * - A row's formula gives a map of tags, whose keys name them: `{"surface": source.SURFACE}`.
 * - A tag it gives `null` or `""` is taken away, if an earlier row gave it: `{"cost": null}`.
 * - A row whose formula is `source` copies every source field (see `isCopy`).
 */
export interface RapidDataTransform {
  /** The order to apply the row in: a later row can override a tag that an earlier one set */
  order: number;
  /** The row's formula, f(x): an expression in CEL (see `Expression`) that gives a map of tags, like `{"surface": source.SURFACE}` */
  value?: string;
}

/** What a row gives for one feature (see `RapidDataDictionary.applyRow`) */
export interface RapidTransformResult {
  /** The tags it gives (none if its expression gave nothing, or failed) */
  tags: Record<string, string>;
  /** The tags it takes away: the ones it gives `null` or `""`, which an earlier row may have given */
  removes?: string[];
  /** Why it gave nothing, if its expression failed, or didn't give a map */
  error?: string;
  /** The field (or the key in a path) that the feature doesn't have, if that's why its expression failed */
  missing?: string;
}


/**
 * A `RapidDataDictionary` is a dataset's data mapping: how its features' source fields become OSM
 * tags, in rows that apply in order (see `design/transform.md`).
 *
 * Properties available:
 * - `transforms` - `Array` of `RapidDataTransform` rows
 * - `idField`    - the ID field that the mapping's source named, for a dataset without one of its own
 *
 * A row's `lookup(tables.road_types, source.road_type)` finds the table in `RapidSystem.tables`
 * (see `RapidLookupTable`), and its `lists.path_highway_values` in `SchemaSystem.lists`.
 */
export class RapidDataDictionary {

  /** Global shared application context */
  public context: Context;
  /** The rows */
  public transforms: RapidDataTransform[];
  /**
   * The source field that identifies features, as the mapping's source named it: an Esri layer's
   * `objectIdField`, or the `isID` row of a mapping from before rows were expressions. It's only
   * for a dataset that doesn't have an ID field of its own (see `RapidDataset.idField`).
   */
  public idField: string | undefined;
  /**
   * Tables that a row finds in `tables` before `RapidSystem`'s: the Dataset Settings screen's copies of the
   * tables it's changing, before they're saved. Usually none.
   */
  public tableOverrides: Map<TableID, RapidLookupTable> | null;

  /** The rows' expressions, parsed, by their text */
  protected _parsed: Map<string, Expression>;
  /** The environment that the rows' expressions are parsed in, with `lookup()` and the schema's lists (see `_currentEnvironment`) */
  protected _environment: ExpressionEnvironment | null;
  /** The schema's lists that `_environment` has */
  protected _lists: Record<string, string[]> | null;
  /** The tables that the rows read, with `tableOverrides` in place of the saved ones, and what they were made from (see `_tableRows`) */
  protected _rows: { saved: ExpressionTables, overrides: RapidLookupTable[], rows: ExpressionTables } | null;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    this.context = context;
    this.transforms = [];
    this.idField = undefined;
    this.tableOverrides = null;
    this._parsed = new Map<string, Expression>();
    this._environment = null;
    this._lists = null;
    this._rows = null;
  }


  /**
   * Returns a JSON representation of this `RapidDataDictionary`, in plain JSON types.
   * @return JSON representation of this data element
   */
  public toJSON(): Record<string, unknown> {
    const result: Record<string, unknown> = {};

    if (this.transforms.length > 0) {
      result.transforms = this.transforms.map(t => {
        const item: Partial<RapidDataTransform> = { order: t.order };
        if (t.value) item.value = t.value;
        return item;
      });
    }
    if (this.idField) result.idField = this.idField;

    return result;
  }


  /**
   * Reconstructs a `RapidDataDictionary` from its JSON form (see `toJSON`), or from a
   * data dictionary in an asset file.
   * A row of before CEL (Rapid 3.0.0-pre.5) is read as a row of today:
   * - `copy` from a field to a tag gives the tag the field's value (`{"surface": source.SURFACE}`),
   *   and `copy` from `*` to `*` copies every field (`source`).
   * - `constant` gives the tag a string (`{"highway": "footway"}`).
   * - `ignore` makes no row: a field that no row reads is left out anyway.
   * - The source of the `isID` row is kept as `idField`.
   * @param context - Global shared application context
   * @param json - The data dictionary, in plain JSON types
   * @return A new `RapidDataDictionary`
   */
  public static fromJSON(context: Context, json: Record<string, unknown>): RapidDataDictionary {
    const dict = new RapidDataDictionary(context);

    if (typeof json.idField === 'string' && json.idField) {
      dict.idField = json.idField;
    }

    if (Array.isArray(json.transforms)) {
      for (const t of json.transforms) {
        if (!TreeStore.isPlainObject(t)) continue;

        const order: unknown = t.order;
        if (typeof order !== 'number' || !Number.isFinite(order)) continue;

        const source = (typeof t.source === 'string') ? t.source : '';
        const target = (typeof t.target === 'string') ? t.target : '';
        const isID: unknown = t.isID;
        if (isID === true && source && source !== '*') {
          dict.idField ??= source;
        }

        let item: RapidDataTransform | null = null;
        if (typeof t.value === 'string') {
          item = { order: order, value: t.value };
        } else if (t.function === 'copy' && source) {
          if (source === '*') {
            item = { order: order, value: COPY };
          } else {
            item = { order: order, value: RapidDataDictionary.tagExpression(target || source, Expression.fieldReference(source)) };
          }
        } else if (t.function === 'constant' && target && typeof t.params === 'string') {
          item = { order: order, value: RapidDataDictionary.tagExpression(target, JSON.stringify(t.params)) };
        }

        if (item) dict.transforms.push(item);
      }
    }
    return dict;
  }


  /**
   * Returns `true` if a row copies every source field as it is: its formula is `source`.
   * @param  row - The row
   * @return `true` if it does
   */
  public static isCopy(row: Partial<RapidDataTransform>): boolean {
    return row.value?.trim() === COPY;
  }


  /**
   * Returns the expression of a row that gives one tag a value: `{"surface": source.SURFACE}`.
   * @param  key - The tag's key
   * @param  value - The expression that gives its value
   * @return The row's expression
   */
  public static tagExpression(key: string, value: string): string {
    return `{${JSON.stringify(key)}: ${value.trim()}}`;
  }


  /**
   * Returns a row's expression, parsed (once for each text).
   * @param  text - The expression
   * @return The parsed expression
   */
  public expression(text: string): Expression {
    const environment = this._currentEnvironment();
    let expr = this._parsed.get(text);
    if (!expr) {
      expr = new Expression(text, { environment: environment });
      this._parsed.set(text, expr);
    }
    return expr;
  }


  /**
   * Returns the environment that the rows' expressions are parsed in, with the schema's lists and
   * the lookup tables. It's made again when the lists change (the schema loaded, or changed), and
   * the expressions are parsed again in it. (A table that changes needs nothing parsed again.)
   * @return The environment
   */
  protected _currentEnvironment(): ExpressionEnvironment {
    const context = this.context;
    const schema = context.systems.schema;   // optional

    const lists = schema?.lists ?? NO_LISTS;
    if (!this._environment || lists !== this._lists) {
      this._lists = lists;
      this._environment = Expression.environment({
        lists: lists,
        tables: () => this._tableRows()
      });
      this._parsed.clear();
    }
    return this._environment;
  }


  /**
   * Returns the lookup tables that the rows use.
   * @return The tables' IDs
   */
  public tablesUsed(): Set<TableID> {
    const tableIDs = new Set<TableID>();
    for (const row of this.transforms) {
      if (!row.value) continue;
      for (const tableID of this.expression(row.value).tables) {
        tableIDs.add(tableID);
      }
    }
    return tableIDs;
  }


  /**
   * Renames a lookup table in the rows that use it: `tables.old` becomes `tables.new`.
   * @param  oldID - The table's ID
   * @param  newID - Its new ID
   * @return `true` if a row changed
   */
  public renameTable(oldID: TableID, newID: TableID): boolean {
    let changed = false;
    for (const row of this.transforms) {
      if (!row.value) continue;
      const value = Expression.renameTables(row.value, oldID, newID);
      if (value === row.value) continue;
      row.value = value;
      changed = true;
    }
    return changed;
  }


  /**
   * Returns the keys of the tags that a row can give, as it's written: the quoted keys of its maps,
   * and the keys of the lookup tables whose tags it gives. (A row that copies gives none by name.)
   * @param  row - The row
   * @return The keys, sorted
   */
  public keysOf(row: RapidDataTransform): string[] {
    const value = row.value?.trim();
    if (!value) return [];

    const expr = this.expression(value);
    const keys = new Set<string>(expr.keys);
    for (const tableID of expr.tablesGiven) {
      const table = this._table(tableID);
      for (const tags of table?.rows.values() ?? []) {
        for (const key of Object.keys(tags)) keys.add(key);
      }
    }
    return [...keys].sort();
  }


  /**
   * Returns a lookup table, as a row finds it in `tables`.
   * @param  tableID - The table
   * @return The table, or `undefined` if there's no such table
   */
  protected _table(tableID: TableID): RapidLookupTable | undefined {
    const context = this.context;
    const rapid = context.systems.rapid;   // (not in every test)

    return this.tableOverrides?.get(tableID) ?? rapid?.tables.get(tableID);
  }


  /**
   * Returns the lookup tables that the rows read, as `tables`: `RapidSystem`'s, with
   * `tableOverrides` in their place. It's the same object until either changes.
   * @return Each table's rows, by its ID
   */
  protected _tableRows(): ExpressionTables {
    const context = this.context;
    const rapid = context.systems.rapid;   // (not in every test)

    const saved = rapid?.tableRows ?? NO_TABLES;
    const overrides = [...(this.tableOverrides?.values() ?? [])];
    if (!overrides.length) return saved;

    const cached = this._rows;
    if (cached?.saved === saved && cached.overrides.length === overrides.length && cached.overrides.every((table, i) => table === overrides[i])) {
      return cached.rows;
    }
    const rows: ExpressionTables = new Map(saved);
    for (const table of overrides) {
      rows.set(table.id, table.rows);
    }
    this._rows = { saved: saved, overrides: overrides, rows: rows };
    return rows;
  }


  /**
   * Applies one row to a feature's source values. Its expression gives a map of tags.
   * A tag whose value is `null` or `""` is one it takes away (`removes`), unless the feature
   * doesn't have a field that the row reads: then the row only gives the tags it has values for, so
   * `{"name": source.alt_name}` doesn't take away an earlier row's `name` from features without `alt_name`.
   * A tag whose value isn't one a tag can have (like a map) is left out.
   * A number becomes its digits, a boolean `yes` or `no`, and a list its values joined by `;`.
   * @param  row - The row
   * @param  source - The feature's source values, which aren't changed
   * @return What the row gives
   */
  public applyRow(row: RapidDataTransform, source: Record<string, unknown>): RapidTransformResult {
    const tags: Record<string, string> = {};
    if (!row.value) return { tags: tags };

    // A row that gives nothing, or fails, where the feature doesn't have a field it names, gives
    // nothing because of that: it isn't an error (the field is `null`, see `Expression.evaluate`).
    const expr = this.expression(row.value);
    const nothing = (error: string): RapidTransformResult => {
      const missing = expr.fields.find(field => !Object.hasOwn(source, field)) ?? error.match(/^No such key: (.+)$/)?.[1];
      if (missing) return { tags: tags, missing: missing };
      return error ? { tags: tags, error: error } : { tags: tags };
    };

    let result: unknown;
    try {
      result = expr.evaluate({ source: source });
    } catch (err) {
      return nothing(err instanceof Error ? err.message.split('\n')[0] : String(err));
    }

    if (result === null) return nothing('');
    if (!isGroup(result)) {
      return { tags: tags, error: 'gives a value, not a map of tags: write it like {"tag": value}' };
    }
    const removes: string[] = [];
    const entries = (result instanceof Map) ? [...result.entries()] : Object.entries(result);
    for (const [k, v] of entries) {
      const key = (typeof k === 'string') ? k.trim() : '';
      if (!key) continue;
      const val = tagValue(v);
      if (val !== undefined) {
        tags[key] = val;
      } else if (v === null || (typeof v === 'string' && !v.trim())) {
        removes.push(key);
      }
    }

    const isMissing = expr.fields.some(field => !Object.hasOwn(source, field));
    if (removes.length && !isMissing) {
      return { tags: tags, removes: removes };
    }

    // No tags, where the feature doesn't have a field it reads: that's why (`{"surface": source.SURFACE}`).
    return Object.keys(tags).length ? { tags: tags } : nothing('');
  }


  /**
   * Applies the rows in order to a feature's source values, to give its target tags.
   * A row whose expression fails for the feature gives nothing.
   * @param   source - The feature's source values (its properties) - will not be modified
   * @return  The target tags
   */
  public applyTransforms(source: Record<string, unknown>): Record<string, string> {
    const results: Record<string, string> = {};
    const rows = this.transforms   // sort without modifying
      .toSorted((a, b) => a.order - b.order);

    for (const row of rows) {
      const result = this.applyRow(row, source);
      Object.assign(results, result.tags);
      for (const key of result.removes ?? []) {
        delete results[key];
      }
    }

    return results;
  }

}


// The formula of a row that copies every source field as it is (see `RapidDataDictionary.isCopy`)
const COPY = 'source';


/**
 * Returns `true` if what an expression gave is a group of tags (a map).
 * @param  val - What it gave
 * @return `true` if it's a map
 */
function isGroup(val: unknown): val is Record<string, unknown> | Map<unknown, unknown> {
  if (val instanceof Map) return true;
  if (!val || typeof val !== 'object' || Array.isArray(val) || ArrayBuffer.isView(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}


/**
 * Returns a value as a tag's value.
 * @param  val - A source value, or what an expression gave
 * @return The tag value, or `undefined` if it's empty or can't be one
 */
function tagValue(val: unknown): string | undefined {
  let str: string | undefined;
  if (typeof val === 'string') {
    str = val;
  } else if (typeof val === 'bigint') {
    str = val.toString();
  } else if (typeof val === 'number') {
    str = Number.isFinite(val) ? String(val) : undefined;
  } else if (typeof val === 'boolean') {
    str = val ? 'yes' : 'no';
  } else if (Array.isArray(val)) {
    const vals = val.map(tagValue).filter(v => v !== undefined);
    str = vals.length ? vals.join(';') : undefined;
  }

  str = str?.trim();
  return (str && str !== 'null' && str !== 'undefined') ? str : undefined;
}
