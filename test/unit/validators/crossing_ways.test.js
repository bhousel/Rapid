import { beforeAll, beforeEach, describe, it } from 'bun:test';
import { assert } from 'chai';
import * as Rapid from '../../../modules/headless.js';
import rapidConfig from '../../../data/rapid_config.json5';


describe('validateCrossingWays', () => {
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

    validator = Rapid.validateCrossingWays(context);
  });

  beforeEach(async () => {
    await context.systems.editor.resetAsync();
    graph = context.systems.editor.staging.graph;   // empty until entities are loaded
  });


  // Load entities into the editor's spatial caches and refresh the validation graph.
  // The editor keeps the OSM spatial caches (including way segments) in sync,
  //  which is what the validator queries via `editor.waySegments`.
  function load(entities) {
    const editor = context.systems.editor;
    editor.merge(entities);
    graph = editor.staging.graph;
  }


  function validate() {
    // Iterate in a deterministic id order so issue ordering is stable across runs.
    const entities = [ ...graph.base.entities.values() ]
      .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

    const issues = [];
    for (const entity of entities) {
      issues.push(...validator(entity, graph).issues);
    }
    return issues;
  }


  //
  //      n2          w1:  [n1, n2]
  //      |           w2:  [n3, n4]
  //  n3--|--n4
  //      |
  //      n1
  //
  function createWaysWithOneCrossingPoint(w1tags = {}, w2tags = {}) {
    const n1 = new Rapid.OsmNode(context, { id: 'n1', loc: [0, -1] });
    const n2 = new Rapid.OsmNode(context, { id: 'n2', loc: [0,  1] });
    const w1 = new Rapid.OsmWay(context, { id: 'w1', nodes: ['n1', 'n2'], tags: w1tags });

    const n3 = new Rapid.OsmNode(context, { id: 'n3', loc: [-1, 0] });
    const n4 = new Rapid.OsmNode(context, { id: 'n4', loc: [ 1, 0] });
    const w2 = new Rapid.OsmWay(context, { id: 'w2', nodes: ['n3', 'n4'], tags: w2tags });

    const entities = [n1, n2, n3, n4, w1, w2];
    load(entities);
  }


  function verifySingleCrossingIssue(issues, connectionTags) {
    // each entity must produce an identical issue
    assert.isArray(issues);
    assert.lengthOf(issues, 2);
    assert.strictEqual(issues[0].id, issues[1].id);

    for (const issue of issues) {
      assert.strictEqual(issue.type, 'crossing_ways');
      assert.strictEqual(issue.severity, 'warning');
      assert.isArray(issue.entityIds);
      assert.lengthOf(issue.entityIds, 2);
      assert.deepEqual(issue.loc, [0, 0]);
      assert.deepEqual(issue.data.connectionTags, connectionTags);
    }
  }

  it('has no errors on init', () => {
    const issues = validate();
    assert.deepEqual(issues, []);
  });

  it('ignores untagged line crossing untagged line', () => {
    createWaysWithOneCrossingPoint({}, {});
    const issues = validate();
    assert.deepEqual(issues, []);
  });

  it('ignores road crossing abandoned railway', () => {
    createWaysWithOneCrossingPoint({ highway: 'residential' }, { railway: 'abandoned' });
    const issues = validate();
    assert.deepEqual(issues, []);
  });

  it('ignores road crossing non-rail railway', () => {
    createWaysWithOneCrossingPoint({ highway: 'residential' }, { railway: 'yard' });
    const issues = validate();
    assert.deepEqual(issues, []);
  });

  it('ignores road crossing non-water waterway', () => {
    createWaysWithOneCrossingPoint({ highway: 'residential' }, { waterway: 'fuel' });
    const issues = validate();
    assert.deepEqual(issues, []);
  });

  it('ignores road crossing non-building building', () => {
    createWaysWithOneCrossingPoint({ highway: 'residential' }, { building: 'no' });
    const issues = validate();
    assert.deepEqual(issues, []);
  });

  it('ignores road crossing non-routable highway', () => {
    createWaysWithOneCrossingPoint({ highway: 'services' }, { highway: 'residential' });
    const issues = validate();
    assert.deepEqual(issues, []);
  });

  // legit crossing cases
  it('ignores roads crossing roads on different layers', () => {
    createWaysWithOneCrossingPoint({ highway: 'residential', layer: '0' }, { highway: 'residential', layer: '1'});
    const issues = validate();
    assert.deepEqual(issues, []);
  });

  it('ignores road tunnel crossing road', () => {
    createWaysWithOneCrossingPoint({ highway: 'residential', tunnel: 'yes', layer: '-1' }, { highway: 'residential' });
    const issues = validate();
    assert.deepEqual(issues, []);
  });

  it('ignores road crossing railway bridge', () => {
    createWaysWithOneCrossingPoint({ highway: 'residential' }, { railway: 'rail', bridge: 'yes' });
    const issues = validate();
    assert.deepEqual(issues, []);
  });

  it('ignores road bridge crossing waterway', () => {
    createWaysWithOneCrossingPoint({ highway: 'residential', bridge: 'yes' }, { waterway: 'river' });
    const issues = validate();
    assert.deepEqual(issues, []);
  });

  it('ignores road crossing building on different layers', () => {
    createWaysWithOneCrossingPoint({ highway: 'residential', layer: '-1' }, { building: 'yes' });
    const issues = validate();
    assert.deepEqual(issues, []);
  });

  it('ignores railway crossing railway bridge', () => {
    createWaysWithOneCrossingPoint({ railway: 'rail', bridge: 'yes' }, { railway: 'rail' });
    const issues = validate();
    assert.deepEqual(issues, []);
  });

  it('ignores railway bridge crossing railway bridge on different layers', () => {
    createWaysWithOneCrossingPoint({ railway: 'rail', bridge: 'yes', layer: '2' }, { railway: 'rail', bridge: 'yes' });
    const issues = validate();
    assert.deepEqual(issues, []);
  });

  it('ignores railway crossing waterway tunnel', () => {
    createWaysWithOneCrossingPoint({ railway: 'rail' }, { waterway: 'river', tunnel: 'yes' });
    const issues = validate();
    assert.deepEqual(issues, []);
  });

  it('ignores railway crossing building on different layers', () => {
    createWaysWithOneCrossingPoint({ railway: 'rail', layer: '-1' }, { building: 'yes' });
    const issues = validate();
    assert.deepEqual(issues, []);
  });

  it('ignores waterway crossing waterway tunnel', () => {
    createWaysWithOneCrossingPoint({ waterway: 'canal', tunnel: 'yes' }, { waterway: 'river' });
    const issues = validate();
    assert.deepEqual(issues, []);
  });

  it('ignores waterway crossing building on different layers', () => {
    createWaysWithOneCrossingPoint({ waterway: 'river', layer: '-1' }, { building: 'yes' });
    const issues = validate();
    assert.deepEqual(issues, []);
  });

  it('ignores building crossing building on different layers', () => {
    createWaysWithOneCrossingPoint({ building: 'yes' }, { building: 'yes', layer: '1' });
    const issues = validate();
    assert.deepEqual(issues, []);
  });

  it('ignores corridor crossing corridor on different levels', () => {
    createWaysWithOneCrossingPoint({ highway: 'corridor', level: '0' }, { highway: 'corridor', level: '1' });
    const issues = validate();
    assert.deepEqual(issues, []);
  });

  it('ignores a routable aeroway crossing a non-routable aeroway', () => {
    createWaysWithOneCrossingPoint({ aeroway: 'taxiway' }, { aeroway: 'aerodrome' });
    const issues = validate();
    assert.deepEqual(issues, []);
  });

  it('ignores an aeroway crossing a road tunnel', () => {
    createWaysWithOneCrossingPoint({ aeroway: 'runway' }, { highway: 'trunk', tunnel: 'yes', layer: '-1' });
    const issues = validate();
    assert.deepEqual(issues, []);
  });

  it('ignores an aeroway crossing a road bridge', () => {
    createWaysWithOneCrossingPoint({ aeroway: 'runway' }, { highway: 'trunk', bridge: 'yes', layer: '1' });
    const issues = validate();
    assert.deepEqual(issues, []);
  });

  it('ignores an aeroway crossing a rail tunnel', () => {
    createWaysWithOneCrossingPoint({ aeroway: 'runway' }, { railway: 'track', tunnel: 'yes', layer: '-1' });
    const issues = validate();
    assert.deepEqual(issues, []);
  });

  it('ignores an aeroway crossing a rail bridge', () => {
    createWaysWithOneCrossingPoint({ aeroway: 'runway' }, { railway: 'track', bridge: 'yes', layer: '1' });
    const issues = validate();
    assert.deepEqual(issues, []);
  });

  it('ignores an aeroway bridge crossing a road', () => {
    createWaysWithOneCrossingPoint({ aeroway: 'runway', bridge: 'yes', layer: '2' }, { highway: 'trunk', layer: '1' });
    const issues = validate();
    assert.deepEqual(issues, []);
  });

  it('ignores an aeroway bridge crossing a railway', () => {
    createWaysWithOneCrossingPoint({ aeroway: 'runway', bridge: 'yes', layer: '1' }, { railway: 'track' });
    const issues = validate();
    assert.deepEqual(issues, []);
  });

  it('ignores an aeroway crossing a culvert', () => {
    createWaysWithOneCrossingPoint({ aeroway: 'taxiway' }, { waterway: 'ditch', tunnel: 'culvert', layer: -1 });
    const issues = validate();
    assert.deepEqual(issues, []);
  });

  it('ignores an aeroway crossing a building on a different layer', () => {
    createWaysWithOneCrossingPoint({ aeroway: 'runway' }, { building: 'yes', layer: '0.5' });
    const issues = validate();
    assert.deepEqual(issues, []);
  });

  // warning crossing cases between ways
  it('flags road crossing road', () => {
    createWaysWithOneCrossingPoint({ highway: 'residential' }, { highway: 'residential' });
    verifySingleCrossingIssue(validate(), {});
  });

  it('flags road crossing footway', () => {
    createWaysWithOneCrossingPoint({ highway: 'residential' }, { highway: 'footway' });
    verifySingleCrossingIssue(validate(), { highway: 'crossing'});
  });

  it('flags road crossing cycleway', () => {
    createWaysWithOneCrossingPoint({ highway: 'residential' }, { highway: 'cycleway' });
    verifySingleCrossingIssue(validate(), { highway: 'crossing'});
  });

  it('flags road crossing marked crossing', () => {
    createWaysWithOneCrossingPoint({ highway: 'residential' }, { highway: 'footway', footway: 'crossing', crossing: 'marked' });
    verifySingleCrossingIssue(validate(), { highway: 'crossing' });
  });

  it('flags road crossing unmarked crossing', () => {
    createWaysWithOneCrossingPoint({ highway: 'residential' }, { highway: 'footway', footway: 'crossing', crossing: 'unmarked' });
    verifySingleCrossingIssue(validate(), { highway: 'crossing' });
  });

  it('flags road=track crossing footway', () => {
    createWaysWithOneCrossingPoint({ highway: 'track' }, { highway: 'footway' });
    verifySingleCrossingIssue(validate(), {});
  });

  it('flags cycleway crossing cycleway', () => {
    createWaysWithOneCrossingPoint({ highway: 'cycleway' }, { highway: 'cycleway' });
    verifySingleCrossingIssue(validate(), {});
  });

  it('flags cycleway crossing footway', () => {
    createWaysWithOneCrossingPoint({ highway: 'cycleway' }, { highway: 'footway' });
    verifySingleCrossingIssue(validate(), {});
  });

  it('flags footway crossing footway', () => {
    createWaysWithOneCrossingPoint({ highway: 'footway' }, { highway: 'footway' });
    verifySingleCrossingIssue(validate(), {});
  });

  it('flags road crossing railway', () => {
    createWaysWithOneCrossingPoint({ highway: 'residential' }, { railway: 'rail' });
    verifySingleCrossingIssue(validate(), { railway: 'level_crossing' });
  });

  it('flags footway crossing railway', () => {
    createWaysWithOneCrossingPoint({ highway: 'footway' }, { railway: 'rail' });
    verifySingleCrossingIssue(validate(), { railway: 'crossing' });
  });

  it('flags cycleway crossing railway', () => {
    createWaysWithOneCrossingPoint({ highway: 'cycleway' }, { railway: 'rail' });
    verifySingleCrossingIssue(validate(), { railway: 'crossing' });
  });

  it('flags minor road crossing waterway', () => {
    createWaysWithOneCrossingPoint({ highway: 'residential' }, { waterway: 'river' });
    verifySingleCrossingIssue(validate(), { ford: 'yes' });
  });

  it('flags major road crossing waterway', () => {
    createWaysWithOneCrossingPoint({ highway: 'motorway' }, { waterway: 'river' });
    verifySingleCrossingIssue(validate(), null);
  });

  it('flags road crossing building', () => {
    createWaysWithOneCrossingPoint({ highway: 'residential' }, { building: 'yes' });
    verifySingleCrossingIssue(validate(), null);
  });

  //
  //  c4------c3      w1:  [r1, r2]  (or reversed)
  //  |        |      b1:  [c1, c2, c3, c4, c1]  (starting at any corner, either direction)
  //  r1--|--------|--r2
  //  |        |
  //  c1------c2
  //
  it('flags a road that goes in and out of a building once, the same crossing from either way, in any node order', async () => {
    const corners = ['c1', 'c2', 'c3', 'c4'];
    const issueIDs = new Set();
    for (const roadReversed of [false, true]) {
      for (const outlineReversed of [false, true]) {
        for (let start = 0; start < 4; start++) {
          const outline = [...corners.slice(start), ...corners.slice(0, start)];
          if (outlineReversed) outline.reverse();
          outline.push(outline[0]);   // closed

          await context.systems.editor.resetAsync();   // merging doesn't replace what's loaded already
          load([
            new Rapid.OsmNode(context, { id: 'r1', loc: [-2, 0] }),
            new Rapid.OsmNode(context, { id: 'r2', loc: [2, 0] }),
            new Rapid.OsmNode(context, { id: 'c1', loc: [-1, -1] }),
            new Rapid.OsmNode(context, { id: 'c2', loc: [1, -1] }),
            new Rapid.OsmNode(context, { id: 'c3', loc: [1, 1] }),
            new Rapid.OsmNode(context, { id: 'c4', loc: [-1, 1] }),
            new Rapid.OsmWay(context, { id: 'w1', nodes: roadReversed ? ['r2', 'r1'] : ['r1', 'r2'], tags: { highway: 'residential' } }),
            new Rapid.OsmWay(context, { id: 'b1', nodes: outline, tags: { building: 'yes' } })
          ]);

          const fromRoad = validator(graph.entity('w1'), graph).issues;
          const fromBuilding = validator(graph.entity('b1'), graph).issues;
          assert.lengthOf(fromRoad, 1);
          assert.lengthOf(fromBuilding, 1);
          assert.strictEqual(fromRoad[0].id, fromBuilding[0].id);
          issueIDs.add(fromRoad[0].id);
        }
      }
    }
    assert.strictEqual(issueIDs.size, 1);   // the same crossing every time
  });

  it('flags each building that one road segment crosses', () => {
    load([
      new Rapid.OsmNode(context, { id: 'r1', loc: [-5, 0] }),
      new Rapid.OsmNode(context, { id: 'r2', loc: [5, 0] }),
      new Rapid.OsmWay(context, { id: 'w1', nodes: ['r1', 'r2'], tags: { highway: 'residential' } }),
      new Rapid.OsmNode(context, { id: 'a1', loc: [-3, -1] }),
      new Rapid.OsmNode(context, { id: 'a2', loc: [-1, -1] }),
      new Rapid.OsmNode(context, { id: 'a3', loc: [-1, 1] }),
      new Rapid.OsmNode(context, { id: 'a4', loc: [-3, 1] }),
      new Rapid.OsmWay(context, { id: 'b1', nodes: ['a1', 'a2', 'a3', 'a4', 'a1'], tags: { building: 'yes' } }),
      new Rapid.OsmNode(context, { id: 'd1', loc: [1, -1] }),
      new Rapid.OsmNode(context, { id: 'd2', loc: [3, -1] }),
      new Rapid.OsmNode(context, { id: 'd3', loc: [3, 1] }),
      new Rapid.OsmNode(context, { id: 'd4', loc: [1, 1] }),
      new Rapid.OsmWay(context, { id: 'b2', nodes: ['d1', 'd2', 'd3', 'd4', 'd1'], tags: { building: 'yes' } })
    ]);

    const issues = validator(graph.entity('w1'), graph).issues;
    assert.sameMembers(issues.map(issue => issue.entityIds.toSorted().join(',')), ['b1,w1', 'b2,w1']);
  });

  it('flags railway crossing railway', () => {
    createWaysWithOneCrossingPoint({ railway: 'rail' }, { railway: 'rail' });
    verifySingleCrossingIssue(validate(), {});
  });

  it('flags railway crossing waterway', () => {
    createWaysWithOneCrossingPoint({ railway: 'rail' }, { waterway: 'river' });
    verifySingleCrossingIssue(validate(), null);
  });

  it('flags road bridge crossing road bridge on the same layer', () => {
    createWaysWithOneCrossingPoint({ highway: 'residential', bridge: 'yes' }, { highway: 'tertiary', bridge: 'yes' });
    verifySingleCrossingIssue(validate(), {});
  });

  it('flags road bridge crossing aqueduct on the same layer', () => {
    createWaysWithOneCrossingPoint({ highway: 'residential', bridge: 'yes' }, { waterway: 'canal', bridge: 'aqueduct' });
    verifySingleCrossingIssue(validate(), null);
  });

  it('flags road tunnel crossing waterway tunnel on the same layer', () => {
    createWaysWithOneCrossingPoint({ highway: 'residential', tunnel: 'yes' }, { waterway: 'canal', tunnel: 'yes' });
    verifySingleCrossingIssue(validate(), null);
  });

  it('flags railway bridge crossing road bridge on the same layer', () => {
    createWaysWithOneCrossingPoint({ highway: 'residential', bridge: 'yes' }, { railway: 'rail', bridge: 'yes' });
    verifySingleCrossingIssue(validate(), { railway: 'level_crossing' });
  });

  it('flags railway crossing building', () => {
    createWaysWithOneCrossingPoint({ railway: 'rail' }, { building: 'yes' });
    verifySingleCrossingIssue(validate(), null);
  });

  it('flags waterway crossing waterway', () => {
    createWaysWithOneCrossingPoint({ waterway: 'canal' }, { waterway: 'canal' });
    verifySingleCrossingIssue(validate(), {});
  });

  it('flags waterway tunnel crossing waterway tunnel on the same layer', () => {
    createWaysWithOneCrossingPoint({ waterway: 'canal', tunnel: 'yes' }, { waterway: 'canal', tunnel: 'yes' });
    verifySingleCrossingIssue(validate(), {});
  });

  it('flags waterway crossing building', () => {
    createWaysWithOneCrossingPoint({ waterway: 'river' }, { building: 'yes' });
    verifySingleCrossingIssue(validate(), null);
  });

  it('flags building crossing building', () => {
    createWaysWithOneCrossingPoint({ building: 'yes' }, { building: 'yes' });
    verifySingleCrossingIssue(validate(), null);
  });

  it('flags corridor crossing corridor on the same level', () => {
    createWaysWithOneCrossingPoint({ highway: 'corridor', level: '0' }, { highway: 'corridor', level: '0' });
    verifySingleCrossingIssue(validate(), {});
  });

  it('flags an aeroway crosing another aeroway', () => {
    createWaysWithOneCrossingPoint({ aeroway: 'runway' }, { aeroway: 'taxiway' });
    verifySingleCrossingIssue(validate(), {});
  });

  it('flags an aeroway crosing a major road', () => {
    createWaysWithOneCrossingPoint({ aeroway: 'runway' }, { highway: 'motorway' });
    verifySingleCrossingIssue(validate(), { aeroway: 'aircraft_crossing' });
  });

  it('flags an aeroway crosing a service road', () => {
    createWaysWithOneCrossingPoint({ aeroway: 'runway' }, { highway: 'service' });
    verifySingleCrossingIssue(validate(), {});
  });

  it('flags an aeroway crosing a path', () => {
    createWaysWithOneCrossingPoint({ aeroway: 'runway' }, { highway: 'corridor' });
    verifySingleCrossingIssue(validate(), {});
  });

  it('flags an aeroway crosing a railway', () => {
    createWaysWithOneCrossingPoint({ aeroway: 'taxiway' }, { railway: 'disused' });
    verifySingleCrossingIssue(validate(), { aeroway: 'aircraft_crossing', railway: 'level_crossing' });
  });

  it('flags an aeroway crosing a waterway', () => {
    createWaysWithOneCrossingPoint({ aeroway: 'runway' }, { waterway: 'canal' });
    verifySingleCrossingIssue(validate(), null);
  });

  it('flags an aeroway crosing a building', () => {
    createWaysWithOneCrossingPoint({ aeroway: 'runway' }, { building: 'hangar' });
    verifySingleCrossingIssue(validate(), null);
  });


  //
  //      n2
  //      |
  //  n3--|--n4
  //      |  |
  //  n6--|--n5
  //      |
  //      n1
  //
  function createWaysWithTwoCrossingPoints() {
    const n1 = new Rapid.OsmNode(context, { id: 'n1', loc: [0, -2] });
    const n2 = new Rapid.OsmNode(context, { id: 'n2', loc: [0,  2] });
    const w1 = new Rapid.OsmWay(context, { id: 'w1', nodes: ['n1', 'n2'], tags: { highway: 'residential' }});

    const n3 = new Rapid.OsmNode(context, { id: 'n3', loc: [-1,  1] });
    const n4 = new Rapid.OsmNode(context, { id: 'n4', loc: [ 1,  1] });
    const n5 = new Rapid.OsmNode(context, { id: 'n5', loc: [ 1, -1] });
    const n6 = new Rapid.OsmNode(context, { id: 'n6', loc: [-1, -1] });
    const w2 = new Rapid.OsmWay(context, { id: 'w2', nodes: ['n3', 'n4', 'n5', 'n6'], tags: { highway: 'residential' }});

    const entities = [n1, n2, n3, n4, n5, n6, w1, w2];
    load(entities);
  }

  it('flags road crossing road twice', () => {
    createWaysWithTwoCrossingPoints();
    const issues = validate();
    assert.isArray(issues);
    assert.lengthOf(issues, 4);

    for (const issue of issues) {
      assert.strictEqual(issue.type, 'crossing_ways');
    }

    // Two issues come from validating w1, two from validating w2.
    // (The order in which the two crossing points are found is not guaranteed.)
    const w1Issues = issues.filter(issue => issue.entityIds[0] === 'w1');
    const w2Issues = issues.filter(issue => issue.entityIds[0] === 'w2');
    assert.lengthOf(w1Issues, 2);
    assert.lengthOf(w2Issues, 2);

    for (const issue of w1Issues) assert.deepEqual(issue.entityIds, ['w1', 'w2']);
    for (const issue of w2Issues) assert.deepEqual(issue.entityIds, ['w2', 'w1']);

    // Both crossing points should be present in each group.
    for (const group of [w1Issues, w2Issues]) {
      const locs = group.map(issue => issue.loc).sort((a, b) => a[1] - b[1]);
      assert.deepEqual(locs, [[0, -1], [0, 1]]);
    }
  });


  //
  // n6-----n5
  //  |  n2 |
  //  |  |  |
  // n3--|--n4
  //     |
  //     n1
  //
  function createWayAndRelationWithOneCrossingPoint(w1tags = {}, r1tags = {}) {
    const n1 = new Rapid.OsmNode(context, { id: 'n1', loc: [0, -1] });
    const n2 = new Rapid.OsmNode(context, { id: 'n2', loc: [0,  1] });
    const w1 = new Rapid.OsmWay(context, { id: 'w1', nodes: ['n1', 'n2'], tags: w1tags });

    const n3 = new Rapid.OsmNode(context, { id: 'n3', loc: [-1, 0] });
    const n4 = new Rapid.OsmNode(context, { id: 'n4', loc: [ 1, 0] });
    const n5 = new Rapid.OsmNode(context, { id: 'n5', loc: [ 1, 3] });
    const n6 = new Rapid.OsmNode(context, { id: 'n6', loc: [-1, 3] });
    const w2 = new Rapid.OsmWay(context, { id: 'w2', nodes: ['n3', 'n4', 'n5'], tags: {} });
    const w3 = new Rapid.OsmWay(context, { id: 'w3', nodes: ['n5', 'n6', 'n3'], tags: {} });
    const r1 = new Rapid.OsmRelation(context, {id: 'r-1', members: [{ id: 'w2', type: 'way' }, { id: 'w3', type: 'way' }], tags: r1tags });

    const entities = [n1, n2, n3, n4, n5, n6, w1, w2, w3, r1];
    load(entities);
  }

  it('ignores road line crossing relation with building=yes without a type', () => {
    createWayAndRelationWithOneCrossingPoint({ highway: 'residential' }, { building: 'yes' });
    const issues = validate();
    assert.deepEqual(issues, []);
  });

  it('ignores road line crossing type=building relation', () => {
    createWayAndRelationWithOneCrossingPoint({ highway: 'residential' }, { building: 'yes', type: 'building' });
    const issues = validate();
    assert.deepEqual(issues, []);
  });

  it('ignores road line crossing waterway multipolygon relation', () => {
    createWayAndRelationWithOneCrossingPoint({ highway: 'residential' }, { waterway: 'river', type: 'multipolygon' });
    const issues = validate();
    assert.deepEqual(issues, []);
  });

  it('flags road line crossing building multipolygon relation', () => {
    createWayAndRelationWithOneCrossingPoint({ highway: 'residential' }, { building: 'yes', type: 'multipolygon' });
    verifySingleCrossingIssue(validate(), null);
  });

  it('flags footway line crossing footway multipolygon relation', () => {
    createWayAndRelationWithOneCrossingPoint({ highway: 'footway' }, { highway: 'footway', type: 'multipolygon' });
    verifySingleCrossingIssue(validate(), {});
  });

  it('flags road line crossing footway multipolygon relation', () => {
    createWayAndRelationWithOneCrossingPoint({ highway: 'residential' }, { highway: 'footway', type: 'multipolygon' });
    verifySingleCrossingIssue(validate(), {});
  });

  it('flags railway line crossing footway multipolygon relation', () => {
    createWayAndRelationWithOneCrossingPoint({ railway: 'tram' }, { highway: 'footway', type: 'multipolygon' });
    verifySingleCrossingIssue(validate(), {});
  });

  it('flags waterway line crossing footway multipolygon relation', () => {
    createWayAndRelationWithOneCrossingPoint({ waterway: 'stream' }, { highway: 'footway', type: 'multipolygon' });
    verifySingleCrossingIssue(validate(), {});
  });

  //
  //       n4  n5         w1:  [n1, n2]
  //       |   |          w2:  [n3, n4, n5, n6]
  //  n1---|---|---n2
  //       |   |          (the crossings are about 2 m apart)
  //       n3  n6
  //
  it('flags two crossings of the same ways a few meters apart as two issues', () => {
    const road = { highway: 'residential' };
    load([
      new Rapid.OsmNode(context, { id: 'n1', loc: [-0.001, 0] }),
      new Rapid.OsmNode(context, { id: 'n2', loc: [ 0.001, 0] }),
      new Rapid.OsmWay(context, { id: 'w1', nodes: ['n1', 'n2'], tags: road }),
      new Rapid.OsmNode(context, { id: 'n3', loc: [0, -0.0005] }),
      new Rapid.OsmNode(context, { id: 'n4', loc: [0,  0.0005] }),
      new Rapid.OsmNode(context, { id: 'n5', loc: [0.00002,  0.0005] }),
      new Rapid.OsmNode(context, { id: 'n6', loc: [0.00002, -0.0005] }),
      new Rapid.OsmWay(context, { id: 'w2', nodes: ['n3', 'n4', 'n5', 'n6'], tags: road })
    ]);

    const issues = validate();
    assert.lengthOf(issues, 4);   // each crossing, found from each way
    const issueIDs = new Set(issues.map(issue => issue.id));
    assert.strictEqual(issueIDs.size, 2);
  });

  it('finds a crossing in an older graph, when the crossing way was changed after it', () => {
    const editor = context.systems.editor;
    createWaysWithOneCrossingPoint({ highway: 'residential' }, { highway: 'residential' });
    editor.perform(Rapid.actionChangeTags('w1', { highway: 'residential', name: 'Main Street' }));
    editor.commit({ stringID: 'named w1' });
    const older = editor.stable.graph;

    // Insert a node into w2 after the older graph. Staging's local index then has w2's new segments,
    // through a node that the older graph doesn't have.
    const n5 = new Rapid.OsmNode(context, { id: 'n-5', loc: [0.5, 0.5] });
    editor.perform(Rapid.actionAddEntity(n5), Rapid.actionAddVertex('w2', 'n-5', 1));
    editor.commit({ stringID: 'added n-5' });

    const issues = validator(older.entity('w1'), older).issues;
    assert.lengthOf(issues, 1);
    assert.strictEqual(issues[0].type, 'crossing_ways');
    assert.sameMembers(issues[0].entityIds, ['w1', 'w2']);
    assert.deepEqual(issues[0].loc, [0, 0]);
  });

  // Regression guard for the `hasEntity` checks in crossing_ways (from before step 0).
  it('skips way segments that are in the spatial index but not in the graph being validated', () => {
    const editor = context.systems.editor;
    createWaysWithOneCrossingPoint({ highway: 'residential' }, { highway: 'residential' });

    // The index also returns a road (and nodes) that only another graph has
    const waySegments = editor.waySegments;
    editor.waySegments = (extent, g) => [
      { wayID: 'w-10', edge: ['n-10', 'n-11'], index: 0 },
      { wayID: 'w2', edge: ['n-12', 'n-13'], index: 0 },
      ...waySegments.call(editor, extent, g)
    ];

    try {
      verifySingleCrossingIssue(validate(), {});
    } finally {
      editor.waySegments = waySegments;
    }
  });


  describe('the fix that connects a path to the road it crosses', () => {
    // A road running north along lon 0, and a path from west to east along lat 0.
    // The road can have a node `nx` a little north of where they cross (about 1.1 m for each 0.00001°).
    function roadAndPath(pathTags, roadTags = { highway: 'residential' }, nx = null) {
      const roadNodes = [new Rapid.OsmNode(context, { id: 'n1', loc: [0, -0.001] })];
      if (nx) roadNodes.push(new Rapid.OsmNode(context, { id: 'nx', loc: [0, nx.lat], tags: nx.tags }));
      roadNodes.push(new Rapid.OsmNode(context, { id: 'n2', loc: [0, 0.001] }));
      load([
        ...roadNodes,
        new Rapid.OsmWay(context, { id: 'w1', nodes: roadNodes.map(n => n.id), tags: roadTags }),
        new Rapid.OsmNode(context, { id: 'n3', loc: [-0.001, 0] }),
        new Rapid.OsmNode(context, { id: 'n4', loc: [0.001, 0] }),
        new Rapid.OsmWay(context, { id: 'w2', nodes: ['n3', 'n4'], tags: pathTags })
      ]);
    }

    // Applies the autofix of the one crossing, and returns the node that connects the two ways
    function connect(checkCrossingWays = validator) {
      const editor = context.systems.editor;
      const issue = checkCrossingWays(graph.entity('w2'), graph).issues[0];
      assert.isOk(issue?.autoArgs);
      editor.perform(issue.autoArgs[0]);
      graph = editor.staging.graph;

      const shared = graph.entity('w2').nodes.filter(nodeID => graph.entity('w1').nodes.includes(nodeID));
      assert.lengthOf(shared, 1);
      return graph.entity(shared[0]);
    }

    const SIDEWALK = { highway: 'footway', footway: 'sidewalk' };
    const CROSSING = { highway: 'footway', footway: 'crossing' };
    const MARKED = { highway: 'crossing', crossing: 'marked' };

    it('makes a crossing node where a path crosses a street', () => {
      roadAndPath(SIDEWALK);
      assert.strictEqual(connect().tags.highway, 'crossing');
    });

    it('makes a plain node where a path crosses a service road', () => {
      roadAndPath(SIDEWALK, { highway: 'service' });
      assert.deepEqual(connect().tags, {});
    });

    it('makes a crossing node where a path that\'s mapped as a crossing crosses a service road', () => {
      roadAndPath(CROSSING, { highway: 'service' });
      assert.strictEqual(connect().tags.highway, 'crossing');
    });

    it('gives a new node the crossing tags of a way that\'s mapped as a crossing', () => {
      roadAndPath({ ...CROSSING, crossing: 'marked', 'crossing:markings': 'zebra' });
      const node = connect();
      assert.strictEqual(node.tags.crossing, 'marked');
      assert.strictEqual(node.tags['crossing:markings'], 'zebra');
    });

    it('reuses a crossing node a few meters along the road, if no path goes through it yet', () => {
      roadAndPath(CROSSING, undefined, { lat: 0.00002, tags: MARKED });   // about 2.2 m north

      const node = connect();
      assert.strictEqual(node.id, 'nx');
      assert.deepEqual(graph.entity('w1').nodes, ['n1', 'nx', 'n2']);   // the crossing is mapped once
      assert.deepEqual(node.loc, [0, 0]);                               // where the path crosses
    });

    it('keeps what a reused node says about the crossing, and gives it to a way that says nothing', () => {
      roadAndPath(CROSSING, undefined, { lat: 0.00002, tags: { ...MARKED, tactile_paving: 'yes' } });

      const node = connect();
      assert.strictEqual(node.tags.crossing, 'marked');
      assert.strictEqual(node.tags.tactile_paving, 'yes');
      assert.strictEqual(graph.entity('w2').tags.crossing, 'marked');
    });

    it('overwrites neither when the way and a reused node both say what the crossing is', () => {
      roadAndPath({ ...CROSSING, crossing: 'unmarked' }, undefined, { lat: 0.000005, tags: MARKED });   // about 0.5 m north

      const node = connect();
      assert.strictEqual(node.id, 'nx');
      assert.strictEqual(node.tags.crossing, 'marked');
      assert.strictEqual(graph.entity('w2').tags.crossing, 'unmarked');
    });

    it('doesn\'t reuse a crossing node that\'s farther along the road than a crossing is wide', () => {
      roadAndPath(CROSSING, undefined, { lat: 0.00005, tags: MARKED });   // about 5.5 m north

      const node = connect();
      assert.notStrictEqual(node.id, 'nx');
      assert.lengthOf(graph.entity('w1').nodes, 4);
      assert.deepEqual(graph.entity('nx').loc, [0, 0.00005]);
    });

    it('doesn\'t move a crossing node that a path goes through already', () => {
      roadAndPath(CROSSING, undefined, { lat: 0.00002, tags: MARKED });
      load([
        new Rapid.OsmNode(context, { id: 'n5', loc: [-0.001, 0.00002] }),
        new Rapid.OsmWay(context, { id: 'w3', nodes: ['n5', 'nx'], tags: CROSSING })
      ]);

      const node = connect();
      assert.notStrictEqual(node.id, 'nx');
      assert.deepEqual(graph.entity('nx').loc, [0, 0.00002]);
    });

    it('doesn\'t reuse a node that isn\'t a crossing from that far', () => {
      roadAndPath(CROSSING, undefined, { lat: 0.00002, tags: {} });

      const node = connect();
      assert.notStrictEqual(node.id, 'nx');
      assert.lengthOf(graph.entity('w1').nodes, 4);
    });

    it('doesn\'t reuse nodes in a way that makes two ways share a segment', () => {
      // Two footways leave the junction `s` heading east, 11 cm apart after 2.2 m (at `l2` and
      // `a2`), and cross just after: `w1` turns south, `w2` north. Both of their nodes there are
      // within 0.75 m of the crossing, but merged into one, both ways would run from `s` to it.
      const FOOTWAY = { highway: 'footway' };
      load([
        new Rapid.OsmNode(context, { id: 's', loc: [0, 0] }),
        new Rapid.OsmNode(context, { id: 'l2', loc: [0.00002, 0.0000005] }),
        new Rapid.OsmNode(context, { id: 'l3', loc: [0.0005, -0.0003] }),
        new Rapid.OsmWay(context, { id: 'w1', nodes: ['s', 'l2', 'l3'], tags: FOOTWAY }),
        new Rapid.OsmNode(context, { id: 'a2', loc: [0.00002, -0.0000005] }),
        new Rapid.OsmNode(context, { id: 'a3', loc: [0.0005, 0.0003] }),
        new Rapid.OsmWay(context, { id: 'w2', nodes: ['s', 'a2', 'a3'], tags: FOOTWAY })
      ]);
      const issue = validator(graph.entity('w2'), graph).issues.find(i => i.entityIds.includes('w1'));
      assert.isOk(issue?.autoArgs);
      const result = issue.autoArgs[0](new Rapid.Graph(graph));

      const w1 = result.entity('w1');
      const w2 = result.entity('w2');
      const shared = w1.nodes.filter(nodeID => w2.nodes.includes(nodeID) && nodeID !== 's');
      assert.lengthOf(shared, 1, 'they are connected where they cross');
      for (let i = 1; i < w1.nodes.length; i++) {
        assert.isFalse(w2.isAdjacent(w1.nodes[i - 1], w1.nodes[i]), `${w1.nodes[i - 1]} to ${w1.nodes[i]} is in both`);
      }
    });

    it('reuses any node from as far as the mergeDist option says', () => {
      roadAndPath(CROSSING, undefined, { lat: 0.00002, tags: {} });   // about 2.2 m north

      const node = connect(Rapid.validateCrossingWays(context, { mergeDist: 3 }));
      assert.strictEqual(node.id, 'nx');
      assert.deepEqual(graph.entity('w1').nodes, ['n1', 'nx', 'n2']);
    });

    it('reuses a crossing node from only as far as the crossingDist option says', () => {
      roadAndPath(CROSSING, undefined, { lat: 0.00002, tags: MARKED });   // about 2.2 m north: reused by default

      const node = connect(Rapid.validateCrossingWays(context, { crossingDist: 1 }));
      assert.notStrictEqual(node.id, 'nx');
      assert.lengthOf(graph.entity('w1').nodes, 4);
    });
  });

});
