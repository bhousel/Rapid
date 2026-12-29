import { beforeAll, describe, it } from 'bun:test';
import { assert } from 'chai';
import * as Rapid from '../../../modules/headless.js';
import rapidConfig from '../../../data/rapid_config.json5';


describe('validatePrivateData', () => {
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

    validator = Rapid.validatePrivateData(context);
  });


  it('ignores way with no tags', () => {
    const n = new Rapid.OsmNode(context, { tags: {} });
    const issues = validator(n).issues;
    assert.deepEqual(issues, []);
  });

  it('ignores way with phone tag', () => {
    const n = new Rapid.OsmNode(context, { tags: { phone: '123-456-7890' }});
    const issues = validator(n).issues;
    assert.deepEqual(issues, []);
  });

  it('ignores generic building with phone tag', () => {
    const n = new Rapid.OsmNode(context, { tags: { building: 'yes', phone: '123-456-7890' }});
    const issues = validator(n).issues;
    assert.deepEqual(issues, []);
  });

  it('ignores guest house with phone tag', () => {
    const n = new Rapid.OsmNode(context, { tags: { building: 'house', phone: '123-456-7890', tourism: 'guest_house' }});
    const issues = validator(n).issues;
    assert.deepEqual(issues, []);
  });

  it('flags house with phone tag', () => {
    const n = new Rapid.OsmNode(context, { tags: { building: 'house', phone: '123-456-7890' }});
    const issues = validator(n).issues;
    assert.isArray(issues);
    assert.lengthOf(issues, 1);
    const expected = {
      type:      'private_data',
      entityIds: [n.id]
    };
    assert.deepInclude(issues[0], expected);
  });

});
