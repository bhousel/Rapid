import { Expression } from './Expression.ts';

import type { ExpressionEnvironment, ExpressionOptions } from './Expression.ts';


/** What a filter's formula reads of a feature */
export interface FilterFormulaValues {
  /** The feature's tags: a copy that's made for this, so that nothing is kept for the feature (see `Expression.evaluate`) */
  tags: Record<string, string>;
  /** The feature's geometry type */
  geometry: GeometryType;
}

/** A part of a formula that must hold (see `Expression.conjuncts`) */
interface FormulaPart {
  /** The part, parsed by itself */
  expr: Expression;
  /** Whether it holds for a feature that has none of the tags it names, by geometry, or `null` if it reads the tags as a whole */
  untagged: Map<GeometryType, boolean> | null;
}


/**
 * A `FilterFormula` is the formula of a filter the user wrote: it reads `tags` and `geometry`, and
 * gives `true` for a feature that belongs to the filter (see `FilterSystem`, and
 * `design/filter-system.md` section 7).
 *
 * Most features have none of the tags that a filter names, so each part of the formula that must hold
 * has a gate: for a feature with none of the tags that the part names, the part gives what it gives
 * for a feature with no tags at all, which is worked out once for each geometry. A part that reads
 * the tags as a whole (`pastFuture(tags)`, `tags.exists(…)`) is always evaluated.
 */
export class FilterFormula {
  /** The whole formula, parsed */
  public readonly expression: Expression;

  /** Its parts, which must all hold (none if it couldn't be parsed) */
  protected _parts: FormulaPart[];


  /**
   * @param text - The formula, in CEL
   * @param environment - The environment to parse it in (see `FilterSystem.environment`)
   */
  public constructor(text: string, environment: ExpressionEnvironment) {
    const options: ExpressionOptions = { environment: environment, maps: ['tags'], plainValues: ['geometry'] };
    this.expression = new Expression(text, options);
    this._parts = [];
    if (this.expression.error) return;

    let exprs = this.expression.conjuncts().map(part => new Expression(part.text, options));
    if (exprs.some(expr => expr.error)) {
      exprs = [this.expression];
    }
    this._parts = exprs.map(expr => ({
      expr: expr,
      untagged: expr.wholeMaps.has('tags') ? null : new Map<GeometryType, boolean>()
    }));
  }


  /**
   * Why the formula couldn't be parsed, or `null` if it could. One that couldn't matches nothing.
   * @return The error, or `null`
   * @readonly
   */
  public get error(): string | null {
    return this.expression.error;
  }


  /**
   * Returns `true` if a feature belongs to the filter. A formula that fails for the feature
   * (`double(tags.width)` of `"3 m"`) doesn't match it.
   * @param  values - The feature's values
   * @return `true` if the formula gives `true`
   */
  public matches(values: FilterFormulaValues): boolean {
    if (!this._parts.length) return false;

    for (const part of this._parts) {
      if (part.untagged && !part.expr.reads.tags.some(key => Object.hasOwn(values.tags, key))) {
        let holds = part.untagged.get(values.geometry);
        if (holds === undefined) {
          holds = this._holds(part.expr, { tags: {}, geometry: values.geometry });
          part.untagged.set(values.geometry, holds);
        }
        if (!holds) return false;
      } else if (!this._holds(part.expr, values)) {
        return false;
      }
    }
    return true;
  }


  /**
   * Returns `true` if a part of the formula gives `true`, and doesn't fail.
   * @param  expr - The part
   * @param  values - The feature's values
   * @return `true` if it holds
   */
  protected _holds(expr: Expression, values: FilterFormulaValues): boolean {
    try {
      return expr.evaluate({ tags: values.tags, geometry: values.geometry }) === true;
    } catch {
      return false;
    }
  }
}
