import { AbstractSystem } from './AbstractSystem.ts';
import { Difference, Edit, Graph, SessionDifference } from '../lib/index.ts';
import { easeLinear } from 'd3-ease';
import { Extent } from '../geo/Extent.ts';
import { geoScaleToZoom } from '../geo/geo.ts';
import { isStableDataID } from '../data/dataID.ts';
import { OsmEntity, createOsmEntity } from '../data/index.ts';
import { projWgs84ToWorld } from '../geo/proj.ts';
import { select } from 'd3-selection';
import { UiLoading } from '../ui/UiLoading.ts';
import { utilObjectOmit } from '../util/object.ts';

import type { Context } from '../Context.ts';
import type { Action } from '../actions/types.ts';
import type { BBox } from 'rbush';
import type { DatabaseSystem } from './DatabaseSystem.ts';
import type { EditProps, EditSources, LegacyEditSelection } from '../lib/Edit.ts';
import type { OsmEntityProps, OsmNode, OsmTags, OsmWay, Segment } from '../data/types.ts';
import type { ParsedElement } from '../data/parsers/types.ts';
import type { SpatialItem } from './SpatialSystem.ts';
import type { Tile, TransformProps, Vec2 } from '../geo/types.ts';


/** How often (ms) the active tab refreshes its session's liveness heartbeat while open. */
const SESSION_HEARTBEAT_MS = 20000;
/**
 * How recent (ms) a session's heartbeat must be to count as "in use" by a live tab.
 * A few times the heartbeat interval, so a single missed beat doesn't flag a session as free.
 */
const SESSION_LIVE_MS = 60000;
/**
 * How long (ms) after an upload started the server may still be working on it.
 * Matches `OsmService`'s upload timeout.
 */
const UPLOAD_PENDING_MS = 5 * 60 * 1000;
/** How long (ms) startup waits for the OSM API to say whether an interrupted upload went through. */
const UPLOAD_CHECK_MS = 10000;
/**
 * `mergeAsync` merges as many entities in a task as recent slices say fit in what's left of the
 * tick, within these many milliseconds. (A tile's merge took 40 to 90 ms on a Surface Pro 4 in one
 * task, a long tick of its own.)
 */
const MERGE_SLICE_MIN_MS = 4;
const MERGE_SLICE_MAX_MS = 12;
/** The fewest and the most entities in a slice of `mergeAsync` */
const MERGE_SLICE_MIN = 64;
const MERGE_SLICE_MAX = 4000;
/** The spatial cache of the tiles whose downloaded data has been merged (see `mergeAsync`, `isDataMergedAt`) */
const MERGED_TILES = 'editor_base-tiles';


/**
 * Whether two boxes overlap (touching counts), as RBush tests them.
 * @param a - A box
 * @param b - Another box
 * @return `true` if they overlap
 */
function boxesIntersect(a: BBox, b: BBox): boolean {
  return a.minX <= b.maxX && a.minY <= b.maxY && a.maxX >= b.minX && a.maxY >= b.minY;
}

/**
 * Converts a WGS84 extent to a box in world coordinates (where y grows southward).
 * @param extent - The extent (WGS84 lon/lat)
 * @return The box
 */
function worldBox(extent: Extent): BBox {
  const bb = extent.bbox();
  const [ax, ay] = projWgs84ToWorld([bb.minX, bb.minY]);
  const [bx, by] = projWgs84ToWorld([bb.maxX, bb.maxY]);
  return {
    minX: Math.min(ax, bx), minY: Math.min(ay, by),
    maxX: Math.max(ax, bx), maxY: Math.max(ay, by)
  };
}


/** Saved checkpoint state */
interface Checkpoint {
  /** Shallow copy of history at checkpoint time */
  history: Edit[];
  /** Index at checkpoint time */
  index: number;
}

/**
 * What a change event last compared against, so the next one can compare from there
 * without keeping a copy of the graph.
 * The entity an ID had then is `values.get(id)` if `values` has it, else `from.hasEntity(id)`.
 */
interface EmitState {
  /** A frozen graph that holds the emitted entities for every ID not in `values` */
  from: Graph;
  /** The emitted entities that `from` doesn't hold */
  values: Map<EntityID, OsmEntity | undefined>;
}

/** Changes summary returned by changes() */
export interface ChangesSummary {
  /** Newly created entities */
  created: OsmEntity[];
  /** Modified entities */
  modified: OsmEntity[];
  /** Deleted entities */
  deleted: OsmEntity[];
}

/** Backup JSON structure */
interface BackupJSON {
  version: number;
  entities: unknown[];
  /** v4: the OSM version each edited entity (and its child nodes and parent ways) was edited from */
  baseVersions?: Record<EntityID, number>;
  /** v3: copies of those entities as they were before any edits */
  baseEntities?: unknown[];
  stack: unknown[];
  nextIDs: Record<string, number>;
  index: number;
  timestamp: number;
}

/** A geographic bounding box for a session's edits (`[minX, minY, maxX, maxY]` in wgs84). */
export interface SessionBBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** Lightweight metadata computed from a backup, used to describe a session in the restore UI. */
export interface SessionMetadata {
  /** Number of edits applied in the session (the backup's current index). */
  editCount: number;
  /** Bounding box of the session's edits, if any locations were found. */
  bbox?: SessionBBox;
  /** A short list of the most common feature tag keys (e.g. `['building', 'highway']`). */
  summary: string[];
}

/**
 * A stored editing session, persisted to the `DatabaseSystem` 'sessions' store.
 * The `data` payload is the structured backup object (not a JSON string) so it can be
 * written via IndexedDB structured clone without an expensive `JSON.stringify` on the hot path.
 */
export interface SessionRecord {
  /** Unique session id (a `crypto.randomUUID`, or the legacy backup key for a localStorage session). */
  id: SessionID;
  /** The `window.location.origin` this session belongs to. */
  origin: string;
  /**
   * The OSM API the edits were made on (`osm.apiroot`). Only sessions made on the API we're connected
   * to are offered: entity IDs and versions mean different features on another API (e.g. dev and live).
   * Absent for sessions saved before November 2026, which are offered on any API.
   */
  apiURL?: string;
  /** When the session was first created (ms since epoch). */
  createdAt: number;
  /** When the session was last written (ms since epoch); `0` if unknown (legacy). */
  updatedAt: number;
  /**
   * When the active tab last proved this session is still open ("liveness" heartbeat, ms since
   * epoch). Refreshed on every backup and by a periodic timer while the tab is open. A session
   * whose `heartbeatAt` is recent is considered in use by a live tab and is not offered for restore
   * in *other* tabs. Absent/`0` for legacy localStorage sessions.
   */
  heartbeatAt?: number;
  /** Number of edits applied in the session. */
  editCount: number;
  /** Bounding box of the session's edits (`undefined` if no locations were found). */
  bbox?: SessionBBox;
  /** A short list of the most common feature tag keys, for the restore UI. */
  summary: string[];
  /** The backup schema version of `data` (currently 4). */
  backupVersion: number;
  /** `true` for a synthetic record backed by the legacy localStorage key (not yet upgraded to IDB). */
  legacy?: boolean;
  /** The structured backup object. */
  data: BackupJSON;
  /**
   * Set while the session's edits are being uploaded. If the tab closes before the upload finishes,
   * the next tab asks the OSM API whether it went through, instead of offering edits that may already
   * be on OSM (iD#5200). See `design/uploader-system.md`.
   */
  upload?: SessionUpload;
}

/** An upload of a session's edits (see `SessionRecord.upload`). */
export interface SessionUpload {
  /** The changeset the edits are uploaded to */
  changesetID: string;
  /** The OSM API they are uploaded to */
  apiURL: string;
  /** When the upload started (ms since epoch) */
  startedAt: number;
}

/**
 * What one edit changed against the edit before it, for backups. `toBackup` computes it once per
 * edit and keeps it, so a backup doesn't copy the whole history again.
 */
interface BackupChanges {
  /** The graph of the edit before, which these changes were computed against */
  previous: Graph;
  /** The value of `EditSystem._backupGeneration` when these were computed */
  generation: number;
  /** Keys of the entities the edit changed (e.g. 'n1v1') */
  modified: string[];
  /** Copies of those entities, in the same order */
  copies: EntityCopy[];
  /** IDs of the entities the edit deleted */
  deleted: EntityID[];
  /** IDs of the entities the edit put back as they are in base */
  reverted: EntityID[];
  /** Every ID above, and the child nodes of the ways the edit changed */
  relatedIDs: EntityID[];
}

/** Entity copy - as bag of properties */
interface EntityCopy {
  /** Unique identifier for this data element */
  id: string;
  /** String describing what kind of data element this is (e.g. 'node', 'way', 'relation') */
  type?: string;
  /** OSM tags as key-value string pairs */
  tags?: OsmTags;
  /** Internal version number, used to detect changes */
  v?: number;
  /** OSM visibility attribute - objects with visible=false are considered deleted */
  visible?: boolean;
  /** OSM version attribute, used for conflict detection */
  version?: number;
  /** OSM user who last edited this entity */
  user?: string;
  /** OSM changeset ID */
  changeset?: string;
  /** Timestamp of last edit */
  timestamp?: string;
  /** Location (if an OsmNode) */
  loc?: Vec2;
  /** Nodes (if an OsmWay) */
  nodes?: string[];
  /** Members (if an OsmRelation) */
  members?: Array<{ id: string }>;
  /** Allow extra properties */
  [key: string]: unknown;
}


/**
 * `EditSystem` maintains the history of user edits.
 * (This used to be called 'history', but that word means something else in browsers)
 *
 * This system maintains a Base Graph, a stack of Edit history, and a `staging` Edit.
 *
 * The Base Graph contains the base map state - all map entities that have been loaded
 *   and what they look like before any edits have occurred.
 * As more map is loaded, more map features get merged into the Base Graph.
 *
 * Each entry in the history stack is an `Edit`.  An Edit contains:
 *  - `graph` - Graph at the time of the Edit
 *  - `props` - plain JSON describing the Edit (see `EditProps`), which may include:
 *    - `type`        - what kind of edit it is, for edits that aren't classic OSM edits
 *    - `stringID`    - undo/redo label, translated when shown. e.g. "Started a Line".
 *    - `selection`   - what's selected after the Edit, by layer (redo restores it)
 *    - `selectionBefore` - what was selected before the Edit, by layer (undo restores it)
 *    - `extent`      - where the change is (undo and redo show it)
 *    - `sources`     - sources being used to make the Edit (imagery, photos, data)
 *    - `transform`   - map transform at the time of the Edit
 *    - other props of the system that made the Edit (e.g. which feature the user ignored)
 *
 * Special named Edits:
 *  - `base` - The initial Edit, `history[0]`.
 *     The `base` Edit contains the Base Graph and nothing else.
 *  - `stable` - The latest accepted Edit, `history[index]`.
 *     The `stable` Edit is suitable for validation, backups, saving.
 *  - `staging` - A work-in-progress Edit, not yet added to the history.
 *     The `staging` Edit is used throughout the application to determine the current map state.
 *
 *  The history might look like this:
 *  ```
 *   `base`           …undo    `stable`   redo…
 *  [ Edit0 --> … --> Edit1 --> Edit2 --> Edit3 ]
 *                                 \
 *                                  \-->  EditN
 *                                       `staging` (WIP after `stable`)
 * ```
 * Code elsewhere in the application can use these methods to make edits and manipulate the history:
 * - `perform(action)` - This performs a bit of work.  Perform accepts a varible number of
 *      "action" arguments. Actions are functions that accept a Graph and return a modified Graph.
 *      All work is performed against the `staging` edit.
 * - `revert()` - This reverts all work in progress by replacing `staging` with a fresh copy of `stable`.
 * - `commit(options)` - This accepts the `staging` work-in-progress edit by adding
 *      it to the end of the history (removing any forward redo history, if any)
 *      Commit accepts the Edit's props, including a `stringID` (e.g. "Started a line") to say what the edit does.
 * - `commitAppend(options)` - This is just like `commit` but instead of
 *      adding `staging` after `stable`, `staging` replaces `stable`.
 * - `animateAndCommitAsync(action, options)` - Performs one action as a short animation, then commits
 *      it. Anything that changes the edits meanwhile commits it first, so it's always its own edit.
 * - `undo()` - Move the `stable` index back to the previous Edit (or `_index = 0`).
 * - `redo()` - Move the `stable` index forward to the next Edit (if any).
 *      Past the newest Edit, one more redo returns the user to where they were before undoing.
 * - `setCheckpoint(checkpointID)` - Save `history` and `index` as a checkpoint to return to later.
 * - `restoreCheckpoint(checkpointID)` - Restore `history` and `index` identified by checkpointID.
 *
 * Code can also wrap calls in a "transaction", which will prevent change events from being emitted.
 * - `beginTransaction()` - Prevents `stagingchange` and `stablechange` events from being emitted.
 * - `endTransaction()` - Marks transaction as complete.  Any `stagingchange` and `stablechange`
 *      events will be emitted that cover the difference from the beginning -> end of the transaction.
 *
 * Graphs in the history are frozen, and each keeps a journal of what it changed, so the events
 *  compare only the IDs that may have changed (see design/graph-geometry.md).
 *
 * Merged data goes into the base graph (`rebase`). Stable and staging catch up with it at once
 *  (`graph.syncWithBase()`), and so does any other graph from the history when it becomes current.
 *  A schema change that changes what counts as an area is caught up with the same way.
 *
 * OSM spatial indexes: `editor_base` holds every base entity, and `editor_stable` / `editor_staging` are
 *  local indexes of what those graphs have their own version or shape of. `entitiesInBox()` and
 *  `segmentsInBox()` search them for any graph of the lineage. Each index is updated before the event
 *  for its graph fires.
 *
 * Events available:
 * - 'stagingchange' - Fires on every edit performed (i.e. when `staging` changes),
 *      Receives Difference between old `staging` Graph and new `staging` Graph.
 *      Staging's geometry is current when it fires.
 * - 'stablechange' - Fires only when the history actually changes (i.e. when `stable` changes)
 *      Receives Difference between old `stable` Graph and new `stable` Graph.
 * - 'historyjump' - Fires on undo/redo/restore.  This is for situations when we may need to
 *      jump the user to a different part of the map and restore a different selection.
 *      Receives `prevIndex` and `currIndex`
 * - 'returnview' - Fires when redo takes the user back to where they were before they started
 *      undoing (see `returnEdit`).  Receives the return Edit, with its `transform` and `selectionAfter`.
 * - 'merge'  - Fires when new base entities are merged into the base graph.
 *      Receives the IDs on the merged tile, plus the IDs whose shape changed because of it, and
 *      the tile, if they're a slice of one (`mergeAsync` merges a tile's data a slice at a time).
 * - 'tilemerged' - Fires when all of a tile's data has been merged (`mergeAsync`), after the tile
 *      is recorded for `isDataMergedAt`. Receives the tile, and the IDs that its slices' `merge`
 *      events had. For code that should look at a tile's data only once it's all here.
 * - 'backupstatuschange' - Fires when backup status changes, receives `true` if ok, `false` if failed
 *
 * Backups (v4) save each edit's props and changed entities, and the OSM version that every base entity
 * was edited from. Restoring fetches those versions from the OSM API, so it needs a network.
 *
 * See `design/edit-system.md` for the design behind this system and where it's heading.
 */
export class EditSystem extends AbstractSystem {

  /** Whether there are restorable sessions and we are waiting on the user to decide */
  protected _canRestoreBackup: boolean;
  /**
   * Whether the history's backup was cleared because its edits were uploaded or thrown away (see
   * `clearBackup`). Until the reset that follows, the history isn't work to keep, so it isn't backed up.
   */
  protected _isBackupCleared: boolean;
  /** The id of the active editing session, minted lazily on first backup (see `_saveSessionAsync`) */
  protected _sessionID: SessionID | null;
  /**
   * The last `SessionRecord` written for the active session, cached so the liveness heartbeat can
   * re-write it (with a fresh `heartbeatAt`) without a read — avoiding a read-modify-write race
   * with `immediateBackup`.
   */
  protected _activeSession: SessionRecord | null;
  /** The session kept live while the walkthrough resets the editor (see `holdSession`) */
  protected _heldSessionID: SessionID | null;
  /** The held session's record, which the liveness heartbeat re-writes while it's held */
  protected _heldSession: SessionRecord | null;
  /** Whether the periodic liveness heartbeat has been started (idempotency guard) */
  protected _heartbeatStarted: boolean;
  /** Fallback interval handle when no `SchedulerSystem` is available */
  protected _heartbeatHandle: ReturnType<typeof globalThis.setInterval> | null;
  /** Sessions whose upload the server may still be working on, so they aren't offered yet */
  protected _pendingUploadIDs: Set<SessionID>;
  /** Whether there are unsaved edits relative to the last stable state */
  protected _hasWorkInProgress: boolean;

  /** The stack of committed edits; `_history[0]` is always the `base` Edit */
  protected _history: Edit[];
  /** Index into `_history` pointing to the current `stable` Edit */
  protected _index: number;
  /** The work-in-progress Edit that accumulates changes before they are committed */
  protected _staging: Edit;
  /**
   * Where the user was when they first undid away from the newest edit, offered as one more redo.
   * It's never in the history: it isn't backed up and can't discard the redo stack.
   */
  protected _returnEdit: Edit | null;

  /** Named snapshots of `_history` and `_index` that can be restored */
  protected _checkpoints: Map<CheckpointID, Checkpoint>;
  /** Whether an animated map transition is in progress (suppresses backup writes) */
  protected _inTransition: boolean;
  /** Whether a transaction is open (suppresses intermediate change events) */
  protected _inTransaction: boolean;
  /** Per-cache tracking of which segment box ids belong to each way, so they can be removed later */
  protected _osmSegmentIDs: Map<SpatialID, Map<EntityID, EntityID[]>>;
  /** What each local index reflects: a snapshot of stable or staging when it was last synced */
  protected _localSnapshots: Map<SpatialID, Graph>;

  /** Whether the most recent backup write succeeded */
  protected _backupStatus: boolean;
  /** What each edit changed, kept for backups (see `BackupChanges`) */
  protected _backupChanges: WeakMap<Edit, BackupChanges>;
  /** Bumped when a merge changes edits that were already made, so their `BackupChanges` are computed again */
  protected _backupGeneration: number;
  /** Bumped on a reset, so that what `mergeAsync` had left to merge is dropped */
  protected _mergeGeneration: number;
  /** The merged tile that the last place asked about was on (see `isDataMergedAt`): the next one is mostly on it too */
  protected _lastMergedTile: BBox | null;
  /** What `mergeAsync` expects merging an entity to cost (ms), from its recent slices */
  protected _mergeMsEach: number;
  /** Cache key used to detect when `stable` has changed and a new backup is needed */
  protected _stableKey: string | null;
  /** What the last `stablechange` event compared against, see `EmitState` */
  protected _emittedStable: EmitState;
  /** IDs that may differ between the last emitted stable state and `stable` */
  protected _stableCandidates: Set<EntityID>;
  /** Cache key used to detect when `staging` has changed */
  protected _stagingKey: string | null;
  /** What the last `stagingchange` event compared against, see `EmitState` */
  protected _emittedStaging: EmitState;
  /** IDs that may differ between the last emitted staging state and `staging` */
  protected _stagingCandidates: Set<EntityID>;
  /** The difference from `base` to `stable`: all of the user's edits */
  protected _fullDifference: SessionDifference;
  /** The schema's `areaGeneration` that the shapes were last checked against */
  protected _areaGeneration: number;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super(context);

    this.id = 'editor';     // was 'history'
    this.requiredDependencies = new Set<SystemID>(['spatial', 'storage']);
    this.optionalDependencies = new Set<SystemID>(['database', 'gfx', 'imagery', 'photos', 'scheduler', 'schema']);

    this._canRestoreBackup = false;
    this._isBackupCleared = false;
    this._sessionID = null;
    this._activeSession = null;
    this._heldSessionID = null;
    this._heldSession = null;
    this._heartbeatStarted = false;
    this._heartbeatHandle = null;
    this._pendingUploadIDs = new Set<SessionID>();
    this._hasWorkInProgress = false;

    this._history = [];
    this._index = 0;
    this._staging = null!;
    this._returnEdit = null;

    this._checkpoints = new Map<CheckpointID, Checkpoint>();
    this._inTransition = false;
    this._inTransaction = false;
    this._osmSegmentIDs = new Map();
    this._localSnapshots = new Map();

    this._backupStatus = true;
    this._backupChanges = new WeakMap<Edit, BackupChanges>();
    this._backupGeneration = 0;
    this._mergeGeneration = 0;
    this._lastMergedTile = null;
    this._mergeMsEach = 0.02;
    this._stableKey = null;
    this._emittedStable = null!;
    this._stableCandidates = new Set<EntityID>();
    this._stagingKey = null;
    this._emittedStaging = null!;
    this._stagingCandidates = new Set<EntityID>();
    this._fullDifference = null!;
    this._areaGeneration = 0;

    // Make sure the event handlers have `this` bound correctly
    this.immediateBackup = this.immediateBackup.bind(this);
    this.deferredBackup = this.deferredBackup.bind(this);
    this._checkAreas = this._checkAreas.bind(this);
  }


  /**
   * Called after all core objects have been constructed.
   * @return Promise resolved when this component has completed initialization
   */
  public initAsync(): Promise<void> {
    if (this._initPromise) return this._initPromise;

    const context = this.context;
    const database = context.systems.database;   // optional
    const schema = context.systems.schema;       // optional
    const spatial = context.systems.spatial!;
    const storage = context.systems.storage!;

    return this._initPromise = super.initAsync()
      .then(() => {
        const prerequisites = [
          database?.initAsync(),
          spatial.initAsync(),
          storage.initAsync()
        ];
        return Promise.all(prerequisites.filter(Boolean) as Promise<void>[]);
      })
      .then(async () => {
        this._reset();

        // Bare data IDs are OSM entities, and their current version is in the staging graph.
        // (The OSM spatial caches hold the base, and local indexes of what stable and staging changed, see `entitiesInBox`.)
        spatial.registerResolver('osm', entityID => this._staging.graph.hasEntity(entityID));

        // A schema change can change which ways are areas.
        schema?.on('schemachange', this._checkAreas);

        const isTestEnvironment = (!('window' in globalThis)) || ('assert' in globalThis) || ('expect' in globalThis);
        if (isTestEnvironment) return;

        // Setup event handlers..
        // On unload, flush a final backup so the latest edits are persisted.
        // (IndexedDB writes are async and may not complete during unload, but the debounced
        //  writes during editing mean the last write is usually already persisted.)
        window.addEventListener('beforeunload', (e: BeforeUnloadEvent) => {
          if (this.hasWork()) {  // user did something worth keeping
            e.preventDefault();
            this.immediateBackup();
            return (e.returnValue = '');  // show browser prompt
          }
        });

        // A reload marks the page as gone on `pagehide`, so the next page knows that the session
        // this tab owned is still its own (see `_forgetCopiedSession`).
        this._forgetCopiedSession();
        window.addEventListener('pagehide', () => this._markPageHidden(true));
        window.addEventListener('pageshow', (e: PageTransitionEvent) => {
          if (e.persisted) this._markPageHidden(false);   // back from the back/forward cache, still open
        });

        // Detect whether there are any restorable sessions from a previous visit.
        // (Multiple concurrent sessions are supported now — the restore UI lists them via
        //  `listRestorableSessionsAsync`. Here we just decide whether to offer a restore at all.)
        // Sessions on any OSM API count: a host's preauthenticated connection may switch the API after
        // systems init. `startAsync` checks again with the API settled.
        this._canRestoreBackup = await this._hasRestorableSessionsAsync(true);
      });
  }


  /**
   * Called after all core objects have been initialized.
   * @return Promise resolved when this component has completed startup
   */
  public startAsync(): Promise<void> {
    if (this._startPromise) return this._startPromise;

    this._startHeartbeat();

    // Only look closer if there are sessions on any OSM API (see `initAsync`)
    return this._startPromise = super.startAsync()
      .then(() => {
        if (!this._canRestoreBackup) return;
        return this.findRestorableSessionsAsync().then(() => {});
      });
  }


  /**
   * Looks for sessions to offer for restore on the OSM API we're connected to now, and returns whether
   * there are any (also `canRestoreBackup`). Interrupted uploads made on this API are settled first.
   * Startup calls this, and so does the source switcher after changing the API: a session is only
   * offered on the API it was made on, and startup is always on the live API.
   * @return Promise resolved with `true` if there are sessions to offer
   */
  public async findRestorableSessionsAsync(): Promise<boolean> {
    const context = this.context;
    const osm = context.services.osm;   // optional

    // (Services are initialized, but not started, when systems start.)
    await osm?.initAsync();
    await this._settleUploadsAsync();
    this._canRestoreBackup = await this._hasRestorableSessionsAsync();
    return this._canRestoreBackup;
  }


  /**
   * Called after completing an edit session to reset any internal state
   * @return Promise resolved when this component has completed resetting
   */
  public resetAsync(): Promise<void> {
    const prevIndex = this._index;
    this._reset();

    // Emit all events
    this.emit('stagingchange', this._fullDifference);  // will be an empty Difference (this is ok)
    this.emit('stablechange', this._fullDifference);
    this.emit('historyjump', prevIndex, this._index);
    this.emit('backupstatuschange', this._backupStatus);  // emit `true` to clear any previous errors

    return Promise.resolve();
  }


  /**
   * Interrupt any in-progress edit transition.
   * No-op when there is no DOM (headless / CLI / unit tests).
   */
  protected _interruptTransition(): void {
    if (globalThis.document) {
      select(document).interrupt('editTransition');
    }
  }


  /**
   * Internal reset of all stored data
   */
  protected _reset(): void {
    // Cancel any in-progress d3 transition (only when a DOM is present — headless/CLI has none).
    this._interruptTransition();
    this.context.systems.scheduler?.cancel('edit-backup');

    // Create a new Base Graph / Base Edit.
    const baseGraph = new Graph(this.context);
    const base = new Edit(this.context, baseGraph);
    this._mergeGeneration++;    // (what `mergeAsync` has left was for the old base)
    this._lastMergedTile = null;
    this._history = [ base ];
    this._index = 0;

    // Create a work-in-progress Edit derived from the base edit.
    const currGraph = new Graph(baseGraph);
    const staging = new Edit(this.context, currGraph);
    this._staging = staging;
    this._hasWorkInProgress = false;
    this._returnEdit = null;

    // Clear the spatial caches. The local indexes start out reflecting the (empty) base.
    const spatial = this.context.systems.spatial!;
    spatial.clearMatching(id => id.startsWith('editor_'));
    this._osmSegmentIDs = new Map();
    this._localSnapshots = new Map([
      ['editor_stable', new Graph(baseGraph)],
      ['editor_staging', new Graph(baseGraph)]
    ]);

    this._stableKey = baseGraph.key;
    this._emittedStable = { from: baseGraph, values: new Map() };
    this._stableCandidates.clear();
    this._stagingKey = currGraph.key;
    this._emittedStaging = { from: baseGraph, values: new Map() };
    this._stagingCandidates.clear();
    this._fullDifference = new SessionDifference(baseGraph, baseGraph);

    this._backupStatus = true;
    this._isBackupCleared = false;
    this._sessionID = null;
    this._activeSession = null;
    this._checkpoints.clear();
    this._inTransition = false;
    this._inTransaction = false;
  }


  /**
   * The `base` edit is the initial edit in the history.  It contains the Base Graph.
   * It will not contain any actual user edits, sources, label.
   * @return The initial Edit containing the Base Graph
   */
  public get base(): Edit {
    return this._history[0];
  }

  /**
   * The `stable` edit is the latest accepted edit in the history, as indicated by `_index`.
   * The `stable` edit is suitable for validation or backups.
   * Before the user edits anything, `_index === 0`, so the `stable === base`.
   * Note that "future" redo history can continue past the `stable` edit, if the user has undone.
   * @return The latest accepted Edit in the history
   */
  public get stable(): Edit {
    return this._history[this._index];
  }

  /**
   * The `staging` edit will be a placeholder work-in-progress edit in the chain immediately
   * following the `stable` edit.  The user may be drawing a feature or editing tags.
   * The `staging` edit has not been added to the history yet.
   * @return The `staging` work-in-progress Edit
   */
  public get staging(): Edit {
    return this._staging;
  }

  /**
   * A shallow copy of the history.
   * @return A shallow copy of the history
   */
  public get history(): Edit[] {
    return this._history.slice();
  }

  /**
   * Index pointing to the current `stable` Edit
   * @return Index pointing to the current `stable` Edit
   */
  public get index(): number {
    return this._index;
  }

  /**
   * Is there work in progress in the `staging` edit?
   * @return `true` if there is work in progress in the `staging` edit.
   */
  public get hasWorkInProgress(): boolean {
    return this._hasWorkInProgress;
  }


  /**
   * This performs a bit of work.  Perform accepts a variable number of "action" arguments.
   * "Actions" are functions that accept a Graph and return a modified Graph.
   * All work is performed against the `staging` work-in-progress edit.
   * If multiple functions are passed, they will be performed in order,
   *   and an `stagingchange` event will be emitted after they have all completed.
   * @param args - Variable number of Action functions to peform
   * @return Difference between before and after of `staging` Edit
   */
  public perform(...args: Action[]): Difference | undefined {
    this._interruptTransition();    // complete any transition already in progress
    this._perform(args, 1);
    return this._emitChanges();   // only one place in the code uses this return - split operation?
  }


  /**
   * Performs a single Action as an animation, then commits it as its own edit.
   * If the Action is marked as being "transitionable", run it multiple times with
   *   eased time parameter from 0..1 to create a smooth transition effect.
   * If the Action is not marked as being "transitionable", or in a transaction (nobody sees it),
   *   or without a DOM, just run it one time with `time = 1` and commit.
   * Anything that changes the edits while it animates (`perform`, `commit`, `undo`, …) finishes it
   *   first: the last frame is performed and committed before that runs, so the action is always its
   *   own edit. That's why this commits, and the caller doesn't: a promise settles later, after
   *   whatever interrupted it has already run.
   *
   * @param action - single Action function to perform
   * @param props - Props describing the Edit, as for `commit()`
   * @return Promise fulfilled when the action is committed
   * @throws Rejects if `action` isn't a function, or if a frame of it throws (nothing is committed then)
   */
  public animateAndCommitAsync<P extends EditProps = EditProps>(action: Action, props: P): Promise<void> {
    this._interruptTransition();    // complete any transition already in progress

    if (typeof action !== 'function') {
      return Promise.reject();
    }

    // No animation when headless (no DOM), or in a transaction
    if (!action.transitionable || this._inTransaction || !globalThis.document) {
      this.perform(action);
      this.commit(props);
      return Promise.resolve();
    }

    const DURATION = 150;

    return new Promise((resolve, reject) => {
      let done = false;

      // Perform one frame. If the action throws, the transition is over: without this,
      // `_inTransition` would stay set (no more backups) and the promise would never settle.
      const performFrame = (t: number): boolean => {
        try {
          this._replaceStaging();
          this._perform([action], t);
          this._emitChanges();
          return true;
        } catch (err) {
          done = true;
          this._inTransition = false;
          // Staging went back to `stable` before the action threw: emit that, so the indexes and
          // shapes don't stay at the previous frame.
          try {
            this._emitChanges();
          } catch (emitErr) {
            console.error(emitErr);  // eslint-disable-line no-console
          }
          reject(err);
          return false;
        }
      };

      // Perform the last frame and commit, once: at the end, or when something interrupts it.
      // (An interrupt before the transition starts is a 'cancel'.)
      const finish = (): void => {
        if (done) return;
        if (!performFrame(1)) return;
        done = true;
        this._inTransition = false;
        this.commit(props);
        resolve();
      };

      this._inTransition = true;
      select(document)
        .transition('editTransition')
        .duration(DURATION)
        .ease(easeLinear)
        .tween('edit.tween', () => {
          return (t: number) => {
            if (done) return;
            if (t === 1) {
              finish();
            } else {
              performFrame(t);
            }
          };
        })
        .on('start', () => {
          if (!done) performFrame(0);
        })
        .on('end interrupt cancel', finish);
    });
  }


  /**
   * This reverts the `staging` work-in-progress by replacing `staging` with a fresh copy of `stable`.
   * (It's more like what `git reset --hard` does, but we can't call it "reset")
   * @return  The difference produced by reverting, or `undefined` if there was no work in progress
   */
  public revert(): Difference | undefined {
    if (!this._hasWorkInProgress) return;

    this._interruptTransition();    // complete any transition already in progress
    this._replaceStaging();
    return this._emitChanges();
  }


  /**
   * This finalizes the `staging` work-in-progress edit.
   * (It's somewhat like what `git commit` does.)
   *  - Set the label, sources, and other edit props
   *  - Add the `staging` edit to the end of the history (at this point `staging` becomes `stable`)
   *  - Finally, create a new empty `staging` work-in-progress Edit
   *
   * Before calling `commit()`:
   * ```
   *   `base`           …undo    `stable`   redo…
   *  [ Edit0 --> … --> Edit1 --> Edit2 --> Edit3 ]
   *                                 \
   *                                  \-->  EditN0
   *                                       `staging` (WIP after Edit2)
   * ```
   * After calling `commit()`:
   * ```
   *   `base`                     …undo    `stable`
   *  [ Edit0 --> … --> Edit1 --> Edit2 --> EditN0 ]
   *                                           \
   *                                            \-->  EditN1
   *                                                 `staging` (WIP after EditN0)
   * ```
   * @param props - Props describing the Edit, e.g. its `stringID` saying what it did ("Started a Line"),
   *   and `selection`. Edits that aren't classic OSM edits also pass a `type` and their own props.
   */
  public commit<P extends EditProps = EditProps>(props?: P): void {
    this._interruptTransition();    // complete any transition already in progress

    const edit = this._finishStaging(props, this.stable);

    // Discard forward/redo history if any, and add `staging` after `stable`
    this._history.splice(this._index + 1, Infinity, edit);
    this._index++;
    this._returnEdit = null;
    this._addStableCandidates(edit.graph.changedIDs);
    // (At this point `stable` === `staging`)

    this._replaceStaging();
    this._emitChanges();
  }


  /**
   * This is like `commit`, but instead of adding `staging` after stable,
   *   it replaces `stable` with `staging` and does not advance the history.
   * (It's somewhat like what `git commit --append` does.)
   *  - Set the label, sources, and other edit props
   *  - Replace the `stable` edit with the `staging` edit (at this point `staging` becomes `stable`)
   *  - Finally, create a new empty `staging` work-in-progress Edit
   *
   * Note:  You can't do this if there are no edits yet - it will throw if you try to append to the `base` edit.
   *
   * Before calling `commitAppend()`:
   * ```
   *   `base`           …undo    `stable`   redo…
   *  [ Edit0 --> … --> Edit1 --> Edit2 --> Edit3 ]
   *                                 \
   *                                  \-->  EditN0
   *                                       `staging` (WIP after Edit2)
   * ```
   * After calling `commitAppend()`:
   * ```
   *   `base`           …undo    `stable`
   *  [ Edit0 --> … --> Edit1 --> EditN0 ]
   *                                 \
   *                                  \-->  EditN1
   *                                       `staging` (WIP after EditN0)
   * ```
   * @param props - Props describing the Edit, as for `commit()`
   * @throws Will throw if you try to append to the `base` edit
   */
  public commitAppend<P extends EditProps = EditProps>(props?: P): void {
    this._interruptTransition();    // complete any transition already in progress

    if (this._index === 0) {
      throw new Error(`Can not commitAppend to the base edit!`);
    }

    // The new edit covers the replaced one too, so it starts from the edit before it.
    const edit = this._finishStaging(props, this._history[this._index - 1], this.stable);

    // Discard forward/redo history if any, and replace `stable` with `staging`.
    this._history.splice(this._index, Infinity, edit);
    this._returnEdit = null;
    this._addStableCandidates(edit.graph.changedIDs);   // it holds the replaced edit's changes too
    // (At this point `stable` === `staging`)

    this._replaceStaging();
    this._emitChanges();
  }


  /**
   * If there is work-in-progress on the `staging` edit, revert to `stable`
   * Otherwise, move the `stable` index back to the previous Edit (or `_index = 0`).
   * Note that all work-in-progress in the `staging` Edit is lost when calling `undo()`.
   *
   * Before calling `undo()`:
   * ```
   *   `base`           …undo    `stable`   redo…
   *  [ Edit0 --> … --> Edit1 --> Edit2 --> Edit3 ]
   *                                 \
   *                                  \-->  EditN0
   *                                       `staging` (WIP after Edit2)
   * ```
   * After calling `undo()`:
   * ```
   *   `base`  …undo   `stable`   redo…
   *  [ Edit0 --> … --> Edit1 --> Edit2 --> Edit3 ]
   *                       \
   *                        \-->  EditN1
   *                             `staging` (WIP after Edit1)
   * ```
   */
  public undo(): void {
    this._interruptTransition();    // complete any transition already in progress

    const prevIndex = this._index;

    if (this._hasWorkInProgress) {
      this.revert();
      this.emit('historyjump', prevIndex, this._index);
      return;
    }

    if (this._index > 0) {
      // Leaving the newest edit: remember where the user is, so one more redo can bring them back.
      // Further undos and redos keep the first place they left from.
      if (this._index === this._history.length - 1 && !this._returnEdit) {
        this._returnEdit = this._makeReturnEdit();
      }
      this._index--;
    }

    if (this._index !== prevIndex) {
      this._addHistoryPathCandidates(this._history, prevIndex);
      this._replaceStaging();
      this._emitChanges();
      this.emit('historyjump', prevIndex, this._index);
    }
  }


  /**
   * Move the `stable` index forward to the next Edit (if any)
   * Past the newest Edit, if the user undid away from it, emit `returnview` to take them back
   * to where they were (see `returnEdit`).
   * Note that all work-in-progress in the `staging` Edit is lost when calling `redo()`.
   *
   * Before calling `redo()`:
   * ```
   *   `base`           …undo    `stable`   redo…
   *  [ Edit0 --> … --> Edit1 --> Edit2 --> Edit3 ]
   *                                 \
   *                                  \-->  EditN0
   *                                       `staging` (WIP after Edit2)
   * ```
   * After calling `redo()`:
   * ```
   *   `base`                     …undo    `stable`
   *  [ Edit0 --> … --> Edit1 --> Edit2 --> Edit3 ]
   *                                           \
   *                                            \-->  EditN1
   *                                                 `staging` (WIP after Edit3)
   * ```
   */
  public redo(): void {
    this._interruptTransition();    // complete any transition already in progress

    const prevIndex = this._index;
    if (this._index < this._history.length - 1) {
      this._index++;

    // Past the newest edit, one more redo takes the user back to where they were
    } else if (this._returnEdit && !this._hasWorkInProgress) {
      const edit = this._returnEdit;
      this._returnEdit = null;
      this.emit('returnview', edit);
      return;
    }

    if (this._index !== prevIndex) {
      this._addHistoryPathCandidates(this._history, prevIndex);
      this._replaceStaging();
      this._emitChanges();
      this.emit('historyjump', prevIndex, this._index);
    }
  }


  /**
   * This saves the `history` and `index` as a "checkpoint" that we can return to later.
   * If the given checkpointID exists, it will be overwritten.
   * @param checkpointID - A string to identify the checkpoint
   */
  public setCheckpoint(checkpointID: CheckpointID): void {
    if (!checkpointID) return;
    this._interruptTransition();    // complete any transition already in progress

    // Save a shallow copy of history, in case user undos away the edit that `_index` points to.
    this._checkpoints.set(checkpointID, {
      history: this._history.slice(),  // shallow copy
      index: this._index
    });
  }


  /**
   * This returns the `history` and `index` back to the edit identified by the given checkpointID.
   * Note that all work-in-progress in the `staging` Edit is lost when calling `restoreCheckpoint()`.
   * @param checkpointID - A string to identify the checkpoint
   */
  public restoreCheckpoint(checkpointID: CheckpointID): void {
    if (!checkpointID) return;
    this._interruptTransition();    // complete any transition already in progress

    const prevIndex = this._index;
    const checkpoint = this._checkpoints.get(checkpointID);

    if (checkpoint) {
      const prevHistory = this._history;
      this._history = checkpoint.history.slice();   // shallow copy
      this._index = checkpoint.index;
      this._returnEdit = null;
      this._addHistoryPathCandidates(prevHistory, prevIndex);

      this._replaceStaging();
      this._emitChanges();
      this.emit('historyjump', prevIndex, this._index);
    }
  }


  /**
   * This removes the checkpoint identified by the given checkpointID.
   * @param checkpointID - A string to identify the checkpoint
   */
  public deleteCheckpoint(checkpointID: CheckpointID): void {
    if (!checkpointID) return;
    this._checkpoints.delete(checkpointID);
  }


  /**
   *  Merge new entities into the Base Graph.
   *  (Sorry, but this one is not like what `git merge` does.)
   *
   *  This function is called when we have parsed a new tile of OSM data, we will
   *   receive every entity the tile contains, including ones we already have.
   *  Can also be called in other situations, like restoring history from
   *    storage, or loading specific entities from the OSM API.
   *  This function can accept an Array of Entities or an Array of props to construct.
   *  The entities keep the props they're made from, without a copy (copying was most of what making
   *  a node cost), so the caller mustn't change them afterwards: they're fresh from a parser.
   *
   *  @param toMerge - Entities (or props) to merge into base graph (ones already there are skipped)
   */
  public merge(toMerge: (OsmEntity | OsmEntityProps)[]): void {
    this._mergeEntities(toMerge, false);
  }


  /**
   * Merges downloaded entities into the base graph a slice at a time, in scheduler tasks, so that
   * no one task takes long: as many as fit in what's left of a tick (see `MERGE_SLICE_MIN_MS`).
   * Each slice is a `merge()` of its own, with its `merge` event, of whole pieces: a way with its
   * nodes, a relation with those of its members that came along, a node on no way. (Like a tile,
   * which has every node of its ways: a node that a way in a later slice shares is in that slice
   * too, so that it's drawn again for its new way. Relations go last, after their members.)
   * What's left is dropped if the editor is reset meanwhile.
   * Without a scheduler it merges them all at once.
   *
   * When everything a tile brought has been merged, the tile is recorded in the `editor_base-tiles`
   * spatial cache (also a tile that brought nothing). That's what `isDataMergedAt` answers from:
   * until then, the tile's data is downloaded and not here yet. Then `tilemerged` fires, with all
   * the IDs that its slices' `merge` events had, for code that should look at a tile's data only
   * once it's all here (validation).
   * @param toMerge - Entities (or props, which are kept as they are: see `merge`)
   * @param tile - The tile that the entities are the data of, if they came as one
   * @return Promise settled when they're merged (or dropped)
   */
  public mergeAsync(toMerge: (OsmEntity | OsmEntityProps)[], tile?: Tile): Promise<void> {
    const context = this.context;
    const scheduler = context.systems.scheduler;
    const spatial = context.systems.spatial!;

    const generation = this._mergeGeneration;
    const tileIDs = new Set<EntityID>();   // what the slices' `merge` events had
    const done = (): void => {
      if (tile && this._mergeGeneration === generation) {   // (not if a reset dropped what was left)
        spatial.replaceTiles(MERGED_TILES, tile);
        this.emit('tilemerged', tile, tileIDs);
      }
    };

    if (!scheduler) {
      for (const entityID of this._mergeEntities(toMerge, false, tile)) tileIDs.add(entityID);
      done();
      return Promise.resolve();
    }
    if (!toMerge.length) {
      done();
      return Promise.resolve();
    }

    // The pieces: ways with their nodes, nodes on no way, then relations with their members
    type Datum = OsmEntity | OsmEntityProps;
    const byID = new Map<EntityID, Datum>();
    for (const d of toMerge) {
      if (d.id) byID.set(d.id, d);
    }
    const typeOf = (d: Datum): string | undefined => d.type ?? (d.id ? OsmEntity.type(d.id) : undefined);
    const childIDs = (d: Datum): EntityID[] => {
      const type = typeOf(d);
      const props = (d instanceof OsmEntity) ? d.props : d;
      if (type === 'way') return (props.nodes as EntityID[] | undefined) ?? [];
      if (type === 'relation') return ((props.members as { id: EntityID }[] | undefined) ?? []).map(member => member.id);
      return [];
    };
    const onWay = new Set<EntityID>();
    const ways: Datum[][] = [];
    const relations: Datum[][] = [];
    const others: Datum[][] = [];
    for (const d of toMerge) {
      const type = typeOf(d);
      if (type !== 'way' && type !== 'relation') continue;
      const piece = [d];
      for (const childID of childIDs(d)) {
        const child = byID.get(childID);
        if (child) piece.push(child);
        if (type === 'way') onWay.add(childID);
      }
      (type === 'way' ? ways : relations).push(piece);
    }
    for (const d of toMerge) {
      const type = typeOf(d);
      if (type === 'way' || type === 'relation' || (d.id && onWay.has(d.id))) continue;
      others.push([d]);
    }
    const pieces = [...others, ...ways, ...relations];

    let next = 0;

    const slice = (): void => {
      if (this._mergeGeneration !== generation) {   // reset: this was for the old base
        next = pieces.length;
        return;
      }
      const ms = Math.min(MERGE_SLICE_MAX_MS, Math.max(MERGE_SLICE_MIN_MS, scheduler.timeRemaining()));
      const count = Math.min(MERGE_SLICE_MAX, Math.max(MERGE_SLICE_MIN, Math.round(ms / this._mergeMsEach)));
      const entities: Datum[] = [];
      while (next < pieces.length && entities.length < count) {
        entities.push(...pieces[next++]);
      }

      // What it costs is learned from the entities it made: what's there already, such as a
      // relation's member ways from earlier slices, costs next to nothing.
      const baseGraph = this.base.graph!;
      let fresh = 0;
      for (const d of entities) {
        if (d.id && !baseGraph.hasEntity(d.id)) fresh++;
      }
      const t0 = performance.now();
      for (const entityID of this._mergeEntities(entities, false, tile)) tileIDs.add(entityID);
      const msEach = (performance.now() - t0) / fresh;
      if (fresh && msEach > 0) {   // (a slice can take no time measurable at all)
        this._mergeMsEach += (msEach - this._mergeMsEach) / 4;
      }
    };

    const go = (): Promise<void> => scheduler.schedule(slice)
      .then(() => (next < pieces.length) ? go() : undefined);
    return go().then(done);
  }


  /**
   * How many tiles of downloaded data have been merged (see `mergeAsync`). While this number is
   * the same, so is every answer of `isDataMergedAt`.
   * @return The number of tiles
   * @readonly
   */
  public get mergedTileCount(): number {
    const spatial = this.context.systems.spatial!;
    return spatial.getCache(MERGED_TILES).items.size;
  }


  /**
   * Whether the downloaded data at every one of some places has been merged into the base graph:
   * each place is on a tile that `mergeAsync` has finished with.
   * A tile's data arrives a while before that (its request completes, then it's parsed, then
   * merged a slice at a time), so code that decides something from what's missing, such as
   * "nothing is mapped here", should ask this, and not whether the request is complete.
   * @param coords - The places, in world coordinates
   * @return `true` if the data is merged at all of them (and if there are none)
   */
  public isDataMergedAt(coords: Vec2[]): boolean {
    for (const coord of coords) {
      if (!this._isDataMergedAt(coord[0], coord[1])) return false;
    }
    return true;
  }


  /**
   * Whether the downloaded data at one place has been merged into the base graph (see `isDataMergedAt`).
   * The validators ask this for each node they look at, a million times as a busy place loads, and
   * mostly about the tile they asked about last. So that tile is kept, and nothing is made to answer.
   * @param x - The place's x, in world coordinates
   * @param y - The place's y, in world coordinates
   * @return `true` if the data there is merged
   */
  protected _isDataMergedAt(x: number, y: number): boolean {
    const last = this._lastMergedTile;
    if (last && x >= last.minX && x <= last.maxX && y >= last.minY && y <= last.maxY) return true;

    const spatial = this.context.systems.spatial!;
    const tiles = spatial.getItemsAtBox(MERGED_TILES, { minX: x, minY: y, maxX: x, maxY: y });
    for (const tile of tiles) {
      if (x >= tile.minX && x <= tile.maxX && y >= tile.minY && y <= tile.maxY) {
        this._lastMergedTile = tile;
        return true;
      }
    }
    return false;
  }


  /**
   * Whether the downloaded data at a location has been merged into the base graph.
   * This is the WGS84 convenience for `isDataMergedAt`.
   * @param loc - The location (WGS84 lon/lat)
   * @return `true` if the data there is merged
   */
  public isDataMergedAtLoc(loc: Vec2): boolean {
    const coord = projWgs84ToWorld(loc);
    return this._isDataMergedAt(coord[0], coord[1]);
  }


  /**
   * Whether the data at every one of some places has been merged into the base graph (see
   * `isDataMergedAt`), and where it hasn't, asks for the tiles that hold it, one request for each
   * tile (`Context.loadTileAtLoc`, which puts them on `OsmService`'s wanted list).
   * The operations ask this before they change what's selected: what it connects to has to be in
   * the editor, not only downloaded. Something that still needs the data should keep asking, as the
   * operations do each time they're checked (see `OsmService.loadTileAtLoc`).
   * Without an OSM service (tests, or a build without one), and in the walkthrough, whatever is in
   * the graph is all there is.
   * @param locs - The places (WGS84 lon/lat)
   * @return `true` if the data is merged at all of them
   */
  public ensureDataMergedAt(locs: Vec2[]): boolean {
    const context = this.context;
    const osm = context.services.osm;   // optional

    if (!osm || context.inIntro) return true;
    if (this.isDataMergedAt(locs.map(loc => projWgs84ToWorld(loc)))) return true;

    const asked = new Set<TileID>();
    for (const loc of locs) {
      if (this.isDataMergedAtLoc(loc)) continue;
      const tileID = osm.getTileAtLoc(loc).id;
      if (asked.has(tileID)) continue;
      asked.add(tileID);
      context.loadTileAtLoc(loc);
    }
    return false;
  }


  /**
   * Replace entities in the Base Graph with newer copies, from the OSM API.
   * Unlike `merge`, this replaces entities that are already there. Every graph in the history sees
   * the newer copy, except where the user changed or deleted that entity.
   * The uploader uses this when the user keeps their deletion of something another user changed:
   * the deletion has to be uploaded against the server's newest version.
   * @param entities - The newer copies of the entities
   */
  public updateBase(entities: OsmEntity[]): void {
    this._mergeEntities(entities, true);

    // The full difference holds base copies of what changed, so it needs the newer ones.
    this._fullDifference = new SessionDifference(this.base.graph!, this.stable.graph!);
  }


  /**
   * Merge entities into the Base Graph (shared by `merge` and `updateBase`).
   * @param toMerge - Entities (or props) to merge into base graph
   * @param force - If `true`, replace entities already in the base graph
   * @param tile - The tile that these entities are a slice of, if they are (see `mergeAsync`)
   * @return The IDs that the `merge` event was given
   */
  protected _mergeEntities(toMerge: (OsmEntity | OsmEntityProps)[], force: boolean, tile?: Tile): Set<EntityID> {
    const context = this.context;
    const baseGraph = this.base.graph!;
    const stagingGraph = this.staging.graph!;
    const newIDs = new Set<EntityID>();

    // The `emit('merge', mergedIDs)` below triggers a re-render of everything we were given,
    // even the entities we already had. The reason is because new information could cause
    // features to render differently.  An example would be: ways that are members of
    // a large multipolygon could be part of the outer or a hole, and those ways need to
    // redraw even if different ways appear.
    // see https://github.com/facebook/Rapid/commit/4223385
    const mergedIDs = new Set<EntityID>();

    // Collect the Entities that are really new (not in the Base Graph), create if necessary...
    // Responses often repeat entities we already have (e.g. ones spanning several tiles).
    // `rebase` would skip them anyway, so skip them here before building or indexing them.
    // (A forced update replaces what's there, so it keeps them.)
    const entities: OsmEntity[] = [];
    for (const entityOrProps of toMerge) {
      const id = entityOrProps.id;
      if (id) mergedIDs.add(id);
      if (id && newIDs.has(id)) continue;
      if (id && !force && baseGraph.hasEntity(id)) continue;

      let entity: OsmEntity;
      if (entityOrProps instanceof OsmEntity) {
        entity = entityOrProps;
      } else {
        entity = createOsmEntity(context, entityOrProps, true);   // (see `merge`)
      }
      entities.push(entity);
      newIDs.add(entity.id);
      mergedIDs.add(entity.id);
    }
    if (!entities.length) return new Set<EntityID>();  // nothing to do (and no `merge` event)

    // (A relation whose members arrive is on the tile, so it's in `mergedIDs`: listeners of 'merge'
    // redraw it and drop what they cached about it. It used to be touched here, which changed the
    // object that every graph shares.)

    // Every graph we may return to: the history, the histories saved in checkpoints,
    // the return edit, and staging. Staging isn't in the history yet, but it represents
    // the current state of things.
    const graphs = new Set<Graph>(this._history.map(edit => edit.graph));
    for (const checkpoint of this._checkpoints.values()) {
      for (const edit of checkpoint.history) {
        graphs.add(edit.graph);
      }
    }
    if (this._returnEdit) {
      graphs.add(this._returnEdit.graph);
    }
    graphs.add(stagingGraph);

    const { restored, reshapedIDs } = baseGraph.rebase(entities, [...graphs], force);

    // Restores change edits that were already made, and a forced update changes what they were made
    // against, so what backups kept about them is out of date.
    if (restored.size || force) {
      this._backupGeneration++;
    }

    // The new data can change `complete()` and `summary()`, and an edited entity that wasn't in
    // base before (e.g. restored from a backup before its tile loaded) isn't "created" any more.
    const stableGraph = this.stable.graph!;
    const overridden = new Set<EntityID>();
    for (const entity of entities) {
      if (stableGraph.isLocal(entity.id)) {
        overridden.add(entity.id);
      }
    }
    this._fullDifference.update(stableGraph, overridden);

    // iD#2085 restores change graphs that were already emitted, so the next emits must include them.
    // What the emits compared against held the deleted node: keep that, unless they hold it already.
    for (const [graph, restoredIDs] of restored) {
      for (const entityID of restoredIDs) {
        for (const emitted of [this._emittedStable, this._emittedStaging]) {
          if (emitted.from === graph && !emitted.values.has(entityID)) {
            emitted.values.set(entityID, undefined);
          }
        }
        this._stableCandidates.add(entityID);
        this._stagingCandidates.add(entityID);
      }
    }
    if (restored.has(stagingGraph)) {
      stagingGraph.commit();   // its geometry, for the parent ways of the restored nodes
    }

    // Stable and staging catch up with base shapes that their own edits change (e.g. a downloaded
    // way through a node the user moved). The other graphs catch up when they become current.
    const stableReshapedIDs = stableGraph.syncWithBase();
    const stagingReshapedIDs = stagingGraph.syncWithBase();

    // Newly downloaded data goes in the base index, and what changed shape needs its new box.
    // The local indexes take what stable and staging rebuilt (and restored) of their own.
    const reshaped = [...reshapedIDs].map(entityID => baseGraph.entity(entityID));
    this._mergeIntoCache('editor_base', baseGraph, [...entities, ...reshaped]);
    this._syncLocalIndex('editor_stable', stableGraph);
    this._syncLocalIndex('editor_staging', stagingGraph);

    const emittedIDs = mergedIDs.union(reshapedIDs).union(stableReshapedIDs).union(stagingReshapedIDs);
    this.emit('merge', emittedIDs, tile);

    // A restore changed stable and staging, so tell the listeners now (indexes included).
    if (restored.size) {
      this._emitChanges();
    }
    return emittedIDs;
  }


  /**
   * Prevents `stagingchange` and `stablechange` events from being emitted.
   * During a transaction, edits can be performed but no `change` events will be emitted.
   * This is to prevent other parts of the code from rendering/validating partial or incomplete edits.
   */
  public beginTransaction(): void {
    this._inTransaction = true;
  }


  /**
   * This marks the transaction as complete, and allows events to be emitted again.
   * Any `stagingchange` and `stablechange` events will be emitted that cover
   *   the difference from the beginning -> end of the transaction.
   * @return  The accumulated difference for the transaction, or `undefined` if nothing changed
   */
  public endTransaction(): Difference | undefined {
    this._inTransaction = false;
    return this._emitChanges();
  }


  /**
   * Finds the edit that would be undone next, the latest kept edit with a label.
   * @return The edit, or `undefined` if none
   */
  public getUndoEdit(): Edit | undefined {
    let i = this._index;
    while (i >= 0) {
      const edit = this._history[i];
      if (edit.hasLabel) return edit;
      i--;
    }
  }


  /**
   * Finds the edit that would be redone next, the first edit after `stable` with a label.
   * Past the newest edit, this is the `returnEdit`, if there is one.
   * @return The edit, or `undefined` if none
   */
  public getRedoEdit(): Edit | undefined {
    let i = this._index + 1;
    while (i <= this._history.length - 1) {
      const edit = this._history[i];
      if (edit.hasLabel) return edit;
      i++;
    }
    if (this._index === this._history.length - 1 && !this._hasWorkInProgress) {
      return this._returnEdit ?? undefined;
    }
  }


  /**
   * Where the user was when they first undid away from the newest edit, with what they had selected.
   * Once they redo back to the newest edit, one more redo returns them there.
   * It's not part of the history, so it isn't backed up, and any new edit clears it.
   * @return The return Edit, or `null` if there is none
   */
  public get returnEdit(): Edit | null {
    return this._returnEdit;
  }


  /**
   * Forget the return Edit, e.g. because the map is already where it would return to.
   */
  public clearReturnEdit(): void {
    this._returnEdit = null;
  }


  /**
   * Returns the OSM entities whose boxes intersect a box, as they are in the given graph.
   * Any graph of the editor's lineage can be searched: base, stable, staging, a graph from the
   * history, or a scratch graph inside an action or a validator. See "Spatial indexes for any graph"
   * in `design/graph-geometry.md`.
   * @param box - the search box (world coordinates)
   * @param graph - the graph to search (defaults to the staging graph); uncommitted writes are committed
   * @return The entities, this graph's version of each
   * @throws Will throw if the graph is from another lineage
   */
  public entitiesInBox(box: BBox, graph?: Graph): OsmEntity[] {
    const spatial = this.context.systems.spatial!;
    const useGraph = graph ?? this.staging.graph!;
    const baseEntities = this.base.graph!.base.entities;
    const { spatialID, snapshot, diffIDs } = this._localIndexFor(useGraph);

    const results: OsmEntity[] = [];
    for (const hit of spatial.getItemsAtBox('editor_base', box)) {
      if (diffIDs.has(hit.id) || snapshot?.hasOwnShape(hit.id)) continue;
      const entity = baseEntities.get(hit.id);
      if (entity) results.push(entity);
    }
    if (spatialID && snapshot) {
      for (const hit of spatial.getItemsAtBox(spatialID, box)) {
        if (diffIDs.has(hit.id)) continue;
        const entity = snapshot.hasEntity(hit.id);
        if (entity) results.push(entity);
      }
    }
    // What differs from the local index's snapshot is tested directly.
    for (const entityID of diffIDs) {
      const entity = useGraph.hasEntity(entityID);
      const extent = entity && useGraph.geometry(entity).world?.extent;
      if (extent && boxesIntersect(extent.bbox(), box)) {
        results.push(entity);
      }
    }
    return results;
  }


  /**
   * Returns the way segments whose boxes intersect a box, as they are in the given graph.
   * Like `entitiesInBox`, any graph of the editor's lineage can be searched.
   * @param box - the search box (world coordinates)
   * @param graph - the graph to search; uncommitted writes are committed
   * @return The segments
   * @throws Will throw if the graph is from another lineage
   */
  public segmentsInBox(box: BBox, graph: Graph): Segment[] {
    const spatial = this.context.systems.spatial!;
    const { spatialID, snapshot, diffIDs } = this._localIndexFor(graph);

    const results: Segment[] = [];
    for (const hit of spatial.getItemsAtBox('editor_base-segments', box)) {
      const segment = hit.contents as Segment;
      if (diffIDs.has(segment.wayID) || snapshot?.hasOwnShape(segment.wayID)) continue;
      results.push(segment);
    }
    if (spatialID) {
      for (const hit of spatial.getItemsAtBox(spatialID + '-segments', box)) {
        const segment = hit.contents as Segment;
        if (diffIDs.has(segment.wayID)) continue;
        results.push(segment);
      }
    }
    // The segments of ways that differ from the local index's snapshot are tested directly.
    for (const entityID of diffIDs) {
      const way = graph.hasEntity(entityID);
      if (way?.type !== 'way') continue;
      for (const item of this._segmentItems(way as OsmWay, graph)) {
        if (boxesIntersect(item, box)) {
          results.push(item.contents as Segment);
        }
      }
    }
    return results;
  }


  /**
   * Returns the IDs of what stable has changed (its own version or shape) whose boxes intersect an
   * extent. This searches only stable's local index, so it's quick however much is loaded.
   * @param extent - the extent to search (WGS84 lon/lat)
   * @return The entity IDs
   */
  public stableEditsIn(extent: Extent): EntityID[] {
    const spatial = this.context.systems.spatial!;
    return spatial.getItemsAtBox('editor_stable', worldBox(extent)).map(hit => hit.id);
  }


  /**
   * Returns the OSM entities visible in the current map view, resolved against the given graph.
   * (This replaces the old `Tree.intersects`.)
   * @param graph - the graph to resolve entities against (defaults to the staging graph)
   * @return Entities visible in the current map view
   */
  public intersects(graph?: Graph): OsmEntity[] {
    const box = this.context.viewport.visibleWorldExtent().bbox();
    return this.entitiesInBox(box, graph);
  }


  /**
   * Returns the way Segments whose bounding boxes intersect the given extent.
   * (This replaces the old `Tree.waySegments`.)
   * @param extent - the extent to test (WGS84 lon/lat)
   * @param graph - the graph to resolve segments against
   * @return Array of way Segments intersecting the extent
   */
  public waySegments(extent: Extent, graph: Graph): Segment[] {
    return this.segmentsInBox(worldBox(extent), graph);
  }


  /**
   * Internal function, picks the local index to search for a graph, and what to correct it by.
   * The base index holds every base entity. Each local index holds what its snapshot (of stable or
   * staging) has of its own. A search takes the base hits that the snapshot doesn't have its own of,
   * plus the local index's hits, except what differs between the snapshot and the graph searched
   * (`diffIDs`, tested directly). For stable and staging that's usually nothing.
   * @param graph - the graph to search
   * @return The local index's spatialID and snapshot (none for the base graph), and the IDs that differ
   * @throws Will throw if the graph is from another lineage
   */
  protected _localIndexFor(graph: Graph): { spatialID: SpatialID | null, snapshot: Graph | null, diffIDs: Set<EntityID> } {
    const baseGraph = this.base.graph!;
    if (graph === baseGraph) {
      return { spatialID: null, snapshot: null, diffIDs: new Set<EntityID>() };
    }
    if (graph.base !== baseGraph.base) {
      throw new Error(`Graph ${graph.id} isn't one of the editor's graphs`);
    }
    if (graph.hasPendingChanges) {
      graph.commit();
    }

    // Try the local index that's likely nearest first: the diff is O(1) when nothing differs.
    const order: SpatialID[] = (graph === this.stable.graph) ? ['editor_stable', 'editor_staging'] : ['editor_staging', 'editor_stable'];
    let best: { spatialID: SpatialID, snapshot: Graph, diffIDs: Set<EntityID> } | null = null;
    for (const spatialID of order) {
      const snapshot = this._localSnapshots.get(spatialID)!;
      const diffIDs = graph.diffShapeIDs(snapshot);
      if (!best || diffIDs.size < best.diffIDs.size) {
        best = { spatialID: spatialID, snapshot: snapshot, diffIDs: diffIDs };
      }
      if (!diffIDs.size) break;
    }
    return best!;
  }


  /**
   * Internal function, brings a local index up to date with its graph (stable or staging): it
   * takes a new snapshot of the graph, and updates what differs from the last one.
   * @param spatialID - `'editor_stable'` or `'editor_staging'`
   * @param graph - the graph the local index reflects
   */
  protected _syncLocalIndex(spatialID: SpatialID, graph: Graph): void {
    const spatial = this.context.systems.spatial;
    if (!spatial) return;

    const previous = this._localSnapshots.get(spatialID)!;
    const snapshot = new Graph(graph);   // O(1), and later writes to `graph` don't change it
    this._localSnapshots.set(spatialID, snapshot);

    const toReplace: OsmEntity[] = [];
    const toRemove: EntityID[] = [];
    for (const entityID of snapshot.diffShapeIDs(previous)) {
      const entity = snapshot.hasOwnShape(entityID) ? snapshot.hasEntity(entityID) : undefined;
      if (entity) {
        toReplace.push(entity);
      } else {
        toRemove.push(entityID);   // deleted, or as the base has it again
      }
    }

    spatial.removeItems(spatialID, toRemove);
    spatial.replaceData(spatialID, toReplace, snapshot);
    for (const entityID of toRemove) {
      this._removeWaySegments(spatialID, entityID);  // safe even if it wasn't a way
    }
    this._updateWaySegments(spatialID, toReplace.filter(entity => entity.type === 'way') as OsmWay[], snapshot);
  }


  /**
   * Returns a `Difference` containing all edits from `base` -> `stable`
   * We use this pretty frequently, so it's kept in `this._fullDifference`
   *  and updated by the `_emitChanges` function when `stable` changes.
   * It's the same object across changes, updated in place.
   * @return The total changes made by the user during their edit session
   */
  public difference(): SessionDifference {
    return this._fullDifference;
  }


  /**
   * This returns a summery of all changes made from `base` -> `stable`
   * Optionally includes a given action function to apply to a copy of the `stable` graph.
   * @param action - Optional action to apply to a copy of the `stable` graph
   * @return Object containing `modified`, `created`, `deleted` summary of changes
   */
  public changes(action?: Action): ChangesSummary {
    let difference: Difference = this._fullDifference;

    if (action) {
      const base = this.base.graph!;
      const head = action(new Graph(this.stable.graph!));
      const candidates = new Set<EntityID>(difference.changes.keys()).union(head.changedIDs);
      difference = new Difference(base, head, candidates);
    }

    return {
      created:  difference.created(),
      modified: difference.modified(),
      deleted:  difference.deleted()
    };
  }


  /**
   * This counts meangful edits only (modified, created, deleted).
   * For example, we could perform a bunch of no-op edits and it would still return false.
   * @return `true` if the user has made any meaningful edits
   */
  public hasChanges(): boolean {
    return this._fullDifference.changes.size > 0;
  }


  /**
   * Whether the user has done work they would hate to lose: the graph changed, or a kept edit
   * has a `type` (e.g. ignoring a Rapid feature, which changes nothing in the graph).
   * This decides whether to back up the history. Unlike `hasChanges()`, it isn't about uploading.
   * After `clearBackup` (the edits were uploaded or thrown away) it's `false` until the next reset,
   * so closing the tab on the success screen doesn't warn about edits that are already on OSM.
   * @return `true` if there is work worth saving
   */
  public hasWork(): boolean {
    if (this._isBackupCleared) return false;
    if (this.hasChanges()) return true;

    // Start at `1` - the `base` edit has no type..
    // End at `_index` - don't continue into the redo part of the history..
    for (let i = 1; i <= this._index; i++) {
      if (this._history[i].props.type) return true;
    }
    return false;
  }


  /**
   * This prepares the list of all sources used during the user's editing session.
   * This is called by `commit.js` when preparing the changeset before uploading.
   * @return Object of all sources used during the user's editing session
   */
  public sourcesUsed(): { imagery: Set<string>; photos: Set<string>; data: Set<string> } {
    const result: { imagery: Set<string>; photos: Set<string>; data: Set<string> } = {
      imagery: new Set(),
      photos:  new Set(),
      data:    new Set()
    };

    // Start at `1` - there won't be sources on the `base` edit..
    // End at `_index` - don't continue into the redo part of the history..
    for (let i = 1; i <= this._index; i++) {
      const edit = this._history[i];
      for (const which of ['imagery', 'photos', 'data'] as const) {
        for (const val of edit.props.sources?.[which] ?? []) {
          result[which].add(val);
        }
      }
    }

    return result;
  }


  /**
   * This is used to export the intro graph used by the walkthrough.
   * This function is indended to be called manually by developers.
   * We only use this on very rare occasions to change the walkthrough data.
   *
   * To use it:
   *  1. Start the walkthrough.
   *  2. Get to a "free editing" tutorial step
   *  3. Make your edits to the walkthrough map
   *  4. In your browser dev console run:  `context.systems.editor.toIntroGraph()`
   *  5. This outputs stringified JSON to the browser console (it will be a lot!)
   *  6. Copy it to `data/intro_graph.json` and prettify it in your code editor
   *
   * @returns The stringified walkthrough data
   */
  public toIntroGraph(): string {
    const nextID: Record<string, number> = { n: 0, r: 0, w: 0 };
    const permIDs: Record<string, string> = {};
    const graph = this.stable.graph!;
    const result = new Map<string, EntityCopy>();

    // Copy base entities..
    for (const entity of graph.base.entities.values()) {
      if (!entity) continue;
      const copy = _copyEntity(entity);
      result.set(copy.id, copy);
    }

    // Replace base entities with head entities..
    for (const [entityID, entity] of graph.localEntities()) {
      if (entity) {
        const copy = _copyEntity(entity);
        result.set(copy.id, copy);
      } else {
        result.delete(entityID);
      }
    }

    // Swap ids in node and member lists..
    for (const entity of result.values()) {
      if (Array.isArray(entity.nodes)) {
        entity.nodes = entity.nodes.map(nodeID => {
          return permIDs[nodeID] ?? nodeID;
        });
      }
      if (Array.isArray(entity.members)) {
        entity.members = entity.members.map(member => {
          return { ...member, id: permIDs[member.id] ?? member.id };
        });
      }
    }

    // Convert to Object so we can stringify it.
    const obj: Record<string, EntityCopy> = {};
    for (const [k, v] of result) {
      obj[k] = v;
    }
    return JSON.stringify({ dataIntroGraph: obj });


    // Return a simplified copy of the Entity to save space.
    /**
     *
     * @param entity
     */
    function _copyEntity(entity: OsmEntity): EntityCopy {
      const copy = utilObjectOmit(entity.asJSON(), ['type', 'user', 'v', 'version', 'visible']) as EntityCopy;

      // Note: the copy is no longer an OsmEntity, so it might not have `tags`
      if (copy.tags && Object.keys(copy.tags).length === 0) {
        delete copy.tags;
      }

      // `asJSON` is a shallow copy, so make a new `loc` rather than rounding the live one.
      if (Array.isArray(copy.loc)) {
        copy.loc = [+copy.loc[0].toFixed(6), +copy.loc[1].toFixed(6)];
      }

      const match = entity.id.match(/([nrw])-\d*/);  // temporary id
      if (match !== null) {
        const nrw = match[1];
        let permID: string;
        do { permID = nrw + (++nextID[nrw]); }
        while (result.has(permID));

        permIDs[entity.id] = permID;
        copy.id = permID;
      }
      return copy;
    }

  }


  /**
   * Build the structured backup object representing the edit history.
   * Each history item holds only what its edit changed against the edit before it. That's computed
   * once per edit and kept (`_backupChangesFor`), so a backup copies only the edits made since the
   * last one. Callers that persist to IndexedDB should store the returned object directly rather
   * than re-stringifying.
   * @return The structured backup object, or `undefined` if nothing to save
   */
  public toBackup(): BackupJSON | undefined {
    if (!this.hasWork()) return;

    const baseGraph = this.base.graph!;   // The initial unedited graph
    const modifiedEntities = new Map<string, EntityCopy>();  // Map<entityKey, EntityCopy>
    const baseEntities = new Map<EntityID, OsmEntity>();     // Map<entityID, OsmEntity>
    const relatedIDs = new Set<EntityID>();
    const historyData: Record<string, unknown>[] = [];

    // Preserve the users history of edits..
    // End at `_index` - don't save the redo part of the history. Edits the user undid aren't work
    // they'd expect to get back when restoring a session.
    for (let i = 0; i <= this._index; i++) {
      const edit = this._history[i];
      const item: Record<string, unknown> = {};

      if (i > 0) {
        const changes = this._backupChangesFor(edit, this._history[i - 1].graph);

        // watch out: for modified entities we index on "key" - e.g. "n1v1"
        for (let j = 0; j < changes.modified.length; j++) {
          modifiedEntities.set(changes.modified[j], changes.copies[j]);
        }
        for (const entityID of changes.relatedIDs) {
          relatedIDs.add(entityID);
        }

        if (changes.modified.length)  item.modified = changes.modified;
        if (changes.deleted.length)   item.deleted = changes.deleted;
        if (changes.reverted.length)  item.reverted = changes.reverted;
      }

      // The edit's props are plain JSON, saved as they are.
      // (Before October 2026, items had `annotation`, `selectedIDs`, `transform` and `*Used` instead)
      if (Object.keys(edit.props).length)  item.props = edit.props;
      historyData.push(item);
    }

    for (const entityID of relatedIDs) {
      // Collect the original versions of edited Entities.
      // For modified ways, `relatedIDs` has their child nodes also. - iD#4108
      // (This is needed for situations where we connect a way to an existing node)
      const original = baseGraph.hasEntity(entityID);
      if (!original) continue;
      baseEntities.set(entityID, original);

      // Collect original parent ways also.
      // (This is needed for situations where we reshape or move a way -
      //  behind the scenes, only the nodes were really modified)
      for (const parent of baseGraph.parentWays(original)) {
        baseEntities.set(parent.id, parent);
      }
    }

    // Collect the child nodes of those original ways also, so restore can fetch everything at once.
    for (const entity of [...baseEntities.values()]) {
      for (const childID of (entity as OsmWay).nodes ?? []) {
        const child = baseGraph.hasEntity(childID);
        if (child) {
          baseEntities.set(child.id, child);
        }
      }
    }

    // Save the versions they were edited from, not copies of them. Restore fetches those versions
    // from the OSM API. (Entities without a version didn't come from OSM, and can't be fetched.)
    const baseVersions: Record<EntityID, number> = {};
    for (const [entityID, entity] of baseEntities) {
      if (entity.version) {
        baseVersions[entityID] = entity.version;
      }
    }

    return {
      version: 4,
      entities: [...modifiedEntities.values()],
      baseVersions: baseVersions,
      stack: historyData,
      nextIDs: this.context.sequences,
      index: this._index,
      timestamp: (new Date()).getTime()
    };
  }


  /**
   * Returns what an edit changed against the edit before it, for backups: the entities it changed
   * or deleted, and the ones it put back as they are in base. It's computed once and kept, until the
   * edit before is a different one or a merge changes the edits (`_backupGeneration`).
   * @param edit - The edit
   * @param previous - The graph of the edit before it
   * @return What the edit changed
   */
  protected _backupChangesFor(edit: Edit, previous: Graph): BackupChanges {
    const kept = this._backupChanges.get(edit);
    if (kept?.previous === previous && kept.generation === this._backupGeneration) return kept;

    const OSM_PRECISION = 7;
    const graph = edit.graph;
    const changes: BackupChanges = {
      previous: previous,
      generation: this._backupGeneration,
      modified: [],
      copies: [],
      deleted: [],
      reverted: [],
      relatedIDs: []
    };

    // `diffIDs` can list more than what changed, so compare each one.
    for (const entityID of graph.diffIDs(previous)) {
      const entity = graph.hasEntity(entityID);
      if (!graph.isLocal(entityID)) {
        if (previous.isLocal(entityID)) {
          changes.reverted.push(entityID);
          changes.relatedIDs.push(entityID);
        }
        continue;
      }
      if (previous.isLocal(entityID) && previous.hasEntity(entityID) === entity) continue;

      changes.relatedIDs.push(entityID);
      if (entity) {
        changes.modified.push(entity.key);
        changes.copies.push(_copyEntity(entity));
        changes.relatedIDs.push(...((entity as OsmWay).nodes ?? []));
      } else {
        changes.deleted.push(entityID);
      }
    }

    this._backupChanges.set(edit, changes);
    return changes;


    /**
     * Return a simplified copy of the Entity to save space.
     * @param entity
     */
    function _copyEntity(entity: OsmEntity): EntityCopy {
      // omit 'visible'
      const copy = utilObjectOmit(entity.asJSON(), ['type', 'visible']) as EntityCopy;

      // omit 'tags' if empty
      if (copy.tags && Object.keys(copy.tags).length === 0) {
        delete copy.tags;
      }

      // simplify float precision
      if (Array.isArray(copy.loc)) {
        if (entity.isDegenerate()) {
          delete copy.loc;
        } else {
          // `asJSON` is a shallow copy, so make a new `loc` rather than rounding the live one.
          copy.loc = [+copy.loc[0].toFixed(OSM_PRECISION), +copy.loc[1].toFixed(OSM_PRECISION)];
        }
      }
      return copy;
    }
  }


  /**
   * Save the edit history to a JSON string.
   * @return A string containing the JSON, or `undefined` if nothing to save
   */
  public toJSON(): string | undefined {
    const backup = this.toBackup();
    return backup ? JSON.stringify(backup) : undefined;
  }


  /**
   * Restore the edit history from a JSON string.
   * Because the restore process can involve fetching additional information from the OSM API,
   *  this function needs to be async, and should be chained after a `context.resetAsync()` to ensure
   *  that we are starting with a clean slate in regards to validation and rendering.
   *
   * @param json - Stringified JSON to parse
   * @return Promise resolved when the restore process is complete, with the IDs of the entities
   *   whose edits were left out (see `fromBackupAsync`)
   */
  public fromJSONAsync(json: string): Promise<EntityID[]> {
    return this.fromBackupAsync(JSON.parse(json) as BackupJSON);
  }


  /**
   * Restore the edit history from a structured backup object.
   * This is the shared restore path; `fromJSONAsync` parses a string and delegates here, while
   * IndexedDB-backed sessions pass their structured `data` object directly (no re-parse).
   * Because the restore process can involve fetching additional information from the OSM API,
   *  this function needs to be async, and should be chained after a `context.resetAsync()` to ensure
   *  that we are starting with a clean slate in regards to validation and rendering.
   *
   * The edits to an entity whose version was redacted on OSM are left out, because they were made to
   * data that was removed from OSM (see `design/edit-system.md`).
   *
   * @param backup - The structured backup object to restore
   * @return Promise resolved when the restore process is complete, with the IDs of the entities
   *   whose edits were left out
   * @throws Error if the backup version is not supported
   */
  public fromBackupAsync(backup: BackupJSON): Promise<EntityID[]> {
    const context = this.context;
    const gfx = context.systems.gfx;

    if (backup.version !== 3 && backup.version !== 4) {
      throw new Error(`Backup version ${backup.version} not supported.`);
    }

    // should we assert that the history has been reset?
    // we expect to chain after context.resetAsync() ? we could just call this._reset() ?

    const unpause = gfx?.pause();  // block rendering

    let loading: any;
    const isTestEnvironment = (!('window' in globalThis)) || ('assert' in globalThis) || ('expect' in globalThis);
    if (!isTestEnvironment) {
      loading = new UiLoading(context).blocking(true);
      context.container().call(loading.render);   // block ui
    }

    const __baseEntities = new Map<EntityID, OsmEntity>();        // Map<entityID, Entity>
    const __modifiedEntities = new Map<string, OsmEntity>();      // Map<Entity.key, Entity>  (watch out: entity.key - e.g. 'n1v1')
    const __toFetch = new Map<EntityID, number | undefined>();    // Map<entityID, version>  (`undefined` for the current version)

    // Restore the nextIDs..
    // Old: OsmEntity.id.next = backup.nextIDs;
    // New: We store sequences in the context, these will be positive numbers.
    // We might find negative numbers in old backup from before we started doing this.
    // Counters only move forward: this page may have counted further already (versions of data,
    // graphs, changesets), and a number used twice would name two different things.
    const sequences = context.sequences as Record<string, number>;
    const nextIDs = backup.nextIDs || {};
    for (const [k, v] of Object.entries(nextIDs)) {
      sequences[k] = Math.max(sequences[k] ?? 0, Math.abs(v));
    }

    // v4: Fetch the base entities at the versions the edits were made from..
    for (const [entityID, version] of Object.entries(backup.baseVersions ?? {})) {
      __toFetch.set(entityID, version);
    }

    // v3: Reconstruct base entities..
    for (const props of backup.baseEntities ?? []) {
      const entity = createOsmEntity(context, props as OsmEntityProps);
      __baseEntities.set(entity.id, entity);
    }

    // v3: Determine if any nodes are missing and need to be loaded separately..
    // When we restore ways, we also need to fetch any missing childNodes
    //  that would normally have been downloaded with those ways.. see iD#2142
    for (const entity of __baseEntities.values()) {
      if (!Array.isArray((entity as any).nodes)) continue;  // consider ways only
      for (const nodeID of (entity as any).nodes) {
        if (!__baseEntities.has(nodeID)) {
          __toFetch.set(nodeID, undefined);
        }
      }
    }

    // Reconstruct modified entities..
    for (const e of backup.entities) {
      const entity = createOsmEntity(context, e as OsmEntityProps);
      __modifiedEntities.set(entity.key, entity);
    }


    // Call _finish when we believe we have everything..
    // This merges the base entities, reconstructs history, and unblocks the other parts of the app.
    const _finish = (redactedIDs: Set<EntityID>): EntityID[] => {

      // The edits to an entity whose version was redacted are left out: they were made to data that
      // was removed from OSM, and may still hold it. The entity stays as fetched instead (the current
      // version). A way needs its child nodes, so deleting those is left out too.
      const leftOutIDs = new Set<EntityID>();
      const neededIDs = new Set<EntityID>();
      for (const entityID of redactedIDs) {
        const entity = __baseEntities.get(entityID);
        if (!entity) continue;   // nothing to keep instead
        leftOutIDs.add(entityID);
        for (const childID of (entity as OsmWay).nodes ?? []) {
          neededIDs.add(childID);
        }
      }
      const skippedIDs = new Set<EntityID>();

      // Merge base entities into base graph (force = true, as new nodes may affect their parentways extents in tree)
      const baseEntities = [...__baseEntities.values()];
      const baseEntityIDs = new Set<EntityID>(__baseEntities.keys());
      const baseGraph = this.base.graph!;
      baseGraph.rebase(baseEntities, [baseGraph], true);   // force = true

      // Seed the base index with the restored base data. (The local indexes get the edits when they're emitted.)
      this._mergeIntoCache('editor_base', baseGraph, baseEntities);

      // Reconstruct the edit history, each Graph derives from the previous one..
      // Start at i = 1, leaving base edit alone, the first edit will have nothing in it.
      // An item holds what its edit changed against the one before. (Items in v3 backups, and in v4
      // backups from before November 2026, hold everything changed since base, which loads the same way.)
      let prevGraph: Graph = baseGraph;
      for (let i = 1; i < backup.stack.length; i++) {
        const item = backup.stack[i] as Record<string, unknown>;
        const entities: Record<string, OsmEntity | undefined> = {};
        for (const key of (item.modified ?? []) as string[]) {
          const entity = __modifiedEntities.get(key)!;
          if (leftOutIDs.has(entity.id)) {
            skippedIDs.add(entity.id);
          } else {
            entities[entity.id] = entity;
          }
        }
        for (const entityID of (item.deleted ?? []) as EntityID[]) {
          if (leftOutIDs.has(entityID) || neededIDs.has(entityID)) {
            skippedIDs.add(entityID);
          } else {
            entities[entityID] = undefined;
          }
        }

        const graph = new Graph(prevGraph);
        const reverted = (item.reverted ?? []) as EntityID[];
        if (reverted.length) {
          graph.revert(reverted);
        }
        graph.load(entities);
        graph.freeze();

        const props = this._upgradeEditProps((item.props ?? this._legacyEditProps(item)) as EditProps);
        // Edits backed up before they had an extent get one from their graph
        if (!props.extent) {
          const extent = this._changeExtent(prevGraph, graph, graph.changedIDs);
          if (extent) props.extent = extent.rectangle();
        }
        this._history.push(new Edit(context, graph, props));
        prevGraph = graph;
      }

      this._index = backup.index;
      this._addHistoryPathCandidates([this._history[0]], 0);
      this._replaceStaging();

      unpause?.();        // unblock rendering, events will start firing now
      loading?.close();   // unblock ui

      // emit events
      this.emit('merge', baseEntityIDs);
      this._emitChanges();
      this.emit('historyjump', 0, this._index);  // send 0 in prevIndex, we are replacing history completely

      return [...skippedIDs];
    };


    // We have to keep the UI blocked while fetching, because restoring replaces the graphs and edits.
    return this._fetchBaseEntitiesAsync(__toFetch)
      .then(fetched => {
        for (const entity of fetched.entities) {
          __baseEntities.set(entity.id, entity);
        }
        return _finish(fetched.redactedIDs);

      }, err => {
        // Without the base entities, the edits can't be restored. Leave the history empty (the caller
        // reset it) and the session where it was, so it can be restored later.
        unpause?.();
        loading?.close();
        throw err;
      });
  }


  /**
   * Fetch the base entities for a restore from the OSM API.
   * Each entity is fetched at the version its edits were made from. If that version can't be found,
   * it was redacted (OSM keeps every other version), and the current version is used instead, or if
   * the entity has been deleted since, the version before it was deleted. The child nodes of ways
   * fetched that way are fetched too, at their current version.
   * @param versions - the version to fetch for each entityID (`undefined` to fetch the current version)
   * @return Promise resolved with the entities that were found, and the IDs of those whose version was redacted
   * @throws Rejects if the OSM API can't be reached
   */
  protected async _fetchBaseEntitiesAsync(versions: Map<EntityID, number | undefined>): Promise<{ entities: OsmEntity[], redactedIDs: Set<EntityID> }> {
    const context = this.context;
    const osm = context.services.osm;

    const found: OsmEntity[] = [];
    const redactedIDs = new Set<EntityID>();
    if (!osm || !versions.size) return { entities: found, redactedIDs: redactedIDs };

    const requestedIDs = new Set<EntityID>(versions.keys());
    const triedCurrent = new Set<EntityID>();
    let toFetch = versions;

    while (toFetch.size) {
      const results = await osm.loadEntityVersionsAsync(toFetch);
      const resultByID = new Map<EntityID, ParsedElement>();
      for (const props of results) {
        resultByID.set(props.id as EntityID, props as ParsedElement);
      }

      const retry = new Map<EntityID, number | undefined>();
      for (const [entityID, version] of toFetch) {
        if (version === undefined) {
          triedCurrent.add(entityID);
        }

        const props = resultByID.get(entityID);
        const fetchedVersion = props?.version as number | undefined;
        if (props?.visible) {
          const entity = createOsmEntity(context, props as OsmEntityProps);
          found.push(entity);
          for (const childID of (entity as OsmWay).nodes ?? []) {   // a way can't be drawn without its child nodes
            if (!requestedIDs.has(childID)) {
              requestedIDs.add(childID);
              retry.set(childID, undefined);
            }
          }
        } else if (!triedCurrent.has(entityID)) {   // that version was redacted, try the current one
          if (!props && toFetch === versions) {
            redactedIDs.add(entityID);
          }
          retry.set(entityID, undefined);
        } else if (version === undefined && fetchedVersion && fetchedVersion > 1) {   // deleted since, try the version before
          retry.set(entityID, fetchedVersion - 1);
        }
      }
      toFetch = retry;
    }

    return { entities: found, redactedIDs: redactedIDs };
  }


  /**
   * Backup the user's edits to the active session in the `DatabaseSystem` (IndexedDB).
   * This code runs occasionally as the user edits. It stores the structured backup object
   * directly (no `JSON.stringify` on the hot path). localStorage is no longer written — it is
   * read-only, kept only so a legacy session can still be restored (and upgraded) once.
   *
   * When no database is available (incognito / locked-down browsers), edits are **session-only**
   * — nothing is persisted, and the UI surfaces a "no permanent storage" notice. This is the
   * intended graceful-degradation behavior.
   *
   * @return Promise resolved when the backup write completes (callers may ignore it; it's
   *   returned so tests and callers that care can await the async IndexedDB write).
   */
  public immediateBackup(): Promise<void> {
    const context = this.context;
    const database = context.systems.database;   // optional

    if (context.inIntro) return Promise.resolve();               // Don't backup edits made in the walkthrough
    if (context.mode?.id === 'save') return Promise.resolve();   // Edits made in save mode may be conflict resolutions
    if (this._canRestoreBackup) return Promise.resolve();        // Wait to see if the user wants to restore other edits
    if (this._isBackupCleared) return Promise.resolve();         // The edits were uploaded or thrown away, until the reset
    if (this._inTransition) return Promise.resolve();            // Don't backup edits mid-transition
    if (this._inTransaction) return Promise.resolve();           // Don't backup edits mid-transaction

    // Build the (expensive) structured backup object once.
    const backup = this.toBackup();

    // Nothing to save, e.g. the user undid all their edits. Remove what this session saved before,
    // or it would be offered for restore later with the edits they undid.
    if (!backup) {
      return this._sessionID ? this.deleteSessionAsync(this._sessionID) : Promise.resolve();
    }

    if (database) {
      this._sessionID ??= this._newSessionID();   // mint a session id on first write
      return this._saveSessionAsync(database, this._sessionID, backup);
    }

    return Promise.resolve();
  }


  /**
   * Backup the user's edits after a delay.
   * Uses `debounce` to avoid performing backups too frequently.
   */
  public deferredBackup(): void {
    const scheduler = this.context.systems.scheduler;
    if (scheduler) {
      scheduler.debounce('edit-backup', () => this.immediateBackup(), { ms: 1000 });
    } else {
      this.immediateBackup();
    }
  }


  /**
   * This flag will be `true` if `initAsync` has determined that there is a restorable
   *  backup, and we are waiting on the user to make a decision about what to do with it.
   * @return `true` if there is a backup to restore
   * @readonly
   */
  public get canRestoreBackup(): boolean {
    return this._canRestoreBackup;
  }


  /**
   * The id of the session that the edits are saved in, or `null` if they haven't been saved yet.
   * @return The session id
   * @readonly
   */
  public get sessionID(): SessionID | null {
    return this._sessionID;
  }


  /**
   * Keep the active session marked in use while the editor is reset and then given the user's edits
   * back (the walkthrough).  A reset forgets the session, and without its heartbeat another tab could
   * restore it after a minute, and then both tabs would save it.
   * Call `continueSession` or `releaseSession` afterward.
   * @return The held session, or `null` if there is none
   */
  public holdSession(): SessionID | null {
    const context = this.context;
    const database = context.systems.database;   // optional

    const id = this._sessionID;
    this._heldSessionID = id;
    this._heldSession = this._activeSession;

    // Not backed up from this tab yet (e.g. just continued): read its record, to keep it live.
    // (Nothing backs up while it's held, so the read can't race with a backup.)
    if (id && !this._heldSession && database) {
      database.get<SessionRecord>('sessions', id)
        .then(record => {
          if (record && this._heldSessionID === id && !this._heldSession) {
            this._heldSession = record;
          }
        })
        .catch(() => { /* best effort */ });
    }
    return id;
  }


  /**
   * Stop keeping the held session live, when it isn't continued (see `holdSession`).
   * Another tab can restore it once its heartbeat goes stale.
   */
  public releaseSession(): void {
    this._heldSessionID = null;
    this._heldSession = null;
  }


  /**
   * Save the edits in an existing session from now on, instead of in a new one.
   * A reset forgets the session, so code that resets the editor and then gives the user's edits back
   * (the walkthrough) calls this afterward. Otherwise the next backup would save the same edits in a
   * new session, and restoring both could upload them twice.
   * A session that was started in the meantime is deleted.
   * A held session's record stays cached, so its heartbeat goes on until the next backup.
   * @param id - The session to continue
   */
  public continueSession(id: SessionID): void {
    const context = this.context;
    const database = context.systems.database;   // optional

    const prevID = this._sessionID;
    if (prevID && prevID !== id) {
      database?.delete('sessions', prevID).catch(() => { /* best effort */ });
    }

    this._sessionID = id;
    this._activeSession = (this._heldSession?.id === id) ? this._heldSession : null;
    this._setOwnedSessionID(id);
    this.releaseSession();
  }


  /**
   * List the restorable editing sessions for this origin, newest first.
   * Includes sessions stored in the `DatabaseSystem` (IndexedDB) plus, if present, a synthetic
   * record for a legacy localStorage backup (deduped if an IndexedDB record already supersedes it).
   * Sessions made on another OSM API than the one we're connected to are left out (`_isOnThisAPI`).
   * @param anyAPI - `true` to include sessions made on another OSM API (used during init, before a
   *   host's preauthenticated connection has switched the API)
   * @return Promise resolving to the restorable sessions, sorted by `updatedAt` descending
   */
  public async listRestorableSessionsAsync(anyAPI: boolean = false): Promise<SessionRecord[]> {
    const context = this.context;
    const database = context.systems.database;   // optional
    const storage = context.systems.storage!;
    const origin = this._origin();
    const now = Date.now();

    const out: SessionRecord[] = [];
    const seen = new Set<SessionID>();

    if (database) {
      try {
        const records = await database.getAllFromIndex<SessionRecord>('sessions', 'by-origin', origin);
        for (const record of records) {
          seen.add(record.id);
          if (this._isLiveElsewhere(record, now)) continue;   // open in another live tab — don't offer it
          if (this._pendingUploadIDs.has(record.id)) continue;   // the server may still be uploading it
          if (!anyAPI && !this._isOnThisAPI(record)) continue;   // made on another OSM API
          out.push(record);
        }
      } catch {
        // ignore — treat as no IndexedDB sessions
      }
    }

    // Legacy localStorage session, unless an IndexedDB record already supersedes it.
    const legacyKey = this._backupKey();
    if (!seen.has(legacyKey) && storage.hasItem(legacyKey)) {
      const legacy = this._legacySession();
      if (legacy) out.push(legacy);
    }

    out.sort((a, b) => b.updatedAt - a.updatedAt);
    return out;
  }


  /**
   * Restore a specific editing session by id and continue editing it.
   * A legacy localStorage session is **upgraded**: it becomes a fresh IndexedDB session and the
   * legacy localStorage key is removed. An IndexedDB session is continued under its own id.
   * @param id - The session id to restore (from `listRestorableSessionsAsync`)
   * @return Promise resolved when the restore (and any upgrade) completes, with the IDs of the
   *   entities whose edits were left out (see `fromBackupAsync`)
   */
  public async restoreSessionAsync(id: SessionID): Promise<EntityID[]> {
    const context = this.context;
    const database = context.systems.database;   // optional
    const storage = context.systems.storage!;

    this._canRestoreBackup = false;

    // Resolve the backup data. Prefer an IndexedDB record; fall back to the legacy localStorage key.
    let backup: BackupJSON | undefined;
    let existingRecord: SessionRecord | undefined;
    let isLegacy = false;

    if (database) {
      try {
        existingRecord = await database.get<SessionRecord>('sessions', id);
        backup = existingRecord?.data;
      } catch {
        backup = undefined;
      }
    }
    if (existingRecord && !this._isOnThisAPI(existingRecord)) return [];   // made on another OSM API

    if (!backup && id === this._backupKey()) {
      const json = storage.getItem(this._backupKey());
      if (json) {
        try {
          backup = JSON.parse(json) as BackupJSON;
          isLegacy = true;
        } catch {
          backup = undefined;
        }
      }
    }

    if (!backup) return [];

    await context.resetAsync();
    const leftOutIDs = await this.fromBackupAsync(backup);

    if (isLegacy) {
      // Upgrade: this becomes a new IndexedDB session; retire the legacy localStorage key.
      this._sessionID = this._newSessionID();
      storage.removeItem(this._backupKey());
      if (database) {
        await this._saveSessionAsync(database, this._sessionID, backup);   // caches `_activeSession`
      }
    } else {
      this._sessionID = id;                 // continue the existing IndexedDB session
      this._activeSession = existingRecord ?? null;   // cache for the liveness heartbeat
      await this.clearUploadMarkAsync();    // the user chose to restore it, despite the warning
    }

    this._setOwnedSessionID(this._sessionID);   // this tab now owns this session (survives reload)
    this._heartbeatNow();                       // immediately mark it live so other tabs back off
    return leftOutIDs;
  }


  /**
   * Delete a specific editing session by id.
   * Removes the IndexedDB record (if any) and, for the legacy session, the localStorage key.
   * @param id - The session id to delete
   * @return Promise resolved when the deletion completes
   */
  public async deleteSessionAsync(id: SessionID): Promise<void> {
    const context = this.context;
    const database = context.systems.database;   // optional
    const storage = context.systems.storage!;

    if (id === this._backupKey()) {
      storage.removeItem(this._backupKey());   // legacy localStorage session
    }
    if (id === this._sessionID) {
      this._sessionID = null;
      this._activeSession = null;
      this._setOwnedSessionID(null);
    }
    if (database) {
      try {
        await database.delete('sessions', id);
      } catch {
        // best effort
      }
    }
  }


  /**
   * Dismiss the restore prompt without restoring anything ("skip for now").
   * Previous sessions remain stored and can be restored on a later visit. Backups of the current
   * (new) session resume as the user edits.
   */
  public dismissRestore(): void {
    this._canRestoreBackup = false;
  }


  /**
   * Remove the active editing session's backup.
   * This happens when:
   * - The user switches sources with the source switcher
   * - The edits were uploaded, so restoring them would upload them twice
   *
   * Removes the active session from IndexedDB and clears the legacy localStorage key.
   * Until the next reset (which every caller does next), the history isn't backed up again.
   */
  public clearBackup(): void {
    const context = this.context;
    const database = context.systems.database;   // optional
    const scheduler = context.systems.scheduler;
    const storage = context.systems.storage!;
    const uploader = context.systems.uploader;

    this._canRestoreBackup = false;
    this._isBackupCleared = true;
    scheduler?.cancel('edit-backup');

    const id = this._sessionID;
    this._sessionID = null;
    this._activeSession = null;
    this._setOwnedSessionID(null);

    if (id && database) {
      database.delete('sessions', id).catch(() => { /* best effort */ });
    }
    storage.removeItem(this._backupKey());   // legacy localStorage key

    // clear the draft changeset metadata associated with the saved history
    uploader?.clearDraft();
  }


  /**
   * Back up the edits and mark the session as being uploaded to a changeset.
   * The uploader calls this after creating the changeset and before uploading, and waits for it:
   * if the tab closes during the upload, the next tab can ask the OSM API whether it went through.
   * This writes even in save mode, where backups are otherwise skipped.
   * @param changesetID - The changeset the edits are uploaded to
   * @param apiURL - The OSM API they are uploaded to
   * @return Promise resolved when the write completes (or fails silently)
   */
  public markUploadAsync(changesetID: string, apiURL: string): Promise<void> {
    const context = this.context;
    const database = context.systems.database;   // optional

    const backup = this.toBackup();
    if (!database || !backup) return Promise.resolve();

    this._sessionID ??= this._newSessionID();
    const upload: SessionUpload = { changesetID, apiURL, startedAt: Date.now() };
    return this._saveSessionAsync(database, this._sessionID, backup, upload);
  }


  /**
   * Remove the active session's upload mark, because we know the upload wasn't applied
   * (or the user chose to restore the session anyway).
   * @param changesetID - Optional, remove the mark only if it's for this changeset, so that a
   *   failure before uploading (e.g. creating the changeset) can't remove an earlier upload's mark
   * @return Promise resolved when the write completes (or fails silently)
   */
  public async clearUploadMarkAsync(changesetID?: string): Promise<void> {
    const context = this.context;
    const database = context.systems.database;   // optional

    const record = this._activeSession;
    if (!database || !record?.upload) return;
    if (changesetID !== undefined && record.upload.changesetID !== changesetID) return;

    delete record.upload;
    try {
      await database.put('sessions', record);
    } catch {
      // best effort
    }
  }


  /**
   * Let go of the active session without removing it, so the next start settles it.
   * The uploader calls this when it can't tell whether an upload went through: the session keeps its
   * upload mark, and this tab starts over, so the edits can't be uploaded twice. The next start asks
   * the API whether the upload landed: if it did, the session is deleted, and if not, it's offered for
   * restore (see `_settleUploadsAsync`). Its heartbeat is cleared, so no tab takes it for one that's
   * still open.
   * @return Promise resolved with `true` if the marked session is in durable storage, or `false` if
   *   it isn't (no database, or the write failed), so the edits would be lost if this tab started over
   */
  public async releaseSessionAsync(): Promise<boolean> {
    const context = this.context;
    const database = context.systems.database;     // optional
    const scheduler = context.systems.scheduler;   // optional

    const id = this._sessionID;
    const record = this._activeSession;
    if (!database?.isAvailable || !id || !record?.upload) return false;

    // Let go first, so a heartbeat during the write can't mark it live again.
    scheduler?.cancel('edit-backup');
    this._sessionID = null;
    this._activeSession = null;
    this._setOwnedSessionID(null);

    record.heartbeatAt = 0;
    try {
      await database.put('sessions', record);
      return true;
    } catch {
      // Keep it, or the next backup would start a second session with the same edits, unmarked.
      this._sessionID = id;
      this._activeSession = record;
      this._setOwnedSessionID(id);
      return false;
    }
  }


  /**
   * Settle the sessions whose upload was interrupted (their tab closed while uploading), by asking
   * the OSM API about the changeset. Uploads are all or nothing, so:
   * - if the changeset has changes, the upload went through: the session is deleted quietly (nothing
   *   edits a marked session, see `releaseSessionAsync`, so it holds just the uploaded edits)
   * - if it has none and it's closed, or the upload started long ago, it never landed: the mark is removed
   * - if it has none, is open, and the upload started recently, the server may still be working on it,
   *   so the session isn't offered this time
   * - if the API can't be asked, the session keeps its mark, and the restore screen warns
   * @return Promise resolved when all marked sessions are settled
   */
  protected async _settleUploadsAsync(): Promise<void> {
    const context = this.context;
    const database = context.systems.database;   // optional
    if (!database) return;

    let records: SessionRecord[];
    try {
      records = await database.getAllFromIndex<SessionRecord>('sessions', 'by-origin', this._origin());
    } catch {
      return;
    }

    const now = Date.now();
    const toSettle = records.filter(record => record.upload && !this._isLiveElsewhere(record, now));

    await Promise.all(toSettle.map(async record => {
      const upload = record.upload!;
      const result = await this._checkUploadAsync(upload);

      if (result === 'uploaded') {
        await this.deleteSessionAsync(record.id);
      } else if (result === 'failed') {
        delete record.upload;
        try {
          await database.put('sessions', record);
        } catch {
          // best effort
        }
      } else if (result === 'pending') {
        this._pendingUploadIDs.add(record.id);
      }
    }));
  }


  /**
   * Ask the OSM API whether an upload went through.
   * @param upload - The session's upload mark
   * @return `'uploaded'`, `'failed'`, `'pending'` (the server may still be working on it),
   *   or `'unknown'` (the API couldn't be asked or didn't answer in time, or it's not the API we're connected to)
   */
  protected async _checkUploadAsync(upload: SessionUpload): Promise<'uploaded' | 'failed' | 'pending' | 'unknown'> {
    const context = this.context;
    const osm = context.services.osm;   // optional

    if (!osm || osm.apiroot !== upload.apiURL) return 'unknown';

    let handle: ReturnType<typeof globalThis.setTimeout> | undefined;
    try {
      const timeout = new Promise<never>((_, reject) => {
        handle = globalThis.setTimeout(() => reject(new Error('Timed out')), UPLOAD_CHECK_MS);
      });
      const changeset = await Promise.race([osm.loadChangesetAsync(upload.changesetID), timeout]);
      if (Number(changeset.changes_count) > 0) return 'uploaded';

      const isOpen = String(changeset.open) === 'true';   // a boolean in JSON, a string in XML
      if (isOpen && Date.now() - upload.startedAt < UPLOAD_PENDING_MS) return 'pending';
      return 'failed';
    } catch {
      return 'unknown';
    } finally {
      globalThis.clearTimeout(handle);
    }
  }


  /**
   * Persist an editing session to the `DatabaseSystem` 'sessions' store.
   * Stores the structured backup object directly (no `JSON.stringify`), along with lightweight
   * metadata (timestamps, edit count, bbox, tag summary) for the restore UI. Best-effort.
   * An upload mark is kept until `clearUploadMarkAsync` removes it, so if we can't tell whether an
   * upload went through, later backups don't hide that.
   * @param database - The database system to write to
   * @param id - The session id to write under
   * @param backup - The structured backup object to store
   * @param upload - Optional, marks the session as being uploaded
   * @return Promise resolved when the write completes (or fails silently)
   */
  protected async _saveSessionAsync(database: DatabaseSystem, id: SessionID, backup: BackupJSON, upload?: SessionUpload): Promise<void> {
    const osm = this.context.services.osm;   // optional

    const now = Date.now();
    try {
      const existing = await database.get<SessionRecord>('sessions', id);
      // The editor moved on to another session while this was reading (e.g. `continueSession`, which
      // deleted this one), so don't write it back.  The next backup saves the edits in the new session.
      if (id !== this._sessionID) return;

      const meta = this._computeSessionMeta(backup);
      const apiURL = osm?.apiroot ?? existing?.apiURL;
      const record: SessionRecord = {
        id,
        origin: this._origin(),
        ...(apiURL && { apiURL }),
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        heartbeatAt: now,   // a fresh backup also proves the session is live
        editCount: meta.editCount,
        bbox: meta.bbox,
        summary: meta.summary,
        backupVersion: backup.version,
        data: backup
      };
      const mark = upload ?? existing?.upload;
      if (mark) {
        record.upload = mark;
      }
      await database.put('sessions', record);
      if (id !== this._sessionID) return;       // moved on while writing (see above)

      this._activeSession = record;             // cache for the liveness heartbeat (no re-read)
      this._setOwnedSessionID(id);              // this tab owns this session (survives reload)
      this._setBackupStatus(true);
    } catch {
      this._setBackupStatus(false);
    }
  }


  /**
   * Build a synthetic `SessionRecord` for the legacy localStorage backup, if present.
   * @return The synthetic legacy session, or `null` if there is no legacy backup
   */
  protected _legacySession(): SessionRecord | null {
    const storage = this.context.systems.storage!;
    const json = storage.getItem(this._backupKey());
    if (!json) return null;

    try {
      const backup = JSON.parse(json) as BackupJSON;
      const meta = this._computeSessionMeta(backup);
      const when = backup.timestamp ?? 0;   // legacy backups may predate reliable timestamps
      return {
        id: this._backupKey(),
        origin: this._origin(),
        createdAt: when,
        updatedAt: when,
        editCount: meta.editCount,
        bbox: meta.bbox,
        summary: meta.summary,
        backupVersion: backup.version,
        legacy: true,
        data: backup
      };
    } catch {
      return null;
    }
  }


  /**
   * Whether any *restorable* sessions exist for this origin — i.e. sessions not currently open in
   * another live tab. Delegates to `listRestorableSessionsAsync` so the liveness filter is applied
   * consistently with what the restore UI will show.
   * @param anyAPI - `true` to count sessions made on another OSM API too (see `listRestorableSessionsAsync`)
   * @return Promise resolving to `true` if there is at least one restorable session
   */
  protected async _hasRestorableSessionsAsync(anyAPI: boolean = false): Promise<boolean> {
    const list = await this.listRestorableSessionsAsync(anyAPI);
    return list.length > 0;
  }


  /**
   * Whether a session's edits were made on the OSM API we're connected to now. Restoring them on
   * another API (e.g. edits made on the dev API, restored on live) would fetch the base versions of
   * unrelated features with the same IDs, and could upload the edits over them.
   * A session saved before sessions recorded their API counts as made on this one.
   * @param record - The session record
   * @return `true` if the session can be restored here
   */
  protected _isOnThisAPI(record: SessionRecord): boolean {
    const osm = this.context.services.osm;   // optional

    if (!osm || !record.apiURL) return true;
    return record.apiURL === osm.apiroot;
  }


  /**
   * Whether a session record is currently open in **another** live tab (a recent heartbeat), and so
   * should not be offered for restore here. Never true for the session this tab already owns (the
   * active session, or the one it owned before a reload — tracked in `sessionStorage`), nor for a
   * legacy localStorage snapshot (which no tab heartbeats).
   * @param record - The session record to test
   * @param now - The current time (ms since epoch)
   * @return `true` if the session appears to be in use by another live tab
   */
  protected _isLiveElsewhere(record: SessionRecord, now: number): boolean {
    if (record.legacy) return false;
    if (record.id === this._sessionID) return false;        // our active session
    if (record.id === this._ownedSessionID()) return false; // our own session from before a reload
    return (now - (record.heartbeatAt ?? 0)) < SESSION_LIVE_MS;
  }


  /**
   * Start the periodic liveness heartbeat that keeps the active session marked "in use" so other
   * tabs don't offer to restore it. Idempotent, browser-only (skipped in headless/CLI/tests), and
   * prefers the `SchedulerSystem` when present, falling back to `globalThis.setInterval`.
   */
  protected _startHeartbeat(): void {
    if (this._heartbeatStarted) return;

    const isTestEnvironment = (!('window' in globalThis)) || ('assert' in globalThis) || ('expect' in globalThis);
    if (isTestEnvironment) return;

    const scheduler = this.context.systems.scheduler;   // optional

    this._heartbeatStarted = true;
    if (scheduler) {
      scheduler.setInterval('edit-heartbeat', () => this._heartbeatNow(), { ms: SESSION_HEARTBEAT_MS });
    } else {
      this._heartbeatHandle = globalThis.setInterval(() => this._heartbeatNow(), SESSION_HEARTBEAT_MS);
    }
  }


  /**
   * Refresh the active session's liveness heartbeat now (fire-and-forget).
   * No-op when there is no active session or no database.
   */
  protected _heartbeatNow(): void {
    this._heartbeatAsync();
  }


  /**
   * Re-write the active session record (or the held one, see `holdSession`) with a fresh `heartbeatAt`,
   * proving to other tabs that this session is still open. Uses the cached record (no read) so it
   * cannot race with `immediateBackup`. Best-effort — errors are swallowed and do not flap the backup status.
   * @return Promise resolved when the heartbeat write completes (or is skipped)
   */
  protected async _heartbeatAsync(): Promise<void> {
    const database = this.context.systems.database;   // optional
    const record = this._activeSession ?? this._heldSession;
    if (!database || !record) return;

    record.heartbeatAt = Date.now();
    try {
      await database.put('sessions', record);
    } catch {
      // best effort — a missed heartbeat just means another tab might offer this session sooner
    }
  }


  /**
   * The session id this tab owns, persisted in `sessionStorage` so it survives a page reload (but
   * not a new tab, and a duplicated tab forgets it, see `_forgetCopiedSession`). Used to distinguish "my own session, just reloaded" from "a session
   * open in another tab" when deciding what to offer for restore.
   * @return The owned session id, or `null` if none / `sessionStorage` is unavailable
   */
  protected _ownedSessionID(): SessionID | null {
    try {
      return (globalThis.sessionStorage?.getItem(this._ownSessionKey()) as SessionID | null) ?? null;
    } catch {
      return null;
    }
  }


  /**
   * Record (or clear) the session id this tab owns in `sessionStorage`.
   * @param id - The owned session id, or `null` to clear it
   */
  protected _setOwnedSessionID(id: SessionID | null): void {
    try {
      const ss = globalThis.sessionStorage;
      if (!ss) return;
      if (id) {
        ss.setItem(this._ownSessionKey(), id);
      } else {
        ss.removeItem(this._ownSessionKey());
      }
    } catch {
      // ignore — sessionStorage may be unavailable (private mode / non-browser)
    }
  }


  /**
   * The `sessionStorage` key under which this tab records the session it owns.
   * @return The per-origin owned-session key
   */
  protected _ownSessionKey(): string {
    return `Rapid_${this._origin()}_active_session`;
  }


  /**
   * Forget the owned session (`_ownedSessionID`) if this page didn't get it from a reload.
   * "Duplicate tab" copies `sessionStorage` from a tab that's still open, owned session and all, and
   * then both tabs would treat that session as their own. A reload marks the page as gone first
   * (`_markPageHidden`), so a copy without the mark is the other tab's. (A tab that crashed has no
   * mark either: its session is offered for restore once its heartbeat goes stale.)
   */
  protected _forgetCopiedSession(): void {
    try {
      const ss = globalThis.sessionStorage;
      if (!ss) return;
      const key = this._ownSessionKey();
      const wasHidden = ss.getItem(`${key}_hidden`);
      ss.removeItem(`${key}_hidden`);
      if (!wasHidden) ss.removeItem(key);
    } catch {
      // ignore — sessionStorage may be unavailable (private mode / non-browser)
    }
  }


  /**
   * Mark (or unmark) this page as gone in `sessionStorage`, so a reload keeps the owned session.
   * @param hidden - `true` on `pagehide`, `false` when the page comes back from the back/forward cache
   */
  protected _markPageHidden(hidden: boolean): void {
    try {
      const ss = globalThis.sessionStorage;
      if (!ss) return;
      const key = `${this._ownSessionKey()}_hidden`;
      if (hidden) {
        ss.setItem(key, '1');
      } else {
        ss.removeItem(key);
      }
    } catch {
      // ignore — sessionStorage may be unavailable (private mode / non-browser)
    }
  }


  /**
   * Compute lightweight metadata describing a backup, for the restore UI.
   * @param backup - The structured backup object
   * @return The computed session metadata
   */
  protected _computeSessionMeta(backup: BackupJSON): SessionMetadata {
    return {
      editCount: Math.max(0, backup.index ?? 0),
      bbox: this._backupBBox(backup),
      summary: this._backupSummary(backup)
    };
  }


  /**
   * Compute the bounding box of a backup's edits from any node locations it contains.
   * @param backup - The structured backup object
   * @return The bounding box, or `undefined` if no locations were found
   */
  protected _backupBBox(backup: BackupJSON): SessionBBox | undefined {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;

    const scan = (arr: unknown[] | undefined): void => {
      for (const entity of arr ?? []) {
        const loc = (entity as { loc?: [number, number] }).loc;
        if (Array.isArray(loc) && loc.length === 2 && typeof loc[0] === 'number' && typeof loc[1] === 'number') {
          if (loc[0] < minX) minX = loc[0];
          if (loc[1] < minY) minY = loc[1];
          if (loc[0] > maxX) maxX = loc[0];
          if (loc[1] > maxY) maxY = loc[1];
        }
      }
    };

    scan(backup.entities);
    scan(backup.baseEntities);

    // Each edit's extent also covers what it deleted (v4 backups don't store deleted entities)
    for (const item of backup.stack ?? []) {
      const extent = (item as { props?: EditProps })?.props?.extent;
      if (Array.isArray(extent) && extent.length === 4) {
        scan([{ loc: [extent[0], extent[1]] }, { loc: [extent[2], extent[3]] }]);
      }
    }

    if (minX === Infinity) return undefined;
    return { minX, minY, maxX, maxY };
  }


  /**
   * Summarize a backup as a short list of its most common feature tag keys.
   * (A lightweight heuristic — a preset-based summary would give nicer labels; refine later.)
   * @param backup - The structured backup object
   * @param limit - Maximum number of tag keys to return
   * @return The most common feature tag keys (e.g. `['building', 'highway']`)
   */
  protected _backupSummary(backup: BackupJSON, limit = 3): string[] {
    const PRIORITY = [
      'building', 'highway', 'natural', 'landuse', 'waterway', 'amenity',
      'leisure', 'barrier', 'power', 'railway', 'shop', 'man_made', 'boundary', 'place'
    ];
    const counts = new Map<string, number>();

    for (const entity of backup.entities ?? []) {
      const tags = (entity as { tags?: Record<string, string> }).tags;
      if (!tags) continue;

      let key = PRIORITY.find(k => tags[k] !== undefined);
      key ??= Object.keys(tags).find(k => !k.startsWith('addr:') && k !== 'source' && k !== 'name');
      if (key) {
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }

    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit)
      .map(([key]) => key);
  }


  /**
   * The `window.location.origin`, used to scope sessions (falls back to `'headless'` in tests/CLI).
   * @return The current origin string
   */
  protected _origin(): string {
    return globalThis?.location?.origin || 'headless';
  }


  /**
   * Mint a new unique session id.
   * @return A `crypto.randomUUID`, or a timestamp-based fallback if unavailable
   */
  protected _newSessionID(): SessionID {
    return globalThis.crypto?.randomUUID?.() ??
      `session-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  }


  /**
   * Update the backup-status flag and emit `backupstatuschange` on a transition.
   * @param ok - `true` if the most recent backup write succeeded
   */
  protected _setBackupStatus(ok: boolean): void {
    if (ok !== this._backupStatus) {
      this._backupStatus = ok;
      this.emit('backupstatuschange', this._backupStatus);
    }
  }


  /**
   * Generate the key for the **legacy** localStorage backup.
   * Rapid no longer writes to this key; it is read-only and used only to detect and restore a
   * session saved by an older version (which is then upgraded to an IndexedDB session).
   * It uses `window.location.origin` to avoid conflicts with other instances of Rapid.
   * @return The legacy localStorage key for saved edits
   */
  protected _backupKey(): string {
    const key = globalThis?.location?.origin || 'headless';
    return `Rapid_${key}_saved_history`;
  }


  /**
   * Finish the `staging` edit, so it can go into the history.
   * Fills in what was selected before it and where the change is, unless the committer gave them.
   * @param props - Props describing the Edit, from the code that commits it
   * @param prev - The edit this one follows
   * @param replaced - The edit this one replaces, for `commitAppend()`
   * @return A new Edit with the staging graph and the full props
   */
  protected _finishStaging<P extends EditProps>(props: P | undefined, prev: Edit, replaced?: Edit): Edit<P> {
    const context = this.context;
    const graph = this._staging.graph;

    // The graph goes into the history, so it may no longer change.
    // Its journal covers what changed since `prev`, including the replaced edit's changes.
    if (replaced) {
      graph.absorbJournal(replaced.graph);
    }
    graph.freeze();

    const selectionBefore = props?.selectionBefore ?? replaced?.props.selectionBefore ?? context.mode?.selectedIDs;
    const extent = props?.extent ?? this._changeExtent(prev.graph, graph, graph.changedIDs)?.rectangle();

    return new Edit<P>(context, graph, {
      ...props,
      ...(selectionBefore && { selectionBefore }),
      ...(extent && { extent }),
      sources: this._gatherSources(props?.sources),
      transform: context.viewport.transform.props
    } as Partial<P>);
  }


  /**
   * Make the return Edit, to take the user back to where they are now: what they're looking at,
   * and what they have selected.
   * @return The return Edit
   */
  protected _makeReturnEdit(): Edit {
    const context = this.context;

    return new Edit(context, this.stable.graph, {
      stringID: 'redo.return_view',
      selectionAfter: context.mode?.selectedIDs ?? [],
      transform: context.viewport.transform.props
    });
  }


  /**
   * Find where the OSM data changed between two graphs: the nodes, and the nodes of the ways,
   * that were created, modified or deleted. Relations changed on their own use their own extent.
   * @param before - The graph before the change
   * @param after - The graph after the change
   * @param candidateIDs - Every ID that may differ between the two graphs
   * @return The Extent of the change, or `undefined` if no located OSM data changed
   */
  protected _changeExtent(before: Graph, after: Graph, candidateIDs: ReadonlySet<EntityID>): Extent | undefined {
    if (before === after) return;

    const extent = new Extent();
    let found = false;

    const extendWith = (entity: OsmEntity, graph: Graph) => {
      if (entity.type === 'node') {
        const loc = (entity as OsmNode).loc;
        if (loc) {
          extent.extendSelf(loc);
          found = true;
        }
      } else if (entity.type === 'way') {
        for (const nodeID of (entity as OsmWay).nodes) {
          const loc = (graph.hasEntity(nodeID) as OsmNode | undefined)?.loc;
          if (loc) {
            extent.extendSelf(loc);
            found = true;
          }
        }
      } else {
        const other = graph.extent(entity);
        if (other) {
          extent.extendSelf(other);
          found = true;
        }
      }
    };

    const difference = new Difference(before, after, candidateIDs);
    for (const entity of difference.created())   extendWith(entity, after);
    for (const entity of difference.modified())  extendWith(entity, after);
    for (const entity of difference.deleted())   extendWith(entity, before);

    return found ? extent : undefined;
  }


  /**
   * Convert a history item from a backup made before edits had props (before October 2026).
   * Rapid edits stored an object annotation, its `type` and other keys become props.
   * A label was already translated, so it's kept as the plain-text `annotation` prop.
   * @param item - The history item from the backup
   * @return Props for the Edit
   */
  protected _legacyEditProps(item: Record<string, unknown>): EditProps {
    const props: EditProps & Record<string, unknown> = {};

    const annotation = item.annotation;
    if (typeof annotation === 'string') {
      props.annotation = annotation;
    } else if (annotation && typeof annotation === 'object') {
      const { description, ...rest } = annotation as Record<string, unknown>;
      Object.assign(props, rest);
      if (typeof description === 'string') props.annotation = description;
    }

    if (Array.isArray(item.selectedIDs))  props.selectionAfter = item.selectedIDs as EntityID[];

    const sources: EditSources = {};
    if (Array.isArray(item.imageryUsed))  sources.imagery = item.imageryUsed as string[];
    if (Array.isArray(item.photosUsed))   sources.photos = item.photosUsed as string[];
    if (Array.isArray(item.dataUsed))     sources.data = item.dataUsed as string[];
    props.sources = sources;

    // Handle legacy transform scale parameter, if found
    const transform = item.transform as (TransformProps & { k?: number }) | undefined;
    if (transform?.k) {
      transform.z = geoScaleToZoom(transform.k);
      delete transform.k;
    }
    if (transform)  props.transform = transform;

    return props;
  }


  /**
   * Upgrade the props of an edit backed up by an older Rapid.
   * - For a short time in October 2026, edit props had `selectedIDs` (assumed OSM) instead of `selection`,
   *   and `selection` and `selectionBefore` grouped the data IDs by layer (`{ osm: ['w1'] }`). They're
   *   a plain `DataID[]` now (see `design/data-ids.md`).
   * - Until November 2026, `selectionAfter` was called `selection`.
   * Selections also drop the data IDs that named other data before the reload (`isStableDataID`).
   * @param props - The props from the backup
   * @return The props, upgraded
   */
  protected _upgradeEditProps(props: EditProps & { selectedIDs?: EntityID[], selection?: unknown }): EditProps {
    const { selectedIDs, selection, ...rest } = props;
    rest.selectionAfter ??= (selection ?? selectedIDs) as DataID[] | undefined;

    // Flatten a selection grouped by layer
    const flatten = (selection: unknown): DataID[] | undefined => {
      if (!selection) return undefined;
      const dataIDs = Array.isArray(selection) ? selection as DataID[] : Object.values(selection as LegacyEditSelection).flat();
      return dataIDs.filter(isStableDataID);
    };
    rest.selectionAfter = flatten(rest.selectionAfter);
    rest.selectionBefore = flatten(rest.selectionBefore);
    if (!rest.selectionAfter) delete rest.selectionAfter;
    if (!rest.selectionBefore) delete rest.selectionBefore;

    return rest;
  }


  /**
   * Get the sources used to make the `staging` edit.
   * @param given - Sources passed by the code that commits the edit, e.g. the dataset of an accepted Rapid feature
   * @return sources Object containing `imagery`, `photos`, `data` properties
   */
  protected _gatherSources(given?: EditSources): EditSources {
    const context = this.context;
    const gfx = context.systems.gfx;
    const imagery = context.systems.imagery;
    const photos = context.systems.photos;

    const sources: EditSources = {};

    if (imagery) {
      const imageryUsed = imagery.imageryUsed();
      if (imageryUsed.length)  {
        sources.imagery = imageryUsed;
      }
    }

    if (photos) {
      const photosUsed = photos.photosUsed();
      if (photosUsed.length) {
        sources.photos = photosUsed;
      }
    }

    const dataUsed = [...(given?.data ?? [])];
    if (gfx?.scene) {
      const customLayer = gfx.scene.layers.get('custom-data') as any;
      dataUsed.push(...(customLayer?.dataUsed() ?? []));
    }
    if (dataUsed.length) {
      sources.data = dataUsed;
    }

    return sources;
  }


  /**
   * Internal `_perform`, accepts both Actions array and eased time,
   * Performs the edits and emits no events.
   * @param actions - Array of Action functions to perform
   * @param t - Eased time, should be in the range [0..1]
   */
  protected _perform(actions: Action[], t: number = 1): void {
    const graph = this._staging.graph!;
    graph.commit();   // writes made to staging outside of a perform (e.g. a merge's restores)

    // The actions run inside a savepoint: if one throws, staging goes back to how it was,
    // even if an action committed partway through.
    graph.beginSavepoint();
    let result = graph;
    try {
      for (const fn of actions) {
        if (typeof fn === 'function') {
          result = fn(result, t);
        }
      }
      result.commit();   // so `stagingchange` always arrives with staging's geometry current
    } catch (err) {
      graph.rollbackToSavepoint();
      throw err;
    } finally {
      graph.endSavepoint();
    }

    this._staging.graph = result;
    this._hasWorkInProgress = true;
  }


  /**
   * Responds to a schema change: if what counts as an area changed, the base rebuilds the shapes of
   * the ways that flipped between line and area (and the relations that contain them), and stable
   * and staging check their own. The other graphs check theirs when they become current.
   * A flip doesn't change a shape's extent, so the indexes stay as they are.
   */
  protected _checkAreas(): void {
    const context = this.context;
    const schema = context.systems.schema;
    if (!schema || schema.areaGeneration === this._areaGeneration) return;

    this._areaGeneration = schema.areaGeneration;
    this.base.graph!.checkAreas();
    this.stable.graph!.syncWithBase();
    this.staging.graph!.syncWithBase();
  }


  /**
   * This replaces the `staging` work-in-progress edit with a fresh copy of `stable`.
   * Rolls back the edits and emits no events.
   */
  protected _replaceStaging(): void {
    // What the old staging graph wrote may differ in the new one.
    const oldGraph = this._staging?.graph;
    if (oldGraph) {
      this._stagingCandidates = this._stagingCandidates.union(oldGraph.changedIDs);
    }

    // A graph from the history may have missed changes to the base while it wasn't current.
    // (The shapes it rebuilds differ from what the indexes hold only where its edits differ from the
    // graph before, and the next emit's `complete()` includes what contains those.)
    const stableGraph = this.stable.graph!;
    stableGraph.syncWithBase();
    this._staging = new Edit(this.context, new Graph(stableGraph));
    this._hasWorkInProgress = false;
  }


  /**
   * Adds IDs that may have changed in `stable` (and so in `staging`) since the last emit.
   * Called whenever `stable` moves: commit, undo, redo, checkpoints, restore.
   * @param entityIDs - The IDs that may have changed
   */
  protected _addStableCandidates(entityIDs: ReadonlySet<EntityID>): void {
    for (const entityID of entityIDs) {
      this._stableCandidates.add(entityID);
      this._stagingCandidates.add(entityID);
    }
  }


  /**
   * Adds the IDs that may differ between two places in the history, as candidates.
   * Each graph's journal lists what it changed from the graph before it, so the IDs
   * are the journals of the graphs after the place where the two histories split.
   * @param oldHistory - The history before the move
   * @param oldIndex - The index before the move
   */
  protected _addHistoryPathCandidates(oldHistory: Edit[], oldIndex: number): void {
    const newHistory = this._history;
    const newIndex = this._index;

    let split = 0;   // the last index both histories share
    const max = Math.min(oldIndex, newIndex);
    while (split < max && oldHistory[split + 1] === newHistory[split + 1]) {
      split++;
    }
    for (let i = split + 1; i <= oldIndex; i++) {
      this._addStableCandidates(oldHistory[i].graph.changedIDs);
    }
    for (let i = split + 1; i <= newIndex; i++) {
      this._addStableCandidates(newHistory[i].graph.changedIDs);
    }
  }


  /**
   * Merge newly-downloaded entities into an OSM cache that reflects the given graph.
   * New base data should appear in the cache unless the graph locally overrides or deletes it.
   * (Only the base index is a full copy. The local indexes are synced from their graphs, `_syncLocalIndex`.)
   * @param spatialID - the OSM spatial cache to update
   * @param graph - the graph this cache reflects (the base)
   * @param entities - the newly-merged entities
   */
  protected _mergeIntoCache(spatialID: SpatialID, graph: Graph, entities: OsmEntity[]): void {
    const spatial = this.context.systems.spatial;
    if (!spatial) return;

    const toReplace: OsmEntity[] = [];
    for (const entity of entities) {
      const current = graph.hasEntity(entity.id);  // a local override or deletion wins
      if (current?.visible) {
        toReplace.push(current);
      } else {
        spatial.removeItems(spatialID, entity.id);
        this._removeWaySegments(spatialID, entity.id);
      }
    }

    spatial.replaceData(spatialID, toReplace, graph);

    this._updateWaySegments(spatialID, toReplace.filter(entity => entity.type === 'way') as OsmWay[], graph);
  }


  /**
   * Get (or create) the per-way segment-id tracking map for an OSM cache.
   * @param spatialID - the OSM spatial cache
   * @return Map of wayID to its segment box ids
   */
  protected _segmentTracker(spatialID: SpatialID): Map<EntityID, EntityID[]> {
    let tracker = this._osmSegmentIDs.get(spatialID);
    if (!tracker) {
      tracker = new Map<EntityID, EntityID[]>();
      this._osmSegmentIDs.set(spatialID, tracker);
    }
    return tracker;
  }


  /**
   * Build `SpatialItem`s (with world-coordinate extents) for a way's segments.
   * @param way - the way whose segments to build
   * @param graph - the graph holding the node positions
   * @return Array of SpatialItems, one per segment
   */
  protected _segmentItems(way: OsmWay, graph: Graph): SpatialItem[] {
    const items: SpatialItem[] = [];

    // The way's shape has its nodes' world coordinates already, one for each node when they're all
    // loaded: read them there instead of looking up and projecting both ends of every segment.
    const world = graph.geometry(way).parts[0]?.world?.flat?.[0];
    if (world?.length === way.nodes.length * 2) {
      for (const seg of way.segments(graph)) {
        const i = seg.index * 2;
        const ax = world[i], ay = world[i + 1], bx = world[i + 2], by = world[i + 3];
        items.push({
          id: seg.id,
          contents: seg,
          minX: Math.min(ax, bx),
          minY: Math.min(ay, by),
          maxX: Math.max(ax, bx),
          maxY: Math.max(ay, by)
        });
      }
      return items;
    }

    for (const seg of way.segments(graph)) {
      const n0 = graph.hasEntity(seg.edge[0]) as OsmNode | undefined;
      const n1 = graph.hasEntity(seg.edge[1]) as OsmNode | undefined;
      if (!n0?.loc || !n1?.loc) continue;

      const [ax, ay] = projWgs84ToWorld(n0.loc);
      const [bx, by] = projWgs84ToWorld(n1.loc);
      items.push({
        id: seg.id,
        contents: seg,
        minX: Math.min(ax, bx),
        minY: Math.min(ay, by),
        maxX: Math.max(ax, bx),
        maxY: Math.max(ay, by)
      });
    }
    return items;
  }


  /**
   * Add or update ways' segments in an OSM spatial cache, tracking the segment ids
   *  so they can be removed later even if the segment count changes.
   * All of them go in with one write: a write per way cost a merge on a Surface Pro 4 tens of
   * milliseconds, each one a bulk load of a few segments.
   * @param spatialID - the OSM spatial cache to update
   * @param ways - the ways whose segments to index
   * @param graph - the graph holding the node positions
   */
  protected _updateWaySegments(spatialID: SpatialID, ways: Iterable<OsmWay>, graph: Graph): void {
    const spatial = this.context.systems.spatial;
    if (!spatial) return;

    const tracker = this._segmentTracker(spatialID);
    const segSpatialID = spatialID + '-segments';
    const toRemove: EntityID[] = [];
    const toInsert: SpatialItem[] = [];
    for (const way of ways) {
      const prevIDs = tracker.get(way.id);
      if (prevIDs?.length) {
        toRemove.push(...prevIDs);
      }

      const items = this._segmentItems(way, graph);
      if (items.length) {
        toInsert.push(...items);
        tracker.set(way.id, items.map(item => item.id));
      } else {
        tracker.delete(way.id);
      }
    }

    if (toRemove.length) {
      spatial.removeItems(segSpatialID, toRemove);
    }
    if (toInsert.length) {
      spatial.replaceItems(segSpatialID, toInsert);
    }
  }


  /**
   * Remove a way's tracked segments from an OSM spatial cache.
   * No-op if the id is not a tracked way.
   * @param spatialID - the OSM spatial cache to update
   * @param wayID - the wayID whose segments to remove
   */
  protected _removeWaySegments(spatialID: SpatialID, wayID: EntityID): void {
    const spatial = this.context.systems.spatial;
    if (!spatial) return;

    const tracker = this._segmentTracker(spatialID);
    const prevIDs = tracker.get(wayID);
    const segSpatialID = spatialID + '-segments';
    if (prevIDs?.length) {
      spatial.removeItems(segSpatialID, prevIDs);
    }
    tracker.delete(wayID);
  }


  /**
   * Recalculate the differences and emit `stablechange` and `stagingchange` events.
   * @return Difference between before and after of `staging` Edit
   */
  protected _emitChanges(): Difference | undefined {
    if (this._inTransaction) return;

    const stableGraph = this.stable.graph!;
    const stagingGraph = this.staging.graph!;
    let stagingDifference: Difference | undefined;

    // Note: `this._hasWorkInProgress` is included here because in some cases the graph
    // won't actually change - for example an Action that exits early or "performs" a no-op.
    // We still want to generate an empty Difference and emit 'stagingchange' in these situations.
    if (this._stagingKey !== stagingGraph.key || this._hasWorkInProgress) {
      const emitted = this._emittedStaging;
      const candidates = new Set<EntityID>(this._stagingCandidates)
        .union(emitted.values)
        .union(stagingGraph.changedIDs);
      stagingDifference = new Difference(emitted.from, stagingGraph, candidates, emitted.values);

      // Every graph keeps its own shapes, so a replaced staging graph (undo, redo, revert, …)
      // needs nothing recomputed. (Before step 6 of design/graph-geometry.md, shapes lived on the
      // objects that every graph shares, and the emit recomputed them here.)
      this._syncLocalIndex('editor_staging', stagingGraph);
      this._stagingKey = stagingGraph.key;
      this._emittedStaging = {
        from: stableGraph,
        values: new Map([...stagingGraph.changedIDs].map(entityID => [entityID, stagingGraph.hasEntity(entityID)]))
      };
      this._stagingCandidates.clear();
      this.emit('stagingchange', stagingDifference);
    }

    if (this._stableKey !== stableGraph.key) {
      const emitted = this._emittedStable;
      this._fullDifference.update(stableGraph, this._stableCandidates);
      const stableDifference = new Difference(emitted.from, stableGraph, this._stableCandidates, emitted.values);
      this._syncLocalIndex('editor_stable', stableGraph);
      this._stableKey = stableGraph.key;
      this._emittedStable = { from: stableGraph, values: new Map() };
      this._stableCandidates.clear();
      this.emit('stablechange', stableDifference);
      this.deferredBackup();
    }

    return stagingDifference;  // only one place in the code uses this return - split operation?
  }

}
