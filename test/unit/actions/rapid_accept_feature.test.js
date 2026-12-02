import { beforeAll, beforeEach, describe, it } from 'bun:test';
import { assert } from 'chai';
import * as Rapid from '../../../modules/headless.js';
import osmRulesets from '../../../data/osm_rulesets.json5';


describe('actionRapidAcceptFeature', () => {

  let extGraph;

  class MockService extends Rapid.MockSystem {
    constructor(context) {
      super(context);
      this.id = 'mock';
    }
    graph() {
      return extGraph;
    }
  }

  const context = new Rapid.MockContext();
  context.systems = {
    rapid: new Rapid.RapidSystem(context)
  };
  context.services = {
    mock: new MockService(context)
  };

  // The external data should appear to come from our mock service
  const props = { serviceID: 'mock', datasetID: 'mock' };

  beforeAll(() => {
    return context.prepareAsync()
      .then(() => {
        const rapid = context.systems.rapid;
        const mockDataset = new Rapid.RapidDataset(context, { id: 'mock', serviceID: 'mock' });
        mockDataset.dictionary = new Rapid.RapidDataDictionary(context);
        mockDataset.dictionary.transforms = [
          { order: 0, function: 'copy', source: '*', target: '*' }   // just copy everything
        ];

        rapid.catalog.set(mockDataset.id, mockDataset);
      });
  });


  it('accepts a node', () => {
    const n1 = new Rapid.OsmNode(context, { id: 'n-1', loc: [0, 0], ...props });
    extGraph = new Rapid.Graph(context, [n1]);

    const base = new Rapid.Graph(context);
    const graph = new Rapid.Graph(base);
    const result = Rapid.actionRapidAcceptFeature(n1)(graph);
    assert.instanceOf(result, Rapid.Graph);
    assert.isOk(result.hasEntity('n-1'));
  });

  it('accepts a way', () => {
    const n1 = new Rapid.OsmNode(context, { id: 'n-1', loc: [0, 0], ...props });
    const n2 = new Rapid.OsmNode(context, { id: 'n-2', loc: [1, 1], ...props });
    const w1 = new Rapid.OsmWay(context, { id: 'w-1', nodes: ['n-1', 'n-2'], ...props });
    extGraph = new Rapid.Graph(context, [n1, n2, w1]);

    const base = new Rapid.Graph(context);
    const graph = new Rapid.Graph(base);
    const result = Rapid.actionRapidAcceptFeature(w1)(graph);
    assert.instanceOf(result, Rapid.Graph);
    assert.isOk(result.hasEntity('w-1'));
  });

  it('accepts a relation', () => {
    const n1 = new Rapid.OsmNode(context, { id: 'n-1', loc: [0, 0], ...props });
    const w1 = new Rapid.OsmWay(context, { id: 'w-1', nodes: ['n-1'], ...props });
    const r1 = new Rapid.OsmRelation(context, { id: 'r-1', members: [{ id: 'w-1' }], ...props });
    extGraph = new Rapid.Graph(context, [n1, w1, r1]);

    const base = new Rapid.Graph(context);
    const graph = new Rapid.Graph(base);
    const result = Rapid.actionRapidAcceptFeature(r1)(graph);
    assert.instanceOf(result, Rapid.Graph);
    assert.isOk(result.hasEntity('r-1'));
  });
});


describe('actionRapidAcceptFeature with autoconnect', () => {
  let extGraph;

  class MockService extends Rapid.MockSystem {
    constructor(context) {
      super(context);
      this.id = 'mock';
    }
    graph() {
      return extGraph;
    }
  }

  // Just what the action uses: the dataset catalog, what was accepted or ignored already,
  // and whether the `autoConnect` poweruser feature is on
  class MockRapid extends Rapid.MockSystem {
    constructor(context) {
      super(context);
      this.id = 'rapid';
      this.catalog = new Map();
      this.acceptIDs = new Set();
      this.ignoreIDs = new Set();
      this.autoConnect = true;
    }
    isPoweruserFeatureEnabled(featureFlag) {
      return this.autoConnect && featureFlag === 'autoConnect';
    }
  }

  // Just what the action uses: whether conflation is on for the dataset
  class MockConflation extends Rapid.MockSystem {
    constructor(context) {
      super(context);
      this.id = 'conflation';
      this.enabled = false;
    }
    isEnabled() {
      return this.enabled;
    }
    // What the dataset's join rules for crossings allow: here, whatever a test says (see `joinsWith`)
    joinsAtCrossing(ds, datum, feature) {
      return this.enabled && this.joinsWith(feature);
    }
  }

  class MockSettings extends Rapid.MockSystem {
    constructor(context) {
      super(context);
      this.id = 'settings';
    }
    get() {
      return undefined;
    }
    set() {}
    registerLocal() {}
    registerSync() {}
    unregister() {}
  }

  const context = new Rapid.MockContext();
  context.systems = {
    conflation: new MockConflation(context),
    editor:   new Rapid.EditSystem(context),
    l10n:     new Rapid.LocalizationSystem(context),
    rapid:    new MockRapid(context),
    schema:   new Rapid.SchemaSystem(context),
    settings: new MockSettings(context),
    spatial:  new Rapid.SpatialSystem(context),
    storage:  new Rapid.StorageSystem(context)
  };
  context.services = {
    mock: new MockService(context)
  };

  const props = { serviceID: 'mock', datasetID: 'mock' };
  const residential = { highway: 'residential' };

  beforeAll(async () => {
    const schema = context.systems.schema;
    schema.requestedAssetIDs = '';
    await context.initAsync()
      .then(() => schema.merge(osmRulesets))
      .then(() => context.startAsync());

    const mockDataset = new Rapid.RapidDataset(context, { id: 'mock', serviceID: 'mock' });
    mockDataset.dictionary = new Rapid.RapidDataDictionary(context);
    mockDataset.dictionary.transforms = [
      { order: 0, function: 'copy', source: '*', target: '*' }   // just copy everything
    ];
    context.systems.rapid.catalog.set(mockDataset.id, mockDataset);
  });

  beforeEach(async () => {
    context.systems.conflation.enabled = false;
    context.systems.conflation.joinsWith = () => false;
    context.systems.rapid.autoConnect = true;
    await context.systems.editor.resetAsync();
  });


  // Accept the external way `w-100`, the way the Rapid inspector does, and return the new way
  function accept() {
    const editor = context.systems.editor;
    const action = Rapid.actionRapidAcceptFeature(extGraph.entity('w-100'));
    editor.perform(action);
    const graph = editor.staging.graph;
    return { graph: graph, way: graph.entity(action.getNewID()) };
  }


  it('connects an end that stops short of a road, and then checks the changed way for crossings', () => {
    // An existing road running north, with a node `n2` about 20 cm north of [0, 0]
    // (a version, so it's the node that's kept when the two are merged)
    context.systems.editor.merge([
      new Rapid.OsmNode(context, { id: 'n1', loc: [0, -0.001], version: '1' }),
      new Rapid.OsmNode(context, { id: 'n2', loc: [0, 0.000002], version: '1' }),
      new Rapid.OsmNode(context, { id: 'n3', loc: [0, 0.001], version: '1' }),
      new Rapid.OsmWay(context, { id: 'w1', nodes: ['n1', 'n2', 'n3'], tags: residential, version: '1' })
    ]);

    // A Rapid road from the west that ends about 1 m short of the existing road, at [0, 0].
    // Connecting it merges its end node with `n2`, so the end node it was accepted with is gone.
    extGraph = new Rapid.Graph(context, [
      new Rapid.OsmNode(context, { id: 'n-100', loc: [-0.001, 0], ...props }),
      new Rapid.OsmNode(context, { id: 'n-101', loc: [-0.00001, 0], ...props }),
      new Rapid.OsmWay(context, { id: 'w-100', nodes: ['n-100', 'n-101'], tags: residential, ...props })
    ]);

    const { graph, way } = accept();
    assert.strictEqual(way.last(), 'n2');
    assert.sameMembers(graph.parentWays(graph.entity('n2')).map(w => w.id), [way.id, 'w1']);
  });


  it('connects nothing when the autoConnect poweruser feature is off', () => {
    context.systems.rapid.autoConnect = false;

    // The same road and Rapid road as above: the end stops about 1 m short
    context.systems.editor.merge([
      new Rapid.OsmNode(context, { id: 'n1', loc: [0, -0.001], version: '1' }),
      new Rapid.OsmNode(context, { id: 'n2', loc: [0, 0.000002], version: '1' }),
      new Rapid.OsmNode(context, { id: 'n3', loc: [0, 0.001], version: '1' }),
      new Rapid.OsmWay(context, { id: 'w1', nodes: ['n1', 'n2', 'n3'], tags: residential, version: '1' })
    ]);
    extGraph = new Rapid.Graph(context, [
      new Rapid.OsmNode(context, { id: 'n-100', loc: [-0.001, 0], ...props }),
      new Rapid.OsmNode(context, { id: 'n-101', loc: [-0.00001, 0], ...props }),
      new Rapid.OsmWay(context, { id: 'w-100', nodes: ['n-100', 'n-101'], tags: residential, ...props })
    ]);

    const { graph, way } = accept();
    assert.lengthOf(way.nodes, 2);
    assert.deepEqual(graph.parentWays(graph.entity(way.last())).map(w => w.id), [way.id]);
    assert.deepEqual(graph.entity('w1').nodes, ['n1', 'n2', 'n3']);
  });


  describe('a footway that crosses one road and stops short of the next', () => {
    // Two existing roads running north, at lon 0 and lon 0.0005,
    // and a Rapid footway from the west that crosses the first and ends about 1 m short of the second.
    beforeEach(() => {
      context.systems.editor.merge([
        new Rapid.OsmNode(context, { id: 'n1', loc: [0, -0.001] }),
        new Rapid.OsmNode(context, { id: 'n2', loc: [0, 0.001] }),
        new Rapid.OsmWay(context, { id: 'w1', nodes: ['n1', 'n2'], tags: residential }),
        new Rapid.OsmNode(context, { id: 'n3', loc: [0.0005, -0.001] }),
        new Rapid.OsmNode(context, { id: 'n4', loc: [0.0005, 0.001] }),
        new Rapid.OsmWay(context, { id: 'w2', nodes: ['n3', 'n4'], tags: residential })
      ]);
      extGraph = new Rapid.Graph(context, [
        new Rapid.OsmNode(context, { id: 'n-100', loc: [-0.001, 0], ...props }),
        new Rapid.OsmNode(context, { id: 'n-101', loc: [0.00049, 0], ...props }),
        new Rapid.OsmWay(context, { id: 'w-100', nodes: ['n-100', 'n-101'], tags: { highway: 'footway' }, ...props })
      ]);
    });

    // The nodes that the accepted way shares with a road
    const sharedWith = (graph, way, roadID) => graph.entity(roadID).nodes.filter(nodeID => way.nodes.includes(nodeID));

    it('connects the crossing and the end', () => {
      const { graph, way } = accept();
      assert.lengthOf(sharedWith(graph, way, 'w1'), 1);
      assert.deepEqual(sharedWith(graph, way, 'w2'), [way.last()]);
    });

    it('connects the crossing and leaves the end alone, when conflation is on for the dataset', () => {
      context.systems.conflation.enabled = true;

      const { graph, way } = accept();
      const crossing = sharedWith(graph, way, 'w1');
      assert.lengthOf(crossing, 1);
      assert.strictEqual(graph.entity(crossing[0]).tags.highway, 'crossing');

      assert.deepEqual(sharedWith(graph, way, 'w2'), []);   // where the end connects is up to the conflation's joins
      assert.deepEqual(graph.entity(way.last()).loc, [0.00049, 0]);
    });
  });


  it('connects both ends of a road that stop short of the same segment of another road', () => {
    // An existing road running north
    context.systems.editor.merge([
      new Rapid.OsmNode(context, { id: 'n1', loc: [0, -0.001], version: '1' }),
      new Rapid.OsmNode(context, { id: 'n2', loc: [0, 0.001], version: '1' }),
      new Rapid.OsmWay(context, { id: 'w1', nodes: ['n1', 'n2'], tags: residential, version: '1' })
    ]);

    // A U-shaped Rapid service road west of it, both ends about 1 m short of the same segment.
    // Connecting the first end splits that segment, so the second end must go into one of its pieces.
    extGraph = new Rapid.Graph(context, [
      new Rapid.OsmNode(context, { id: 'n-100', loc: [-0.00001, -0.0002], ...props }),
      new Rapid.OsmNode(context, { id: 'n-101', loc: [-0.0005, -0.0002], ...props }),
      new Rapid.OsmNode(context, { id: 'n-102', loc: [-0.0005, 0.0002], ...props }),
      new Rapid.OsmNode(context, { id: 'n-103', loc: [-0.00001, 0.0002], ...props }),
      new Rapid.OsmWay(context, { id: 'w-100', nodes: ['n-100', 'n-101', 'n-102', 'n-103'], tags: { highway: 'service' }, ...props })
    ]);

    const { graph, way } = accept();
    const road = graph.entity('w1');
    assert.deepEqual(road.nodes, ['n1', way.first(), way.last(), 'n2']);
  });


  it('connects a road that crosses two roads on one of its segments', () => {
    // Two existing roads running north, at lon 0 and lon 0.0005
    context.systems.editor.merge([
      new Rapid.OsmNode(context, { id: 'n1', loc: [0, -0.001] }),
      new Rapid.OsmNode(context, { id: 'n2', loc: [0, 0.001] }),
      new Rapid.OsmWay(context, { id: 'w1', nodes: ['n1', 'n2'], tags: residential }),
      new Rapid.OsmNode(context, { id: 'n3', loc: [0.0005, -0.001] }),
      new Rapid.OsmNode(context, { id: 'n4', loc: [0.0005, 0.001] }),
      new Rapid.OsmWay(context, { id: 'w2', nodes: ['n3', 'n4'], tags: residential })
    ]);

    // A Rapid footway from west to east, with one segment that crosses both roads
    extGraph = new Rapid.Graph(context, [
      new Rapid.OsmNode(context, { id: 'n-100', loc: [-0.001, 0], ...props }),
      new Rapid.OsmNode(context, { id: 'n-101', loc: [0.0015, 0], ...props }),
      new Rapid.OsmWay(context, { id: 'w-100', nodes: ['n-100', 'n-101'], tags: { highway: 'footway' }, ...props })
    ]);

    const { graph, way } = accept();
    assert.lengthOf(way.nodes, 4);   // a crossing node on each road

    for (const roadID of ['w1', 'w2']) {
      const road = graph.entity(roadID);
      const shared = road.nodes.filter(nodeID => way.nodes.includes(nodeID));
      assert.lengthOf(shared, 1, `the footway is connected to ${roadID}`);
      assert.strictEqual(graph.entity(shared[0]).tags.highway, 'crossing');
    }

    // Every node is part of a way (no node left behind by a fix that no longer fit the graph)
    for (const entity of graph.localEntities().values()) {
      if (entity?.type === 'node') {
        assert.isNotEmpty(graph.parentWays(entity), `${entity.id} is in a way`);
      }
    }
  });


  describe('join rules for crossings', () => {
    // A road running north at lon 0 and a driveway running north at lon 0.0005,
    // and a line of a custom dataset from the west that crosses both.
    // No poweruser mode: what the line joins is up to its dataset's join rules.
    const footway = { highway: 'footway' };
    const isRoad = feature => feature.tags.highway === 'residential';
    let line;

    beforeEach(() => {
      context.systems.conflation.enabled = true;
      context.systems.rapid.autoConnect = false;
      context.systems.editor.merge([
        new Rapid.OsmNode(context, { id: 'n1', loc: [0, -0.001] }),
        new Rapid.OsmNode(context, { id: 'n2', loc: [0, 0.001] }),
        new Rapid.OsmWay(context, { id: 'w1', nodes: ['n1', 'n2'], tags: residential }),
        new Rapid.OsmNode(context, { id: 'n3', loc: [0.0005, -0.001] }),
        new Rapid.OsmNode(context, { id: 'n4', loc: [0.0005, 0.001] }),
        new Rapid.OsmWay(context, { id: 'w2', nodes: ['n3', 'n4'], tags: { highway: 'service' } })
      ]);
      line = lineOf([[-0.001, 0], [0.001, 0]], footway);
    });

    // A line of the mock dataset, as a custom dataset would load it
    function lineOf(coordinates, properties) {
      const geojson = { type: 'Feature', id: 'a', properties: properties, geometry: { type: 'LineString', coordinates: coordinates } };
      return new Rapid.GeoJSONData(context, { id: 'a', spatialID: 'mock', datasetID: 'mock', serviceID: 'mock', geojson: geojson });
    }

    // Accept a line, the way the Rapid inspector does, and return the new way
    function acceptLine(datum, joins) {
      const editor = context.systems.editor;
      const action = Rapid.actionRapidAcceptFeature(datum, joins);
      editor.perform(action);
      const graph = editor.staging.graph;
      return { graph: graph, way: graph.entity(action.getNewID()) };
    }

    const sharedWith = (graph, way, otherID) => graph.entity(otherID).nodes.filter(nodeID => way.nodes.includes(nodeID));

    it('connects the line to what its dataset\'s rules say it joins where it crosses, and to nothing else', () => {
      context.systems.conflation.joinsWith = isRoad;

      const { graph, way } = acceptLine(line);
      const crossing = sharedWith(graph, way, 'w1');
      assert.lengthOf(crossing, 1);
      assert.strictEqual(graph.entity(crossing[0]).tags.highway, 'crossing');   // the node is what the validator's fix makes it
      assert.deepEqual(sharedWith(graph, way, 'w2'), []);                       // the rules don't allow the driveway
      assert.lengthOf(way.nodes, 3);
    });

    it('connects every crossing that the rules allow', () => {
      context.systems.conflation.joinsWith = () => true;

      const { graph, way } = acceptLine(line);
      assert.lengthOf(sharedWith(graph, way, 'w1'), 1);
      assert.lengthOf(sharedWith(graph, way, 'w2'), 1);
      assert.lengthOf(way.nodes, 4);
    });

    it('connects nothing when the rules allow nothing', () => {
      const { graph, way } = acceptLine(line);
      assert.lengthOf(way.nodes, 2);
      assert.deepEqual(graph.entity('w1').nodes, ['n1', 'n2']);
      assert.deepEqual(graph.entity('w2').nodes, ['n3', 'n4']);
    });

    it('connects nothing when conflation is off for the dataset', () => {
      context.systems.conflation.joinsWith = () => true;
      context.systems.conflation.enabled = false;

      const { graph, way } = acceptLine(line);
      assert.lengthOf(way.nodes, 2);
      assert.deepEqual(graph.entity('w1').nodes, ['n1', 'n2']);
    });

    it('connects nothing when the dataset has no join rule for crossings', () => {
      context.systems.conflation.joinsWith = () => true;
      const dataset = context.systems.rapid.catalog.get('mock');
      const joins = dataset.conflation.joins;
      dataset.conflation.joins = joins.filter(join => join.at !== 'crossing');
      try {
        const { graph, way } = acceptLine(line);
        assert.lengthOf(way.nodes, 2);
        assert.deepEqual(graph.entity('w1').nodes, ['n1', 'n2']);
      } finally {
        dataset.conflation.joins = joins;
      }
    });

    it('joins the ends first: an end that was put on a way doesn\'t cross it', () => {
      context.systems.conflation.joinsWith = () => true;

      // The line starts about 30 cm past the road, so its start joins the road (the join cuts those
      // 30 cm off: see `LineRun.cutOffStart`, the piece it's accepted as starts on the road).
      const piece = lineOf([[0, 0], [0.0003, 0]], footway);
      const coord = Rapid.sdk.projWgs84ToWorld([0, 0]);
      const { graph, way } = acceptLine(piece, { start: { wayID: 'w1', coord: coord, edge: ['n1', 'n2'] } });

      assert.deepEqual(graph.entity('w1').nodes, ['n1', way.first(), 'n2']);   // one node, not a join and a crossing beside it
      assert.lengthOf(way.nodes, 2);
      assert.isUndefined(graph.entity(way.first()).tags.highway);              // an end on a road is no crossing
    });

    it('moves an end that joined a node onto the way that the line crosses beside it', () => {
      context.systems.conflation.joinsWith = () => true;

      // A footway from the south that ends about 30 cm west of the road, at `n6`. The line starts there
      // (its start joins `n6`) and crosses the road 30 cm on: one junction of all three, on the road.
      context.systems.editor.merge([
        new Rapid.OsmNode(context, { id: 'n5', loc: [-0.000003, -0.001] }),
        new Rapid.OsmNode(context, { id: 'n6', loc: [-0.000003, 0] }),
        new Rapid.OsmWay(context, { id: 'w3', nodes: ['n5', 'n6'], tags: footway })
      ]);
      const piece = lineOf([[-0.000003, 0], [0.0003, 0]], footway);
      const coord = Rapid.sdk.projWgs84ToWorld([-0.000003, 0]);
      const { graph, way } = acceptLine(piece, { start: { wayID: 'w3', coord: coord, nodeID: 'n6' } });

      assert.strictEqual(way.first(), 'n6');
      assert.deepEqual(graph.entity('w1').nodes, ['n1', 'n6', 'n2']);
      assert.sameMembers(graph.parentWays(graph.entity('n6')).map(w => w.id), ['w1', 'w3', way.id]);
      assert.closeTo(graph.entity('n6').loc[0], 0, 1e-9);   // it's on the road now
      assert.lengthOf(way.nodes, 2);
    });
  });
});
