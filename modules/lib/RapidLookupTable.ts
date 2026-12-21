import { TreeStore } from './TreeStore.ts';


/** Properties of a `RapidLookupTable`, in plain JSON types (as kept in `DatabaseSystem`) */
export interface RapidLookupTableProps {
  /** The table's ID: what formulas call it, `lookup(tables.road_types, source.road_type)` */
  id: TableID;
  /** The tags for each value, in the order they were added */
  rows: Record<string, Record<string, string>>;
}


/**
 * A `RapidLookupTable` gives a group of tags for each value of a source field (see
 * `design/transform.md`). A formula uses it by its ID, from the map `tables`:
 * `lookup(tables.road_types, source.road_type)` gives the tags of the feature's `road_type`, so one
 * source value can give several tags (`3` → `highway=footway`, `footway=sidewalk`, `surface=paved`).
 *
 * The user defines tables, and a table may be used by more than one dataset: tables are owned by
 * `RapidSystem`, beside the datasets, and kept in `DatabaseSystem`.
 */
export class RapidLookupTable {

  /** The table's ID */
  public readonly id: TableID;
  /** The tags for each value (a value that's in the table with no tags gives none) */
  public readonly rows: Map<string, Record<string, string>>;


  /**
   * @param id - The table's ID
   * @param rows - The tags for each value, if any
   */
  public constructor(id: TableID, rows: Iterable<[string, Record<string, string>]> = []) {
    this.id = id;
    this.rows = new Map<string, Record<string, string>>(rows);
  }


  /**
   * Returns the key in the table for a source value: the value as text. A number is its digits,
   * so a field that holds `3` finds the row `"3"`.
   * @param  value - A source value, or what an expression gave
   * @return The key, or `undefined` for a value that can't be one (empty, `null`, a list or map)
   */
  public static keyOf(value: unknown): string | undefined {
    let key: string | undefined;
    if (typeof value === 'string') {
      key = value.trim();
    } else if (typeof value === 'number' || typeof value === 'bigint' || typeof value === 'boolean') {
      key = String(value);
    }
    return key || undefined;
  }


  /**
   * Returns the tags for a source value.
   * @param  value - A source value
   * @return The tags (none if the table doesn't have the value), which may not be changed
   */
  public lookup(value: unknown): Record<string, string> {
    return this.find(value) ?? {};
  }


  /**
   * Returns the tags for a source value, if the table has it.
   * @param  value - A source value
   * @return The tags (which may not be changed), or `undefined` if the table doesn't have the value
   */
  public find(value: unknown): Record<string, string> | undefined {
    const key = RapidLookupTable.keyOf(value);
    return (key !== undefined) ? this.rows.get(key) : undefined;
  }


  /**
   * Returns a JSON representation of the table, in plain JSON types.
   * @return The table's properties
   */
  public toJSON(): RapidLookupTableProps {
    const rows: Record<string, Record<string, string>> = {};
    for (const [value, tags] of this.rows) {
      rows[value] = { ...tags };
    }
    return { id: this.id, rows: rows };
  }


  /**
   * Makes a table from its JSON form (see `toJSON`). Values and tags that aren't text are left out.
   * @param  json - The table, in plain JSON types
   * @return A new `RapidLookupTable`, or `null` if the JSON has no ID
   */
  public static fromJSON(json: unknown): RapidLookupTable | null {
    if (!TreeStore.isPlainObject(json)) return null;
    const id = json.id;
    if (typeof id !== 'string' || !id) return null;

    const table = new RapidLookupTable(id);
    const rows = json.rows;
    if (TreeStore.isPlainObject(rows)) {
      for (const [value, tags] of Object.entries(rows)) {
        if (!TreeStore.isPlainObject(tags)) continue;
        const clean: Record<string, string> = {};
        for (const [k, v] of Object.entries(tags)) {
          if (typeof v === 'string' && k) clean[k] = v;
        }
        table.rows.set(value, clean);
      }
    }
    return table;
  }
}
