import { afterEach, beforeEach, describe, it, mock } from 'bun:test';
import { assert } from 'chai';
import * as Rapid from '../../../modules/headless.js';


describe('EditSystem', () => {
  // Setup context..
  const context = new Rapid.MockContext();
  context.systems = {
    spatial:  new Rapid.SpatialSystem(context),
    storage:  new Rapid.MockSystem(context)
  };

  function actionAddNode(nodeID) {
    return (graph) => graph.replace(new Rapid.OsmNode(context, { id: nodeID })).commit();
  }

  function actionTransitionNoop() {
    const action = (graph, t) => graph;
    action.transitionable = true;
    return action;
  }

  // Test construction and startup of the system..
  describe('lifecycle', () => {
    describe('constructor', () => {
      it('constructs an EditSystem from a context', () => {
        const editor = new Rapid.EditSystem(context);
        assert.instanceOf(editor, Rapid.EditSystem);
        assert.strictEqual(editor.id, 'editor');
        assert.strictEqual(editor.context, context);
        assert.instanceOf(editor.requiredDependencies, Set);
        assert.instanceOf(editor.optionalDependencies, Set);
        assert.isTrue(editor.autoStart);
      });
    });

    describe('initAsync', () => {
      it('returns a promise to init', () => {
        const editor = new Rapid.EditSystem(context);
        const prom = editor.initAsync();
        assert.instanceOf(prom, Promise);
        return prom
          .then(() => assert.isTrue(true));
      });

      it('rejects if a dependency is missing', () => {
        const editor = new Rapid.EditSystem(context);
        editor.requiredDependencies.add('missing');
        const prom = editor.initAsync();
        assert.instanceOf(prom, Promise);
        return prom
          .then(() => assert.fail('Promise was fulfilled but should have been rejected'))
          .catch(err => assert.match(err, /cannot init/i));
      });
    });

    describe('startAsync', () => {
      it('returns a promise to start', () => {
        const editor = new Rapid.EditSystem(context);
        const prom = editor.initAsync().then(() => editor.startAsync());
        assert.instanceOf(prom, Promise);
        return prom
          .then(() => assert.isTrue(editor.started));
      });
    });


    describe('resetAsync', () => {
      it('returns a promise to reset', () => {
        const editor = new Rapid.EditSystem(context);
        const prom = editor.resetAsync();
        assert.instanceOf(prom, Promise);
        return prom
          .then(() => assert.isTrue(true));
      });

      it('clears the history stack', () => {
        const editor = new Rapid.EditSystem(context);
        return editor.initAsync()
          .then(() => editor.startAsync())
          .then(() => {
            editor.commit({ stringID: 'one' });
            editor.commit({ stringID: 'two' });
            editor.undo();
          })
          .then(() => editor.resetAsync())
          .then(() => {
            assert.isArray(editor._history, Array);
            assert.lengthOf(editor._history, 1);
            assert.strictEqual(editor._index, 0);
          });
      });

      it('emits events', () => {
        const editor = new Rapid.EditSystem(context);
        const onStagingChange = mock();
        const onStableChange = mock();
        const onHistoryJump = mock();
        const onBackupStatusChange = mock();
        editor.on('stagingchange', onStagingChange);
        editor.on('stablechange', onStableChange);
        editor.on('historyjump', onHistoryJump);
        editor.on('backupstatuschange', onBackupStatusChange);

        const prom = editor.resetAsync();
        assert.instanceOf(prom, Promise);
        return prom
          .then(() => {
            assert.lengthOf(onStagingChange.mock.calls, 1);
            assert.lengthOf(onStableChange.mock.calls, 1);
            assert.lengthOf(onHistoryJump.mock.calls, 1);
            assert.lengthOf(onBackupStatusChange.mock.calls, 1);

            assert.deepEqual(onStagingChange.mock.lastCall[0], editor._fullDifference);
            assert.deepEqual(onStableChange.mock.lastCall[0], editor._fullDifference);
            assert.strictEqual(onHistoryJump.mock.lastCall[0], 0);
            assert.strictEqual(onHistoryJump.mock.lastCall[1], 0);
            assert.strictEqual(onBackupStatusChange.mock.lastCall[0], true);
          });
      });
    });
  });


  // Test an already-constructed instance of the system..
  describe('methods', () => {
    let _editor;

    beforeEach(() => {
      _editor = new Rapid.EditSystem(context);
      return _editor.initAsync().then(() => _editor.startAsync());
    });


    // Some tests use this to prepare the EditSystem for testing add, update, remove, differences.
    // After calling this, the history will contain:
    //   Base graph contains "n1", "n2", "n3"
    //   Edit1:  "added n-1"
    //   Edit2:  "updated n2"
    //   Edit3:  "deleted n3"
    function prepareTestHistory() {
      const node_1 = new Rapid.OsmNode(context, { id: 'n-1' });
      const node1 = new Rapid.OsmNode(context, { id: 'n1' });
      const node2 = new Rapid.OsmNode(context, { id: 'n2' });
      const node3 = new Rapid.OsmNode(context, { id: 'n3' });

      _editor.merge([node1, node2, node3]);   // merge base entities

      _editor.perform(Rapid.actionAddEntity(node_1));
      _editor.commit({ stringID: 'added n-1', selectionAfter: ['n-1'] });

      _editor.perform(Rapid.actionChangeTags('n2', { natural: 'tree' } ));
      _editor.commit({ stringID: 'updated n2', selectionAfter: ['n2'] });

      _editor.perform(Rapid.actionDeleteNode('n3'));
      _editor.commit({ stringID: 'deleted n3', selectionAfter: []});
    }


    describe('base', () => {
      it('returns the base edit', () => {
        assert.instanceOf(_editor.base, Rapid.Edit);
        assert.strictEqual(_editor.base, _editor._history[0]);
      });
    });

    describe('stable', () => {
      it('returns the stable edit', () => {
        _editor.commit({ stringID: 'one' });
        assert.instanceOf(_editor.stable, Rapid.Edit);
        assert.strictEqual(_editor.stable, _editor._history[1]);
      });
    });

    describe('staging', () => {
      it('returns the staging edit', () => {
        _editor.commit({ stringID: 'one' });
        assert.instanceOf(_editor.staging, Rapid.Edit);
        assert.notStrictEqual(_editor.staging, _editor.stable);
        assert.notStrictEqual(_editor.staging, _editor.base);
      });
    });

    describe('finding OSM data by data ID', () => {
      it('finds the current version of an entity in the staging graph', () => {
        const spatial = context.systems.spatial;
        const node1 = new Rapid.OsmNode(context, { id: 'n1' });
        _editor.merge([node1]);
        assert.strictEqual(spatial.getData('n1'), node1);

        _editor.perform(Rapid.actionChangeTags('n1', { natural: 'tree' }));
        assert.deepEqual(spatial.getData('n1').tags, { natural: 'tree' });   // staging, not base

        _editor.perform(Rapid.actionDeleteNode('n1'));
        assert.isUndefined(spatial.getData('n1'));
      });
    });

    describe('history', () => {
      it('returns the history', () => {
        assert.isArray(_editor.history, Array);
        assert.lengthOf(_editor.history, 1);
      });
    });

    describe('index', () => {
      it('returns the index', () => {
        assert.strictEqual(_editor.index, 0);
      });
    });

    describe('hasWorkInProgress', () => {
      it('returns true when work has been performed on the staging edit', () => {
        assert.isFalse(_editor.hasWorkInProgress);
        _editor.perform(Rapid.actionNoop());
        assert.isTrue(_editor.hasWorkInProgress);
      });
    });


    describe('merge', () => {
      it('merges the entities into all graph versions', () => {
        const n = new Rapid.OsmNode(context, { id: 'n1' });
        _editor.merge([n]);
        assert.strictEqual(_editor.base.graph.entity('n1'), n);
        assert.strictEqual(_editor.stable.graph.entity('n1'), n);
        assert.strictEqual(_editor.staging.graph.entity('n1'), n);
      });

      it('emits a merge event with the new entities', () => {
        const n = new Rapid.OsmNode(context, { id: 'n1' });
        const onMerge = mock();
        _editor.on('merge', onMerge);
        _editor.merge([n]);
        assert.lengthOf(onMerge.mock.calls, 1);
        assert.deepEqual(onMerge.mock.lastCall[0], new Set([n.id]));  // first argument
      });

      it('doesn\'t replace entities already in the base graph', () => {
        const n = new Rapid.OsmNode(context, { id: 'n1', version: 1 });
        _editor.merge([n]);
        _editor.merge([n.update({ version: 2 })]);
        assert.strictEqual(_editor.base.graph.entity('n1'), n);
      });

      it('keeps entities it already has, and merges only the new ones', () => {
        const n1 = new Rapid.OsmNode(context, { id: 'n1', loc: [0, 0] });
        _editor.merge([n1]);

        const n1again = new Rapid.OsmNode(context, { id: 'n1', loc: [1, 1] });
        const n2 = new Rapid.OsmNode(context, { id: 'n2', loc: [2, 2] });
        const onMerge = mock();
        _editor.on('merge', onMerge);
        _editor.merge([n1again, n2]);

        assert.strictEqual(_editor.base.graph.entity('n1'), n1);
        assert.strictEqual(_editor.base.graph.entity('n2'), n2);
        assert.deepEqual(onMerge.mock.lastCall[0], new Set(['n1', 'n2']));  // ones it already had still re-render
      });

      it('does nothing when every entity is already there', () => {
        const n1 = new Rapid.OsmNode(context, { id: 'n1' });
        _editor.merge([n1]);

        const onMerge = mock();
        _editor.on('merge', onMerge);
        _editor.merge([new Rapid.OsmNode(context, { id: 'n1' })]);

        assert.strictEqual(_editor.base.graph.entity('n1'), n1);
        assert.lengthOf(onMerge.mock.calls, 0);
      });
    });

    describe('mergeAsync', () => {
      // A scheduler that runs each task soon, with no time left in the tick (so slices are smallest)
      const scheduler = {
        schedule: fn => Promise.resolve().then(fn),
        timeRemaining: () => 0,
        cancel: () => {},
        debounce: () => {}
      };
      let systems;
      beforeEach(() => {
        systems = context.systems;
        context.systems = { ...systems, scheduler };
      });
      afterEach(() => {
        context.systems = systems;
      });

      // 201 nodes, and 50 ways of 5 of them each, each sharing its last node with the next, given ways first
      function tileData() {
        const nodes = [];
        const ways = [];
        for (let i = 0; i <= 200; i++) {
          nodes.push({ type: 'node', id: `n${i}`, visible: true, tags: {}, loc: [i * 0.0001, 0] });
        }
        for (let i = 0; i < 50; i++) {
          ways.push({ type: 'way', id: `w${i}`, visible: true, tags: { highway: 'service' }, nodes: [0, 1, 2, 3, 4].map(j => `n${i * 4 + j}`) });
        }
        return [...ways, ...nodes];
      }

      it('merges in slices, each way with its nodes (even one that an earlier slice had)', async () => {
        const merged = [];
        _editor.on('merge', entityIDs => merged.push([...entityIDs]));
        await _editor.mergeAsync(tileData());

        assert.isAbove(merged.length, 1);   // in slices
        const graph = _editor.base.graph;
        assert.isOk(graph.hasEntity('n200'));
        assert.isOk(graph.hasEntity('w49'));
        for (const entityIDs of merged) {
          for (const wayID of entityIDs.filter(id => id.startsWith('w'))) {
            const nodeIDs = graph.entity(wayID).nodes;
            assert.isTrue(nodeIDs.every(nodeID => entityIDs.includes(nodeID)), `${wayID} came with its nodes`);
          }
        }
        assert.isAtLeast(_editor.waySegments(graph.extent(graph.entity('w0')), graph).length, 4);
      });

      it('goes on merging after nothing to merge, or a slice of what was there already', async () => {
        await _editor.mergeAsync([]);
        await _editor.mergeAsync(tileData());
        _editor._mergeMsEach = 0.5;
        await _editor.mergeAsync(tileData());   // all there already
        assert.strictEqual(_editor._mergeMsEach, 0.5);   // (what costs nothing doesn't say what merging costs)
        _editor._mergeMsEach = 0.02;
        const more = tileData().map(d => ({ ...d, id: d.id + '0', nodes: d.nodes?.map(id => id + '0') }));
        await _editor.mergeAsync(more);
        assert.isOk(_editor.base.graph.hasEntity('w490'));
      });

      it('keeps shapes, indexes and edits right when the user edits between its slices', async () => {
        // A route of 50 ways: the first tile has its first 10 ways and the route, the second the rest
        const data = tileData();
        const ways = data.filter(d => d.type === 'way');
        const route = {
          type: 'relation', id: 'r1', visible: true, tags: { type: 'route', route: 'bus' },
          members: ways.map(way => ({ type: 'way', id: way.id, role: '' }))
        };
        const firstIDs = new Set(ways.slice(0, 10).flatMap(way => [way.id, ...way.nodes]));
        firstIDs.add('n41');   // (a node of the 11th way, a point until its way arrives)
        _editor.merge([...data.filter(d => firstIDs.has(d.id)), route]);
        assert.strictEqual(_editor.base.graph.entity('n41').geometry(_editor.base.graph), 'point');

        // Edit the route, and move a node of its first way
        _editor.perform(Rapid.actionChangeTags('r1', { type: 'route', route: 'bus', note: 'edited' }));
        _editor.perform(Rapid.actionMoveNode('n2', [0.0002, 0.0001]));
        _editor.commit({ stringID: 'edited the route' });

        // After each slice, move a node of the newest way, committing every other time
        const moved = new Map([['n2', [0.0002, 0.0001]]]);
        let slices = 0;
        context.systems.scheduler = {
          ...scheduler,
          schedule: fn => Promise.resolve().then(() => {
            _editor._mergeMsEach = 1;   // (so each slice is the smallest)
            fn();
            const base = _editor.base.graph;
            const newest = ways.findLast(way => base.hasEntity(way.id));
            const nodeID = newest.nodes[2];
            const loc = [base.entity(nodeID).loc[0], 0.0001 * ++slices];
            _editor.perform(Rapid.actionMoveNode(nodeID, loc));
            moved.set(nodeID, loc);
            if (slices % 2) _editor.commit({ stringID: `moved ${nodeID}` });
          })
        };
        await _editor.mergeAsync([...data.filter(d => !firstIDs.has(d.id)), route]);
        assert.isAbove(slices, 2);

        const worldBoxOf = (extent) => {
          const [ax, ay] = Rapid.projWgs84ToWorld(extent.min);
          const [bx, by] = Rapid.projWgs84ToWorld(extent.max);
          return { minX: Math.min(ax, bx), minY: Math.min(ay, by), maxX: Math.max(ax, bx), maxY: Math.max(ay, by) };
        };
        const everywhere = worldBoxOf(new Rapid.Extent([-1, -1], [1, 1]));

        const check = () => {
          const base = _editor.base.graph;
          for (const graph of [base, _editor.stable.graph, _editor.staging.graph]) {
            const localIDs = graph === base ? undefined : graph.localEntities().keys();
            assert.deepEqual(graph.verify(localIDs), []);

            // Every way and node, and the route, are found, in this graph's version
            const found = _editor.entitiesInBox(everywhere, graph);
            assert.strictEqual(found.length, data.length + 1);
            for (const entity of found) {
              assert.strictEqual(entity, graph.entity(entity.id));
            }

            // A node shared with a way of the first tile has both as parents, and a point became a vertex
            assert.sameMembers(graph.parentWays(graph.entity('n40')).map(way => way.id), ['w9', 'w10']);
            assert.strictEqual(graph.entity('n41').geometry(graph), 'vertex');

            // The route's shape has every way's part, and each way has its 4 segments where its nodes are
            assert.lengthOf(graph.geometry(graph.entity('r1')).parts, 50);
            const segments = _editor.segmentsInBox(everywhere, graph);
            assert.lengthOf(segments, 200);
            for (const segment of segments) {
              const [a, b] = segment.edge.map(nodeID => graph.entity(nodeID).loc);
              assert.deepEqual(segment.extent(graph).bbox(), new Rapid.Extent(a).extend(b).bbox());
            }
          }
        };

        check();
        const staging = _editor.staging.graph;
        assert.strictEqual(staging.entity('r1').tags.note, 'edited');
        for (const [nodeID, loc] of moved) {
          assert.deepEqual(staging.entity(nodeID).loc, loc, `${nodeID} is where it was moved`);
        }

        _editor.commit({ stringID: 'the last move' });
        while (_editor.index > 0) _editor.undo();
        check();
        assert.deepEqual(_editor.staging.graph.entity('n2').loc, [0.0002, 0]);
        while (_editor.getRedoEdit()) _editor.redo();
        check();
        assert.deepEqual(_editor.staging.graph.entity('n2').loc, [0.0002, 0.0001]);
      });

      it('drops what\'s left when the editor is reset', async () => {
        const merging = _editor.mergeAsync(tileData());
        await Promise.resolve();
        await _editor.resetAsync();
        await merging;
        assert.isNotOk(_editor.base.graph.hasEntity('w49'));
      });

      // The tile that the test data is on: lon 0 to 0.02, around lat 0, in world coordinates.
      function tile(id = 'tile-a', minLon = -0.001, maxLon = 0.021) {
        const min = Rapid.projWgs84ToWorld([minLon, 0.01]);    // (y grows southwards)
        const max = Rapid.projWgs84ToWorld([maxLon, -0.01]);
        return { id: id, worldExtent: new Rapid.Extent(min, max) };
      }
      const world = (lon, lat = 0) => Rapid.projWgs84ToWorld([lon, lat]);

      it('the data of a tile is merged there once every slice of it is, not before', async () => {
        const here = [world(0.0001), world(0.02)];
        assert.isFalse(_editor.isDataMergedAt(here), 'nothing merged yet');

        let slices = 0;
        const wasMergedThen = [];
        _editor.on('merge', () => {
          slices++;
          wasMergedThen.push(_editor.isDataMergedAt(here));
        });
        const merging = _editor.mergeAsync(tileData(), tile());
        assert.isFalse(_editor.isDataMergedAt(here), 'just started');

        await merging;
        assert.isAbove(slices, 1);
        assert.notInclude(wasMergedThen, true, 'not while its slices were arriving');
        assert.isTrue(_editor.isDataMergedAt(here));
      });

      it('says which tile a slice is of, and when all of the tile is merged, with everything its slices had', async () => {
        const sliceTiles = [];
        const sliceIDs = new Set();
        _editor.on('merge', (entityIDs, tile) => {
          sliceTiles.push(tile?.id);
          for (const entityID of entityIDs) sliceIDs.add(entityID);
        });
        const whenMerged = [];
        _editor.on('tilemerged', (tile, entityIDs) => {
          whenMerged.push({ tileID: tile.id, ids: new Set(entityIDs), isMerged: _editor.isDataMergedAt([world(0.01)]) });
        });

        await _editor.mergeAsync(tileData(), tile());
        assert.isAbove(sliceTiles.length, 1);
        assert.deepEqual(new Set(sliceTiles), new Set(['tile-a']));
        assert.lengthOf(whenMerged, 1, 'once, at the end');
        assert.strictEqual(whenMerged[0].tileID, 'tile-a');
        assert.isTrue(whenMerged[0].isMerged, 'the tile is recorded by then');
        assert.deepEqual(whenMerged[0].ids, sliceIDs);

        // Without a tile, the slices say none, and there's no `tilemerged`
        sliceTiles.length = 0;
        await _editor.mergeAsync([{ type: 'node', id: 'n999', visible: true, tags: {}, loc: [0.5, 0] }]);
        assert.deepEqual(sliceTiles, [undefined]);
        assert.lengthOf(whenMerged, 1);
      });

      it('a tile with nothing on it is merged at once', async () => {
        await _editor.mergeAsync([], tile());
        assert.isTrue(_editor.isDataMergedAt([world(0.01)]));
      });

      it('entities merged without a tile say nothing about where the data is merged', async () => {
        await _editor.mergeAsync(tileData());
        assert.isFalse(_editor.isDataMergedAt([world(0.01)]));
      });

      it('the data is merged at some places only if it is at every one of them', async () => {
        await _editor.mergeAsync([], tile('tile-a', -0.001, 0.021));
        assert.isTrue(_editor.isDataMergedAt([world(0.001), world(0.02)]));
        assert.isFalse(_editor.isDataMergedAt([world(0.001), world(0.03)]), 'one place is off the tile');
        assert.isFalse(_editor.isDataMergedAt([world(0.5)]), 'nowhere near it');
        assert.isTrue(_editor.isDataMergedAt([]), 'no places at all');

        // The next tile over: places on both are merged, each on its own tile.
        await _editor.mergeAsync([], tile('tile-b', 0.021, 0.043));
        assert.isTrue(_editor.isDataMergedAt([world(0.001), world(0.03)]));
      });

      it('answers for another tile after one, and forgets them on a reset', async () => {
        await _editor.mergeAsync([], tile('tile-a', -0.001, 0.021));
        await _editor.mergeAsync([], tile('tile-b', 0.021, 0.041));
        assert.isTrue(_editor.isDataMergedAt([world(0.01)]));
        assert.isTrue(_editor.isDataMergedAt([world(0.03)]));
        assert.isTrue(_editor.isDataMergedAt([world(0.01)]));
        assert.isFalse(_editor.isDataMergedAt([world(0.05)]));
        assert.isTrue(_editor.isDataMergedAtLoc([0.03, 0]));

        await _editor.resetAsync();
        assert.isFalse(_editor.isDataMergedAt([world(0.03)]));
        assert.isFalse(_editor.isDataMergedAtLoc([0.01, 0]));
      });

      it('a tile is not recorded when the editor is reset before its merge is done', async () => {
        const merging = _editor.mergeAsync(tileData(), tile());
        await Promise.resolve();
        await _editor.resetAsync();
        await merging;
        assert.isFalse(_editor.isDataMergedAt([world(0.01)]));
      });

      it('a reset forgets which tiles were merged', async () => {
        await _editor.mergeAsync(tileData(), tile());
        assert.isTrue(_editor.isDataMergedAt([world(0.01)]));
        await _editor.resetAsync();
        assert.isFalse(_editor.isDataMergedAt([world(0.01)]));
      });

      describe('ensureDataMergedAt', () => {
        let asked;
        const origLoadTileAtLoc = context.loadTileAtLoc;

        beforeEach(() => {
          asked = [];
          // An OSM service whose tiles are 0.02° across, from lon 0
          context.services.osm = { getTileAtLoc: ([lon]) => ({ id: `tile-${Math.floor(lon / 0.02)}` }) };
          context.loadTileAtLoc = loc => asked.push(loc);
        });

        afterEach(() => {
          delete context.services.osm;
          context.loadTileAtLoc = origLoadTileAtLoc;
        });

        it('asks for the tiles where the data isn\'t merged, once for each tile', async () => {
          await _editor.mergeAsync([], tile('tile-a', -0.001, 0.021));
          const locs = [[0.001, 0], [0.01, 0], [0.025, 0], [0.03, 0], [0.05, 0]];
          assert.isFalse(_editor.ensureDataMergedAt(locs));
          assert.deepEqual(asked, [[0.025, 0], [0.05, 0]], 'tile-1 and tile-2, not tile-0, which is merged');
        });

        it('is true, and asks for nothing, where the data is merged', async () => {
          await _editor.mergeAsync([], tile('tile-a', -0.001, 0.021));
          assert.isTrue(_editor.ensureDataMergedAt([[0.001, 0], [0.02, 0]]));
          assert.lengthOf(asked, 0);
        });

        it('is true without an OSM service, or in the walkthrough: what\'s in the graph is all there is', () => {
          delete context.services.osm;
          assert.isTrue(_editor.ensureDataMergedAt([[0.5, 0]]));

          context.services.osm = { getTileAtLoc: () => ({ id: 'tile' }) };
          context.inIntro = true;
          try {
            assert.isTrue(_editor.ensureDataMergedAt([[0.5, 0]]));
          } finally {
            context.inIntro = false;
          }
          assert.lengthOf(asked, 0);
        });
      });
    });

    describe('updateBase', () => {
      it('replaces entities in the base graph, where the user didn\'t change them', () => {
        const n1 = new Rapid.OsmNode(context, { id: 'n1', version: 1 });
        const n2 = new Rapid.OsmNode(context, { id: 'n2', version: 1 });
        _editor.merge([n1, n2]);
        _editor.perform(Rapid.actionDeleteNode('n2'));
        _editor.commit({ stringID: 'deleted n2' });

        const n1v2 = n1.update({ version: 2 });
        const n2v2 = n2.update({ version: 2 });
        _editor.updateBase([n1v2, n2v2]);

        assert.strictEqual(_editor.base.graph.entity('n1'), n1v2);
        assert.strictEqual(_editor.stable.graph.entity('n1'), n1v2);
        assert.isUndefined(_editor.stable.graph.hasEntity('n2'));      // still deleted
        assert.strictEqual(_editor.difference().deleted()[0].version, 2);   // deleted against the newer version
      });
    });


    describe('waySegments', () => {
      // Two ways crossing at the origin:  w1 is vertical (n1-n2), w2 is horizontal (n3-n4)
      function mergeCrossingWays() {
        const n1 = new Rapid.OsmNode(context, { id: 'n1', loc: [0, -1] });
        const n2 = new Rapid.OsmNode(context, { id: 'n2', loc: [0,  1] });
        const n3 = new Rapid.OsmNode(context, { id: 'n3', loc: [-1, 0] });
        const n4 = new Rapid.OsmNode(context, { id: 'n4', loc: [ 1, 0] });
        const w1 = new Rapid.OsmWay(context, { id: 'w1', nodes: ['n1', 'n2'] });
        const w2 = new Rapid.OsmWay(context, { id: 'w2', nodes: ['n3', 'n4'] });
        _editor.merge([n1, n2, n3, n4, w1, w2]);
      }

      it('indexes way segments and finds them by extent', () => {
        mergeCrossingWays();
        const extent = new Rapid.Extent([-0.5, -0.5], [0.5, 0.5]);
        const segments = _editor.waySegments(extent, _editor.base.graph);
        const wayIDs = new Set(segments.map(s => s.wayID));
        assert.isTrue(wayIDs.has('w1'));
        assert.isTrue(wayIDs.has('w2'));
      });

      it('gives each segment the box of its two nodes\' world coordinates', () => {
        const n1 = new Rapid.OsmNode(context, { id: 'n1', loc: [0, -1] });
        const n2 = new Rapid.OsmNode(context, { id: 'n2', loc: [0.5, 1] });
        const n3 = new Rapid.OsmNode(context, { id: 'n3', loc: [-1, 0.2] });
        const w1 = new Rapid.OsmWay(context, { id: 'w1', nodes: ['n1', 'n2', 'n3'] });
        const w2 = new Rapid.OsmWay(context, { id: 'w2', nodes: ['n1', 'n9', 'n3'] });   // n9 isn't loaded
        _editor.merge([n1, n2, n3, w1, w2]);

        const spatial = context.systems.spatial;
        const world = id => Rapid.projWgs84ToWorld(_editor.base.graph.entity(id).loc);
        const boxOf = (a, b) => ({
          minX: Math.min(world(a)[0], world(b)[0]), minY: Math.min(world(a)[1], world(b)[1]),
          maxX: Math.max(world(a)[0], world(b)[0]), maxY: Math.max(world(a)[1], world(b)[1])
        });
        const boxAt = id => {
          const item = spatial.getCache('editor_base-segments').items.get(id);
          return item && { minX: item.minX, minY: item.minY, maxX: item.maxX, maxY: item.maxY };
        };
        assert.deepEqual(boxAt('w1-0'), boxOf('n1', 'n2'));
        assert.deepEqual(boxAt('w1-1'), boxOf('n2', 'n3'));
        assert.isUndefined(boxAt('w2-0'));   // (an end that isn't loaded)
        assert.isUndefined(boxAt('w2-1'));
      });

      it('returns no segments outside the queried extent', () => {
        mergeCrossingWays();
        const extent = new Rapid.Extent([10, 10], [11, 11]);  // far away
        const segments = _editor.waySegments(extent, _editor.base.graph);
        assert.isEmpty(segments);
      });

      it('removes a way\'s segments from the stable cache when the way is deleted', () => {
        mergeCrossingWays();
        const extent = new Rapid.Extent([-0.5, -0.5], [0.5, 0.5]);
        assert.isNotEmpty(_editor.waySegments(extent, _editor.base.graph));

        _editor.perform(Rapid.actionDeleteWay('w1'));
        _editor.commit({ stringID: 'deleted w1' });

        const segments = _editor.waySegments(extent, _editor.stable.graph);
        const wayIDs = new Set(segments.map(s => s.wayID));
        assert.isFalse(wayIDs.has('w1'));  // w1 segments gone
        assert.isTrue(wayIDs.has('w2'));   // w2 segments remain
      });

      it('returns only segments that an older graph has', () => {
        mergeCrossingWays();
        const n5 = new Rapid.OsmNode(context, { id: 'n-5', loc: [0.2, 1] });
        const n6 = new Rapid.OsmNode(context, { id: 'n-6', loc: [0.2, -1] });
        const w3 = new Rapid.OsmWay(context, { id: 'w-3', nodes: ['n-5', 'n-6'] });

        _editor.perform(Rapid.actionChangeTags('w2', { highway: 'residential' }));
        _editor.commit({ stringID: 'tagged w2' });
        const older = _editor.stable.graph;

        // Add a way, and change w1's nodes, after the older graph.
        _editor.perform(Rapid.actionAddEntity(n5), Rapid.actionAddEntity(n6), Rapid.actionAddEntity(w3));
        _editor.commit({ stringID: 'added w-3' });
        _editor.perform(Rapid.actionReverse('w1'));
        _editor.commit({ stringID: 'reversed w1' });

        const extent = new Rapid.Extent([-0.5, -0.5], [0.5, 0.5]);
        const segments = _editor.waySegments(extent, older);
        for (const segment of segments) {
          const way = older.entity(segment.wayID);   // throws if `older` doesn't have it
          assert.deepEqual(segment.edge, way.nodes.slice(segment.index, segment.index + 2));
        }
        const wayIDs = segments.map(s => s.wayID);
        assert.include(wayIDs, 'w1');   // its segment in staging's local index is reversed, so it comes from `older`
        assert.include(wayIDs, 'w2');
        assert.notInclude(wayIDs, 'w-3');
      });

      it('returns each segment of a way once, in an older graph where it has fewer segments', () => {
        const p1 = new Rapid.OsmNode(context, { id: 'p1', loc: [-0.2, 0.1] });
        const p2 = new Rapid.OsmNode(context, { id: 'p2', loc: [0, 0.1] });
        const p3 = new Rapid.OsmNode(context, { id: 'p3', loc: [0.2, 0.1] });
        const w5 = new Rapid.OsmWay(context, { id: 'w5', nodes: ['p1', 'p2', 'p3'] });
        _editor.merge([p1, p2, p3, w5]);

        _editor.perform(Rapid.actionChangeTags('w5', { highway: 'residential' }));
        _editor.commit({ stringID: 'tagged w5' });
        const older = _editor.stable.graph;

        // Insert a node between p2 and p3 after the older graph. Staging's local index then has
        // p1-p2 (which still matches `older`), p2-p4 and p4-p3 (which don't).
        const p4 = new Rapid.OsmNode(context, { id: 'p-4', loc: [0.1, 0.2] });
        _editor.perform(Rapid.actionAddEntity(p4), Rapid.actionAddVertex('w5', 'p-4', 2));
        _editor.commit({ stringID: 'added p-4' });

        const extent = new Rapid.Extent([-0.5, -0.5], [0.5, 0.5]);
        const segments = _editor.waySegments(extent, older)
          .filter(s => s.wayID === 'w5')
          .map(s => ({ index: s.index, edge: s.edge }))
          .sort((a, b) => a.index - b.index);
        assert.deepEqual(segments, [
          { index: 0, edge: ['p1', 'p2'] },
          { index: 1, edge: ['p2', 'p3'] }
        ]);
      });

      it('returns the segments of the graph inside an action, not from before it (finding 2)', () => {
        mergeCrossingWays();
        const extent = new Rapid.Extent([0.4, -0.1], [0.6, 0.1]);
        let segments;
        // Split w2 at a new node, then look for segments, inside one action
        _editor.perform(graph => {
          const n5 = new Rapid.OsmNode(context, { id: 'n-5', loc: [0.5, 0] });
          graph.replace([n5, graph.entity('w2').addNode('n-5', 1)]);
          segments = _editor.waySegments(extent, graph).map(s => s.edge.join('-'));
          return graph;
        });
        assert.sameMembers(segments, ['n3-n-5', 'n-5-n4']);
      });
    });


    describe('entitiesInBox', () => {
      // n1 at the origin, n2 east of it, and a way between them
      function mergeLine() {
        const n1 = new Rapid.OsmNode(context, { id: 'n1', loc: [0, 0] });
        const n2 = new Rapid.OsmNode(context, { id: 'n2', loc: [1, 0] });
        const w1 = new Rapid.OsmWay(context, { id: 'w1', nodes: ['n1', 'n2'] });
        _editor.merge([n1, n2, w1]);
      }
      const boxAt = (loc) => new Rapid.Extent(loc).padByMeters(10);
      const worldBoxOf = (extent) => {
        const [ax, ay] = Rapid.projWgs84ToWorld(extent.min);
        const [bx, by] = Rapid.projWgs84ToWorld(extent.max);
        return { minX: Math.min(ax, bx), minY: Math.min(ay, by), maxX: Math.max(ax, bx), maxY: Math.max(ay, by) };
      };
      const idsAt = (loc, graph) => _editor.entitiesInBox(worldBoxOf(boxAt(loc)), graph).map(e => e.id).sort();

      it('finds each graph\'s version: base, stable, staging, and a graph from the history', () => {
        mergeLine();
        _editor.perform(Rapid.actionMoveNode('n2', [2, 0]));
        _editor.commit({ stringID: 'moved n2' });
        const older = _editor.stable.graph;
        _editor.perform(Rapid.actionMoveNode('n2', [3, 0]));
        _editor.commit({ stringID: 'moved n2 again' });
        _editor.perform(Rapid.actionMoveNode('n2', [4, 0]));   // work in progress

        assert.deepEqual(idsAt([1, 0], _editor.base.graph), ['n2', 'w1']);
        assert.deepEqual(idsAt([1, 0], older), ['w1']);              // n2 moved away, w1 reaches past it
        assert.deepEqual(idsAt([2, 0], older), ['n2', 'w1']);
        assert.deepEqual(idsAt([3, 0], _editor.stable.graph), ['n2', 'w1']);
        assert.deepEqual(idsAt([3, 0], older), []);
        assert.deepEqual(idsAt([4, 0], _editor.staging.graph), ['n2', 'w1']);
        assert.deepEqual(idsAt([4, 0], _editor.stable.graph), []);
        const found = _editor.entitiesInBox(worldBoxOf(boxAt([4, 0])), _editor.staging.graph);
        assert.include(found, _editor.staging.graph.entity('n2'));   // staging's own version
      });

      it('finds what an action has written, before it commits', () => {
        mergeLine();
        let ids;
        _editor.perform(graph => {
          graph.replace(graph.entity('n2').move([5, 0]));
          graph.replace(new Rapid.OsmNode(context, { id: 'n-9', loc: [6, 0] }));
          ids = { at1: idsAt([1, 0], graph), at5: idsAt([5, 0], graph), at6: idsAt([6, 0], graph) };
          return graph;
        });
        assert.deepEqual(ids, { at1: ['w1'], at5: ['n2', 'w1'], at6: ['n-9'] });
      });

      it('throws for a graph from another lineage', () => {
        mergeLine();
        const other = new Rapid.Graph(context, [new Rapid.OsmNode(context, { id: 'n9', loc: [0, 0] })]);
        assert.throws(() => _editor.entitiesInBox(worldBoxOf(boxAt([0, 0])), other), /isn't one of the editor's graphs/);
      });

      it('lists what stable has changed near an extent, with the ways of moved nodes', () => {
        mergeLine();
        _editor.perform(Rapid.actionMoveNode('n2', [1, 0.00005]));   // about 5 m
        _editor.commit({ stringID: 'moved n2' });
        assert.sameMembers(_editor.stableEditsIn(boxAt([1, 0])), ['n2', 'w1']);
        assert.sameMembers(_editor.stableEditsIn(boxAt([5, 5])), []);
      });
    });


    describe('perform', () => {
      it('returns a Difference', () => {
        const diff = _editor.perform(Rapid.actionNoop());
        assert.instanceOf(diff, Rapid.Difference);
        assert.instanceOf(diff.changes, Map);
        assert.isEmpty(diff.changes);
      });

      it('returns an empty Difference when passed no args', () => {
        const diff = _editor.perform();
        assert.instanceOf(diff, Rapid.Difference);
        assert.instanceOf(diff.changes, Map);
        assert.isEmpty(diff.changes);
      });

      it('updates the staging graph only', () => {
        const staging = _editor.staging.graph;
        const stagingKey = staging.key;
        const stable = _editor.stable.graph;
        const stableKey = stable.key;

        _editor.perform(actionAddNode('n-1'));
        assert.isUndefined(_editor.base.graph.hasEntity('n-1'));
        assert.isUndefined(_editor.stable.graph.hasEntity('n-1'));
        assert.isOk(_editor.staging.graph.hasEntity('n-1'));
        assert.notStrictEqual(_editor.staging.graph.key, stagingKey);  // staging changed
        assert.strictEqual(_editor.stable.graph.key, stableKey);       // same stable
      });

      it('emits an stagingchange event only', () => {
        const onStagingChange = mock();
        const onStableChange = mock();
        _editor.on('stagingchange', onStagingChange);
        _editor.on('stablechange', onStableChange);

        const action = Rapid.actionNoop();
        const difference = _editor.perform(action);
        assert.lengthOf(onStagingChange.mock.calls, 1);
        assert.deepEqual(onStagingChange.mock.lastCall[0], difference);  // first argument
        assert.lengthOf(onStableChange.mock.calls, 0);
      });

      it('performs multiple actions, emits a single stagingchange event', () => {
        const onStagingChange = mock();
        const onStableChange = mock();
        _editor.on('stagingchange', onStagingChange);
        _editor.on('stablechange', onStableChange);

        const action1 = actionAddNode('n-1');
        const action2 = actionAddNode('n-2');
        const difference = _editor.perform(action1, action2);
        assert.lengthOf(onStagingChange.mock.calls, 1);
        assert.deepEqual(onStagingChange.mock.lastCall[0], difference);  // first argument
        assert.lengthOf(onStableChange.mock.calls, 0);
      });
    });


    describe('animateAndCommitAsync', () => {
      it('returns a rejected Promise when passed no args', () => {
        const prom = _editor.animateAndCommitAsync();
        assert.instanceOf(prom, Promise);
        return prom
          .then(() => assert.fail('Promise was fulfilled but should have been rejected'))
          .catch(() => assert.isTrue(true));
      });

      it('performs and commits a non-transitionable action right away', () => {
        const action = actionAddNode('n-1');
        const prom = _editor.animateAndCommitAsync(action, { stringID: 'added' });
        assert.instanceOf(prom, Promise);
        assert.strictEqual(_editor.index, 1);   // committed before the promise settles
        assert.strictEqual(_editor.stable.props.stringID, 'added');
        assert.isOk(_editor.stable.graph.hasEntity('n-1'));
        assert.isFalse(_editor.hasWorkInProgress);
        return prom;
      });

      it('performs and commits a transitionable action right away when there\'s no DOM', () => {
        const onStableChange = mock();
        _editor.on('stablechange', onStableChange);

        const action = actionTransitionNoop();
        const prom = _editor.animateAndCommitAsync(action, { stringID: 'nothing' });
        assert.strictEqual(_editor.index, 1);
        assert.strictEqual(_editor.stable.props.stringID, 'nothing');
        assert.lengthOf(onStableChange.mock.calls, 1);
        return prom;
      });
    });


    describe('revert', () => {
      it('replaces staging with a fresh copy of stable', () => {
        _editor.perform(actionAddNode('n-1'));
        assert.isOk(_editor.staging.graph.hasEntity('n-1'));
        assert.isTrue(_editor.hasWorkInProgress);

        const staging = _editor.staging;
        const stable = _editor.stable;

        _editor.revert();
        assert.isUndefined(_editor.staging.graph.hasEntity('n-1'));
        assert.isFalse(_editor.hasWorkInProgress);
        assert.notStrictEqual(_editor.staging, staging);  // new staging
        assert.strictEqual(_editor.stable, stable);       // same stable
      });

      it('emits stagingchange and stablechange events', () => {
        _editor.perform(actionAddNode('n-1'));

        const onStagingChange = mock();
        const onStableChange = mock();
        _editor.on('stagingchange', onStagingChange);
        _editor.on('stablechange', onStableChange);

        _editor.revert();
        assert.lengthOf(onStagingChange.mock.calls, 1);
        assert.lengthOf(onStableChange.mock.calls, 0);
      });

      it('does nothing if no work in progress', () => {
        const onStagingChange = mock();
        const onStableChange = mock();
        _editor.on('stagingchange', onStagingChange);
        _editor.on('stablechange', onStableChange);

        const staging = _editor.staging;
        const stable = _editor.stable;

        _editor.revert();
        assert.lengthOf(onStagingChange.mock.calls, 0);
        assert.lengthOf(onStableChange.mock.calls, 0);
        assert.strictEqual(_editor.staging, staging);   // same staging
        assert.strictEqual(_editor.stable, stable);     // same stable
      });
    });


    describe('commit', () => {
      it('commit work in progress to history', () => {
        assert.isArray(_editor.history, Array);
        assert.lengthOf(_editor.history, 1);
        assert.strictEqual(_editor.index, 0);
        assert.isUndefined(_editor.staging.graph.hasEntity('n-1'));
        assert.isUndefined(_editor.staging.graph.hasEntity('n-2'));

        _editor.perform(actionAddNode('n-1'));
        _editor.commit({ stringID: 'added a node', selectionAfter: ['n-1'] });

        assert.lengthOf(_editor.history, 2);
        assert.strictEqual(_editor.index, 1);
        assert.isOk(_editor.staging.graph.hasEntity('n-1'));
        assert.isUndefined(_editor.staging.graph.hasEntity('n-2'));

        _editor.perform(actionAddNode('n-2'));
        _editor.commit({ stringID: 'added a node', selectionAfter: ['n-2'] });

        assert.lengthOf(_editor.history, 3);
        assert.strictEqual(_editor.index, 2);
        assert.isOk(_editor.staging.graph.hasEntity('n-1'));
        assert.isOk(_editor.staging.graph.hasEntity('n-2'));
      });

      it('emits stagingchange and stablechange events', () => {
        const onStagingChange = mock();
        const onStableChange = mock();
        _editor.on('stagingchange', onStagingChange);
        _editor.on('stablechange', onStableChange);

        _editor.perform(actionAddNode('n-1'));
        assert.lengthOf(onStagingChange.mock.calls, 1);
        assert.lengthOf(onStableChange.mock.calls, 0);

        _editor.commit({ stringID: 'added a node', selectionAfter: ['n-1'] });
        assert.lengthOf(onStagingChange.mock.calls, 2);
        assert.lengthOf(onStableChange.mock.calls, 1);

        _editor.perform(actionAddNode('n-2'));
        assert.lengthOf(onStagingChange.mock.calls, 3);
        assert.lengthOf(onStableChange.mock.calls, 1);

        _editor.commit({ stringID: 'added a node', selectionAfter: ['n-2'] });
        assert.lengthOf(onStagingChange.mock.calls, 4);
        assert.lengthOf(onStableChange.mock.calls, 2);
      });

      it('keeps the props passed to it, including props of other systems', () => {
        _editor.perform(actionAddNode('n-1'));
        _editor.commit({
          type: 'test_edit',
          stringID: 'added a node',
          stringParams: { n: 1 },
          selectionAfter: ['n-1'],
          testID: 'abc'
        });

        const props = _editor.stable.props;
        assert.strictEqual(props.type, 'test_edit');
        assert.strictEqual(props.stringID, 'added a node');
        assert.deepEqual(props.stringParams, { n: 1 });
        assert.deepEqual(props.selectionAfter, ['n-1']);
        assert.strictEqual(props.testID, 'abc');
        assert.isObject(props.transform);
      });

      it('keeps data sources passed to it', () => {
        _editor.perform(actionAddNode('n-1'));
        _editor.commit({ stringID: 'added a node', sources: { data: ['Some dataset'] } });

        assert.deepEqual(_editor.stable.props.sources.data, ['Some dataset']);
        assert.include(_editor.sourcesUsed().data, 'Some dataset');
      });

      it('copies the props, so later changes by the caller do not change the edit', () => {
        const selection = ['n-1'];
        _editor.perform(actionAddNode('n-1'));
        _editor.commit({ stringID: 'added a node', selectionAfter: selection });
        selection.push('n-2');

        assert.deepEqual(_editor.stable.props.selectionAfter, ['n-1']);
      });

      it('records where the change is, from the nodes and ways that changed', () => {
        const a = new Rapid.OsmNode(context, { id: 'n1', loc: [1, 1] });
        const b = new Rapid.OsmNode(context, { id: 'n2', loc: [2, 3] });
        const c = new Rapid.OsmNode(context, { id: 'n3', loc: [5, 5] });
        const w = new Rapid.OsmWay(context, { id: 'w1', nodes: ['n1', 'n2'] });
        _editor.merge([a, b, c, w]);

        _editor.perform(Rapid.actionChangeTags('w1', { highway: 'footway' }));
        _editor.commit({ stringID: 'changed tags' });
        assert.deepEqual(_editor.stable.props.extent, [1, 1, 2, 3]);   // the way's nodes

        _editor.perform(Rapid.actionDeleteNode('n3'));
        _editor.commit({ stringID: 'deleted a node' });
        assert.deepEqual(_editor.stable.props.extent, [5, 5, 5, 5]);   // where the deleted node was
      });

      it('keeps an extent passed to it, for edits that change no OSM data', () => {
        _editor.perform(Rapid.actionNoop());
        _editor.commit({ type: 'test_ignore', stringID: 'ignored a feature', extent: [1, 2, 3, 4] });
        assert.deepEqual(_editor.stable.props.extent, [1, 2, 3, 4]);
      });

      it('has no extent when no located data changed', () => {
        _editor.perform(Rapid.actionNoop());
        _editor.commit({ stringID: 'did nothing' });
        assert.notProperty(_editor.stable.props, 'extent');
      });

      it('records what was selected before the edit', () => {
        context.mode = { selectedIDs: ['ds:d1'] };
        try {
          _editor.perform(actionAddNode('n-1'));
          _editor.commit({ stringID: 'accepted a feature', selectionAfter: ['n-1'] });
        } finally {
          context.mode = undefined;
        }
        assert.deepEqual(_editor.stable.props.selectionBefore, ['ds:d1']);
        assert.deepEqual(_editor.stable.props.selectionAfter, ['n-1']);
      });
    });


    describe('commitAppend', () => {
      it('throws if you try to commitAppend to the base edit', () => {
        _editor.perform(actionAddNode('n-1'));
        const fn = () => _editor.commitAppend('added a node');
        assert.throws(fn, /can not commitAppend to the base edit/i);
      });

      it('commitAppend work in progress to history', () => {
        assert.isArray(_editor.history, Array);
        assert.lengthOf(_editor.history, 1);
        assert.strictEqual(_editor.index, 0);
        assert.isUndefined(_editor.staging.graph.hasEntity('n-1'));
        assert.isUndefined(_editor.staging.graph.hasEntity('n-2'));

        _editor.perform(actionAddNode('n-1'));
        _editor.commit({ stringID: 'added a node', selectionAfter: ['n-1'] });

        assert.lengthOf(_editor.history, 2);
        assert.strictEqual(_editor.index, 1);
        assert.isOk(_editor.staging.graph.hasEntity('n-1'));
        assert.isUndefined(_editor.staging.graph.hasEntity('n-2'));

        _editor.perform(actionAddNode('n-2'));
        _editor.commitAppend({ stringID: 'added a node', selectionAfter: ['n-2'] });  // commitAppend

        assert.lengthOf(_editor.history, 2);   // still 2
        assert.strictEqual(_editor.index, 1);  // still 1
        assert.isOk(_editor.staging.graph.hasEntity('n-1'));
        assert.isOk(_editor.staging.graph.hasEntity('n-2'));
      });

      it('emits stagingchange and stablechange events', () => {
        const onStagingChange = mock();
        const onStableChange = mock();
        _editor.on('stagingchange', onStagingChange);
        _editor.on('stablechange', onStableChange);

        _editor.perform(actionAddNode('n-1'));
        assert.lengthOf(onStagingChange.mock.calls, 1);
        assert.lengthOf(onStableChange.mock.calls, 0);

        _editor.commit({ stringID: 'added a node', selectionAfter: ['n-1'] });
        assert.lengthOf(onStagingChange.mock.calls, 2);
        assert.lengthOf(onStableChange.mock.calls, 1);

        _editor.perform(actionAddNode('n-2'));
        assert.lengthOf(onStagingChange.mock.calls, 3);
        assert.lengthOf(onStableChange.mock.calls, 1);

        _editor.commitAppend({ stringID: 'added a node', selectionAfter: ['n-2'] });  // commitAppend
        assert.lengthOf(onStagingChange.mock.calls, 4);
        assert.lengthOf(onStableChange.mock.calls, 2);
      });
    });


    describe('undo / #redo', () => {
      it('can undo and redo edits', () => {
        _editor.perform(actionAddNode('n-1'));
        _editor.commit({ stringID: 'added n-1', selectionAfter: ['n-1'] });
        _editor.perform(actionAddNode('n-2'));
        _editor.commit({ stringID: 'added n-2', selectionAfter: ['n-2'] });
        _editor.perform(actionAddNode('n-3'));
        _editor.commit({ stringID: 'added n-3', selectionAfter: ['n-3'] });

        assert.strictEqual(_editor.getUndoEdit()?.props.stringID, 'added n-3');
        assert.isUndefined(_editor.getRedoEdit()?.props.stringID);
        assert.isOk(_editor.stable.graph.hasEntity('n-3'));

        _editor.undo();

        assert.strictEqual(_editor.getUndoEdit()?.props.stringID, 'added n-2');
        assert.strictEqual(_editor.getRedoEdit()?.props.stringID, 'added n-3');
        assert.isUndefined(_editor.stable.graph.hasEntity('n-3'));

        _editor.redo();

        assert.strictEqual(_editor.getUndoEdit()?.props.stringID, 'added n-3');
        assert.strictEqual(_editor.getRedoEdit()?.props.stringID, 'redo.return_view');  // see 'return view' below
        assert.isOk(_editor.stable.graph.hasEntity('n-3'));
      });

      it('emits stagingchange, stablechange, and historyjump events', () => {
        const onStagingChange = mock();
        const onStableChange = mock();
        const onHistoryJump = mock();
        _editor.on('stagingchange', onStagingChange);
        _editor.on('stablechange', onStableChange);
        _editor.on('historyjump', onHistoryJump);

        _editor.perform(actionAddNode('n-1'));
        assert.lengthOf(onStagingChange.mock.calls, 1);
        assert.lengthOf(onStableChange.mock.calls, 0);
        assert.lengthOf(onHistoryJump.mock.calls, 0);

        _editor.commit({ stringID: 'added n-1', selectionAfter: ['n-1'] });
        assert.lengthOf(onStagingChange.mock.calls, 2);
        assert.lengthOf(onStableChange.mock.calls, 1);
        assert.lengthOf(onHistoryJump.mock.calls, 0);

        _editor.perform(actionAddNode('n-2'));
        assert.lengthOf(onStagingChange.mock.calls, 3);
        assert.lengthOf(onStableChange.mock.calls, 1);
        assert.lengthOf(onHistoryJump.mock.calls, 0);

        _editor.commit({ stringID: 'added n-2', selectionAfter: ['n-2'] });
        assert.lengthOf(onStagingChange.mock.calls, 4);
        assert.lengthOf(onStableChange.mock.calls, 2);
        assert.lengthOf(onHistoryJump.mock.calls, 0);

        _editor.perform(actionAddNode('n-3'));
        assert.lengthOf(onStagingChange.mock.calls, 5);
        assert.lengthOf(onStableChange.mock.calls, 2);
        assert.lengthOf(onHistoryJump.mock.calls, 0);

        _editor.commit({ stringID: 'added n-3', selectionAfter: ['n-3'] });
        assert.lengthOf(onStagingChange.mock.calls, 6);
        assert.lengthOf(onStableChange.mock.calls, 3);
        assert.lengthOf(onHistoryJump.mock.calls, 0);

        _editor.undo();
        assert.lengthOf(onStagingChange.mock.calls, 7);
        assert.lengthOf(onStableChange.mock.calls, 4);
        assert.lengthOf(onHistoryJump.mock.calls, 1);

        _editor.redo();
        assert.lengthOf(onStagingChange.mock.calls, 8);
        assert.lengthOf(onStableChange.mock.calls, 5);
        assert.lengthOf(onHistoryJump.mock.calls, 2);
      });

      it('does nothing if nothing to undo', () => {
        const onStagingChange = mock();
        const onStableChange = mock();
        const onHistoryJump = mock();
        _editor.on('stagingchange', onStagingChange);
        _editor.on('stablechange', onStableChange);
        _editor.on('historyjump', onHistoryJump);

        _editor.undo();
        assert.lengthOf(onStagingChange.mock.calls, 0);
        assert.lengthOf(onStableChange.mock.calls, 0);
        assert.lengthOf(onHistoryJump.mock.calls, 0);
      });

      it('does nothing if nothing to redo', () => {
        const onStagingChange = mock();
        const onStableChange = mock();
        const onHistoryJump = mock();
        _editor.on('stagingchange', onStagingChange);
        _editor.on('stablechange', onStableChange);
        _editor.on('historyjump', onHistoryJump);

        _editor.redo();
        assert.lengthOf(onStagingChange.mock.calls, 0);
        assert.lengthOf(onStableChange.mock.calls, 0);
        assert.lengthOf(onHistoryJump.mock.calls, 0);
      });
    });


    describe('return view', () => {
      function commitThree() {
        _editor.perform(actionAddNode('n-1'));
        _editor.commit({ stringID: 'added n-1', selectionAfter: ['n-1'] });
        _editor.perform(actionAddNode('n-2'));
        _editor.commit({ stringID: 'added n-2', selectionAfter: ['n-2'] });
        _editor.perform(actionAddNode('n-3'));
        _editor.commit({ stringID: 'added n-3', selectionAfter: ['n-3'] });
      }

      it('remembers where the user was when they first undo away from the newest edit', () => {
        commitThree();
        assert.isNull(_editor.returnEdit);

        context.viewport.transform = { x: 10, y: 20, z: 17 };
        context.mode = { selectedIDs: ['ds:d1'] };
        try {
          _editor.undo();
        } finally {
          context.mode = undefined;
        }

        const returnEdit = _editor.returnEdit;
        assert.instanceOf(returnEdit, Rapid.Edit);
        assert.strictEqual(returnEdit.props.stringID, 'redo.return_view');
        assert.deepEqual(returnEdit.props.selectionAfter, ['ds:d1']);
        assert.include(returnEdit.props.transform, { x: 10, y: 20, z: 17 });
      });

      it('keeps the first place the user left from, through more undos and redos', () => {
        commitThree();
        context.viewport.transform = { x: 10, y: 20, z: 17 };
        _editor.undo();
        context.viewport.transform = { x: 99, y: 99, z: 15 };
        _editor.undo();
        _editor.redo();
        _editor.redo();
        _editor.undo();   // leaves the newest edit again
        assert.include(_editor.returnEdit.props.transform, { x: 10, y: 20, z: 17 });
      });

      it('is offered as one more redo past the newest edit, and emits returnview', () => {
        const onReturnView = mock();
        const onHistoryJump = mock();
        _editor.on('returnview', onReturnView);
        commitThree();
        _editor.undo();
        _editor.redo();
        _editor.on('historyjump', onHistoryJump);

        const returnEdit = _editor.returnEdit;
        assert.strictEqual(_editor.getRedoEdit(), returnEdit);

        _editor.redo();
        assert.lengthOf(onReturnView.mock.calls, 1);
        assert.strictEqual(onReturnView.mock.calls[0][0], returnEdit);
        assert.lengthOf(onHistoryJump.mock.calls, 0);
        assert.strictEqual(_editor.index, 3);       // the history didn't move
        assert.isNull(_editor.returnEdit);          // used up
        assert.isUndefined(_editor.getRedoEdit());
      });

      it('is not offered before redo reaches the newest edit', () => {
        commitThree();
        _editor.undo();
        _editor.undo();
        _editor.redo();
        assert.strictEqual(_editor.getRedoEdit()?.props.stringID, 'added n-3');
      });

      it('is cleared by a new edit', () => {
        commitThree();
        _editor.undo();
        _editor.perform(actionAddNode('n-4'));
        _editor.commit({ stringID: 'added n-4' });
        assert.isNull(_editor.returnEdit);
      });

      it('is cleared by clearReturnEdit and by reset', async () => {
        commitThree();
        _editor.undo();
        _editor.clearReturnEdit();
        assert.isNull(_editor.returnEdit);

        _editor.redo();
        _editor.undo();
        assert.isOk(_editor.returnEdit);
        await _editor.resetAsync();
        assert.isNull(_editor.returnEdit);
      });

      it('is not backed up', () => {
        commitThree();
        _editor.undo();
        _editor.redo();
        const backup = _editor.toBackup();
        assert.notInclude(JSON.stringify(backup), 'redo.return_view');
      });
    });


    describe('setCheckpoint / #restoreCheckpoint', () => {
      it('can set and restore checkpoints', () => {
        _editor.perform(actionAddNode('n-1'));
        _editor.commit({ stringID: 'added n-1', selectionAfter: ['n-1'] });

        _editor.setCheckpoint('checkpoint');

        _editor.perform(actionAddNode('n-2'));
        _editor.commit({ stringID: 'added n-2', selectionAfter: ['n-2'] });
        _editor.perform(actionAddNode('n-3'));
        _editor.commit({ stringID: 'added n-3', selectionAfter: ['n-3'] });

        _editor.restoreCheckpoint('checkpoint');

        assert.strictEqual(_editor.getUndoEdit()?.props.stringID, 'added n-1');
        assert.isUndefined(_editor.getRedoEdit()?.props.stringID);
        assert.isOk(_editor.stable.graph.hasEntity('n-1'));
        assert.isUndefined(_editor.stable.graph.hasEntity('n-2'));
        assert.isUndefined(_editor.stable.graph.hasEntity('n-3'));
      });

      it('emits stagingchange, stablechange, and historyjump events', () => {
        const onStagingChange = mock();
        const onStableChange = mock();
        const onHistoryJump = mock();
        _editor.on('stagingchange', onStagingChange);
        _editor.on('stablechange', onStableChange);
        _editor.on('historyjump', onHistoryJump);

        _editor.perform(actionAddNode('n-1'));
        assert.lengthOf(onStagingChange.mock.calls, 1);
        assert.lengthOf(onStableChange.mock.calls, 0);
        assert.lengthOf(onHistoryJump.mock.calls, 0);

        _editor.commit({ stringID: 'added n-1', selectionAfter: ['n-1'] });
        _editor.setCheckpoint('checkpoint');
        assert.lengthOf(onStagingChange.mock.calls, 2);
        assert.lengthOf(onStableChange.mock.calls, 1);
        assert.lengthOf(onHistoryJump.mock.calls, 0);

        _editor.perform(actionAddNode('n-2'));
        assert.lengthOf(onStagingChange.mock.calls, 3);
        assert.lengthOf(onStableChange.mock.calls, 1);
        assert.lengthOf(onHistoryJump.mock.calls, 0);

        _editor.commit({ stringID: 'added n-2', selectionAfter: ['n-2'] });
        assert.lengthOf(onStagingChange.mock.calls, 4);
        assert.lengthOf(onStableChange.mock.calls, 2);
        assert.lengthOf(onHistoryJump.mock.calls, 0);

        _editor.perform(actionAddNode('n-3'));
        assert.lengthOf(onStagingChange.mock.calls, 5);
        assert.lengthOf(onStableChange.mock.calls, 2);
        assert.lengthOf(onHistoryJump.mock.calls, 0);

        _editor.commit({ stringID: 'added n-3', selectionAfter: ['n-3'] });
        assert.lengthOf(onStagingChange.mock.calls, 6);
        assert.lengthOf(onStableChange.mock.calls, 3);
        assert.lengthOf(onHistoryJump.mock.calls, 0);

        _editor.restoreCheckpoint('checkpoint');
        assert.lengthOf(onStagingChange.mock.calls, 7);
        assert.lengthOf(onStableChange.mock.calls, 4);
        assert.lengthOf(onHistoryJump.mock.calls, 1);
      });

      it('does nothing if checkpointID is missing or invalid', () => {
        const onStagingChange = mock();
        const onStableChange = mock();
        const onHistoryJump = mock();
        _editor.on('stagingchange', onStagingChange);
        _editor.on('stablechange', onStableChange);
        _editor.on('historyjump', onHistoryJump);

        _editor.restoreCheckpoint();
        _editor.restoreCheckpoint('fake');
        assert.lengthOf(onStagingChange.mock.calls, 0);
        assert.lengthOf(onStableChange.mock.calls, 0);
        assert.lengthOf(onHistoryJump.mock.calls, 0);
      });
    });


    describe('beginTransaction / #endTransaction', () => {
      it('prevents change events from getting dispatched in a transaction', () => {
        const onStagingChange = mock();
        const onStableChange = mock();
        _editor.on('stagingchange', onStagingChange);
        _editor.on('stablechange', onStableChange);

        _editor.beginTransaction();

        _editor.perform(actionAddNode('n-1'));
        assert.lengthOf(onStagingChange.mock.calls, 0);
        assert.lengthOf(onStableChange.mock.calls, 0);

        _editor.commit({ stringID: 'added n-1', selectionAfter: ['n-1'] });
        assert.lengthOf(onStagingChange.mock.calls, 0);
        assert.lengthOf(onStableChange.mock.calls, 0);

        _editor.perform(actionAddNode('n-2'));
        assert.lengthOf(onStagingChange.mock.calls, 0);
        assert.lengthOf(onStableChange.mock.calls, 0);

        _editor.commit({ stringID: 'added n-2', selectionAfter: ['n-2'] });
        assert.lengthOf(onStagingChange.mock.calls, 0);
        assert.lengthOf(onStableChange.mock.calls, 0);

        _editor.endTransaction();   // events emit here
        assert.lengthOf(onStagingChange.mock.calls, 1);
        assert.lengthOf(onStableChange.mock.calls, 1);

        // diff should contain all things changed during the transaction
        const diff = onStagingChange.mock.lastCall[0];  // first argument
        assert.instanceOf(diff, Rapid.Difference);
        assert.instanceOf(diff.changes, Map);
        assert.hasAllKeys(diff.changes, ['n-1', 'n-2']);
      });

      it('does nothing if endTransaction called without beginTransaction', () => {
        const onStagingChange = mock();
        const onStableChange = mock();
        _editor.on('stagingchange', onStagingChange);
        _editor.on('stablechange', onStableChange);

        _editor.endTransaction();

        _editor.perform(actionAddNode('n-1'));
        assert.lengthOf(onStagingChange.mock.calls, 1);
        assert.lengthOf(onStableChange.mock.calls, 0);

        _editor.commit({ stringID: 'added n-1', selectionAfter: ['n-1'] });
        assert.lengthOf(onStagingChange.mock.calls, 2);
        assert.lengthOf(onStableChange.mock.calls, 1);
      });

      it('uses earliest difference if beginTransaction called multiple times', () => {
        const onStagingChange = mock();
        const onStableChange = mock();
        _editor.on('stagingchange', onStagingChange);
        _editor.on('stablechange', onStableChange);

        _editor.beginTransaction();

        _editor.perform(actionAddNode('n-1'));
        assert.lengthOf(onStagingChange.mock.calls, 0);
        assert.lengthOf(onStableChange.mock.calls, 0);

        _editor.commit({ stringID: 'added n-1', selectionAfter: ['n-1'] });
        assert.lengthOf(onStagingChange.mock.calls, 0);
        assert.lengthOf(onStableChange.mock.calls, 0);

        // This beginTransaction has no effect - we are already in a transaction
        _editor.beginTransaction();

        _editor.perform(actionAddNode('n-2'));
        assert.lengthOf(onStagingChange.mock.calls, 0);
        assert.lengthOf(onStableChange.mock.calls, 0);

        _editor.commit({ stringID: 'added n-2', selectionAfter: ['n-2'] });
        assert.lengthOf(onStagingChange.mock.calls, 0);
        assert.lengthOf(onStableChange.mock.calls, 0);

        _editor.endTransaction();   // events emit here
        assert.lengthOf(onStagingChange.mock.calls, 1);
        assert.lengthOf(onStableChange.mock.calls, 1);

        // diff should contain all things changed during the transaction
        const diff = onStagingChange.mock.lastCall[0];  // first argument
        assert.instanceOf(diff, Rapid.Difference);
        assert.instanceOf(diff.changes, Map);
        assert.hasAllKeys(diff.changes, ['n-1', 'n-2']);
      });
    });


    describe('difference / #hasChanges / #changes', () => {
      it('returns the difference between base -> stable', () => {
        prepareTestHistory();

        assert.isTrue(_editor.hasChanges());

        const diff = _editor.difference();
        assert.instanceOf(diff, Rapid.Difference);
        assert.instanceOf(diff.changes, Map);
        assert.hasAllKeys(diff.changes, ['n-1', 'n2', 'n3']);

        const detail = _editor.changes();
        assert.isObject(detail);
        assert.hasAllKeys(detail, ['created', 'modified', 'deleted']);

        const stable = _editor.stable.graph;
        const base = _editor.base.graph;
        assert.strictEqual(detail.created[0], stable.entity('n-1'));
        assert.strictEqual(detail.modified[0], stable.entity('n2'));
        assert.strictEqual(detail.deleted[0], base.entity('n3'));
      });

      it('changes(action) leaves the stable graph as it was', () => {
        prepareTestHistory();
        const stable = _editor.stable.graph;
        const n1 = stable.entity('n1');

        const detail = _editor.changes(graph => graph.remove(graph.entity('n1')).commit());
        assert.include(detail.deleted.map(e => e.id), 'n1');
        assert.strictEqual(_editor.stable.graph, stable);
        assert.strictEqual(stable.hasEntity('n1'), n1);
        assert.notInclude(_editor.changes().deleted.map(e => e.id), 'n1');
      });
    });


    describe('toIntroGraph', () => {
      it('leaves the live node locs and relation members as they were', () => {
        const n1 = new Rapid.OsmNode(context, { id: 'n1', loc: [0.123456789, 0.987654321] });
        _editor.merge([n1]);
        const n_1 = new Rapid.OsmNode(context, { id: 'n-1', loc: [1.123456789, 1.987654321] });
        const r_1 = new Rapid.OsmRelation(context, { id: 'r-1', members: [{ id: 'n-1', type: 'node', role: '' }] });
        _editor.perform(Rapid.actionAddEntity(n_1), Rapid.actionAddEntity(r_1));
        _editor.commit({ stringID: 'added n-1 and r-1' });

        const intro = JSON.parse(_editor.toIntroGraph()).dataIntroGraph;
        const relation = Object.values(intro).find(e => Array.isArray(e.members));
        assert.notStrictEqual(relation.members[0].id, 'n-1');   // renamed to a permanent ID in the output

        const graph = _editor.stable.graph;
        assert.deepEqual(graph.entity('n1').loc, [0.123456789, 0.987654321]);
        assert.deepEqual(graph.entity('n-1').loc, [1.123456789, 1.987654321]);
        assert.strictEqual(graph.entity('r-1').members[0].id, 'n-1');
      });
    });


    describe('hasWork', () => {
      it('is false when nothing was done', () => {
        assert.isFalse(_editor.hasWork());
      });

      it('is true when the graph changed', () => {
        _editor.perform(actionAddNode('n-1'));
        _editor.commit({ stringID: 'added a node' });
        assert.isTrue(_editor.hasChanges());
        assert.isTrue(_editor.hasWork());
      });

      it('is true for a kept edit with a type, even if the graph did not change', () => {
        _editor.perform(Rapid.actionNoop());
        _editor.commit({ type: 'test_ignore', stringID: 'ignored a feature' });
        assert.isFalse(_editor.hasChanges());
        assert.isTrue(_editor.hasWork());
      });

      it('is false once that edit is undone', () => {
        _editor.perform(Rapid.actionNoop());
        _editor.commit({ type: 'test_ignore', stringID: 'ignored a feature' });
        _editor.undo();
        assert.isFalse(_editor.hasWork());
      });
    });


    describe('toJSON', () => {
      it('doesn\'t generate unsaveable changes', () => {
        _editor.perform(actionAddNode('n-1'));
        _editor.commit({ stringID: 'added n-1', selectionAfter: ['n-1'] });
        _editor.perform(Rapid.actionDeleteNode('n-1'));
        _editor.commit({ stringID: 'deleted n-1', selectionAfter: []});

        assert.isUndefined(_editor.toJSON());
      });

      it('generates v4 JSON', () => {
        prepareTestHistory();

        const node_1_json = { id: 'n-1' };  // without `visible: true`
        const node1_json = { id: 'n1' };
        const node2_json = { id: 'n2' };
        const node3_json = { id: 'n3' };
        const node2upd = _editor.stable.graph.entity('n2');
        const node2upd_json = { id: 'n2', tags: { natural: 'tree' }, v: node2upd.v };

        const json = JSON.parse(_editor.toJSON());
        assert.strictEqual(json.version, 4);
        assert.notProperty(json, 'baseEntities');
        assert.deepEqual(json.baseVersions, {});   // these test nodes have no OSM versions

        // edited entities
        assert.deepInclude(json.entities, node_1_json);     // n-1 was added
        assert.deepInclude(json.entities, node2upd_json);   // n2 was updated
        assert.notDeepInclude(json.entities, node1_json);   // n1 was never updated
        assert.notDeepInclude(json.entities, node2_json);   // n2 is in the base, not here
        assert.notDeepInclude(json.entities, node3_json);   // n3 is now deleted
      });

      it('saves the versions that edited entities, their child nodes and parent ways were edited from', () => {
        // Base graph:  w1 [n1, n2],  w2 [n4, n5],  n3,  n6 (no version)
        _editor.merge([
          new Rapid.OsmNode(context, { id: 'n1', version: 1, loc: [0, 0] }),
          new Rapid.OsmNode(context, { id: 'n2', version: 2, loc: [1, 0] }),
          new Rapid.OsmNode(context, { id: 'n3', version: 3, loc: [2, 0] }),
          new Rapid.OsmNode(context, { id: 'n4', version: 1, loc: [3, 0] }),
          new Rapid.OsmNode(context, { id: 'n5', version: 1, loc: [4, 0] }),
          new Rapid.OsmNode(context, { id: 'n6', loc: [5, 0] }),
          new Rapid.OsmWay(context, { id: 'w1', version: 4, nodes: ['n1', 'n2'] }),
          new Rapid.OsmWay(context, { id: 'w2', version: 1, nodes: ['n4', 'n5'] })
        ]);

        _editor.perform(Rapid.actionChangeTags('n2', { natural: 'tree' }));
        _editor.commit({ stringID: 'updated n2' });
        _editor.perform(Rapid.actionDeleteNode('n3'));
        _editor.commit({ stringID: 'deleted n3' });
        _editor.perform(Rapid.actionChangeTags('n6', { natural: 'tree' }));
        _editor.commit({ stringID: 'updated n6' });
        _editor.perform(actionAddNode('n-1'));
        _editor.commit({ stringID: 'added n-1' });

        const backup = _editor.toBackup();
        // n2 and n3 were edited, w1 is n2's parent way, and n1 is w1's other child node.
        // n6 has no version, n-1 is new, and w2, n4 and n5 weren't touched.
        assert.deepEqual(backup.baseVersions, { n1: 1, n2: 2, n3: 3, w1: 4 });
        assert.deepInclude(backup.entities, { id: 'n2', version: 2, loc: [1, 0], tags: { natural: 'tree' }, v: _editor.stable.graph.entity('n2').v });
      });
    });


    describe('fromJSONAsync', () => {
      it('restores from v3 JSON (creation)', () => {
        const json = {
          version: 3,
          entities: [{ id: 'n-1', loc: [1, 2], v: 0 }],
          baseEntities: [],
          stack: [
            { },
            { modified: ['n-1v0'], imageryUsed: ['Bing'], annotation: 'Added a point.' }
          ],
          nextIDs: { node: 2, way: 1, relation: 1 },
          index: 1
        };
        return _editor.fromJSONAsync(JSON.stringify(json))
          .then(() => {
            const restored = _editor.staging.graph.entity('n-1');
            assert.instanceOf(restored, Rapid.OsmNode);
            assert.strictEqual(restored.id, 'n-1');
            assert.deepEqual(restored.loc, [1, 2]);
            assert.strictEqual(restored.v, 0);
            assert.strictEqual(_editor.getUndoEdit().label, 'Added a point.');
            assert.include(_editor.sourcesUsed().imagery, 'Bing');
            assert.lengthOf(_editor.difference().created(), 1);
            assert.deepInclude(context.sequences, { node: 2, way: 1, relation: 1 });
          });
      });

      it('restores from v3 JSON (modification)', () => {
        const json = {
          version: 3,
          entities: [{ loc: [2, 3], id: 'n1', v: 1 }],
          baseEntities: [{ loc: [1, 2], id: 'n1' }],
          stack: [
            { },
            { modified: ['n1v1'], imageryUsed: ['Bing'], annotation: 'Moved a point.' }
          ],
          nextIDs: { node: 2, way: 1, relation: 1 },
          index: 1
        };
        return _editor.fromJSONAsync(JSON.stringify(json))
          .then(() => {
            const restored = _editor.staging.graph.entity('n1');
            assert.instanceOf(restored, Rapid.OsmNode);
            assert.strictEqual(restored.id, 'n1');
            assert.deepEqual(restored.loc, [2, 3]);
            assert.strictEqual(restored.v, 1);
            assert.strictEqual(_editor.getUndoEdit().label, 'Moved a point.');
            assert.include(_editor.sourcesUsed().imagery, 'Bing');
            assert.lengthOf(_editor.difference().modified(), 1);
            assert.deepInclude(context.sequences, { node: 2, way: 1, relation: 1 });
          });
      });

      it('restores from v3 JSON (deletion)', () => {
        const json = {
          version: 3,
          entities: [],
          baseEntities: [{ loc: [1, 2], id: 'n1' }],
          stack: [
            { },
            { deleted: ['n1'], imageryUsed: ['Bing'], annotation: 'Deleted a point.' }
          ],
          nextIDs: { node: 1, way: 2, relation: 3 },
          index: 1
        };
        context.sequences = {};   // a new page
        return _editor.fromJSONAsync(JSON.stringify(json))
          .then(() => {
            assert.isUndefined(_editor.staging.graph.hasEntity('n1'));
            assert.strictEqual(_editor.getUndoEdit().label, 'Deleted a point.');
            assert.include(_editor.sourcesUsed().imagery, 'Bing');
            assert.lengthOf(_editor.difference().deleted(), 1);
            assert.deepInclude(context.sequences, { node: 1, way: 2, relation: 3 });
          });
      });

      it('converts legacy negative nextIDs to positive nextIDs', () => {
        const json = {
          version: 3,
          entities: [{ id: 'n-1', loc: [1, 2], v: 0 }],
          baseEntities: [],
          stack: [
            { },
            { modified: ['n-1v0'], imageryUsed: ['Bing'], annotation: 'Added a point.' }
          ],
          nextIDs: { node: -2, way: -1, relation: -1 },
          index: 1
        };
        context.sequences = {};   // a new page
        return _editor.fromJSONAsync(JSON.stringify(json))
          .then(() => {
            assert.deepInclude(context.sequences, { node: 2, way: 1, relation: 1 });
          });
      });

      it('never moves a counter backward', () => {
        const json = {
          version: 3,
          entities: [{ id: 'n-1', loc: [1, 2], v: 0 }],
          baseEntities: [],
          stack: [
            { },
            { modified: ['n-1v0'], annotation: 'Added a point.' }
          ],
          nextIDs: { node: 2, v: 5, graph: 3 },
          index: 1
        };
        context.sequences = { node: 1, v: 900, graph: 40 };   // this page has counted further already
        return _editor.fromJSONAsync(JSON.stringify(json))
          .then(() => {
            assert.strictEqual(context.sequences.node, 2);   // up to the restored entities
            assert.isAtLeast(context.sequences.v, 900);
            assert.isAtLeast(context.sequences.graph, 40);
          });
      });
    });


    describe('toBackup / #fromBackupAsync', () => {
      it('toBackup returns the structured object that toJSON stringifies', () => {
        prepareTestHistory();

        const backup = _editor.toBackup();
        assert.isObject(backup);
        assert.strictEqual(backup.version, 4);
        // The structured object must match the parsed JSON string exactly.
        assert.deepEqual(backup, JSON.parse(_editor.toJSON()));
      });

      it('toBackup leaves the live node locs as they were', () => {
        const node = new Rapid.OsmNode(context, { id: 'n-1', loc: [0.123456789012, 0.987654321098] });
        _editor.perform(Rapid.actionAddEntity(node));
        _editor.commit({ stringID: 'added n-1' });

        const backup = _editor.toBackup();
        assert.deepInclude(backup.entities.find(e => e.id === 'n-1'), { loc: [0.1234568, 0.9876543] });
        assert.deepEqual(_editor.stable.graph.entity('n-1').loc, [0.123456789012, 0.987654321098]);
      });

      it('toBackup returns undefined when there are no changes', () => {
        assert.isUndefined(_editor.toBackup());
      });

      it('toBackup leaves out the redo part of the history', () => {
        _editor.perform(actionAddNode('n-1'));
        _editor.commit({ stringID: 'added n-1', selectionAfter: ['n-1'] });
        _editor.perform(actionAddNode('n-2'));
        _editor.commit({ stringID: 'added n-2', selectionAfter: ['n-2'] });
        _editor.undo();   // n-2 is only in the redo part now

        const backup = _editor.toBackup();
        assert.lengthOf(backup.stack, 2);   // the base edit, and adding n-1
        assert.strictEqual(backup.index, 1);
        assert.deepEqual(backup.stack.map(item => item.props?.stringID), [undefined, 'added n-1']);
        assert.isFalse(backup.entities.some(entity => entity.id === 'n-2'));
      });

      it('fromBackupAsync restores directly from a structured object (no JSON string)', () => {
        const backup = {
          version: 3,
          entities: [{ id: 'n-1', loc: [1, 2], v: 0 }],
          baseEntities: [],
          stack: [
            { },
            { modified: ['n-1v0'], annotation: 'Added a point.' }
          ],
          nextIDs: { node: 2 },
          index: 1
        };
        return _editor.fromBackupAsync(backup)
          .then(() => {
            const restored = _editor.staging.graph.entity('n-1');
            assert.instanceOf(restored, Rapid.OsmNode);
            assert.deepEqual(restored.loc, [1, 2]);
          });
      });

      it('saves in each item only what its edit changed against the edit before it', () => {
        _editor.perform(actionAddNode('n-1'));
        _editor.commit({ stringID: 'added n-1' });
        _editor.perform(actionAddNode('n-2'));
        _editor.commit({ stringID: 'added n-2' });
        _editor.perform(Rapid.actionChangeTags('n-1', { natural: 'tree' }));
        _editor.commit({ stringID: 'updated n-1' });

        const graphs = _editor._history.map(edit => edit.graph);
        const backup = _editor.toBackup();
        assert.deepEqual(backup.stack[1].modified, [graphs[1].entity('n-1').key]);
        assert.deepEqual(backup.stack[2].modified, [graphs[2].entity('n-2').key]);
        assert.deepEqual(backup.stack[3].modified, [graphs[3].entity('n-1').key]);
        assert.lengthOf(backup.entities, 3);
      });

      it('saves and restores an edit that puts an entity back as it is in base', () => {
        const n1 = new Rapid.OsmNode(context, { id: 'n1', loc: [0, 0] });
        _editor.merge([n1]);
        _editor.perform(Rapid.actionChangeTags('n1', { natural: 'tree' }));
        _editor.commit({ stringID: 'updated n1' });
        _editor.perform(actionAddNode('n-1'));
        _editor.commit({ stringID: 'added n-1' });
        _editor.perform(Rapid.actionRevert('n1'));
        _editor.commit({ stringID: 'reverted n1' });

        const backup = _editor.toBackup();
        assert.deepEqual(backup.stack[3].reverted, ['n1']);

        const restored = new Rapid.EditSystem(context);
        return restored.initAsync()
          .then(() => restored.merge([n1]))
          .then(() => restored.fromBackupAsync(backup))
          .then(() => {
            assert.isFalse(restored.stable.graph.isLocal('n1'));
            assert.deepEqual(restored.stable.graph.entity('n1').tags, {});
            assert.deepEqual([...restored.difference().changes.keys()], ['n-1']);
            restored.undo();
            assert.deepEqual(restored.stable.graph.entity('n1').tags, { natural: 'tree' });
          });
      });

      it('copies each edit\'s entities once, however many backups are made', () => {
        _editor.perform(actionAddNode('n-1'));
        _editor.commit({ stringID: 'added n-1' });
        const backup1 = _editor.toBackup();
        _editor.perform(actionAddNode('n-2'));
        _editor.commit({ stringID: 'added n-2' });
        const backup2 = _editor.toBackup();

        const copy1 = backup1.entities.find(e => e.id === 'n-1');
        const copy2 = backup2.entities.find(e => e.id === 'n-1');
        assert.strictEqual(copy2, copy1);
      });

      it('saves the edits again after a merge restores a node the user deleted (iD#2085)', () => {
        _editor.merge([new Rapid.OsmNode(context, { id: 'n1', loc: [0, 0] })]);
        _editor.perform(Rapid.actionDeleteNode('n1'));
        _editor.commit({ stringID: 'deleted n1' });
        _editor.perform(actionAddNode('n-1'));
        _editor.commit({ stringID: 'added n-1' });
        assert.deepEqual(_editor.toBackup().stack[1].deleted, ['n1']);

        // A downloaded way uses n1, so it comes back in every edit
        _editor.merge([
          new Rapid.OsmNode(context, { id: 'n2', loc: [1, 0] }),
          new Rapid.OsmWay(context, { id: 'w1', nodes: ['n1', 'n2'] })
        ]);
        assert.isOk(_editor.stable.graph.hasEntity('n1'));
        assert.notProperty(_editor.toBackup().stack[1], 'deleted');
      });

      it('fromBackupAsync throws on an unsupported backup version', () => {
        assert.throws(() => _editor.fromBackupAsync({ version: 2 }), /version 2 not supported/i);
      });

      it('backs up a session with only typed edits that change nothing in the graph', () => {
        _editor.perform(Rapid.actionNoop());
        _editor.commit({ type: 'test_ignore', stringID: 'ignored a feature', testID: 'abc' });

        const backup = _editor.toBackup();
        assert.isObject(backup);
        assert.strictEqual(backup.stack[1].props.type, 'test_ignore');
        assert.strictEqual(backup.stack[1].props.testID, 'abc');
      });

      it('saves each edit\'s props and restores them as they were', () => {
        _editor.perform(actionAddNode('n-1'));
        _editor.commit({
          type: 'test_edit',
          stringID: 'added a node',
          stringParams: { n: 1 },
          selectionAfter: ['n-1'],
          sources: { data: ['Some dataset'] },
          testID: 'abc'
        });
        const props = structuredClone(_editor.stable.props);
        const backup = _editor.toBackup();

        const restored = new Rapid.EditSystem(context);
        return restored.initAsync()
          .then(() => restored.fromBackupAsync(backup))
          .then(() => {
            assert.deepEqual(restored.stable.props, props);
            assert.isTrue(restored.getUndoEdit().isLabeled({ stringID: 'added a node', stringParams: { n: 1 } }));
            assert.isTrue(restored.hasWork());
          });
      });

      it('restores a v3 object annotation (Rapid edits) as props', () => {
        const backup = {
          version: 3,
          entities: [],
          baseEntities: [],
          stack: [
            { },
            {
              annotation: { type: 'rapid_ignore_feature', description: 'Ignored a feature.', ignoreID: 'd1' },
              selectedIDs: ['n1'],
              dataUsed: ['Some dataset']
            }
          ],
          nextIDs: {},
          index: 1
        };
        return _editor.fromBackupAsync(backup)
          .then(() => {
            const props = _editor.stable.props;
            assert.strictEqual(props.type, 'rapid_ignore_feature');
            assert.strictEqual(props.ignoreID, 'd1');
            assert.strictEqual(props.annotation, 'Ignored a feature.');
            assert.notProperty(props, 'description');
            assert.deepEqual(props.selectionAfter, ['n1']);
            assert.deepEqual(props.sources.data, ['Some dataset']);
            assert.strictEqual(_editor.getUndoEdit().label, 'Ignored a feature.');
            assert.isTrue(_editor.hasWork());
          });
      });

      it('restores edit props that have `selectedIDs` as a selection', () => {
        const backup = {
          version: 3,
          entities: [],
          baseEntities: [],
          stack: [
            { },
            { props: { stringID: 'added a node', selectedIDs: ['n1'] } }
          ],
          nextIDs: {},
          index: 1
        };
        return _editor.fromBackupAsync(backup)
          .then(() => {
            const props = _editor.stable.props;
            assert.deepEqual(props.selectionAfter, ['n1']);
            assert.notProperty(props, 'selectedIDs');
          });
      });

      it('flattens a selection grouped by layer into data IDs', () => {
        const backup = {
          version: 3,
          entities: [],
          baseEntities: [],
          stack: [
            { },
            { props: { stringID: 'accepted a feature', selection: { osm: ['n1'] }, selectionBefore: { rapid: ['ds:d1'], osm: ['w1'] } } }
          ],
          nextIDs: {},
          index: 1
        };
        return _editor.fromBackupAsync(backup)
          .then(() => {
            const props = _editor.stable.props;
            assert.deepEqual(props.selectionAfter, ['n1']);
            assert.sameMembers(props.selectionBefore, ['ds:d1', 'w1']);
          });
      });

      it('restores `selection` as `selectionAfter` (its name until November 2026)', () => {
        const backup = {
          version: 4,
          entities: [],
          baseVersions: {},
          stack: [
            { },
            { props: { stringID: 'added a node', selection: ['n1'], selectionBefore: ['w1'] } }
          ],
          nextIDs: {},
          index: 1
        };
        return _editor.fromBackupAsync(backup)
          .then(() => {
            const props = _editor.stable.props;
            assert.deepEqual(props.selectionAfter, ['n1']);
            assert.deepEqual(props.selectionBefore, ['w1']);
            assert.notProperty(props, 'selection');
          });
      });

      it('drops data IDs that came from a counter, which name other data after a reload', () => {
        const backup = {
          version: 3,
          entities: [],
          baseEntities: [],
          stack: [
            { },
            { props: { stringID: 'accepted a feature', selection: ['n1', 'overture-buildings:geojson-12'], selectionBefore: ['overture-buildings:geojson-12'] } }
          ],
          nextIDs: {},
          index: 1
        };
        return _editor.fromBackupAsync(backup)
          .then(() => {
            const props = _editor.stable.props;
            assert.deepEqual(props.selectionAfter, ['n1']);
            assert.deepEqual(props.selectionBefore, []);
          });
      });
    });


    describe('restoring base entities from the OSM API', () => {
      // A fake OSM service. `elements` are what the API has, by id and version, with `current: true`
      // on the current version. Like the real one, it leaves out versions it can't find.
      let _calls;
      function useOsm(elements, fail = false) {
        _calls = [];
        context.services.osm = {
          loadEntityVersionsAsync: (versions) => {
            _calls.push([...versions]);
            if (fail) return Promise.reject(new Error('offline'));

            const results = [];
            for (const [entityID, version] of versions) {
              const found = elements.find(e => e.id === entityID && (version === undefined ? e.current : e.version === version));
              if (found) {
                const props = { ...found };
                delete props.current;
                results.push(props);
              }
            }
            return Promise.resolve(results);
          }
        };
      }

      afterEach(() => {
        delete context.services.osm;
      });

      it('fetches the versions the edits were made from, all at once', () => {
        useOsm([
          { type: 'node', id: 'n1', version: 1, visible: true, loc: [0, 0], tags: {} },
          { type: 'node', id: 'n2', version: 1, visible: true, loc: [1, 0], tags: {} },
          { type: 'way', id: 'w1', version: 2, visible: true, nodes: ['n1', 'n2'], tags: { highway: 'path' } }
        ]);
        const backup = {
          version: 4,
          entities: [{ id: 'n1', version: 1, loc: [0, 1], v: 1 }],
          baseVersions: { n1: 1, n2: 1, w1: 2 },
          stack: [ {}, { modified: ['n1v1'], props: { stringID: 'moved a node' } } ],
          nextIDs: {},
          index: 1
        };
        return _editor.fromBackupAsync(backup)
          .then(() => {
            assert.deepEqual(_calls, [ [['n1', 1], ['n2', 1], ['w1', 2]] ]);
            const base = _editor.base.graph;
            assert.deepEqual(base.entity('n1').loc, [0, 0]);
            assert.deepEqual(base.entity('w1').nodes, ['n1', 'n2']);
            const graph = _editor.stable.graph;
            assert.deepEqual(graph.entity('n1').loc, [0, 1]);
            assert.deepEqual(graph.childNodes(graph.entity('w1')).map(n => n.id), ['n1', 'n2']);
            assert.isTrue(_editor.hasChanges());
          });
      });

      it('falls back to the current version, or to the version before it was deleted', () => {
        useOsm([
          { type: 'node', id: 'n1', version: 5, visible: true, loc: [0, 0], tags: {}, current: true },   // v3 is redacted
          { type: 'node', id: 'n2', version: 4, visible: false, current: true },                     // deleted in v4
          { type: 'node', id: 'n2', version: 3, visible: true, loc: [1, 0], tags: {} }
        ]);                                                                                          // n3 can't be found at all
        const backup = {
          version: 4,
          entities: [{ id: 'n-1', loc: [1, 2], v: 0 }],
          baseVersions: { n1: 3, n2: 2, n3: 1 },
          stack: [ {}, { modified: ['n-1v0'], props: { stringID: 'added a node' } } ],
          nextIDs: {},
          index: 1
        };
        return _editor.fromBackupAsync(backup)
          .then(leftOutIDs => {
            assert.deepEqual(leftOutIDs, []);   // none of them were edited
            assert.deepEqual(_calls, [
              [['n1', 3], ['n2', 2], ['n3', 1]],
              [['n1', undefined], ['n2', undefined], ['n3', undefined]],
              [['n2', 3]]
            ]);
            const base = _editor.base.graph;
            assert.strictEqual(base.entity('n1').version, 5);
            assert.strictEqual(base.entity('n2').version, 3);
            assert.isUndefined(base.hasEntity('n3'));
            assert.isOk(_editor.stable.graph.hasEntity('n-1'));
          });
      });

      it('leaves out the edits to an entity whose version was redacted, and keeps the others', () => {
        useOsm([
          { type: 'node', id: 'n1', version: 2, visible: true, loc: [0, 0], tags: { amenity: 'cafe', cuisine: 'pizza' }, current: true },   // v1 is redacted
          { type: 'node', id: 'n2', version: 1, visible: true, loc: [1, 0], tags: {}, current: true }
        ]);
        const backup = {
          version: 4,
          entities: [
            { id: 'n1', version: 1, loc: [0, 0], tags: { amenity: 'cafe', name: 'Copied Cafe' }, v: 1 },
            { id: 'n2', version: 1, loc: [1, 1], v: 1 }
          ],
          baseVersions: { n1: 1, n2: 1 },
          stack: [ {}, { modified: ['n1v1'], props: { stringID: 'changed the name' } }, { modified: ['n2v1'], props: { stringID: 'moved a node' } } ],
          nextIDs: {},
          index: 2
        };
        return _editor.fromBackupAsync(backup)
          .then(leftOutIDs => {
            assert.deepEqual(leftOutIDs, ['n1']);
            const graph = _editor.stable.graph;
            assert.strictEqual(graph.entity('n1').version, 2);
            assert.deepEqual(graph.entity('n1').tags, { amenity: 'cafe', cuisine: 'pizza' });
            assert.deepEqual(graph.entity('n2').loc, [1, 1]);   // not redacted, so the move is kept
            assert.lengthOf(_editor.history, 3);
            assert.deepEqual(_editor.changes().modified.map(entity => entity.id), ['n2']);
          });
      });

      it('puts back a way whose version was redacted, with the child nodes it has now', () => {
        useOsm([
          { type: 'node', id: 'n1', version: 1, visible: true, loc: [0, 0], tags: {}, current: true },
          { type: 'node', id: 'n2', version: 1, visible: true, loc: [2, 0], tags: {}, current: true },
          { type: 'node', id: 'n3', version: 1, visible: true, loc: [1, 0], tags: {}, current: true },   // added since
          { type: 'way', id: 'w1', version: 2, visible: true, nodes: ['n1', 'n3', 'n2'], tags: { highway: 'path' }, current: true }   // v1 is redacted
        ]);
        const backup = {
          version: 4,
          entities: [],
          baseVersions: { n1: 1, n2: 1, w1: 1 },
          stack: [ {}, { deleted: ['w1', 'n1', 'n2'], props: { stringID: 'deleted a way' } } ],
          nextIDs: {},
          index: 1
        };
        return _editor.fromBackupAsync(backup)
          .then(leftOutIDs => {
            assert.sameMembers(leftOutIDs, ['w1', 'n1', 'n2']);
            assert.deepEqual(_calls, [
              [['n1', 1], ['n2', 1], ['w1', 1]],
              [['w1', undefined]],
              [['n3', undefined]]
            ]);
            const graph = _editor.stable.graph;
            assert.deepEqual(graph.childNodes(graph.entity('w1')).map(n => n.id), ['n1', 'n3', 'n2']);
            assert.isFalse(_editor.hasChanges());
          });
      });

      it('rejects if the OSM API can\'t be reached, leaving the history empty', () => {
        useOsm([], true);
        const backup = {
          version: 4,
          entities: [{ id: 'n1', version: 1, loc: [0, 1], v: 1 }],
          baseVersions: { n1: 1 },
          stack: [ {}, { modified: ['n1v1'], props: { stringID: 'moved a node' } } ],
          nextIDs: {},
          index: 1
        };
        return _editor.fromBackupAsync(backup)
          .then(() => assert.fail('Promise was fulfilled but should have been rejected'))
          .catch(err => {
            assert.match(err.message, /offline/);
            assert.lengthOf(_editor.history, 1);
            assert.strictEqual(_editor.index, 0);
          });
      });

      it('fetches the child nodes a v3 backup is missing, at their current version', () => {
        useOsm([
          { type: 'node', id: 'n2', version: 7, visible: true, loc: [1, 0], tags: {}, current: true }
        ]);
        const backup = {
          version: 3,
          entities: [{ id: 'w1', nodes: ['n1', 'n2'], tags: { highway: 'path' }, v: 1 }],
          baseEntities: [{ id: 'n1', loc: [0, 0] }, { id: 'w1', nodes: ['n1', 'n2'] }],
          stack: [ {}, { modified: ['w1v1'], annotation: 'Changed the tags.' } ],
          nextIDs: {},
          index: 1
        };
        return _editor.fromBackupAsync(backup)
          .then(() => {
            assert.deepEqual(_calls, [ [['n2', undefined]] ]);
            assert.strictEqual(_editor.base.graph.entity('n2').version, 7);
            const graph = _editor.stable.graph;
            assert.deepEqual(graph.childNodes(graph.entity('w1')).map(n => n.id), ['n1', 'n2']);
          });
      });
    });

  });
});
