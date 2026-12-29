import { describe, it } from 'bun:test';
import { assert } from 'chai';
import * as Rapid from '../../../modules/headless.js';


describe('StyleSelector', () => {
  const context = new Rapid.MockContext();
  context.systems = { formulas: new Rapid.FormulaSystem(context) };

  /** A selector with a formula */
  function selector(formula, props = {}) {
    return new Rapid.StyleSelector(context, { id: 'test', styleIDs: ['style'], formula: formula, ...props });
  }

  describe('constructor', () => {
    it('throws if missing an id', () => {
      assert.throws(() => new Rapid.StyleSelector(context), /missing id/i);
    });

    it('requires styleIDs', () => {
      assert.throws(() => new Rapid.StyleSelector(context, { id: 'test', formula: 'true' }), /styleIDs is required/);
    });

    it('creates a selector with minimal props', () => {
      const s = new Rapid.StyleSelector(context, { id: 'test', styleIDs: ['motorway'], formula: 'true' });
      assert.strictEqual(s.id, 'test');
      assert.deepEqual(s.styleIDs, ['motorway']);
    });

    it('preserves assetID in props', () => {
      assert.strictEqual(selector('true', { assetID: 'rapid_style' }).props.assetID, 'rapid_style');
    });

    it('deep clones input props', () => {
      const props = { id: 'test', styleIDs: ['motorway'], formula: ['tags.highway == "motorway"'] };
      const s = new Rapid.StyleSelector(context, props);

      // Modify original should not affect selector
      props.formula[0] = 'tags.highway == "trunk"';
      assert.deepEqual(s.props.formula, ['tags.highway == "motorway"']);
    });
  });


  describe('formula', () => {
    it('is parsed, once', () => {
      const s = selector('geometry == "line" && tags.highway == "service" && tags.service != null');
      assert.instanceOf(s.formula, Rapid.TagFormula);
      assert.isNull(s.formula.error);
      assert.deepEqual(s.formula.expression.reads.tags, ['highway', 'service']);
      assert.strictEqual(s.formula, s.formula);
    });

    it('can be a list of its lines', () => {
      const s = selector(['tags.highway in ["motorway",', '  "trunk"]']);
      assert.isTrue(s.matches({ highway: 'trunk' }));
      assert.isFalse(s.matches({ highway: 'path' }));
    });

    it('is parsed again after a reset, with the variables of that time', async () => {
      const ctx = new Rapid.MockContext();
      const schema = new Rapid.SchemaSystem(ctx);
      ctx.systems = { schema: schema, formulas: new Rapid.FormulaSystem(ctx) };
      schema.requestedAssetIDs = '';
      await schema.initAsync();
      schema.merge({ assetID: 'a', scopes: [{ scope: 'osm', variables: { roads: ['primary'] } }] });

      const s = new Rapid.StyleSelector(ctx, { id: 'test', styleIDs: ['style'], formula: 'tags.highway in vars.roads' });
      assert.isTrue(s.matches({ highway: 'primary' }));
      assert.isFalse(s.matches({ highway: 'secondary' }));

      schema.merge({ assetID: 'b', scopes: [{ scope: 'osm', variables: { roads: ['secondary'] } }] });
      s.reset();
      assert.isFalse(s.matches({ highway: 'primary' }));
      assert.isTrue(s.matches({ highway: 'secondary' }));
    });

    it('matches nothing if it is missing or can not be read, and says so once', () => {
      const original = console.error;
      const errors = [];
      console.error = msg => errors.push(msg);
      try {
        const bad = selector('tags.highway ==', { id: 'bad' });
        const old = new Rapid.StyleSelector(context, { id: 'old', styleIDs: ['style'], match: { tags: [{ key: 'highway' }] } });
        for (const tags of [{}, { highway: 'primary' }]) {
          assert.isFalse(bad.matches(tags));
          assert.isFalse(old.matches(tags));
        }
      } finally {
        console.error = original;
      }
      assert.lengthOf(errors, 2);
      assert.match(errors[0], /style selector bad/);
      assert.match(errors[1], /style selector old: {2}It has no formula/);
    });
  });


  describe('matches', () => {
    it('matches the tags', () => {
      const s = selector('tags.highway == "motorway" && tags.tunnel == "yes"');
      assert.isTrue(s.matches({ highway: 'motorway', tunnel: 'yes', name: 'Test' }), 'matches all conditions');
      assert.isFalse(s.matches({ highway: 'motorway' }), 'missing tunnel tag');
      assert.isFalse(s.matches({ highway: 'trunk', tunnel: 'yes' }), 'wrong highway value');
      assert.isFalse(s.matches({}), 'no tags');
    });

    it('matches the geometry', () => {
      const s = selector('geometry in ["line", "area"] && !(tags.building in [null, "no"])');
      assert.isTrue(s.matches({ building: 'yes' }, 'area'));
      assert.isTrue(s.matches({ building: 'yes' }, 'line'));
      assert.isFalse(s.matches({ building: 'yes' }, 'point'), 'geometry does not match');
      assert.isFalse(s.matches({ building: 'yes' }), 'geometry is not known');
      assert.isFalse(s.matches({ building: 'no' }, 'area'), 'tags do not match');
    });

    it('matches everything if the formula is true', () => {
      assert.isTrue(selector('true').matches({ highway: 'motorway' }, 'line'));
      assert.isTrue(selector('true').matches({}));
    });
  });


  describe('weight', () => {
    it('returns the weight property value', () => {
      const s = new Rapid.StyleSelector(context, { id: 'test', styleIDs: ['test'], weight: 2 });
      assert.strictEqual(s.weight, 2);
    });

    it('returns 1 by default', () => {
      const s = new Rapid.StyleSelector(context, { id: 'test', styleIDs: ['test'] });
      assert.strictEqual(s.weight, 1);
    });

    it('0 is a valid weight', () => {
      const s = new Rapid.StyleSelector(context, { id: 'test', styleIDs: ['test'], weight: 0 });
      assert.strictEqual(s.weight, 0);
    });
  });


  describe('compare', () => {
    it('higher weight wins', () => {
      const a = new Rapid.StyleSelector(context, { id: 'a', styleIDs: ['test'], weight: 1 });
      const b = new Rapid.StyleSelector(context, { id: 'b', styleIDs: ['test'], weight: 2 });
      assert.isBelow(a.compare(b), 0);
      assert.isAbove(b.compare(a), 0);
    });

    it('returns 0 for equal weight', () => {
      const a = new Rapid.StyleSelector(context, { id: 'a', styleIDs: ['test'], weight: 1 });
      const b = new Rapid.StyleSelector(context, { id: 'b', styleIDs: ['test'], weight: 1 });
      assert.strictEqual(a.compare(b), 0);
    });
  });


  describe('clone', () => {
    it('creates an independent copy', () => {
      const original = new Rapid.StyleSelector(context, {
        id: 'original',
        styleIDs: ['style'],
        formula: 'tags.highway != null'
      });
      const cloned = original.clone();

      assert.strictEqual(cloned.id, 'original');
      assert.deepEqual(cloned.styleIDs, ['style']);
      assert.notStrictEqual(cloned, original);
    });

    it('can clone with a new ID', () => {
      const original = new Rapid.StyleSelector(context, {
        id: 'original',
        styleIDs: ['style'],
        formula: 'true'
      });
      const cloned = original.clone('new-id');

      assert.strictEqual(cloned.id, 'new-id');
    });
  });


  describe('toJSON', () => {
    it('toJSON returns a plain object', () => {
      const s = new Rapid.StyleSelector(context, {
        id: 'test',
        styleIDs: ['motorway'],
        formula: 'tags.highway == "motorway"'
      });
      const json = s.toJSON();

      assert.deepEqual(json, {
        id: 'test',
        styleIDs: ['motorway'],
        formula: 'tags.highway == "motorway"'
      });
    });
  });


  describe('static methods', () => {

    describe('findAll', () => {
      it('returns empty array when no selectors match', () => {
        const selectors = [
          new Rapid.StyleSelector(context, {
            id: 'motorway', styleIDs: ['motorway'], formula: 'tags.highway == "motorway"'
          })
        ];
        const result = Rapid.StyleSelector.findAll(selectors, { building: 'yes' });
        assert.deepEqual(result, []);
      });

      it('returns all matching selectors sorted by weight', () => {
        const selectors = [
          new Rapid.StyleSelector(context, {
            id: 'low', styleIDs: ['low'], formula: 'tags.highway != null'
          }),
          new Rapid.StyleSelector(context, {
            id: 'high', styleIDs: ['high'], weight: 2, formula: 'tags.highway != null'
          })
        ];
        const result = Rapid.StyleSelector.findAll(selectors, { highway: 'motorway' }, 'line');

        assert.lengthOf(result, 2);
        assert.strictEqual(result[0].id, 'low');
        assert.strictEqual(result[1].id, 'high');
      });

      it('only includes matching selectors', () => {
        const selectors = [
          new Rapid.StyleSelector(context, {
            id: 'highway', styleIDs: ['road'], formula: 'tags.highway != null'
          }),
          new Rapid.StyleSelector(context, {
            id: 'building', styleIDs: ['building'], formula: 'tags.building != null'
          }),
          new Rapid.StyleSelector(context, {
            id: 'motorway', styleIDs: ['motorway'], formula: 'tags.highway == "motorway"'
          })
        ];
        const result = Rapid.StyleSelector.findAll(selectors, { highway: 'motorway' });

        assert.lengthOf(result, 2);
        const ids = result.map(s => s.id);
        assert.include(ids, 'highway');
        assert.include(ids, 'motorway');
        assert.notInclude(ids, 'building');
      });
    });
  });

});
