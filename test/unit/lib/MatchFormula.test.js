import { describe, it } from 'bun:test';
import { assert } from 'chai';
import * as Rapid from '../../../modules/headless.js';


describe('MatchFormula', () => {
  const environment = Rapid.Expression.environment({ maps: ['source', 'tags', 'candidate'] });
  const make = text => new Rapid.MatchFormula(text, environment);

  it('checks the source alone, then the candidate, and then both', () => {
    const formula = make('source.kind == "road" && tags.highway != null && candidate.foot != "no" && tags.name == candidate.name');
    const source = { source: { kind: 'road' }, tags: { highway: 'service', name: 'A' } };
    assert.isTrue(formula.meetsSource(source));
    assert.isFalse(formula.meetsSource({ source: { kind: 'path' }, tags: source.tags }));
    assert.isFalse(formula.meetsSource({ source: source.source, tags: { name: 'A' } }));

    assert.isTrue(formula.allows(source, { name: 'A' }));
    assert.isFalse(formula.allows(source, { name: 'A', foot: 'no' }), 'the part about the candidate alone');
    assert.isFalse(formula.allows(source, { name: 'B' }), 'the part about both');
  });

  it('knows that a source can\'t meet `same()` without a value', () => {
    const formula = make('same(tags["name"], candidate.name)');
    assert.isTrue(formula.meetsSource({ source: {}, tags: { name: 'A' } }));
    assert.isFalse(formula.meetsSource({ source: {}, tags: {} }));
    assert.isTrue(make('same(tags.ref, candidate.ref) || same(tags.name, candidate.name)').meetsSource({ source: {}, tags: { name: 'A' } }), 'one of two is enough');
  });

  it('testSource says which parts a source passes, before there\'s a candidate', () => {
    const formula = make('has(tags.highway) && source.kind == "road" && same(tags.name, candidate.name) && candidate.foot != "no"');
    const holds = (tags, fields) => {
      const source = { source: fields, tags: tags };
      const result = formula.testSource(source);
      assert.strictEqual(result.applies, formula.meetsSource(source));
      return [result.applies, ...result.parts.map(part => part.holds)];
    };
    assert.deepEqual(holds({ highway: 'service', name: 'A' }, { kind: 'road' }), [true, true, true, null, null]);
    assert.deepEqual(holds({ name: 'A' }, { kind: 'road' }), [false, false, true, null, null]);
    assert.deepEqual(holds({ highway: 'service' }, {}), [false, true, false, false, null]);
  });

  it('a formula that fails doesn\'t hold', () => {
    const source = { source: {}, tags: { width: '3 m' } };
    assert.isFalse(make('double(tags.width) > 2.0').meetsSource(source));
    assert.isFalse(make('double(candidate.width) > 2.0').allows(source, { width: '3 m' }));
  });

  it('an empty formula holds for any two features', () => {
    for (const text of ['', '  ']) {
      const formula = make(text);
      const source = { source: {}, tags: {} };
      assert.isNull(formula.error);
      assert.isNull(formula.expression);
      assert.isTrue(formula.meetsSource(source));
      assert.isTrue(formula.allows(source, {}));
      assert.deepEqual(formula.testSource(source), { applies: true, parts: [] });
    }
  });

  it('one that couldn\'t be parsed says why, and holds for nothing', () => {
    const formula = make('has(');
    const source = { source: {}, tags: {} };
    assert.isString(formula.error);
    assert.isFalse(formula.meetsSource(source));
    assert.isFalse(formula.allows(source, {}));
    assert.deepEqual(formula.testSource(source), { applies: false, parts: [] });
  });
});
