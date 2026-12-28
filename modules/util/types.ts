/**
 * 💭 Common type signatures for the utilities
 * @module
 */

import type { OsmTags } from '../data/types.ts';


/** The parts of an OSM entity that the OSM utilities read */
export interface OsmEntityLike {
  type: string;
  tags?: OsmTags;
  nodes?: string[];
  members?: Array<{ id: string }>;
}

/** The parts of an OSM graph that the OSM utilities read */
export interface OsmGraphLike<E extends OsmEntityLike = OsmEntityLike> {
  hasEntity(id: string): Nullable<E>;
}

/** The object returned by `utilSessionMutex` */
export interface SessionMutex {
  /** Takes the lock if no other session holds it, returns `true` if this session holds it */
  lock(): boolean;
  /** Releases the lock if this session holds it */
  unlock(): void;
  /** Returns `true` if this session holds the lock */
  locked(): boolean;
}

/** Contains results from `utilTagDiff` for diffing old and new tags */
export interface TagDiff {
  type: string;
  key: string;
  oldVal?: string | undefined;
  newVal?: string | undefined;
  display: string;
};

/** A range of numbers, as `[min, max]`. Both ends are in it, and they're the same for a single number */
export type NumberRange = [min: number, max: number];
