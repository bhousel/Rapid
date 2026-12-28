import { Expression } from './Expression.ts';

import type { ExpressionConjunct, ExpressionEnvironment, ExpressionValues } from './Expression.ts';


/** What a match rule's formula says of a source feature alone, before there's a candidate (see `MatchFormula.testSource`) */
export interface MatchSourceTest {
  /** `false` if the rule can't say "same" for this feature, whatever the candidate is */
  applies: boolean;
  /** Each of its top-level `&&`s, as written, and whether it holds (`null` if that depends on the candidate) */
  parts: Array<{ text: string, holds: boolean | null }>;
}

/** A part of the formula that must hold (see `Expression.conjuncts`) */
interface FormulaPart {
  /** The part, as it's written */
  text: string;
  /** Whether it reads the candidate */
  readsCandidate: boolean;
  /** What it asks of the source alone, or `null` for nothing (see `sourceConditionOf`) */
  source: Expression | null;
}


/** `same()` of two values that are each read from a map by name, as a whole part of a formula */
const MAP_VALUE = '(?:source|tags|candidate)(?:\\.[A-Za-z_]\\w*|\\["[^"\\\\]+"\\])';
const SAME_VALUES = new RegExp(`^same\\(\\s*(${MAP_VALUE})\\s*,\\s*(${MAP_VALUE})\\s*\\)$`);


/**
 * A `MatchFormula` is the formula of a match rule: whether, by their tags, a feature of a dataset (the
 * source) and a feature on the map (the candidate) can be the same thing. It reads `source`, `tags`
 * and `candidate` (see `ConflationRule.formula`, and `design/conflation-system.md`).
 *
 * Every source feature is compared with many candidates, and every candidate with many source features, so
 * the formula is split at its top-level `&&`s into the part that reads only the source (checked once for
 * each source feature, `meetsSource`), and the parts that read only the candidate, and both (`allows`).
 *
 * An empty formula holds for any two features. One that couldn't be parsed holds for none.
 */
export class MatchFormula {
  /** The whole formula, parsed, or `null` if it's empty */
  public readonly expression: Expression | null;

  /** Its parts, as they're written (none if it's empty, or couldn't be parsed) */
  protected _parts: FormulaPart[];
  /** The part that reads only the source, with what the others need of the source, or `null` for none */
  protected _source: Expression | null;
  /** The part that reads only the candidate, or `null` for none */
  protected _candidate: Expression | null;
  /** The part that reads both, or `null` for none */
  protected _pair: Expression | null;


  /**
   * @param text - The formula, in CEL
   * @param environment - The environment to parse it in (see `ConflationSystem.environment`)
   */
  public constructor(text: string, environment: ExpressionEnvironment) {
    const formula = text.trim();
    this.expression = formula ? new Expression(formula, environment) : null;
    this._parts = [];
    this._source = null;
    this._candidate = null;
    this._pair = null;
    if (!this.expression || this.expression.error) return;

    const source: string[] = [];
    const candidate: string[] = [];
    const pair: string[] = [];
    for (const part of this.expression.conjuncts()) {
      const readsCandidate = part.reads.has('candidate');
      const readsSource = part.reads.has('source') || part.reads.has('tags');
      if (readsCandidate) {
        (readsSource ? pair : candidate).push(`(${part.text})`);
      }
      // (what a part that reads both needs of the source is known before there's a candidate)
      const condition = sourceConditionOf(part);
      if (condition) source.push(condition);
      this._parts.push({
        text: part.text,
        readsCandidate: readsCandidate,
        source: condition ? new Expression(condition, environment) : null
      });
    }
    const join = (parts: string[]): Expression | null => parts.length ? new Expression(parts.join(' && '), environment) : null;
    this._source = join(source);
    this._candidate = join(candidate);
    this._pair = join(pair);
  }


  /**
   * Why the formula couldn't be parsed, or `null` if it could. One that couldn't holds for nothing.
   * @return The error, or `null`
   * @readonly
   */
  public get error(): string | null {
    return this.expression?.error ?? null;
  }


  /**
   * Whether a source feature meets the part of the formula that reads only the source. The rule can't
   * say "same" for one that doesn't, whatever the candidate is.
   * @param  source - The source's side: its fields (`source`), and its tags (`tags`)
   * @return `true` if it meets it
   */
  public meetsSource(source: ExpressionValues): boolean {
    if (this.error) return false;
    return !this._source || this._source.holds(source);
  }


  /**
   * Whether the formula allows a candidate to be the same thing as a source feature that meets the
   * part about the source alone (`meetsSource`): whether the parts that read the candidate hold.
   * @param  source - The source's side: its fields (`source`), and its tags (`tags`)
   * @param  candidate - The candidate's tags
   * @return `true` if it allows it
   */
  public allows(source: ExpressionValues, candidate: ExpressionValues['candidate']): boolean {
    if (this.error) return false;
    if (this._candidate && !this._candidate.holds({ candidate: candidate })) return false;
    return !this._pair || this._pair.holds({ source: source.source, tags: source.tags, candidate: candidate });
  }


  /**
   * Tests the formula on a source feature alone, before there's a candidate, to show the user which
   * rules can apply to it. It says the same as `meetsSource`, part by part.
   * @param  source - The source's side: its fields (`source`), and its tags (`tags`)
   * @return Whether the rule can apply to it, and whether each part holds
   */
  public testSource(source: ExpressionValues): MatchSourceTest {
    const parts = this._parts.map(part => {
      const holds = !part.source || part.source.holds(source);
      return { text: part.text, holds: (holds && part.readsCandidate) ? null : holds };
    });
    return { applies: !this.error && parts.every(part => part.holds !== false), parts: parts };
  }
}


/**
 * Returns what a part of a formula asks of the source feature alone, as a condition of its own. A
 * part that doesn't read the candidate asks all of it. One like `same(tags.highway, candidate.highway)`
 * can't hold unless the source has a `highway`.
 * @param  part - The part (see `Expression.conjuncts`)
 * @return The condition, or `null` if nothing can be said without the candidate
 */
function sourceConditionOf(part: ExpressionConjunct): string | null {
  if (!part.reads.has('candidate')) return `(${part.text})`;
  const values = part.text.match(SAME_VALUES)?.slice(1).filter(value => !value.startsWith('candidate'));
  return values?.length ? values.map(value => `${value} != null`).join(' && ') : null;
}
