import { describe, it } from 'bun:test';
import { assert } from 'chai';
import * as Rapid from '../../../modules/headless.js';


describe('TagFormula', () => {
  const seen = [];
  const environment = Rapid.Expression.environment({
    maps: ['tags'],
    plainValues: ['geometry'],
    vars: { path_highway_values: ['footway', 'path'] },
    functions: { 'pastFuture(map): bool': tags => { seen.push(tags); return 'construction' in tags; } }
  });
  const make = text => new Rapid.TagFormula(text, environment);
  const matches = (text, tags, geometry = 'point') => make(text).matches(tags, geometry);

  it('matches a feature by its tags and geometry', () => {
    assert.isTrue(matches('geometry == "point" && tags.natural == "tree"', { natural: 'tree' }));
    assert.isFalse(matches('geometry == "area" && tags.natural == "tree"', { natural: 'tree' }));
    assert.isTrue(matches('tags.highway in vars.path_highway_values', { highway: 'path' }, 'line'));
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
      'tags.b == "y" || double(tags.a) > 2.0 || pastFuture(tags)',
      'geometry == "line" || tags.a == "x" || tags.b == "y"',
      '(tags.a == "x" || tags.b == "y" || tags.c == null) && geometry != "area"',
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
          assert.strictEqual(formula.matches(tags, geometry), expected, `${text}  ${geometry} ${JSON.stringify(tags)}`);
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
        assert.isFalse(formula.matches({ building: 'yes' }, 'area'));
      }
    } finally {
      Rapid.Expression.prototype.evaluate = evaluate;
    }
    assert.strictEqual(count, 1);
  });

  it('works out a part that reads one tag once for each value, and geometry', () => {
    const formula = make('tags.highway in vars.path_highway_values || (geometry == "area" && tags.highway == "platform")');
    const evaluated = [];
    const evaluate = Rapid.Expression.prototype.evaluate;
    Rapid.Expression.prototype.evaluate = function(values) { evaluated.push(values.tags.highway); return evaluate.call(this, values); };
    try {
      for (let i = 0; i < 3; i++) {
        assert.isTrue(formula.matches({ highway: 'path', name: `${i}` }, 'line'));
        assert.isFalse(formula.matches({ highway: 'platform' }, 'line'));
        assert.isTrue(formula.matches({ highway: 'platform' }, 'area'));
      }
    } finally {
      Rapid.Expression.prototype.evaluate = evaluate;
    }
    assert.deepEqual(evaluated.filter(value => value !== undefined), ['path', 'platform', 'platform']);
  });

  it('checks each side of an `||` by itself, and remembers the answers of those that read one tag', () => {
    const formula = make('(tags.highway == "motorway" || tags.oneway in ["yes", "1"] || (tags.a == "x" && tags.b == "y")) && tags.oneway != "no"');
    const evaluated = [];
    const evaluate = Rapid.Expression.prototype.evaluate;
    assert.isFalse(formula.matches({}, 'line'));   // (works out what it gives without the tags)
    Rapid.Expression.prototype.evaluate = function(...args) { evaluated.push(this.text); return evaluate.apply(this, args); };
    try {
      for (let i = 0; i < 3; i++) {
        assert.isTrue(formula.matches({ highway: 'primary', oneway: 'yes' }, 'line'));
        assert.isFalse(formula.matches({ highway: 'primary' }, 'line'));
      }
      assert.deepEqual(evaluated, ['tags.highway == "motorway"', 'tags.oneway in ["yes", "1"]', 'tags.oneway != "no"']);

      evaluated.length = 0;
      assert.isTrue(formula.matches({ a: 'x', b: 'y' }, 'line'));
      assert.deepEqual(evaluated, ['tags.a == "x" && tags.b == "y"']);
    } finally {
      Rapid.Expression.prototype.evaluate = evaluate;
    }
  });

  it('gives the right answers for more values of a tag than it remembers', () => {
    const formula = make('tags.name.startsWith("1")');
    for (let round = 0; round < 2; round++) {
      for (let i = 0; i < 1500; i++) {
        assert.strictEqual(formula.matches({ name: `${i}` }), `${i}`.startsWith('1'), `${i}`);
      }
    }
  });

  it('works out a part that reads no tags once for each geometry', () => {
    const formula = make('geometry != "vertex" && pastFuture(tags)');
    const evaluated = [];
    const evaluate = Rapid.Expression.prototype.evaluate;
    Rapid.Expression.prototype.evaluate = function(...args) { evaluated.push(this.text); return evaluate.apply(this, args); };
    try {
      for (let i = 0; i < 3; i++) {
        assert.isFalse(formula.matches({ construction: 'yes' }, 'vertex'));
      }
      assert.deepEqual(evaluated, ['geometry != "vertex"'], 'nothing else is needed for a vertex');

      evaluated.length = 0;
      for (let i = 0; i < 2; i++) {
        assert.isTrue(formula.matches({ construction: 'yes' }, 'line'));
      }
      assert.deepEqual(evaluated, ['geometry != "vertex"', 'pastFuture(tags)', 'pastFuture(tags)']);
    } finally {
      Rapid.Expression.prototype.evaluate = evaluate;
    }
  });

  it('reads the geometry as null if it isn\'t given one', () => {
    assert.isTrue(make('tags.natural == "tree"').matches({ natural: 'tree' }));
    assert.isTrue(make('tags.natural == "tree" && geometry == null').matches({ natural: 'tree' }));
    assert.isFalse(make('tags.natural == "tree" && geometry == "point"').matches({ natural: 'tree' }));
  });

  it('doesn\'t change the tags, or keep anything for them', () => {
    const tags = Object.freeze({ a: 'x' });
    const formula = make('tags.a == "x" && (tags.a == "y" || tags.b == null)');
    assert.isTrue(formula.matches(tags));

    const changed = { a: 'x' };
    assert.isTrue(formula.matches(changed));
    changed.b = 'z';
    assert.isFalse(formula.matches(changed), 'the tags as they are now');
  });

  it('answers about a key by itself, and remembers it', () => {
    const formula = make('tags.exists(key, key == "source" || key.startsWith("tiger:"))');
    let count = 0;
    const matches = formula.matches;
    formula.matches = function(...args) { count++; return matches.apply(this, args); };
    for (let i = 0; i < 3; i++) {
      assert.isTrue(formula.matchesKey('source'));
      assert.isTrue(formula.matchesKey('tiger:reviewed'));
      assert.isFalse(formula.matchesKey('highway'));
    }
    assert.strictEqual(count, 3);
  });
});
