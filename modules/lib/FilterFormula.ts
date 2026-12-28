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
  /** Whether it holds for a feature that has none of the tags it names, or `null` if it reads the tags as a whole */
  untagged: boolean | null;
}


/**
 * A `FilterFormula` is the formula of a filter the user wrote: it reads `tags` and `geometry`, and
 * gives `true` for a feature that belongs to the filter (see `FilterSystem`, and
 * `design/filter-system.md` section 7).
 *
 * Most features have none of the tags that a filter names, so each part of the formula that must hold
 * has a gate: for a feature with none of the tags that the part names, the part gives what it gives
 * for a feature with no tags at all, which is worked out once for each geometry. A part that reads
 * the tags as a whole (`pastFuture(tags)`, `tags.exists(…)`) is always evaluated, and one that doesn't
 * read them (`geometry == "area"`) never again.
 */
export class FilterFormula {
  /** The whole formula, parsed */
  public readonly expression: Expression;

  /** Its parts, which must all hold (none if it couldn't be parsed) */
  protected _exprs: Expression[];
  /** The parts to check for a feature of each geometry, or `null` if it can't match one (see `_partsFor`) */
  protected _parts: Map<GeometryType, FormulaPart[] | null>;


  /**
   * @param text - The formula, in CEL
   * @param environment - The environment to parse it in (see `FilterSystem.environment`)
   */
  public constructor(text: string, environment: ExpressionEnvironment) {
    const options: ExpressionOptions = { environment: environment, maps: ['tags'], plainValues: ['geometry'] };
    this.expression = new Expression(text, options);
    this._exprs = [];
    this._parts = new Map<GeometryType, FormulaPart[] | null>();
    if (this.expression.error) return;

    let exprs = this.expression.conjuncts().map(part => new Expression(part.text, options));
    if (exprs.some(expr => expr.error)) {
      exprs = [this.expression];
    }
    this._exprs = exprs;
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
    let parts = this._parts.get(values.geometry);
    if (parts === undefined) {
      parts = this._partsFor(values.geometry);
      this._parts.set(values.geometry, parts);
    }
    if (!parts) return false;

    for (const part of parts) {
      if (part.untagged !== null && !part.expr.reads.tags.some(key => Object.hasOwn(values.tags, key))) {
        if (!part.untagged) return false;
      } else if (!this._holds(part.expr, values)) {
        return false;
      }
    }
    return true;
  }


  /**
   * Works out the parts of the formula to check for a feature of a geometry. A part that doesn't read
   * the tags is the same for every such feature: it's left out if it holds, and if it doesn't, none match.
   * @param  geometry - The geometry
   * @return The parts, in order, or `null` if the formula matches no feature of that geometry
   */
  protected _partsFor(geometry: GeometryType): FormulaPart[] | null {
    if (!this._exprs.length) return null;

    const parts: FormulaPart[] = [];
    for (const expr of this._exprs) {
      if (expr.wholeMaps.has('tags')) {
        parts.push({ expr: expr, untagged: null });
        continue;
      }
      const untagged = this._holds(expr, { tags: {}, geometry: geometry });
      if (expr.reads.tags.length) {
        parts.push({ expr: expr, untagged: untagged });
      } else if (!untagged) {
        return null;
      }
    }
    return parts;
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
