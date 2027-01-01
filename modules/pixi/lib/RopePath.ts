import { vecAngle, vecLength } from '../../geo/vector.ts';

import type { BBox, Vec2 } from '../../geo/types.ts';


/** A place on the path: where it is, and the direction of the path there (radians from the x-axis) */
export interface RopeStep {
  coord: Vec2;
  angle: number;
}

/** Steps to look for labels on, both inclusive (see `RopePath.pendingRuns`) */
export interface StepRun {
  first: number;
  last: number;
}


/**
 * The path that a line's labels (or a large polygon's) run along, and how much of it has been
 * looked at for places to put them.
 *
 * Labels are placed on evenly spaced steps along the path, numbered from 1: step `n` is
 * `n * spacing` from the start. The path is cut into stretches of `stretchSteps` steps, and each
 * stretch is looked at once, when it comes near the view. So a submarine cable costs what's on
 * screen of it, not the ocean it crosses, and its labels are where they'd be if it had all been
 * done at once. There's no Pixi in this class.
 *
 * See "Label placement" in `design/graphics-system.md`.
 */
export class RopePath {
  /** The points of the path */
  public coords: Vec2[];
  /** The distance between two steps */
  public spacing: number;
  /** The number of steps on the path */
  public numSteps: number;

  /** How many steps make a stretch */
  protected _stretchSteps: number;
  /** How far along the path each of its points is */
  protected _distances: Float64Array;
  /** The stretches that have been looked at, numbered from 0 */
  protected _done: Set<number>;


  /**
   * @param coords - The points of the path
   * @param spacing - The distance between two steps
   * @param stretchSteps - How many steps make a stretch
   */
  public constructor(coords: Vec2[], spacing: number, stretchSteps: number) {
    this.coords = coords;
    this.spacing = spacing;
    this._stretchSteps = stretchSteps;
    this._done = new Set<number>();

    this._distances = new Float64Array(coords.length);
    for (let i = 1; i < coords.length; i++) {
      this._distances[i] = this._distances[i - 1] + vecLength(coords[i - 1], coords[i]);
    }
    const length = this._distances.at(-1) ?? 0;
    this.numSteps = Math.floor(length / spacing);
  }


  /**
   * Whether the whole path has been looked at.
   * @return `true` if no stretch is left
   */
  public get isDone(): boolean {
    return this._done.size >= Math.ceil(this.numSteps / this._stretchSteps);
  }


  /**
   * Finds the stretches that reach into a box and haven't been looked at. Stretches that follow
   * each other make one run.
   * @param box - The box, in the coordinates of the path, or `null` for the whole path
   * @return The runs of steps, from the start of the path to its end
   */
  public pendingRuns(box: BBox | null): StepRun[] {
    const runs: StepRun[] = [];
    if (!this.numSteps || this.isDone) return runs;

    const size = this._stretchSteps;
    const lastStretch = Math.ceil(this.numSteps / size) - 1;
    let next = 0;   // (the stretches come in order, and segments share them)

    const addStretches = (from: number, to: number): void => {
      for (let i = Math.max(from, next); i <= to; i++) {
        if (this._done.has(i)) continue;
        const first = i * size + 1;
        const last = Math.min(first + size - 1, this.numSteps);
        const prev = runs.at(-1);
        if (prev && prev.last === first - 1) {
          prev.last = last;
        } else {
          runs.push({ first: first, last: last });
        }
      }
      next = Math.max(next, to + 1);
    };

    if (!box) {
      addStretches(0, lastStretch);
      return runs;
    }

    const coords = this.coords;
    for (let i = 1; i < coords.length; i++) {
      const inside = segmentInBox(coords[i - 1], coords[i], box);
      if (!inside) continue;
      const start = this._distances[i - 1];
      const length = this._distances[i] - start;
      // The steps on the part of the segment that's in the box
      const first = Math.max(1, Math.ceil((start + inside[0] * length) / this.spacing));
      const last = Math.min(this.numSteps, Math.floor((start + inside[1] * length) / this.spacing));
      if (first > last) continue;
      addStretches(Math.floor((first - 1) / size), Math.floor((last - 1) / size));
    }
    return runs;
  }


  /**
   * Notes that a run has been looked at, so that `pendingRuns` leaves it out.
   * @param run - A run that `pendingRuns` returned
   */
  public markDone(run: StepRun): void {
    const size = this._stretchSteps;
    const to = Math.floor((run.last - 1) / size);
    for (let i = Math.floor((run.first - 1) / size); i <= to; i++) {
      this._done.add(i);
    }
  }


  /**
   * Returns where a step is.
   * @param step - The step, from 1 to `numSteps`
   * @return Its coordinates, and the angle of the segment it's on
   */
  public at(step: number): RopeStep {
    const coords = this.coords;
    const distances = this._distances;
    const distance = step * this.spacing;

    // Find the first point at or past the step. The segment that ends there has the step on it.
    let lo = 1;
    let hi = coords.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (distances[mid] >= distance) {
        hi = mid;
      } else {
        lo = mid + 1;
      }
    }

    const a = coords[lo - 1];
    const b = coords[lo];
    const t = (distance - distances[lo - 1]) / (distances[lo] - distances[lo - 1]);
    return {
      coord: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t],
      angle: vecAngle(a, b)
    };
  }
}


/**
 * Finds the part of a segment that's inside a box (Liang-Barsky).
 * @param a - Where the segment starts
 * @param b - Where it ends
 * @param box - The box
 * @return Where the part starts and ends, as shares of the segment from 0 to 1, or `null` if it's all outside
 */
function segmentInBox(a: Vec2, b: Vec2, box: BBox): Vec2 | null {
  let t0 = 0;
  let t1 = 1;
  for (let axis = 0; axis < 2; axis++) {
    const min = axis === 0 ? box.minX : box.minY;
    const max = axis === 0 ? box.maxX : box.maxY;
    const delta = b[axis] - a[axis];
    if (delta === 0) {
      if (a[axis] < min || a[axis] > max) return null;
      continue;
    }
    const tMin = (min - a[axis]) / delta;
    const tMax = (max - a[axis]) / delta;
    t0 = Math.max(t0, Math.min(tMin, tMax));
    t1 = Math.min(t1, Math.max(tMin, tMax));
    if (t0 > t1) return null;
  }
  return [t0, t1];
}
