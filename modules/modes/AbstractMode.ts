import { EventEmitter } from 'tseep/lib/ee-safe';

import type { AbstractData } from '../data/AbstractData.ts';
import type { AbstractOperation } from '../operations/AbstractOperation.ts';
import type { Context } from '../Context.ts';
import type { OsmTags } from '../data/types.ts';


/**
 * "Modes" are editing tasks that the user are allowed to perform.
 * Each mode is exclusive, i.e only one mode should be active at a time.
 *
 * `AbstractMode` is the base class from which all modes inherit.
 * All modes are event emitters.
 *
 * Properties available:
 * -  `id` (or `modeID`) - String identifier for the mode (e.g. 'browse')
 * -  `active`           - `true` if the mode is active, `false` if not.
 * -  `operations`       - Array of operations allowed on the right-click edit menu
 * -  `selectedIDs`      - The data IDs of the selected data (see `design/data-ids.md`)
 * -  `selectedData`     - `Map<DataID, AbstractData>` of the selected data, looked up by data ID
 * -  `selectionBefore`  - The data IDs that were selected before the mode's work started
 * -  `interactiveSpatialIDs` - The spatial IDs the pointer can reach in this mode, `null` for all
 */
export class AbstractMode extends EventEmitter {

  /** Unique string identifier for this mode (e.g. 'browse', 'select') */
  public id: ModeID;
  /** Global shared application context */
  public context: Context;
  /** Operations allowed in this mode; shown in the right-click edit menu */
  public operations: AbstractOperation[];
  /**
   * The spatial IDs whose features the pointer can hover and click in this mode, or `null` for all
   * of them. A mode that only works on OSM (drawing, dragging a node) says `['osm']`, so the scene
   * skips the Rapid, photo and QA features drawn over the OSM ones (see `design/scene.md`).
   */
  public interactiveSpatialIDs: ReadonlySet<SpatialID> | null;

  /** Whether this mode is currently active */
  protected _active: boolean;
  /** Data IDs of the currently selected data */
  protected _selectedIDs: DataID[];


  /**
   * @param  context - Global shared application context
   */
  public constructor(context: Context) {
    super();
    this.id = '';
    this.context = context;

    this._active = false;
    this._selectedIDs = [];
    this.operations = [];
    this.interactiveSpatialIDs = null;
  }


  /**
   * Every mode should have an `enter` function to peform any necessary setup tasks
   * @param  options - Optional object of options passed to the mode
   * @return `true` if mode could be entered, `false` if not
   */
  public enter(options?: object): boolean {
    this._active = true;
    return true;
  }


  /**
   * Every mode should have a `exit` function to perform any necessary teardown tasks
   */
  public exit(): void {
    this._active = false;
  }


  /**
   * Unique string to identify this Mode.
   * @return  This mode's unique ID
   * @readonly
   */
  public get modeID(): ModeID {
    return this.id;
  }


  /**
   * Whether the mode is active
   * @return  `true` if this mode is currently active
   * @readonly
   */
  public get active(): boolean {
    return this._active;
  }


  /**
   * Map of currently selected data elements, keyed by their `DataID`.
   * Each one is looked up by its data ID (`SpatialSystem.getData`), so it's always the current
   * version. Data that can't be found right now is left out.
   * @return  Map of selected data
   * @readonly
   */
  public get selectedData(): Map<DataID, AbstractData> {
    const spatial = this.context.systems.spatial!;

    const result = new Map<DataID, AbstractData>();
    for (const dataID of this._selectedIDs) {
      const datum = spatial.getData(dataID);
      if (datum) result.set(dataID, datum);
    }
    return result;
  }


  /**
   * Array of currently selected data IDs
   * @return  Array of selected `DataID`s (a copy)
   * @readonly
   */
  public get selectedIDs(): DataID[] {
    return [...this._selectedIDs];
  }


  /**
   * What was selected before the work this mode is doing started. Undo while that work is in
   * progress throws it away and selects this. Most modes work on what they have selected; a mode
   * that selects something else while it works (dragging a node) overrides this.
   * @return  Array of `DataID`s (a copy)
   * @readonly
   */
  public get selectionBefore(): DataID[] {
    return this.selectedIDs;
  }


  /**
   * Returns the tags for a feature that this mode is about to make: the mode's own, and the level or
   * layer that the user is working on, if the map shows only one (see `FilterSystem.newFeatureTags`).
   * @param tags - The mode's own tags
   * @return The tags to start the new feature with
   */
  protected _newFeatureTags(tags: OsmTags): OsmTags {
    const context = this.context;
    const filters = context.systems.filters;   // optional

    return { ...filters?.newFeatureTags(), ...tags };
  }

}
