import { describe, it } from 'bun:test';
import { assert } from 'chai';
import * as Rapid from '../../../modules/headless.js';


describe('FilterFormula', () => {
  const seen = [];
  const environment = Rapid.Expression.environment({
    maps: ['tags'],
    plainValues: ['geometry'],
    lists: { path_highway_values: ['footway', 'path'] },
    functions: { 'pastFuture(map): bool': tags => { seen.push(tags); return 'construction' in tags; } }
  });
  const make = text => new Rapid.FilterFormula(text, environment);
  const matches = (text, tags, geometry = 'point') => make(text).matches({ tags: { ...tags }, geometry: geometry });

  it('matches a feature by its tags and geometry', () => {
    assert.isTrue(matches('geometry == "point" && tags.natural == "tree"', { natural: 'tree' }));
    assert.isFalse(matches('geometry == "area" && tags.natural == "tree"', { natural: 'tree' }));
    assert.isTrue(matches('tags.highway in lists.path_highway_values', { highway: 'path' }, 'line'));
  });

  it('only matches when the formula gives true, not another value', () => {
    assert.isFalse(matches('tags.natural', { natural: 'tree' }));
  });

  it('keeps why a formula couldn\'t be parsed, and matches nothing', () => {
    assert.isString(make('tags.natural ==').error);
    assert.isString(make('').error);
    assert.isFalse(matches('tags.natural ==', { natural: 'tree' }));
    assert.isNull(make('tags.natural == "tree"').error);
  });

  it('gives what the whole formula gives, for features with and without its tags', () => {
    const FORMULAS = [
      'tags.a == null',
      'tags.a != "x"',
      'tags.a == null && tags.b == "y"',
      '!(tags.a == "x") && (tags.b == null || geometry == "line")',
      'tags.a == "x" || tags.b == "y"',
      'geometry == "line" && tags.a != "no"',
      'size(tags) == 1 && tags.b == null',
      'tags.exists(k, k.startsWith("a")) && tags["a:b"] == null',
      'double(tags.a) > 2.0 && tags.b == null',
      'double(tags.a) > 2.0 || tags.b == null',
      '!has(tags.a) && !pastFuture(tags)',
      'cel.bind(t, tags, t.exists(k, k == "b"))',
      'true',
      'geometry in ["line", "area"]'
    ];
    const FEATURES = [{}, { a: 'x' }, { a: '3' }, { b: 'y' }, { a: 'x', b: 'y' }, { 'a:b': '1' }, { c: 'z' }, { construction: 'yes' }];

    for (const text of FORMULAS) {
      const formula = make(text);
      assert.isNull(formula.error, text);
      for (const geometry of ['point', 'line', 'area']) {
        for (const tags of FEATURES) {
          let expected;
          try {
            expected = formula.expression.evaluate({ tags: { ...tags }, geometry: geometry }) === true;
          } catch {
            expected = false;
          }
          assert.strictEqual(formula.matches({ tags: { ...tags }, geometry: geometry }), expected, `${text}  ${geometry} ${JSON.stringify(tags)}`);
        }
      }
    }
  });

  it('works out a part once for features that have none of its tags', () => {
    const formula = make('tags.natural == "tree" && pastFuture(tags)');
    let count = 0;
    const evaluate = Rapid.Expression.prototype.evaluate;
    Rapid.Expression.prototype.evaluate = function(...args) { count++; return evaluate.apply(this, args); };
    try {
      for (let i = 0; i < 10; i++) {
        assert.isFalse(formula.matches({ tags: { building: 'yes' }, geometry: 'area' }));
      }
    } finally {
      Rapid.Expression.prototype.evaluate = evaluate;
    }
    assert.strictEqual(count, 1);
  });

  it('works out a part that reads no tags once for each geometry', () => {
    const formula = make('geometry != "vertex" && pastFuture(tags)');
    const evaluated = [];
    const evaluate = Rapid.Expression.prototype.evaluate;
    Rapid.Expression.prototype.evaluate = function(...args) { evaluated.push(this.text); return evaluate.apply(this, args); };
    try {
      for (let i = 0; i < 3; i++) {
        assert.isFalse(formula.matches({ tags: { construction: 'yes' }, geometry: 'vertex' }));
      }
      assert.deepEqual(evaluated, ['geometry != "vertex"'], 'nothing else is needed for a vertex');

      evaluated.length = 0;
      for (let i = 0; i < 2; i++) {
        assert.isTrue(formula.matches({ tags: { construction: 'yes' }, geometry: 'line' }));
      }
      assert.deepEqual(evaluated, ['geometry != "vertex"', 'pastFuture(tags)', 'pastFuture(tags)']);
    } finally {
      Rapid.Expression.prototype.evaluate = evaluate;
    }
  });
});
