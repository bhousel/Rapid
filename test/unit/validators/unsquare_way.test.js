import { beforeAll, beforeEach, describe, it } from 'bun:test';
import { assert } from 'chai';
import * as Rapid from '../../../modules/headless.js';
import rapidConfig from '../../../data/rapid_config.json5';


describe('validateUnsquareWay', () => {
  let graph;

  const context = new Rapid.MockContext();
  context.systems = {
    editor:   new Rapid.EditSystem(context),
    l10n:     new Rapid.LocalizationSystem(context),
    formulas: new Rapid.FormulaSystem(context),
    schema:   new Rapid.SchemaSystem(context),
    spatial:  new Rapid.SpatialSystem(context),
    storage:  new Rapid.StorageSystem(context)
  };
  let validator;

  beforeAll(async () => {
    const schema = context.systems.schema;
    schema.requestedAssetIDs = '';
    await context.initAsync()
      .then(() => schema.merge(rapidConfig))
      .then(() => context.startAsync());

    // The validator only checks a building where the map is loaded
    context.services = { osm: {} };   // after starting, it's only a stub: there's an OSM service

    validator = Rapid.validateUnsquareWay(context);
  });

  beforeEach(async () => {
    await context.systems.editor.resetAsync();
    // The validator only looks where the map's data is merged (`EditSystem.isDataMergedAt`): everywhere, here
    await context.systems.editor.mergeAsync([], { id: 'everywhere', worldExtent: new Rapid.Extent([-1e9, -1e9], [1e9, 1e9]) });
    graph = context.systems.editor.staging.graph;
  });


  // Loads a building about 22 m on a side, with one corner pushed east by `push` degrees of
  // longitude. `OUT_4` puts two of its corners about 4° out of square: more than the validator
  // takes for square already (about 2.9°), and less than its default threshold of 5°.
  // `extra` adds that many nodes along its south wall.
  // (`area=yes`, because there are no presets here to say that a building is an area.)
  const OUT_4 = 0.000014;
  const BUILDING = { building: 'yes', area: 'yes' };
  function building(push, tags = BUILDING, extra = 0) {
    const locs = [[0, 0]];
    for (let i = 1; i <= extra; i++) {
      locs.push([0.0002 * i / (extra + 1), 0]);
    }
    locs.push([0.0002, 0], [0.0002 + push, 0.0002], [0, 0.0002]);

    const nodes = locs.map((loc, i) => new Rapid.OsmNode(context, { id: `n${i}`, loc: loc }));
    const nodeIDs = [...nodes.map(node => node.id), 'n0'];
    const editor = context.systems.editor;
    editor.merge([...nodes, new Rapid.OsmWay(context, { id: 'w1', nodes: nodeIDs, tags: tags })]);
    graph = editor.staging.graph;
  }

  const issuesOf = (checkUnsquareWay) => checkUnsquareWay(graph.entity('w1'), graph).issues;


  it('flags a building with corners that are nearly square', () => {
    building(OUT_4);
    const issues = issuesOf(validator);
    assert.lengthOf(issues, 1);
    assert.strictEqual(issues[0].type, 'unsquare_way');
    assert.strictEqual(issues[0].subtype, 'building');
    assert.deepEqual(issues[0].entityIds, ['w1']);
    assert.isOk(issues[0].autoArgs);
  });

  it('ignores a building that is square', () => {
    building(0);
    assert.deepEqual(issuesOf(validator), []);
  });

  it('ignores a way that is not a building', () => {
    building(OUT_4, { landuse: 'grass', area: 'yes' });
    assert.deepEqual(issuesOf(validator), []);
  });

  it('ignores a building that is under construction', () => {
    building(OUT_4, { building: 'construction', area: 'yes' });
    assert.deepEqual(issuesOf(validator), []);
  });

  it('ignores a building tagged as not square', () => {
    building(OUT_4, { ...BUILDING, nonsquare: 'yes' });
    assert.deepEqual(issuesOf(validator), []);
  });

  it('offers no autofix for a building that is linked to wikidata', () => {
    building(OUT_4, { ...BUILDING, wikidata: 'Q1' });
    const issues = issuesOf(validator);
    assert.lengthOf(issues, 1);
    assert.isUndefined(issues[0].autoArgs);
  });

  it('squares the building with its autofix', () => {
    building(OUT_4);
    const [action] = issuesOf(validator)[0].autoArgs;
    graph = action(new Rapid.Graph(graph));
    assert.deepEqual(issuesOf(validator), []);
  });


  describe('options', () => {
    it('degreeThreshold is how far from square a corner may be and still be meant as square', () => {
      building(OUT_4);
      assert.lengthOf(issuesOf(Rapid.validateUnsquareWay(context, { degreeThreshold: 5 })), 1);
      assert.lengthOf(issuesOf(Rapid.validateUnsquareWay(context, { degreeThreshold: 3 })), 0);
    });

    it('degreeThreshold is the threshold of the fix too, and tells the issues of two thresholds apart', () => {
      building(0.00003);   // corners about 8.5° out
      assert.lengthOf(issuesOf(validator), 0);

      const loose = Rapid.validateUnsquareWay(context, { degreeThreshold: 12 });
      const [issue] = issuesOf(loose);
      assert.isOk(issue);
      assert.notStrictEqual(issue.id, issuesOf(Rapid.validateUnsquareWay(context, { degreeThreshold: 13 }))[0].id);

      graph = issue.autoArgs[0](new Rapid.Graph(graph));
      assert.deepEqual(issuesOf(loose), []);
    });

    it('maxNodes is how many nodes a building may have and still be checked', () => {
      building(OUT_4, undefined, 8);   // 12 nodes
      assert.lengthOf(issuesOf(validator), 0);
      assert.lengthOf(issuesOf(Rapid.validateUnsquareWay(context, { maxNodes: 12 })), 1);
      assert.lengthOf(issuesOf(Rapid.validateUnsquareWay(context, { maxNodes: 11 })), 0);
    });

    it('maxNodes can leave out a building that would be checked by default', () => {
      building(OUT_4);                 // 4 nodes
      assert.lengthOf(issuesOf(validator), 1);
      assert.lengthOf(issuesOf(Rapid.validateUnsquareWay(context, { maxNodes: 3 })), 0);
    });
  });
});
