import { Expression } from './Expression.ts';

import type { ExpressionEnvironment, ExpressionValues } from './Expression.ts';
import type { OsmTags } from '../data/types.ts';


/** A part of a formula that must hold (see `Expression.conjuncts`) */
interface FormulaPart {
  /** The part, parsed by itself */
  expr: Expression;
  /** Whether it holds for a feature that has none of the tags it names, or `null` if it reads the tags as a whole */
  untagged: boolean | null;
  /** If it reads only one tag: that tag's key, and what the part gave for each value of it */
  one: { key: string, answers: Map<string, boolean> } | null;
}

/** How many values of a tag a part remembers its answers for, before it starts over (`name` has a lot of them) */
const MAX_ANSWERS = 1000;


/**
 * A `TagFormula` is a formula that reads a feature's `tags` and `geometry`, and gives `true` for one that
 * matches: a formula that has a name (`path_highway`, see `FormulaSystem.get`), or a map filter's (see
 * `FilterSystem`).
 * ```ts
 * formulas.get('path_highway')?.matches(way.tags);
 * ```
 *
 * Most features have none of the tags that a formula names, so each part of the formula that must hold
 * has a gate: for a feature with none of the tags that the part names, the part gives what it gives
 * for a feature with no tags at all, which is worked out once for each geometry. A part that reads
 * the tags as a whole (`pastFuture(tags)`, `tags.exists(…)`) is always evaluated, and one that doesn't
 * read them (`geometry == "area"`) never again. A part that reads one tag (`tags.highway in …`) gives the same
 * for the same value, so its answers are remembered: a validator asks about each road many times.
 */
export class TagFormula {
  /** The whole formula, parsed */
  public readonly expression: Expression;

  /** Its parts, which must all hold (none if it couldn't be parsed) */
  protected _exprs: Expression[];
  /** The parts to check for a feature of each geometry, or `null` if it can't match one (see `_partsFor`) */
  protected _parts: Map<GeometryType | undefined, FormulaPart[] | null>;
  /** What it gave for each key by itself (see `matchesKey`) */
  protected _keys: Map<string, boolean>;


  /**
   * @param text - The formula, in CEL
   * @param environment - The environment to parse it in (see `FormulaSystem.environment`); without one, it can't read `tags`
   */
  public constructor(text: string, environment?: ExpressionEnvironment) {
    this.expression = new Expression(text, environment);
    this._exprs = [];
    this._parts = new Map<GeometryType | undefined, FormulaPart[] | null>();
    this._keys = new Map<string, boolean>();
    if (this.expression.error) return;

    let exprs = this.expression.conjuncts().map(part => new Expression(part.text, environment));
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
   * Returns `true` if a feature matches. A formula that fails for the feature (`double(tags.width)`
   * of `"3 m"`) doesn't match it.
   * @param  tags - The feature's tags. They aren't changed, and nothing is kept for them.
   * @param  geometry - The feature's geometry type. Without one, the formula reads `null`.
   * @return `true` if the formula gives `true`
   */
  public matches(tags: OsmTags, geometry?: GeometryType): boolean {
    let parts = this._parts.get(geometry);
    if (parts === undefined) {
      parts = this._partsFor(geometry);
      this._parts.set(geometry, parts);
    }
    if (!parts) return false;

    let values: ExpressionValues | undefined;
    for (const part of parts) {
      if (part.untagged !== null && !part.expr.reads.tags.some(key => Object.hasOwn(tags, key))) {
        if (!part.untagged) return false;
      } else if (part.one) {
        const { key, answers } = part.one;
        const value = tags[key]!;
        let answer = answers.get(value);
        if (answer === undefined) {
          answer = part.expr.holds({ tags: { [key]: value }, geometry: geometry });
          if (answers.size >= MAX_ANSWERS) answers.clear();
          answers.set(value, answer);
        }
        if (!answer) return false;
      } else {
        // (a copy of the tags, since what's worked out from them is kept as long as they are: see `Expression.evaluate`)
        values ??= { tags: { ...tags }, geometry: geometry };
        if (!part.expr.holds(values)) return false;
      }
    }
    return true;
  }


  /**
   * Returns `true` if a tag key by itself matches, whatever its value is. The answer is remembered for
   * each key: a formula that looks for patterns in keys is slow, and features have few different keys.
   * @param  key - The key
   * @return `true` if the formula gives `true` for a feature with only this key
   */
  public matchesKey(key: string): boolean {
    let result = this._keys.get(key);
    if (result === undefined) {
      result = this.matches({ [key]: 'yes' });
      this._keys.set(key, result);
    }
    return result;
  }


  /**
   * Works out the parts of the formula to check for a feature of a geometry. A part that doesn't read
   * the tags is the same for every such feature: it's left out if it holds, and if it doesn't, none match.
   * @param  geometry - The geometry
   * @return The parts, in order, or `null` if the formula matches no feature of that geometry
   */
  protected _partsFor(geometry?: GeometryType): FormulaPart[] | null {
    if (!this._exprs.length) return null;

    const parts: FormulaPart[] = [];
    for (const expr of this._exprs) {
      if (expr.wholeMaps.has('tags')) {
        parts.push({ expr: expr, untagged: null, one: null });
        continue;
      }
      const untagged = expr.holds({ tags: {}, geometry: geometry });
      const keys = expr.reads.tags;
      if (keys.length) {
        const one = (keys.length === 1) ? { key: keys[0], answers: new Map<string, boolean>() } : null;
        parts.push({ expr: expr, untagged: untagged, one: one });
      } else if (!untagged) {
        return null;
      }
    }
    return parts;
  }
}
