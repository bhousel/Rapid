import { beforeAll, beforeEach, describe, it } from 'bun:test';
import { assert } from 'chai';
import * as Rapid from '../../../modules/headless.js';
import rapidConfig from '../../../data/rapid_config.json5';


describe('validateDisconnectedWay', () => {
  let graph;

//  class MockEditSystem extends Rapid.MockSystem {
//    get staging() { return { graph: graph }; }
//    get tree()    { return tree; }
//  }

  const context = new Rapid.MockContext();
  context.systems = {
    // editor:   new MockEditSystem(context),
    l10n:     new Rapid.LocalizationSystem(context),
    formulas: new Rapid.FormulaSystem(context),
    schema:   new Rapid.SchemaSystem(context),
    spatial:  new Rapid.SpatialSystem(context)
  };

  let validator;
  beforeAll(async () => {
    const schema = context.systems.schema;
    schema.requestedAssetIDs = '';
    await context.initAsync()
      .then(() => schema.merge(rapidConfig))
      .then(() => context.startAsync());

    validator = Rapid.validateDisconnectedWay(context);
  });

  beforeEach(() => {
    graph = new Rapid.Graph(context);   // reset
  });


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


  //
  //  n1
  //
  function createDisconnectedNode(n1tags = {}) {
    const n1 = new Rapid.OsmNode(context, { id: 'n1', loc: [0, 0], tags: n1tags });
    const entities = [n1];
    graph = new Rapid.Graph(context, entities);
  }

  it('ignores non-routable node', () => {
    createDisconnectedNode({ amenity: 'bench' });
    const issues = validate();
    assert.deepEqual(issues, []);
  });

  it('flags disconnected routable node', () => {
    createDisconnectedNode({ highway: 'elevator' });
    const issues = validate();
    assert.isArray(issues);
    assert.lengthOf(issues, 1);

    const expected = {
      type:      'disconnected_way',
      subtype:   'highway',
      severity:  'warning',
      entityIds: ['n1']
    };

    assert.deepInclude(issues[0], expected);
  });


  //
  //  n2    w1: [n1, n2]
  //  |
  //  n1
  //
  function createDisconnectedWay(w1tags = {}) {
    const n1 = new Rapid.OsmNode(context, { id: 'n1', loc: [0, 0] });
    const n2 = new Rapid.OsmNode(context, { id: 'n2', loc: [0, 1] });
    const w1 = new Rapid.OsmWay(context, { id: 'w1', nodes: ['n1', 'n2'], tags: w1tags });

    const entities = [n1, n2, w1];
    graph = new Rapid.Graph(context, entities);
  }

  it('ignores non-routable way', () => {
    createDisconnectedWay({ amenity: 'bench' });
    const issues = validate();
    assert.deepEqual(issues, []);
  });

  it('ignores non-routable highway', () => {
    createDisconnectedWay({ highway: 'services' });
    const issues = validate();
    assert.deepEqual(issues, []);
  });

  it('flags disconnected routable highway', () => {
    createDisconnectedWay({ highway: 'unclassified' });
    const issues = validate();
    assert.isArray(issues);
    assert.lengthOf(issues, 1);

    const expected = {
      type:      'disconnected_way',
      subtype:   'highway',
      severity:  'warning',
      entityIds: ['w1']
    };

    assert.deepInclude(issues[0], expected);
  });


  //
  //  n2        w1: [n1, n2]
  //  |         w2: [n1, n3]
  //  n1--n3
  //
  function createConnectedWays(tags = {}) {
    const w1tags = tags.w1 ?? {};
    const w2tags = tags.w2 ?? {};
    const n1tags = tags.n1 ?? {};

    const n1 = new Rapid.OsmNode(context, { id: 'n1', loc: [0, 0], tags: n1tags });
    const n2 = new Rapid.OsmNode(context, { id: 'n2', loc: [0, 1] });
    const n3 = new Rapid.OsmNode(context, { id: 'n3', loc: [1, 0] });
    const w1 = new Rapid.OsmWay(context, { id: 'w1', nodes: ['n1', 'n2'], tags: w1tags });
    const w2 = new Rapid.OsmWay(context, { id: 'w2', nodes: ['n1', 'n3'], tags: w2tags });

    const entities = [n1, n2, n3, w1, w2];
    graph = new Rapid.Graph(context, entities);
  }

  it('flags highway connected only to service area', () => {
    createConnectedWays({
      w1: { highway: 'unclassified' },
      w2: { highway: 'services' }
    });
    const issues = validate();
    assert.isArray(issues);
    assert.lengthOf(issues, 1);

    const expected = {
      type:      'disconnected_way',
      subtype:   'highway',
      severity:  'warning',
      entityIds: ['w1']
    };

    assert.deepInclude(issues[0], expected);
  });

  it('ignores highway connected to entrance vertex', () => {
    createConnectedWays({
      w1: { highway: 'unclassified' },
      n1: { entrance: 'yes' }
    });
    const issues = validate();
    assert.deepEqual(issues, []);
  });

  //
  //  n1--n2--n3--n4--n5      w1: [n1, n2], w2: [n2, n3], w3: [n3, n4], w4: [n4, n5]
  //
  function createChain(n1tags = {}) {
    const nodes = [1, 2, 3, 4, 5].map(i => new Rapid.OsmNode(context, { id: `n${i}`, loc: [i, 0], tags: (i === 1) ? n1tags : {} }));
    const ways = [1, 2, 3, 4].map(i => new Rapid.OsmWay(context, { id: `w${i}`, nodes: [`n${i}`, `n${i + 1}`], tags: { highway: 'unclassified' } }));
    graph = new Rapid.Graph(context, [...nodes, ...ways]);
  }

  it('ignores every way of a network that one way links to an entrance', () => {
    createChain({ entrance: 'yes' });
    assert.deepEqual(validate(), []);
    assert.deepEqual(validator(graph.entity('w4'), graph).issues, [], 'asked again, from the far end');
  });

  it('flags the network again once the entrance is gone from the same graph', () => {
    createChain({ entrance: 'yes' });
    assert.deepEqual(validate(), []);

    // A newer copy of the node, without the tag, merged into the base
    graph.rebase([new Rapid.OsmNode(context, { id: 'n1', loc: [1, 0], tags: {} })], [graph], true);
    const issues = validator(graph.entity('w4'), graph).issues;
    assert.lengthOf(issues, 1);
    assert.sameMembers(issues[0].entityIds, ['w1', 'w2', 'w3', 'w4']);
  });

  it('flags a network after one that had an entrance, in another graph', () => {
    createChain({ entrance: 'yes' });
    assert.deepEqual(validate(), []);
    createChain();
    assert.lengthOf(validator(graph.entity('w2'), graph).issues, 1);
  });

  it('ignores highway connected to parking entrance vertex', () => {
    createConnectedWays({
      w1: { highway: 'unclassified' },
      n1: { amenity: 'parking_entrance' }
    });
    const issues = validate();
    assert.deepEqual(issues, []);
  });

});
