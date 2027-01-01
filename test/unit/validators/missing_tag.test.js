import { beforeAll, describe, it } from 'bun:test';
import { assert } from 'chai';
import * as Rapid from '../../../modules/headless.js';
import rapidConfig from '../../../data/rapid_config.json5';


describe('validateMissingTag', () => {
  const context = new Rapid.MockContext();
  context.systems = {
    l10n:    new Rapid.LocalizationSystem(context),
    formulas: new Rapid.FormulaSystem(context),
    schema:  new Rapid.SchemaSystem(context)
  };

  let validator;
  beforeAll(async () => {
    const schema = context.systems.schema;
    schema.requestedAssetIDs = '';
    await context.initAsync()
      .then(() => schema.merge(rapidConfig))
      .then(() => context.startAsync());

    validator = Rapid.validateMissingTag(context);
  });

  it('ignores way with descriptive tags', () => {
    const w = new Rapid.OsmWay(context,  { tags: { leisure: 'park' }});
    const g = new Rapid.Graph(context, [w]);
    const issues = validator(w, g).issues;
    assert.deepEqual(issues, []);
  });

  it('ignores multipolygon with descriptive tags', () => {
    const r = new Rapid.OsmRelation(context, { tags: { type: 'multipolygon', leisure: 'park' }, members: [] });
    const g = new Rapid.Graph(context, [r]);
    const issues = validator(r, g).issues;
    assert.deepEqual(issues, []);
  });

  it('flags missing tags', () => {
    const w = new Rapid.OsmWay(context);
    const g = new Rapid.Graph(context, [w]);
    const issues = validator(w, g).issues;
    assert.isArray(issues);
    assert.lengthOf(issues, 1);
    const expected = {
      type:      'missing_tag',
      subtype:   'any',
      entityIds: [w.id]
    };
    assert.deepInclude(issues[0], expected);
  });

  it('flags a new relation with no tags as an error, so it isn\'t uploaded empty', () => {
    const w = new Rapid.OsmWay(context, { id: 'w1', tags: { highway: 'primary' } });
    const r = new Rapid.OsmRelation(context, { id: 'r-1', members: [{ id: 'w1', type: 'way', role: '' }] });
    const g = new Rapid.Graph(context, [w, r]);
    const issues = validator(r, g).issues;
    assert.lengthOf(issues, 1);
    assert.deepInclude(issues[0], { type: 'missing_tag', subtype: 'any', severity: 'error', entityIds: ['r-1'] });
  });

  it('flags missing descriptive tags on a way', () => {
    const w = new Rapid.OsmWay(context, { tags: { name: 'Main Street', source: 'Bing' }});
    const g = new Rapid.Graph(context, [w]);
    const issues = validator(w, g).issues;
    assert.isArray(issues);
    assert.lengthOf(issues, 1);
    const expected = {
      type:      'missing_tag',
      subtype:   'descriptive',
      entityIds: [w.id]
    };
    assert.deepInclude(issues[0], expected);
  });

  it('flags a new feature that only has the level it was drawn on', () => {
    const w = new Rapid.OsmWay(context, { tags: { level: '2' }});
    const g = new Rapid.Graph(context, [w]);
    const issues = validator(w, g).issues;
    assert.lengthOf(issues, 1);
    assert.strictEqual(issues[0].subtype, 'descriptive');
  });

  it('flags missing descriptive tags on multipolygon', () => {
    const r = new Rapid.OsmRelation(context, { tags: { name: 'City Park', source: 'Bing', type: 'multipolygon' }, members: [] });
    const g = new Rapid.Graph(context, [r]);
    const issues = validator(r, g).issues;
    assert.isArray(issues);
    assert.lengthOf(issues, 1);
    const expected = {
      type:      'missing_tag',
      subtype:   'descriptive',
      entityIds: [r.id]
    };
    assert.deepInclude(issues[0], expected);
  });

  it('flags missing type tag on relation', () => {
    const r = new Rapid.OsmRelation(context, { tags: { name: 'City Park', source: 'Bing', leisure: 'park' }, members: [] });
    const g = new Rapid.Graph(context, [r]);
    const issues = validator(r, g).issues;
    assert.isArray(issues);
    assert.lengthOf(issues, 1);
    const expected = {
      type:      'missing_tag',
      subtype:   'relation_type',
      entityIds: [r.id]
    };
    assert.deepInclude(issues[0], expected);
  });

  it('ignores highway with classification', () => {
    const w = new Rapid.OsmWay(context, { tags: { highway: 'primary' }});
    const g = new Rapid.Graph(context, [w]);
    const issues = validator(w, g).issues;
    assert.deepEqual(issues, []);
  });

  it('flags highway=road', () => {
    const w = new Rapid.OsmWay(context, { tags: { highway: 'road' }});
    const g = new Rapid.Graph(context, [w]);
    const issues = validator(w, g).issues;
    assert.isArray(issues);
    assert.lengthOf(issues, 1);
    const expected = {
      type:      'missing_tag',
      subtype:   'highway_classification',
      entityIds: [w.id]
    };
    assert.deepInclude(issues[0], expected);
  });

  it('is an error on a feature the user created or changed, and a warning on one they didn\'t touch', () => {
    const existing = new Rapid.OsmWay(context, { id: 'w1', version: '1', tags: { name: 'Main Street' }});
    const base = new Rapid.Graph(context, [existing]);
    const graph = new Rapid.Graph(base);
    assert.strictEqual(validator(existing, graph).issues[0].severity, 'warning');

    // Removing the tags from a feature that's already in OSM is the user's problem
    const stripped = existing.update({ tags: {} });
    graph.replace(stripped);
    assert.strictEqual(validator(stripped, graph).issues[0].severity, 'error');

    const created = new Rapid.OsmWay(context, { tags: { name: 'New Street' }});
    graph.replace(created);
    assert.strictEqual(validator(created, graph).issues[0].severity, 'error');
  });

});
