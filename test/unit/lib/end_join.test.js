import { describe, it } from 'bun:test';
import { assert } from 'chai';
import { trimToJoins } from '../../../modules/lib/end_join.ts';


describe('trimToJoins', () => {
  // The shape of ODOT sidewalk `8023_1` in Albany, 1.4 m long: its end is already mapped, and the only
  // sample of it that's new is its first point.
  const line = [[0, 0], [0.06, 0.09], [0.25, 0.48], [0.44, 0.88], [0.59, 1.29]];
  const length = line.slice(1).reduce((sum, p, i) => sum + Math.hypot(p[0] - line[i][0], p[1] - line[i][1]), 0);

  it('adds no point for a sample that is at the other end of the line', () => {
    const join = { wayID: 'w1', nodeID: 'n1', coord: [-0.58, 2.2] };   // past the end, so nothing is trimmed for it
    const fromEnd = trimToJoins(line, { endJoin: join, endTrim: length });
    assert.deepEqual(fromEnd, [line[0], line.at(-1)]);

    const reversed = [...line].reverse();
    const fromStart = trimToJoins(reversed, { startJoin: join, startTrim: length });
    assert.deepEqual(fromStart, [reversed[0], reversed.at(-1)]);
  });

  it('adds a point at the first new sample, where it leaves out points before it', () => {
    const join = { wayID: 'w1', nodeID: 'n1', coord: [-0.58, 2.2] };
    const trimmed = trimToJoins(line, { endJoin: join, endTrim: length / 2 });
    assert.lengthOf(trimmed, 5);
    assert.deepEqual(trimmed.slice(0, 3), line.slice(0, 3));
    assert.closeTo(Math.hypot(trimmed[3][0] - 0.33, trimmed[3][1] - 0.65), 0, 0.02);   // halfway along the line
    assert.deepEqual(trimmed[4], line.at(-1));
  });
});
