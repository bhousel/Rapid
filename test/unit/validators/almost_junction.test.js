import { beforeAll, beforeEach, describe, it } from 'bun:test';
import { assert } from 'chai';
import * as Rapid from '../../../modules/headless.js';
import rapidConfig from '../../../data/rapid_config.json5';


describe('validateAlmostJunction', () => {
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

    validator = Rapid.validateAlmostJunction(context);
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
    const entities = [ ...graph.base.entities.values() ];

    const issues = [];
    for (const entity of entities) {
      issues.push(...validator(entity, graph).issues);
    }
    return issues;
  }


  it('has no errors on init', () => {
    const issues = validate();
    assert.deepEqual(issues, []);
  });


  it('flags horizontal and vertical road closer than threshold', () => {
    const entities = [
      // horizontal road
      new Rapid.OsmNode(context, { id: 'n1', loc: [22.42357, 0] }),
      new Rapid.OsmNode(context, { id: 'n2', loc: [22.42367, 0] }),
      new Rapid.OsmWay(context, { id: 'w1', nodes: ['n1', 'n2'], tags: { highway: 'residential' }}),

      // vertical road to the west of w1 by 0.00001 longitude degree
      // 5th digit after decimal point has a resolution of ~1 meter
      new Rapid.OsmNode(context, { id: 'n3', loc: [22.42356, 0.001] }),
      new Rapid.OsmNode(context, { id: 'n4', loc: [22.42356, -0.001] }),
      new Rapid.OsmWay(context, { id: 'w2', nodes: ['n3', 'n4'], tags: { highway: 'residential' }})
    ];

    load(entities);

    const issues = validate();
    assert.isArray(issues);
    assert.lengthOf(issues, 1);

    const expected = {
      type:     'almost_junction',
      subtype:  'highway-highway',
      entityIds: ['w1', 'n1', 'w2'],
      loc:       [22.42357, 0]
    };

    assert.deepInclude(issues[0], expected);
    assert.strictEqual(issues[0].data.midId, 'n2');
    assert.deepEqual(issues[0].data.edge, ['n3', 'n4']);
    assert.closeTo(issues[0].data.cross_loc[0], 22.42356, 1e-9);   // straight across, on `w2`
    assert.closeTo(issues[0].data.cross_loc[1], 0, 1e-9);
  });


  it('flags horizontal and tilted road closer than threshold', () => {
    const entities = [
      // horizontal road
      new Rapid.OsmNode(context, { id: 'n1', loc: [22.42357, 0] }),
      new Rapid.OsmNode(context, { id: 'n2', loc: [22.42367, 0] }),
      new Rapid.OsmWay(context, { id: 'w1', nodes: ['n1', 'n2'], tags: { highway: 'residential' }}),

      // tilted road to the west of w1 by 0.00001 longitude degree
      new Rapid.OsmNode(context, { id: 'n3', loc: [22.423555, 0.001] }),
      new Rapid.OsmNode(context, { id: 'n4', loc: [22.423565, -0.001] }),
      new Rapid.OsmWay(context, { id: 'w2', nodes: ['n3', 'n4'], tags: { highway: 'residential' }})
    ];

    load(entities);

    const issues = validate();
    assert.isArray(issues);
    assert.lengthOf(issues, 1);

    const expected = {
      type:     'almost_junction',
      subtype:  'highway-highway',
      entityIds: ['w1', 'n1', 'w2'],
      loc:       [22.42357, 0]
    };

    assert.deepInclude(issues[0], expected);
    assert.strictEqual(issues[0].data.midId, 'n2');
    assert.deepEqual(issues[0].data.edge, ['n3', 'n4']);

    // The end projected onto `w2` (its nearest point there), not straight ahead of `w1`,
    // which would be [22.42356, 0]: about 5 mm south of that, since `w2` leans
    assert.closeTo(issues[0].data.cross_loc[0], 22.42356 + 2.5e-10, 1e-11);
    assert.closeTo(issues[0].data.cross_loc[1], -5e-8, 1e-11);
  });


  it('ignores horizontal and vertical road further than threshold', () => {
    const entities = [
      // horizontal road
      new Rapid.OsmNode(context, { id: 'n1', loc: [22.42357, 0] }),
      new Rapid.OsmNode(context, { id: 'n2', loc: [22.42367, 0] }),
      new Rapid.OsmWay(context, { id: 'w1', nodes: ['n1', 'n2'], tags: { highway: 'residential' }}),

      // vertical road to the west of w1 by 0.00007 longitude degree
      new Rapid.OsmNode(context, { id: 'n3', loc: [22.42350, 0.001] }),
      new Rapid.OsmNode(context, { id: 'n4', loc: [22.42350, -0.001] }),
      new Rapid.OsmWay(context, { id: 'w2', nodes: ['n3', 'n4'], tags: { highway: 'residential' }})
    ];

    load(entities);

    const issues = validate();
    assert.deepEqual(issues, []);
  });


  it('ignores horizontal and vertical road closer than threshold, but with noexit tag', () => {
    const entities = [
      // horizontal road
      new Rapid.OsmNode(context, { id: 'n1', loc: [22.42357, 0], tags: { noexit: 'yes' }}),
      new Rapid.OsmNode(context, { id: 'n2', loc: [22.42367, 0] }),
      new Rapid.OsmWay(context, { id: 'w1', nodes: ['n1', 'n2'], tags: { highway: 'residential' }}),

      // vertical road to the west of w1 by 0.00001 longitude degree
      new Rapid.OsmNode(context, { id: 'n3', loc: [22.42356, 0.001] }),
      new Rapid.OsmNode(context, { id: 'n4', loc: [22.42356, -0.001] }),
      new Rapid.OsmWay(context, { id: 'w2', nodes: ['n3', 'n4'], tags: { highway: 'residential' }})
    ];

    load(entities);

    const issues = validate();
    assert.deepEqual(issues, []);
  });


  it('ignores two horizontal roads closer than threshold', () => {
    const entities = [
      // horizontal road
      new Rapid.OsmNode(context, { id: 'n1', loc: [22.42357, 0] }),
      new Rapid.OsmNode(context, { id: 'n2', loc: [22.42367, 0] }),
      new Rapid.OsmWay(context, { id: 'w1', nodes: ['n1', 'n2'], tags: { highway: 'residential' }}),

      // another horizontal road to the north of w1 by 0.0001 latitude degree
      new Rapid.OsmNode(context, { id: 'n3', loc: [22.42357, 0.00001] }),
      new Rapid.OsmNode(context, { id: 'n4', loc: [22.42367, 0.00001] }),
      new Rapid.OsmWay(context, { id: 'w2', nodes: ['n3', 'n4'], tags: { highway: 'residential' }})
    ];

    load(entities);

    const issues = validate();
    assert.deepEqual(issues, []);
  });


  it('flags an end that stops near the end of another way, at any angle to it', () => {
    const entities = [
      // Vertical path
      new Rapid.OsmNode(context, { id: 'n1', loc: [0.0003247, 22.4423866] }),
      new Rapid.OsmNode(context, { id: 'n2', loc: [0.0003060, 22.4432671] }),
      new Rapid.OsmWay(context, { id: 'w1', nodes: ['n1', 'n2'], tags: { highway: 'path' }}),

      // Angled path with its end node about 1.5 m from the end of the vertical path
      new Rapid.OsmNode(context, { id: 'n3', loc: [0.0003379, 22.4423861] }),
      new Rapid.OsmNode(context, { id: 'n4', loc: [0.0004354, 22.4421312] }),
      new Rapid.OsmWay(context, { id: 'w2', nodes: ['n3', 'n4'], tags: { highway: 'path' }})
    ];

    load(entities);

    // Each end is in reach of the other way, so each is an almost junction
    const issues = validate();
    assert.sameDeepMembers(issues.map(issue => issue.entityIds), [['w1', 'n1', 'w2'], ['w2', 'n3', 'w1']]);
  });


  it('ignores an end that is further from another way than it reaches', () => {
    const entities = [
      new Rapid.OsmNode(context, { id: 'n1', loc: [0.0003247, 22.4423866] }),
      new Rapid.OsmNode(context, { id: 'n2', loc: [0.0003060, 22.4432671] }),
      new Rapid.OsmWay(context, { id: 'w1', nodes: ['n1', 'n2'], tags: { highway: 'path' }}),

      // An end node about 4.3 m from the end of the vertical path
      new Rapid.OsmNode(context, { id: 'n3', loc: [0.0003630, 22.4423861] }),
      new Rapid.OsmNode(context, { id: 'n4', loc: [0.0004354, 22.4421312] }),
      new Rapid.OsmWay(context, { id: 'w2', nodes: ['n3', 'n4'], tags: { highway: 'path' }})
    ];

    load(entities);
    assert.deepEqual(validate(), []);
  });


  it('flags the end of a way that comes back around to its own start', () => {
    const entities = [
      // Square path that ends about 1.7 m from where it starts
      new Rapid.OsmNode(context, { id: 'n1', loc: [0, 22.4427453] }),
      new Rapid.OsmNode(context, { id: 'n2', loc: [0, 22.4429811] }),
      new Rapid.OsmNode(context, { id: 'n3', loc: [0.0001923, 22.4429811] }),
      new Rapid.OsmNode(context, { id: 'n4', loc: [0.0001923, 22.4427523] }),
      new Rapid.OsmNode(context, { id: 'n5', loc: [0.0000134, 22.4427523] }),
      new Rapid.OsmWay(context, { id: 'w1', nodes: ['n1', 'n2', 'n3', 'n4', 'n5'], tags: { highway: 'path' }})
    ];

    load(entities);

    // One issue, from one of its ends: the two would connect at the same spot
    const issues = validate();
    assert.lengthOf(issues, 1);
    assert.strictEqual(issues[0].entityIds[0], 'w1');
    assert.strictEqual(issues[0].entityIds[2], 'w1');
    assert.include(['n1', 'n5'], issues[0].entityIds[1]);
  });


  it('doesn\'t connect an end to the stretch of its own way that it is the end of', () => {
    // A path with a short last segment: its end is within reach of its own second-to-last segment
    const entities = [
      new Rapid.OsmNode(context, { id: 'n1', loc: [0, 0] }),
      new Rapid.OsmNode(context, { id: 'n2', loc: [0.001, 0] }),
      new Rapid.OsmNode(context, { id: 'n3', loc: [0.00101, 0.00001] }),
      new Rapid.OsmWay(context, { id: 'w1', nodes: ['n1', 'n2', 'n3'], tags: { highway: 'path' }})
    ];

    load(entities);
    assert.deepEqual(validate(), []);
  });


  it('gives up at an end where the map\'s data isn\'t merged yet, not only downloaded', async () => {
    // The road and the end that stops 1 m short of it, as above
    load([
      new Rapid.OsmNode(context, { id: 'n1', loc: [22.42357, 0] }),
      new Rapid.OsmNode(context, { id: 'n2', loc: [22.42367, 0] }),
      new Rapid.OsmWay(context, { id: 'w1', nodes: ['n1', 'n2'], tags: { highway: 'residential' }}),
      new Rapid.OsmNode(context, { id: 'n3', loc: [22.42356, 0.001] }),
      new Rapid.OsmNode(context, { id: 'n4', loc: [22.42356, -0.001] }),
      new Rapid.OsmWay(context, { id: 'w2', nodes: ['n3', 'n4'], tags: { highway: 'residential' }})
    ]);
    const services = context.services;
    context.services = { ...services, osm: {} };   // there's an OSM service, so where its data is merged matters
    try {
      assert.deepEqual(validate(), [], 'no tile is merged');

      const editor = context.systems.editor;
      await editor.mergeAsync([], { id: 'tile', worldExtent: new Rapid.Extent([-1e9, -1e9], [1e9, 1e9]) });
      assert.lengthOf(validate(), 1);
    } finally {
      context.services = services;
    }
  });


  it('skips way segments that are in the spatial index but not in the graph being validated', () => {
    const editor = context.systems.editor;
    load([
      new Rapid.OsmNode(context, { id: 'n1', loc: [22.42357, 0] }),
      new Rapid.OsmNode(context, { id: 'n2', loc: [22.42367, 0] }),
      new Rapid.OsmWay(context, { id: 'w1', nodes: ['n1', 'n2'], tags: { highway: 'residential' }}),
      new Rapid.OsmNode(context, { id: 'n3', loc: [22.42356, 0.001] }),
      new Rapid.OsmNode(context, { id: 'n4', loc: [22.42356, -0.001] }),
      new Rapid.OsmWay(context, { id: 'w2', nodes: ['n3', 'n4'], tags: { highway: 'residential' }})
    ]);

    // The index also returns a road (and nodes) that only another graph has
    const waySegments = editor.waySegments;
    editor.waySegments = (extent, g) => [
      { wayID: 'w-10', edge: ['n-10', 'n-11'], index: 0 },
      { wayID: 'w2', edge: ['n-12', 'n-13'], index: 0 },
      ...waySegments.call(editor, extent, g)
    ];

    try {
      const issues = validator(graph.entity('w1'), graph).issues;
      assert.lengthOf(issues, 1);
      assert.strictEqual(issues[0].type, 'almost_junction');
      assert.deepEqual(issues[0].entityIds, ['w1', 'n1', 'w2']);
    } finally {
      editor.waySegments = waySegments;
    }
  });


  describe('fixes', () => {
    // `w1` ends about 1 m east of the vertical road `w2`
    function loadNearlyJoined() {
      load([
        new Rapid.OsmNode(context, { id: 'n1', loc: [22.42357, 0] }),
        new Rapid.OsmNode(context, { id: 'n2', loc: [22.42367, 0] }),
        new Rapid.OsmWay(context, { id: 'w1', nodes: ['n1', 'n2'], tags: { highway: 'residential' }}),
        new Rapid.OsmNode(context, { id: 'n3', loc: [22.42356, 0.001] }),
        new Rapid.OsmNode(context, { id: 'n4', loc: [22.42356, -0.001] }),
        new Rapid.OsmWay(context, { id: 'w2', nodes: ['n3', 'n4'], tags: { highway: 'residential' }})
      ]);
      const issues = validate();
      assert.lengthOf(issues, 1);
      return issues[0];
    }

    it('connects the road as it is when the fix is clicked', () => {
      const editor = context.systems.editor;
      const issue = loadNearlyJoined();
      const connect = issue.fixes().find(fix => fix.icon === 'rapid-icon-abutment');

      // The user edits twice after the fixes were shown, the second time tagging the end node.
      // (The first edit still goes into the graph the fixes were shown for, the second doesn't.)
      editor.perform(Rapid.actionChangeTags('n2', { note: 'other end' }));
      editor.commit({ stringID: 'tagged n2', selectionAfter: ['n2'] });
      editor.perform(Rapid.actionChangeTags('n1', { note: 'end of the road' }));
      editor.commit({ stringID: 'tagged n1', selectionAfter: ['n1'] });

      connect.onClick();
      const graph = editor.staging.graph;
      assert.deepEqual(graph.entity('n1').tags, { note: 'end of the road' });
      assert.deepEqual(graph.entity('w2').nodes, ['n3', 'n1', 'n4']);
    });

    it('changes nothing once the end node has moved', () => {
      const editor = context.systems.editor;
      const issue = loadNearlyJoined();
      const connect = issue.fixes().find(fix => fix.icon === 'rapid-icon-abutment');

      // The user drags the end of the road away
      editor.perform(Rapid.actionMoveNode('n1', [22.4236, 0.0005]));
      editor.commit({ stringID: 'moved n1', selectionAfter: ['n1'] });
      const moved = editor.staging.graph;

      connect.onClick();
      assert.strictEqual(editor.staging.graph, moved);

      // Same for the autofix (e.g. Autofix All applying it after an earlier fix)
      const [action] = issue.autoArgs;
      const graph = action(new Rapid.Graph(moved));
      assert.deepEqual(graph.entity('n1').loc, [22.4236, 0.0005]);
      assert.deepEqual(graph.entity('w2').nodes, ['n3', 'n4']);
    });

    it('joins close endpoints', () => {
      load([
        // Vertical path
        new Rapid.OsmNode(context, { id: 'n1', loc: [0.0003247, 22.4423866] }),
        new Rapid.OsmNode(context, { id: 'n2', loc: [0.0003060, 22.4432671] }),
        new Rapid.OsmWay(context, { id: 'w1', nodes: ['n1', 'n2'], tags: { highway: 'path' }}),
        // Angled path with its end node about 1.5 m from the end of the vertical path
        new Rapid.OsmNode(context, { id: 'n3', loc: [0.0003379, 22.4423861] }),
        new Rapid.OsmNode(context, { id: 'n4', loc: [0.0004354, 22.4421312] }),
        new Rapid.OsmWay(context, { id: 'w2', nodes: ['n3', 'n4'], tags: { highway: 'path' }})
      ]);
      const issues = validator(graph.entity('w2'), graph).issues;
      assert.lengthOf(issues, 1);

      const [action] = issues[0].autoArgs;
      const result = action(new Rapid.Graph(graph));
      const w1 = result.entity('w1');
      const w2 = result.entity('w2');
      assert.strictEqual(w1.first(), w2.first());   // merged, not a new vertex on `w1`
      assert.lengthOf(w1.nodes, 2);
    });

    it('trims the stretch of a way that goes past what its end connects to', () => {
      // A path from the east that crosses a path running north, and goes on 1.1 m past it and
      // then 0.6 m back north-east: two nodes are past the way that it should end on.
      load([
        new Rapid.OsmNode(context, { id: 'n1', loc: [0, 0.001] }),
        new Rapid.OsmNode(context, { id: 'n2', loc: [0, -0.001] }),
        new Rapid.OsmWay(context, { id: 'w1', nodes: ['n1', 'n2'], tags: { highway: 'path' }}),
        new Rapid.OsmNode(context, { id: 'n3', loc: [0.001, 0] }),
        new Rapid.OsmNode(context, { id: 'n4', loc: [-0.00001, 0] }),
        new Rapid.OsmNode(context, { id: 'n5', loc: [-0.000006, 0.000004] }),
        new Rapid.OsmWay(context, { id: 'w2', nodes: ['n3', 'n4', 'n5'], tags: { highway: 'path' }})
      ]);
      const issues = validator(graph.entity('w2'), graph).issues;
      assert.lengthOf(issues, 1);
      assert.deepEqual(issues[0].entityIds, ['w2', 'n5', 'w1']);
      assert.deepEqual(issues[0].data.trimIDs, ['n4']);
      assert.strictEqual(issues[0].data.midId, 'n3');

      const result = issues[0].autoArgs[0](new Rapid.Graph(graph));
      assert.deepEqual(result.entity('w2').nodes, ['n3', 'n5']);          // the node past `w1` is gone
      assert.isUndefined(result.hasEntity('n4'));
      assert.deepEqual(result.entity('w1').nodes, ['n1', 'n5', 'n2']);    // and the end is on `w1`
      assert.closeTo(result.entity('n5').loc[0], 0, 1e-9);
    });

    it('doesn\'t trim a node that something else uses, or that says something', () => {
      load([
        new Rapid.OsmNode(context, { id: 'n1', loc: [0, 0.001] }),
        new Rapid.OsmNode(context, { id: 'n2', loc: [0, -0.001] }),
        new Rapid.OsmWay(context, { id: 'w1', nodes: ['n1', 'n2'], tags: { highway: 'path' }}),
        new Rapid.OsmNode(context, { id: 'n3', loc: [0.001, 0] }),
        new Rapid.OsmNode(context, { id: 'n4', loc: [-0.00001, 0], tags: { barrier: 'gate' } }),
        new Rapid.OsmNode(context, { id: 'n5', loc: [-0.000006, 0.000004] }),
        new Rapid.OsmWay(context, { id: 'w2', nodes: ['n3', 'n4', 'n5'], tags: { highway: 'path' }})
      ]);
      assert.deepEqual(validator(graph.entity('w2'), graph).issues, []);   // a mapper's call
    });
  });

  describe('options', () => {
    // A horizontal road `w1` whose west end `n1` stops short of a vertical road `w2`, which has a
    // vertex `n5` a little north of where `w1` would meet it.
    // (At the equator, 0.00001 degrees is about 1.1 m.)
    function roads(gap, vertexOffset) {
      load([
        new Rapid.OsmNode(context, { id: 'n1', loc: [22.4236 + gap, 0] }),
        new Rapid.OsmNode(context, { id: 'n2', loc: [22.4246, 0] }),
        new Rapid.OsmWay(context, { id: 'w1', nodes: ['n1', 'n2'], tags: { highway: 'residential' }}),
        new Rapid.OsmNode(context, { id: 'n3', loc: [22.4236, 0.001] }),
        new Rapid.OsmNode(context, { id: 'n5', loc: [22.4236, vertexOffset] }),
        new Rapid.OsmNode(context, { id: 'n4', loc: [22.4236, -0.001] }),
        new Rapid.OsmWay(context, { id: 'w2', nodes: ['n3', 'n5', 'n4'], tags: { highway: 'residential' }})
      ]);
    }
    const issuesOf = (checkAlmostJunction) => {
      return [...graph.base.entities.values()].flatMap(entity => checkAlmostJunction(entity, graph).issues);
    };

    it('has the same defaults with no options, and with empty ones', () => {
      roads(0.00002, 0.0005);   // 2.2 m short
      assert.lengthOf(issuesOf(Rapid.validateAlmostJunction(context)), 1);
      assert.lengthOf(issuesOf(Rapid.validateAlmostJunction(context, {})), 1);
      assert.lengthOf(issuesOf(Rapid.validateAlmostJunction(context, { reachDist: undefined })), 1);
    });

    it('reachDist is how far an end reaches for another way', () => {
      roads(0.00002, 0.0005);   // 2.2 m short
      assert.lengthOf(issuesOf(Rapid.validateAlmostJunction(context, { reachDist: 2 })), 0);
    });

    it('reachDist: a way straight ahead is found from as far as it says', () => {
      roads(0.00004, 0.0005);   // 4.4 m short: beyond the default 3 m
      assert.lengthOf(issuesOf(validator), 0);

      const issues = issuesOf(Rapid.validateAlmostJunction(context, { reachDist: 5 }));
      assert.lengthOf(issues, 1);
      assert.deepEqual(issues[0].entityIds, ['w1', 'n1', 'w2']);
    });

    it('connects to a node of the other way that is near where the end would meet it, before making a new one', () => {
      roads(0.00002, 0.000005);   // 2.2 m short, and `n5` is 0.55 m from where the roads would meet
      const [merge] = issuesOf(validator)[0].autoArgs;
      const merged = merge(new Rapid.Graph(graph));
      assert.lengthOf(merged.entity('w2').nodes, 3);
      assert.include(merged.entity('w2').nodes, merged.entity('w1').first());
    });
  });


  describe('what an end connects to', () => {
    const issuesOf = (checkAlmostJunction, wayID) => checkAlmostJunction(graph.entity(wayID), graph).issues;
    const footway = { highway: 'footway' };
    const residential = { highway: 'residential' };

    // A way `w1` from the east whose west end `n1` stops 2.2 m short of a way `w2` that runs north.
    // (At the equator, 0.00001 degrees is about 1.1 m.)
    function endAt(endTags, wayTags, extra = []) {
      load([
        new Rapid.OsmNode(context, { id: 'n1', loc: [0.00002, 0] }),
        new Rapid.OsmNode(context, { id: 'n2', loc: [0.001, 0] }),
        new Rapid.OsmWay(context, { id: 'w1', nodes: ['n1', 'n2'], tags: endTags }),
        new Rapid.OsmNode(context, { id: 'n3', loc: [0, 0.001] }),
        new Rapid.OsmNode(context, { id: 'n4', loc: [0, -0.001] }),
        new Rapid.OsmWay(context, { id: 'w2', nodes: ['n3', 'n4'], tags: wayTags }),
        ...extra
      ]);
    }

    it('sameKind: a path connects to paths, and not to a road', () => {
      const sameKind = Rapid.validateAlmostJunction(context, { sameKind: true });

      endAt(footway, residential);
      assert.lengthOf(issuesOf(validator, 'w1'), 1);      // by default it's a warning: a mapper's call
      assert.lengthOf(issuesOf(sameKind, 'w1'), 0);
    });

    it('sameKind: a path still connects to a path of another kind', () => {
      const sameKind = Rapid.validateAlmostJunction(context, { sameKind: true });

      endAt(footway, { highway: 'cycleway' });
      assert.lengthOf(issuesOf(sameKind, 'w1'), 1);
    });

    it('an end connects to the node where ways meet beside it, not only to what is ahead', () => {
      // `w1` runs east from `n1`. Nothing is ahead of that end (to the west), and 1.6 m to its
      // north-west two footways meet at `j`.
      load([
        new Rapid.OsmNode(context, { id: 'n1', loc: [0, 0] }),
        new Rapid.OsmNode(context, { id: 'n2', loc: [0.001, 0] }),
        new Rapid.OsmWay(context, { id: 'w1', nodes: ['n1', 'n2'], tags: footway }),
        new Rapid.OsmNode(context, { id: 'j', loc: [-0.00001, 0.00001] }),
        new Rapid.OsmNode(context, { id: 'n3', loc: [-0.00001, 0.001] }),
        new Rapid.OsmNode(context, { id: 'n4', loc: [-0.001, 0.00001] }),
        new Rapid.OsmWay(context, { id: 'w2', nodes: ['n3', 'j'], tags: footway }),
        new Rapid.OsmWay(context, { id: 'w3', nodes: ['n4', 'j'], tags: footway })
      ]);
      const issues = issuesOf(validator, 'w1');
      assert.lengthOf(issues, 1);
      assert.strictEqual(issues[0].entityIds[1], 'n1');

      const result = issues[0].autoArgs[0](new Rapid.Graph(graph));
      const end = result.entity('w1').first();
      assert.include(result.entity('w2').nodes, end);   // one node for all three
      assert.include(result.entity('w3').nodes, end);
      assert.lengthOf(result.entity('w1').nodes, 2);
    });

    it('an end doesn\'t connect to a way that it runs along', () => {
      // `w2` runs east too, 1.6 m north of `w1`, from west of its end to east of it
      load([
        new Rapid.OsmNode(context, { id: 'n1', loc: [0, 0] }),
        new Rapid.OsmNode(context, { id: 'n2', loc: [0.001, 0] }),
        new Rapid.OsmWay(context, { id: 'w1', nodes: ['n1', 'n2'], tags: footway }),
        new Rapid.OsmNode(context, { id: 'n3', loc: [-0.001, 0.000015] }),
        new Rapid.OsmNode(context, { id: 'n4', loc: [0.002, 0.000015] }),
        new Rapid.OsmWay(context, { id: 'w2', nodes: ['n3', 'n4'], tags: { highway: 'cycleway' } })
      ]);
      assert.lengthOf(issuesOf(validator, 'w1'), 0);
    });

    it('a way under a meter long goes by its heading too, like any other', () => {
      // `w1` and `w2` are 0.6 m long, and `w3` runs north, 0.6 m west of them. `w1` is heading for it,
      // and connects to it there. `w2` runs along it.
      load([
        new Rapid.OsmNode(context, { id: 'n1', loc: [0.000005, 0] }),
        new Rapid.OsmNode(context, { id: 'n2', loc: [0.00001, 0] }),
        new Rapid.OsmWay(context, { id: 'w1', nodes: ['n1', 'n2'], tags: footway }),
        new Rapid.OsmNode(context, { id: 'n3', loc: [0.000005, 0.0005] }),
        new Rapid.OsmNode(context, { id: 'n4', loc: [0.000005, 0.000505] }),
        new Rapid.OsmWay(context, { id: 'w2', nodes: ['n3', 'n4'], tags: footway }),
        new Rapid.OsmNode(context, { id: 'n5', loc: [0, 0.001] }),
        new Rapid.OsmNode(context, { id: 'n6', loc: [0, -0.001] }),
        new Rapid.OsmWay(context, { id: 'w3', nodes: ['n5', 'n6'], tags: footway })
      ]);
      assert.deepEqual(issuesOf(validator, 'w1').map(issue => issue.entityIds[1]), ['n1']);
      assert.lengthOf(issuesOf(validator, 'w2'), 0);
    });

    it('an end doesn\'t connect to a way on another level', () => {
      endAt(footway, { highway: 'footway', bridge: 'yes', layer: '1' });
      assert.lengthOf(issuesOf(validator, 'w1'), 0);
    });

    it('only the nearer end of a short way connects to a node that both its ends are in reach of', () => {
      // A way `w2` that runs north from its end `v`, and a stub `w1` of 2.3 m that comes up from
      // the south and goes 0.4 m past `v`, beside the first step of `w2`: its north end `n` is
      // 0.4 m from `v`, and its south end `s` 1.9 m from it. (ODOT sidewalk `7860_1` in Albany.)
      load([
        new Rapid.OsmNode(context, { id: 'v', loc: [0, 0.0000161] }),
        new Rapid.OsmNode(context, { id: 'b', loc: [0, 0.001] }),
        new Rapid.OsmWay(context, { id: 'w2', nodes: ['v', 'b'], tags: footway }),
        new Rapid.OsmNode(context, { id: 's', loc: [0.0000099, 0] }),
        new Rapid.OsmNode(context, { id: 'n', loc: [-0.0000003, 0.0000193] }),
        new Rapid.OsmWay(context, { id: 'w1', nodes: ['s', 'n'], tags: footway })
      ]);
      const issues = issuesOf(validator, 'w1');
      assert.lengthOf(issues, 1);
      assert.strictEqual(issues[0].entityIds[1], 'n');   // the north end, not the south end

      // Connected there, the south end stays where it is: it isn't an almost junction anymore
      graph = issues[0].autoArgs[0](new Rapid.Graph(graph));
      const w1 = graph.entity('w1');
      assert.strictEqual(w1.first(), 's');
      assert.strictEqual(w1.last(), graph.entity('w2').first());
      assert.deepEqual(graph.entity('s').loc, [0.0000099, 0]);
      assert.lengthOf(issuesOf(validator, 'w1'), 0);
    });

    it('an end doesn\'t connect to a spot that the other end of its way is nearer to', () => {
      // The same stub beside the middle of a way: its north end runs along the way, and connects
      // to nothing. Its south end isn't sent back past it to the vertex `v`.
      load([
        new Rapid.OsmNode(context, { id: 'a', loc: [0, -0.001] }),
        new Rapid.OsmNode(context, { id: 'v', loc: [0, 0.0000161] }),
        new Rapid.OsmNode(context, { id: 'b', loc: [0, 0.001] }),
        new Rapid.OsmWay(context, { id: 'w2', nodes: ['a', 'v', 'b'], tags: footway }),
        new Rapid.OsmNode(context, { id: 's', loc: [0.0000199, 0] }),
        new Rapid.OsmNode(context, { id: 'n', loc: [0.0000097, 0.0000193] }),
        new Rapid.OsmWay(context, { id: 'w1', nodes: ['s', 'n'], tags: footway })
      ]);
      assert.deepEqual(issuesOf(validator, 'w1').map(issue => issue.entityIds[1]).filter(nodeID => nodeID === 's'), []);
    });

    it('both ends of a longer way connect to one way, where they stop at it further apart', () => {
      // A U-shaped path whose two ends stop 1.1 m short of a path, 22 m apart
      load([
        new Rapid.OsmNode(context, { id: 'a', loc: [-0.001, 0] }),
        new Rapid.OsmNode(context, { id: 'b', loc: [0.001, 0] }),
        new Rapid.OsmWay(context, { id: 'w2', nodes: ['a', 'b'], tags: footway }),
        new Rapid.OsmNode(context, { id: 'n1', loc: [-0.0001, 0.00001] }),
        new Rapid.OsmNode(context, { id: 'n2', loc: [-0.0001, 0.0002] }),
        new Rapid.OsmNode(context, { id: 'n3', loc: [0.0001, 0.0002] }),
        new Rapid.OsmNode(context, { id: 'n4', loc: [0.0001, 0.00001] }),
        new Rapid.OsmWay(context, { id: 'w1', nodes: ['n1', 'n2', 'n3', 'n4'], tags: footway })
      ]);
      assert.sameMembers(issuesOf(validator, 'w1').map(issue => issue.entityIds[1]), ['n1', 'n4']);
    });

    it('is no almost junction where connecting the end would double a segment', () => {
      // A short way `w1` from `a` whose other end stops 0.5 m short of `b`, along the way `w2` that
      // has `a` and `b` next to each other: connected at `b`, it would be a second way from `a` to `b`.
      load([
        new Rapid.OsmNode(context, { id: 'a', loc: [0, 0] }),
        new Rapid.OsmNode(context, { id: 'b', loc: [0.00003, 0] }),
        new Rapid.OsmNode(context, { id: 'c', loc: [0.001, 0] }),
        new Rapid.OsmWay(context, { id: 'w2', nodes: ['a', 'b', 'c'], tags: footway }),
        new Rapid.OsmNode(context, { id: 'n1', loc: [0.000025, 0.000001] }),
        new Rapid.OsmWay(context, { id: 'w1', nodes: ['a', 'n1'], tags: footway })
      ]);
      assert.lengthOf(issuesOf(validator, 'w1'), 0);
    });
  });
});
