/**
 * Type definitions for the validators module.
 * Validators are factory functions that take a Context, and optionally some options, and return
 * a ValidatorFunction.
 * @module
 */

import type { Context } from '../Context.ts';
import type { Graph } from '../lib/Graph.ts';
import type { OsmEntity } from '../data/OsmEntity.ts';
import type { ValidationIssue } from '../lib/ValidationIssue.ts';

/** A validator result includes an array of detected issues and an optional `provisional` flag */
export interface ValidatorResult {
  issues: ValidationIssue[];
  provisional?: boolean;
};

/**
 * A validator function that checks an entity for issues.
 * Returns an array of ValidationIssue, possibly with a `provisional` flag
 * to indicate that the result is incomplete (e.g. waiting for async data).
 */
export interface ValidatorFunction {
  (entity: OsmEntity, graph: Graph): ValidatorResult;
  type: ValidatorID;
}

/**
 * A validator factory function that creates a ValidatorFunction.
 *
 * A validator that can be tuned takes `options`: the distances, angles and counts that its checks
 * and its fixes go by. Each has an interface for them next to its factory (`AlmostJunctionOptions`),
 * with every option required, and the factory takes any subset: what's left out keeps its default.
 * - The options are plain data, so that they can be saved, or sent to a worker.
 * - They're fixed when the validator is made. To change one, make the validator again.
 * - `ValidationSystem` makes each validator with its defaults (and `unsquare_way` with the user's
 *   setting). Code that runs a validator for a purpose of its own, like accepting a Rapid feature,
 *   makes its own with the options it needs (see `design/validation-system.md`).
 */
export type ValidatorFactory<O extends object = object> = (context: Context, options?: Partial<O>) => ValidatorFunction;
