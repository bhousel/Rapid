import { RopePath } from '../../../modules/pixi/lib/RopePath.ts';
import { geomLineSegments } from '../../../modules/geo/geom.ts';


describe('RopePath', () => {
  const box = (minX, minY, maxX, maxY) => ({ minX, minY, maxX, maxY });

  it('puts its steps where `geomLineSegments` has them, around corners too', () => {
    const coords = [[0, 0], [25, 0], [25, 0], [25, 3], [25, 48], [-40, 90]];
    const path = new RopePath(coords, 10, 4);
    const expected = geomLineSegments(coords, 10).flatMap(s => s.coords.map(coord => ({ coord: coord, angle: s.angle })));

    assert.strictEqual(path.numSteps, expected.length);
    for (let i = 0; i < expected.length; i++) {
      const step = path.at(i + 1);
      assert.closeTo(step.coord[0], expected[i].coord[0], 1e-6);
      assert.closeTo(step.coord[1], expected[i].coord[1], 1e-6);
      assert.closeTo(step.angle, expected[i].angle, 1e-6);
    }
  });

  it('gives the whole path as one run when there\'s no box', () => {
    const path = new RopePath([[0, 0], [95, 0]], 10, 4);
    assert.deepEqual(path.pendingRuns(null), [{ first: 1, last: 9 }]);
  });

  it('gives the stretches that reach into the box, whole', () => {
    const path = new RopePath([[0, 0], [1e7, 0]], 10, 4);
    // Steps 101 to 110 are in the box. The stretches are 97 to 100, 101 to 104, …, 109 to 112.
    assert.deepEqual(path.pendingRuns(box(1005, -5, 1105, 5)), [{ first: 101, last: 112 }]);
    assert.deepEqual(path.pendingRuns(box(1005, 5, 1105, 15)), []);
  });

  it('gives a run for each time that the path comes through the box', () => {
    const path = new RopePath([[0, 0], [1000, 0], [1000, 20], [0, 20]], 10, 4);
    const runs = path.pendingRuns(box(-5, -5, 100, 25));
    assert.deepEqual(runs, [{ first: 1, last: 12 }, { first: 189, last: 202 }]);
  });

  it('leaves out what was looked at, until nothing is left', () => {
    const path = new RopePath([[0, 0], [205, 0]], 10, 4);     // 20 steps, 5 stretches
    for (const run of path.pendingRuns(box(85, -5, 115, 5))) {
      path.markDone(run);                                     // 9 to 12
    }
    assert.isFalse(path.isDone);
    assert.deepEqual(path.pendingRuns(box(85, -5, 115, 5)), []);

    const rest = path.pendingRuns(null);
    assert.deepEqual(rest, [{ first: 1, last: 8 }, { first: 13, last: 20 }]);
    rest.forEach(run => path.markDone(run));
    assert.isTrue(path.isDone);
  });

  it('has nothing to look at on a path that\'s shorter than a step', () => {
    for (const coords of [[], [[0, 0]], [[0, 0], [5, 0]], [[3, 3], [3, 3]]]) {
      const path = new RopePath(coords, 10, 4);
      assert.strictEqual(path.numSteps, 0);
      assert.isTrue(path.isDone);
      assert.deepEqual(path.pendingRuns(null), []);
    }
  });
});
