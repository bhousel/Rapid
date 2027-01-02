import { FetchTimeoutError } from '../util/fetch_response.ts';

import type { Context } from '../Context.ts';


/** How long to wait before the first retry of a load that failed, in milliseconds. Each one after it waits twice as long. */
const RETRY_MIN_MS = 5_000;
/** The longest wait between two tries, in milliseconds */
const RETRY_MAX_MS = 120_000;


/** What the Rapid menu says about a dataset: a load failed and is tried again, or it isn't any more */
export type DatasetProblem = 'failed' | 'retrying';

/** A load that failed, and hasn't succeeded since */
interface FailedLoad {
  /** How often it has failed */
  failures: number;
  /** When to try again (a `Date.now()` time), or `Infinity` while it's being tried, and if it won't be */
  retryAt: number;
  /** `true` if it isn't tried again */
  isFinal: boolean;
}


/**
 * `DatasetLoads` keeps track of the loads that failed for one Rapid dataset (a tile, a server's list
 * of layers, a file…), so that they're tried again a while later, and the Rapid menu can say so.
 * Whatever loads the data has one for each dataset: its service, or the `RapidDataset`.
 *
 * It sends nothing itself. Datasets are asked for their data on every frame (`PixiLayerRapid`), so
 * the loader asks `begin` before each load, and when a retry is due, this asks for a frame. So
 * nothing is tried again for a dataset that's turned off, or while the map is zoomed out too far.
 */
export class DatasetLoads {
  public context: Context;
  /** The dataset */
  public datasetID: DatasetID;
  /** The loads that failed, by an ID that the loader gives each one */
  protected _failed: Map<string, FailedLoad>;
  /** The timer for the next retry */
  protected _timeoutID: ReturnType<typeof setTimeout> | null;


  /**
   * @param context - Global shared application context
   * @param datasetID - The dataset
   */
  public constructor(context: Context, datasetID: DatasetID) {
    this.context = context;
    this.datasetID = datasetID;
    this._failed = new Map<string, FailedLoad>();
    this._timeoutID = null;
  }


  /**
   * What's wrong with the dataset's data, if anything.
   * @return `retrying` if a load failed and is tried again, `failed` if none of those that failed is,
   *   or `null` if there's nothing wrong
   * @readonly
   */
  public get problem(): DatasetProblem | null {
    if (!this._failed.size) return null;
    return [...this._failed.values()].every(load => load.isFinal) ? 'failed' : 'retrying';
  }


  /**
   * Whether it's time to try a load again. A loader that does nothing while the view stays the same
   * has to look at this too.
   * @return `true` if there's one to try
   * @readonly
   */
  public get isDue(): boolean {
    if (!this._failed.size) return false;
    const now = Date.now();
    return [...this._failed.values()].some(load => load.retryAt <= now);
  }


  /**
   * Whether to start a load now. If it failed before, this also counts as trying it again, so the
   * loader has to say how it went (`succeeded` or `failed`).
   * @param loadID - The load
   * @return `false` if it failed and its time hasn't come, or it's being tried
   */
  public begin(loadID: string): boolean {
    const load = this._failed.get(loadID);
    if (!load) return true;
    if (load.retryAt > Date.now()) return false;
    load.retryAt = Infinity;
    return true;
  }


  /**
   * Forgets that a load failed, since it has succeeded.
   * @param loadID - The load
   */
  public succeeded(loadID: string): void {
    this._change(() => this._failed.delete(loadID));
  }


  /**
   * Records that a load failed, to be tried again later.
   * One that was cancelled didn't fail. (One that ran out of time did, see `FetchTimeoutError`.)
   * @param loadID - The load
   * @param err - Why it failed
   * @param maxRetries - Optional, how often to try it again, if there's a limit
   */
  public failed(loadID: string, err: unknown, maxRetries: number = Infinity): void {
    const load = this._failed.get(loadID);

    if ((err as Error | undefined)?.name === 'AbortError' && !(err instanceof FetchTimeoutError)) {
      if (load && !load.isFinal) load.retryAt = Date.now();   // (it may be wanted again)
      return;
    }

    const failures = (load?.failures ?? 0) + 1;
    const isFinal = failures > maxRetries;
    const wait = Math.min(RETRY_MIN_MS * (2 ** (failures - 1)), RETRY_MAX_MS);
    const retryAt = isFinal ? Infinity : Date.now() + wait;
    this._change(() => this._failed.set(loadID, { failures, retryAt, isFinal }));
    this._scheduleRetry();
  }


  /**
   * Forgets the failed loads that aren't needed now, such as tiles that are out of view.
   * @param isNeeded - Returns whether a load is needed, by its ID
   */
  public retain(isNeeded: (loadID: string) => boolean): void {
    if (!this._failed.size) return;
    this._change(() => {
      for (const loadID of this._failed.keys()) {
        if (!isNeeded(loadID)) this._failed.delete(loadID);
      }
    });
  }


  /**
   * Forgets all the failed loads.
   */
  public clear(): void {
    this.retain(() => false);
    if (this._timeoutID !== null) clearTimeout(this._timeoutID);
    this._timeoutID = null;
  }


  /**
   * Makes a change, and tells the Rapid menu if it makes a difference there.
   * @param fn - Makes the change
   */
  protected _change(fn: () => void): void {
    const rapid = this.context.systems.rapid;   // optional

    const before = this.problem;
    fn();
    if (this.problem !== before) {
      rapid?.emit?.('loadchange', this.datasetID);
    }
  }


  /**
   * Asks for a frame when the next retry is due. The loads are started on that frame, if the dataset
   * is still wanted.
   */
  protected _scheduleRetry(): void {
    const gfx = this.context.systems.gfx;   // optional (without it nothing asks for data on every frame)

    if (this._timeoutID !== null) clearTimeout(this._timeoutID);
    this._timeoutID = null;

    const now = Date.now();
    const times = [...this._failed.values()].map(load => load.retryAt).filter(time => time > now && time < Infinity);
    if (!times.length) return;

    this._timeoutID = setTimeout(() => {
      this._timeoutID = null;
      gfx?.immediateRedraw('rapid');
      this._scheduleRetry();
    }, Math.min(...times) - now);
  }

}
