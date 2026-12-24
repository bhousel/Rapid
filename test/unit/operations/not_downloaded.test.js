import { beforeEach, describe, it } from 'bun:test';
import { assert } from 'chai';
import * as Rapid from '../../../modules/headless.js';
import { CircularizeOperation } from '../../../modules/operations/CircularizeOperation.ts';
import { DeleteOperation } from '../../../modules/operations/DeleteOperation.ts';
import { DisconnectOperation } from '../../../modules/operations/DisconnectOperation.ts';
import { MoveOperation } from '../../../modules/operations/MoveOperation.ts';
import { OrthogonalizeOperation } from '../../../modules/operations/OrthogonalizeOperation.ts';
import { ReflectOperation } from '../../../modules/operations/ReflectOperation.ts';
import { RotateOperation } from '../../../modules/operations/RotateOperation.ts';
import { StraightenOperation } from '../../../modules/operations/StraightenOperation.ts';


// An operation that could break what a feature connects to is off where the map isn't all there:
// where the data of a tile hasn't been merged into the editor yet. That's later than when the
// tile's request completes (see `EditSystem.isDataMergedAtLoc`).
describe('operations are disabled where the OSM data is not merged yet', () => {
  let context, editor, asked;

  // A tile around the test data (lon 0 to 0.003, lat 0 to 0.001), in world coordinates
  function tile() {
    const min = Rapid.sdk.projWgs84ToWorld([-0.001, 0.002]);   // (y grows southwards)
    const max = Rapid.sdk.projWgs84ToWorld([0.004, -0.001]);
    return { id: 'tile-a', worldExtent: new Rapid.sdk.Extent(min, max) };
  }

  beforeEach(async () => {
    context = new Rapid.MockContext();
    editor = new Rapid.EditSystem(context);
    const noop = () => {};
    context.systems = {
      editor: editor,
      l10n: { t: id => id, displayLabel: () => '', displayName: () => '', isRTL: () => false, initAsync: () => Promise.resolve(), on: noop },
      map: { centerEase: noop },
      rapid: { isPoweruserFeatureEnabled: () => true },   // (large edits allowed: this isn't about how much is in view)
      spatial: new Rapid.SpatialSystem(context),
      storage: new Rapid.MockSystem(context)
    };
    context.services = { osm: { getTileAtLoc: () => ({ id: 'tile-a' }) } };   // there is a service to download from
    context.hasHiddenConnections = () => false;
    asked = [];
    context.loadTileAtLoc = loc => asked.push(loc);
    await editor.initAsync();
    await editor.startAsync();

    // A closed way (a building that isn't square) and a bent line that shares a node with it, already in OSM
    editor.merge([
      new Rapid.OsmNode(context, { id: 'n1', loc: [0, 0], version: 1 }),
      new Rapid.OsmNode(context, { id: 'n2', loc: [0.001, 0], version: 1 }),
      new Rapid.OsmNode(context, { id: 'n3', loc: [0.0013, 0.001], version: 1 }),
      new Rapid.OsmNode(context, { id: 'n4', loc: [0, 0.0008], version: 1 }),
      new Rapid.OsmNode(context, { id: 'n5', loc: [0.002, 0.0001], version: 1 }),
      new Rapid.OsmNode(context, { id: 'n6', loc: [0.003, 0], version: 1 }),
      new Rapid.OsmWay(context, { id: 'w1', nodes: ['n1', 'n2', 'n3', 'n4', 'n1'], tags: { building: 'yes' }, version: 1 }),
      new Rapid.OsmWay(context, { id: 'w2', nodes: ['n2', 'n5', 'n6'], tags: { highway: 'path' }, version: 1 })
    ]);
  });

  const operations = [
    ['circularize', () => new CircularizeOperation(context, ['w1'])],
    ['delete', () => new DeleteOperation(context, ['w1'])],
    ['disconnect', () => new DisconnectOperation(context, ['w2'])],
    ['move', () => new MoveOperation(context, ['w1'])],
    ['orthogonalize', () => new OrthogonalizeOperation(context, ['w1'])],
    ['reflect', () => new ReflectOperation(context, ['w1'], 'long')],
    ['rotate', () => new RotateOperation(context, ['w1'])],
    ['straighten', () => new StraightenOperation(context, ['w2'])]
  ];

  operations.forEach(([name, make]) => {
    it(`${name}: not until the tile is merged, and the tile is asked for`, async () => {
      assert.strictEqual(make().disabled(), 'not_downloaded');
      assert.lengthOf(asked, 1, 'asked for the tile that\'s missing, once');

      await editor.mergeAsync([], tile());
      assert.notStrictEqual(make().disabled(), 'not_downloaded');
    });
  });
});
