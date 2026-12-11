import { Expression } from './Expression.ts';
import { TreeStore } from '../lib/TreeStore.ts';

import type { Context } from '../Context.ts';
import type { ExpressionEnvironment } from './Expression.ts';
import type { RapidLookupTable } from './RapidLookupTable.ts';


/**
 * A `RapidDataTransform` is a row of a data mapping: it reads some source fields, computes, and
 * gives some target tags (see `design/transform.md`).
 * - A row with a `target` gives that one tag, whose value its expression computes.
 * - A row without one gives a group of tags: its expression computes a map of them.
 * - A `copyAll` row copies every source field that no other row reads, as it is.
 */
export interface RapidDataTransform {
  /** The order to apply the row in: a later row can override a tag that an earlier one set */
  order: number;
  /** The row's f(x): an expression in CEL (see `Expression`), like `SURFACE` or `"footway"` */
  value?: string;
  /** The tag that the row gives, or none if its expression gives a group of tags */
  target?: string;
  /** `true` if the row copies every source field that no other row reads, as it is */
  copyAll?: boolean;
}

/** What a row gives for one feature (see `RapidDataDictionary.applyRow`) */
export interface RapidTransformResult {
  /** The tags it gives (none if its expression gave nothing, or failed) */
  tags: Record<string, string>;
  /** Why it gave nothing, if its expression failed, or gave the wrong kind of value */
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
 * A row's `lookup("road_types", road_type)` finds the table in `RapidSystem.tables` (see
 * `RapidLookupTable`).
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
   * Tables that `lookup()` finds before `RapidSystem`'s: the Dataset Settings screen's copies of the
   * tables it's changing, before they're saved. Usually none.
   */
  public tableOverrides: Map<TableID, RapidLookupTable> | null;

  /** The rows' expressions, parsed, by their text */
  protected _parsed: Map<string, Expression>;
  /** The environment that the rows' expressions are parsed in, with `lookup()` */
  protected _environment: ExpressionEnvironment;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    this.context = context;
    this.transforms = [];
    this.idField = undefined;
    this.tableOverrides = null;
    this._parsed = new Map<string, Expression>();
    this._environment = Expression.environment({
      lookup: (tableID: TableID, value: unknown) => this._lookup(tableID, value)
    });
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
        if (t.copyAll) {
          item.copyAll = true;
        } else {
          if (t.value)   item.value = t.value;
          if (t.target)  item.target = t.target;
        }
        return item;
      });
    }
    if (this.idField) result.idField = this.idField;

    return result;
  }


  /**
   * Reconstructs a `RapidDataDictionary` from its JSON form (see `toJSON`), or from a
   * data dictionary in an asset file.
   * A mapping from before rows were expressions has rows with a `function`, which are read as rows
   * of today:
   * - `copy` from a field to a tag becomes the field's expression (`SURFACE` → `surface`),
   *   and `copy` from `*` to `*` becomes a `copyAll` row.
   * - `constant` becomes a string (`"footway"` → `highway`).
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
        const copyAll: unknown = t.copyAll;
        if (isID === true && source && source !== '*') {
          dict.idField ??= source;
        }

        let item: RapidDataTransform | null = null;
        if (copyAll === true) {
          item = { order: order, copyAll: true };
        } else if (typeof t.value === 'string') {
          item = { order: order, value: t.value };
          if (target) item.target = target;
        } else if (t.function === 'copy' && source) {
          if (source === '*') {
            item = { order: order, copyAll: true };
          } else {
            item = { order: order, value: Expression.fieldReference(source), target: target || source };
          }
        } else if (t.function === 'constant' && target && typeof t.params === 'string') {
          item = { order: order, value: JSON.stringify(t.params), target: target };
        }

        if (item) dict.transforms.push(item);
      }
    }
    return dict;
  }


  /**
   * Returns a row's expression, parsed (once for each text).
   * @param  text - The expression
   * @return The parsed expression
   */
  public expression(text: string): Expression {
    let expr = this._parsed.get(text);
    if (!expr) {
      expr = new Expression(text, { environment: this._environment });
      this._parsed.set(text, expr);
    }
    return expr;
  }


  /**
   * Returns the source fields that the rows read, other than `copyAll` rows.
   * @param  except - A row whose fields to leave out, if any
   * @return The fields
   */
  public fieldsRead(except?: RapidDataTransform): Set<string> {
    const fields = new Set<string>();
    for (const row of this.transforms) {
      if (row === except || row.copyAll || !row.value) continue;
      for (const field of this.expression(row.value).fields) {
        fields.add(field);
      }
    }
    return fields;
  }


  /**
   * Returns the lookup tables that the rows use.
   * @return The tables' IDs
   */
  public tablesUsed(): Set<TableID> {
    const tableIDs = new Set<TableID>();
    for (const row of this.transforms) {
      if (row.copyAll || !row.value) continue;
      for (const tableID of this.expression(row.value).tables) {
        tableIDs.add(tableID);
      }
    }
    return tableIDs;
  }


  /**
   * Returns the tags of a lookup table for a value: what a row's `lookup()` gives.
   * @param  tableID - The table
   * @param  value - The value to look up
   * @return The tags, or `undefined` if the table doesn't have the value
   * @throws Error if there's no such table
   */
  protected _lookup(tableID: TableID, value: unknown): Record<string, string> | undefined {
    const context = this.context;
    const rapid = context.systems.rapid;   // (not in every test)

    const table = this.tableOverrides?.get(tableID) ?? rapid?.tables.get(tableID);
    if (!table) {
      throw new Error(`There is no table "${tableID}"`);
    }
    return table.find(value);
  }


  /**
   * Applies one row to a feature's source values.
   * A value that's empty, `null`, or not a value a tag can have (like a map, for a row with a
   * target) gives no tag. A number becomes its digits, a boolean `yes` or `no`, and a list its
   * values joined by `;`.
   * @param  row - The row
   * @param  source - The feature's source values, which aren't changed
   * @param  read - The fields that the other rows read (for a `copyAll` row), see `fieldsRead`
   * @return What the row gives
   */
  public applyRow(row: RapidDataTransform, source: Record<string, unknown>, read?: Set<string>): RapidTransformResult {
    const tags: Record<string, string> = {};

    if (row.copyAll) {
      const skip = read ?? this.fieldsRead(row);
      for (const [k, v] of Object.entries(source)) {
        if (skip.has(k)) continue;
        const val = tagValue(v);
        if (val !== undefined) tags[k] = val;
      }
      return { tags: tags };
    }

    if (!row.value) return { tags: tags };

    // A row that gives nothing, or fails, where the feature doesn't have a field it names, gives
    // nothing because of that: it isn't an error (the field is `null`, see `Expression.evaluate`).
    const expr = this.expression(row.value);
    const nothing = (error: string): RapidTransformResult => {
      const missing = expr.fields.find(field => !Object.hasOwn(source, field)) ?? error.match(/^No such key: (.+)$/)?.[1];
      return missing ? { tags: tags, missing: missing } : { tags: tags, error: error };
    };

    let result: unknown;
    try {
      result = expr.evaluate(source);
    } catch (err) {
      return nothing(err instanceof Error ? err.message.split('\n')[0] : String(err));
    }

    if (row.target) {
      if (isGroup(result)) {
        return { tags: tags, error: 'gives a group of tags, but the row has a target tag' };
      }
      const val = tagValue(result);
      if (val !== undefined) {
        tags[row.target] = val;
      } else if (result === null) {
        return nothing('');
      }

    } else {
      if (result === null) return nothing('');
      if (!isGroup(result)) {
        return { tags: tags, error: 'gives a value, but the row has no target tag' };
      }
      const entries = (result instanceof Map) ? [...result.entries()] : Object.entries(result);
      for (const [k, v] of entries) {
        const key = (typeof k === 'string') ? k.trim() : '';
        const val = tagValue(v);
        if (key && val !== undefined) tags[key] = val;
      }
    }

    return { tags: tags };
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
    const read = rows.some(row => row.copyAll) ? this.fieldsRead() : undefined;

    for (const row of rows) {
      Object.assign(results, this.applyRow(row, source, read).tags);
    }

    return results;
  }

}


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
