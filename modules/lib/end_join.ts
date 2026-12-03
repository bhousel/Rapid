import { vecAngle, vecDot, vecLength, vecProject, vecSubtract } from '@rapid-sdk/math';

import type { Graph } from './Graph.ts';
import type { OsmWay } from '../data/OsmWay.ts';
import type { Segment } from '../data/types.ts';
import type { Vec2 } from '@rapid-sdk/math';

//
// What the end of a line joins: the node or the way that it stops at.
//
// Two things ask this, and they should get the same answer (see "Joining" in
// `design/conflation-system.md`, and "Validators as the thing that runs on accept" in
// `design/validation-system.md`):
// - The almost junction validator, for the end of a way: what it connects the end to. This is
//   what joins the ends of a line of a dataset when it's accepted, and what a mapper is asked about.
// - `ConflationSystem`, for the end of a line of a dataset before it's in any graph, only to tell
//   that a short line adds nothing (both its ends would join one node, or one segment).
//
// So this works on coordinates and a graph, and its caller says what the line is: where its end is,
// which way it's heading, and which ways it may join (`EndJoinQuery`).
// Coordinates are world coordinates throughout.
//

/** An end joins a node this close before it makes a new one, and a way's end this close is where ways meet, in meters. */
export const JOIN_SNAP_METERS = 1;
/** This close to an end of a line or a way is at it, in meters. */
export const END_AT_METERS = 0.1;


/** Where the end of a line should connect to an existing OSM way. */
export interface JoinPoint {
  /** The OSM way to connect to */
  wayID: EntityID;
  /** The run's endpoint projected onto that way, in world coordinates */
  coord: Vec2;
  /** An existing node within snapping distance of `coord`, if any (reuse it instead of adding one) */
  nodeID?: EntityID;
  /** When there is no `nodeID`: the segment of the way that `coord` is on (add a node there) */
  edge?: [EntityID, EntityID];
}


/**
 * What `findEndJoin` needs to know about the end of a line, and about what's around it.
 */
export interface EndJoinQuery {
  /** The graph that the ways around the end are in */
  graph: Graph;
  /** The end of the line */
  coord: Vec2;
  /** The direction that the line leaves in at this end, in radians (for its start: its heading there, turned around) */
  outward: number;
  /** The directions of the line's own segments at the end, in radians (see `waysAlongEnd`) */
  local: number[];
  /** A way within this many degrees of `local` heads the same way as the line */
  maxAngle: number;
  /** Whether the line is too short to have a direction worth comparing */
  isStub: boolean;
  /** Meters per world unit at this latitude */
  metersPerWorld: number;
  /** The way segments in a box around the end, as far as an end reaches */
  segments: Segment[];
  /** Returns how far the end may be from a way and still join it, in meters, or a negative number if it may not join that way */
  reachOf: (wayID: EntityID) => number;
  /** Returns a node's coordinate */
  coordOf: (nodeID: EntityID) => Vec2 | undefined;
  /** Returns the coordinates of a way's nodes, or `null` for a way that's closed or missing some (see `isPastEndOfWay`) */
  openWayCoordsOf: (wayID: EntityID) => Vec2[] | null;
  /** A node to leave out: the line's own end node, when the line is a way of the graph */
  ownNodeID?: EntityID;
}


/**
 * Returns how far to the side of a line a segment is: the distance from a point on the line to where
 * the segment crosses the perpendicular to the line through that point.
 * @param coord - The point on the line
 * @param heading - The line's direction there, in radians
 * @param a - One end of the segment
 * @param b - The other end of the segment
 * @return The distance, in the units of the coordinates, or `Infinity` if the segment doesn't cross the perpendicular
 */
export function distanceBeside(coord: Vec2, heading: number, a: Vec2, b: Vec2): number {
  const nx = -Math.sin(heading);   // the perpendicular's direction
  const ny = Math.cos(heading);
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const denom = nx * dy - ny * dx;
  if (Math.abs(denom) < 1e-15) return Infinity;   // the segment runs along the perpendicular, or has no length

  // `coord + s * n = a + t * (b - a)`: `t` is how far along the segment, `s` how far along the perpendicular
  const wx = a[0] - coord[0];
  const wy = a[1] - coord[1];
  const t = (ny * wx - nx * wy) / denom;
  if (t < -1e-9 || t > 1 + 1e-9) return Infinity;   // (a hair past an end counts, so a crossing at a node isn't lost between two segments)
  return Math.abs((wx * dy - wy * dx) / denom);
}


/**
 * Difference between two line headings, ignoring direction.
 * @param a - Heading in radians
 * @param b - Heading in radians
 * @return Difference in degrees, 0–90
 */
export function headingDiff(a: number, b: number): number {
  let d = Math.abs(a - b) % Math.PI;   // opposite directions count as the same heading
  if (d > Math.PI / 2) d = Math.PI - d;
  return d * 180 / Math.PI;
}


/**
 * Returns how far away a point is, for an end to join it: its distance in meters, counted for more
 * the further it is off the direction that the line leaves in there. Straight ahead it's the
 * distance itself, straight to the side twice that, and straight behind three times.
 * @param coord - The end of the line
 * @param outward - The direction that the line leaves in at the end, in radians
 * @param point - The point that the end may join
 * @param metersPerWorld - Meters per world unit at this latitude
 * @return The cost, in meters
 */
export function joinCost(coord: Vec2, outward: number, point: Vec2, metersPerWorld: number): number {
  const meters = vecLength(coord, point) * metersPerWorld;
  if (meters < 0.001) return 0;   // on the end itself: no direction to compare
  let off = Math.abs(vecAngle(coord, point) - outward) % (2 * Math.PI);
  if (off > Math.PI) off = 2 * Math.PI - off;
  return meters * (1 + off / (Math.PI / 2));
}


/**
 * Whether a point is past the end of a way, not beside it: the way's nearest point to it is its
 * first or last node, and the point is further past that node than it is off to the side.
 * A tolerance to the side of a way doesn't reach past the way's own end: if it did, whatever begins
 * where a way ends, as every piece of a network does, would have its first meters "already mapped"
 * (and a short piece all of it), by the piece before it.
 * - A point as far to the side as past the end still counts as beside the way, so a line offset
 *   from a way joins its end on a diagonal, not with a jog to the side. That also shares out the
 *   outside of a corner where two ways meet: every point there is beside one of them.
 * - A line that begins or ends on the way's end node only touches it there (`atLineEnd`). A point
 *   in the middle of a line that's on such a node is still beside the way: the line runs along it.
 * @param coords - The coordinates of the way's nodes (an open way)
 * @param coord - The point
 * @param atLineEnd - Whether the point is an end of the line that's asking
 * @param metersPerWorld - Meters per world unit at this latitude
 * @return `true` if the point is past an end of the way
 */
export function isPastEndOfWay(coords: Vec2[], coord: Vec2, atLineEnd: boolean, metersPerWorld: number): boolean {
  const closest = vecProject(coord, coords);
  if (!closest) return false;
  const n = coords.length;
  // (Within a millimeter: world coordinates are large, so a point on the node projects a hair off it.)
  const isAt = (c: Vec2) => vecLength(closest.point, c) * metersPerWorld < 0.001;
  const [a, b] = (closest.index === 1 && isAt(coords[0])) ? [coords[0], coords[1]]
    : (closest.index === n - 1 && isAt(coords[n - 1])) ? [coords[n - 1], coords[n - 2]]
    : [undefined, undefined];
  if (!a || !b) return false;

  // How far past the end node the point is, along the way's last segment, and how far to the side
  const ab = vecSubtract(a, b);
  const abLength = Math.sqrt(vecDot(ab, ab));
  const ap = vecSubtract(coord, a);
  const pastMeters = vecDot(ap, ab) / abLength * metersPerWorld;
  const sideMeters = Math.abs(ap[0] * ab[1] - ap[1] * ab[0]) / abLength * metersPerWorld;
  if (pastMeters > sideMeters) return true;

  return atLineEnd && vecLength(coord, a) * metersPerWorld <= END_AT_METERS;
}


/**
 * Finds where a point should connect to an existing OSM way: at the point straight across on the
 * way, or at a node of the way within snapping distance of that point.
 * @param wayID - The OSM way
 * @param coord - The point (the end of a line or of a run)
 * @param graph - The graph the way belongs to
 * @param coordOf - Returns a node's coordinate
 * @param metersPerWorld - Meters per world unit at this latitude
 * @return The join point, or `undefined` if the way can't be resolved
 */
export function joinPointOnWay(
  wayID: EntityID | undefined,
  coord: Vec2,
  graph: Graph,
  coordOf: (nodeID: EntityID) => Vec2 | undefined,
  metersPerWorld: number
): JoinPoint | undefined {
  if (!wayID) return undefined;
  const way = graph.hasEntity(wayID) as OsmWay | undefined;
  if (!way) return undefined;

  const nodeIDs = way.nodes.filter(nodeID => !!coordOf(nodeID));
  const points = nodeIDs.map(nodeID => coordOf(nodeID)!);
  const closest = vecProject(coord, points);
  if (!closest) return undefined;

  const join: JoinPoint = { wayID: wayID, coord: closest.point };

  // `closest.index` is the index of the end of the closest segment. Of its two nodes, the nearer one
  // within snapping distance (on a short segment, both can be).
  let snapMeters = JOIN_SNAP_METERS;
  for (const i of [closest.index - 1, closest.index]) {
    const nodeCoord = points[i];
    const meters = nodeCoord ? vecLength(nodeCoord, closest.point) * metersPerWorld : Infinity;
    if (meters <= snapMeters) {
      snapMeters = meters;
      join.nodeID = nodeIDs[i];
      join.coord = nodeCoord;
    }
  }
  if (!join.nodeID) {   // no node close enough, so a new one goes on this segment
    join.edge = [nodeIDs[closest.index - 1], nodeIDs[closest.index]];
  }
  return join;
}


/**
 * Returns the ways around the end of a line that run along the line there.
 *
 * An end joins what the line arrives at, not what it runs along. A line may end at something that
 * it isn't, and a line can also run beside something like that: a sidewalk drawn along a shared
 * path that OSM has as a `cycleway`. That sidewalk is new (nothing says it's the path), and its ends
 * are within reach of the path all the same. Joined there, each piece of it would be tied to the
 * path at both ends.
 * So an end doesn't join a way that runs along the line there: beside the end, within reach, and
 * heading the same way. (A line too short to have a direction is judged by distance only.)
 * A way that the line ends at the end of, or goes on from, doesn't run along it. Nor does a way
 * whose own end is within snapping distance of the line's end: that's where the two meet, also
 * when the line goes a step past that end, beside the way's first meter.
 * @param query - The end of the line, and what's around it
 * @return The IDs of the ways that run along the line at its end
 */
export function waysAlongEnd(query: EndJoinQuery): Set<EntityID> {
  const { coord, local, maxAngle, isStub, metersPerWorld, segments, reachOf, coordOf, openWayCoordsOf } = query;

  const along = new Set<EntityID>();
  for (const seg of segments) {
    const wayID = seg.wayID;
    if (along.has(wayID)) continue;

    const reach = reachOf(wayID);
    if (reach < 0) continue;

    const a = coordOf(seg.edge[0]);
    const b = coordOf(seg.edge[1]);
    if (!a || !b) continue;

    const wayCoords = openWayCoordsOf(wayID);
    if (wayCoords && isPastEndOfWay(wayCoords, coord, true, metersPerWorld)) continue;   // the line ends at the way's end, or goes on from it
    if (wayCoords && [wayCoords[0], wayCoords.at(-1)!].some(end => vecLength(coord, end) * metersPerWorld <= JOIN_SNAP_METERS)) continue;   // the two meet there

    if (isStub) {
      const around = (vecProject(coord, [a, b])?.distance ?? Infinity) * metersPerWorld;
      if (around <= reach) along.add(wayID);
    } else {
      const segmentAngle = vecAngle(a, b);
      const angle = Math.min(...local.map(dir => headingDiff(dir, segmentAngle)));
      const beside = Math.min(...local.map(dir => distanceBeside(coord, dir, a, b))) * metersPerWorld;
      if (beside <= reach && angle <= maxAngle) along.add(wayID);
    }
  }
  return along;
}


/**
 * Finds what the end of a line joins: a node or a way that it may join, within reach of the end,
 * at any angle.
 *
 * An existing node in reach is joined before a new one is made:
 * - Of the nodes in reach, the best is the nearest, where a node counts as further away the more
 *   it's off the way the end is heading (`joinCost`). So a node just ahead of the end is chosen
 *   before a junction that's further off to the side.
 * - A junction (a node of two or more OSM ways), or the end of a way within snapping distance, is
 *   where ways meet. If that's the best node, it's joined, even when a way is closer: a line that
 *   ends near where a crossing meets a sidewalk should connect there, not with a new node on the
 *   crossing beside it. And a line that ends where another line ends continues it.
 * - Any other node is only a vertex of one way. It's joined if it's about as near as the point
 *   straight across on the closest way (within snapping distance, by the same measure): the end
 *   isn't bent a few meters to the side to reach a vertex that says nothing about where ways meet.
 *   Otherwise the end joins a junction in reach, if there is one, or else that point straight across.
 *
 * A way that runs along the line at its end isn't joined (see `waysAlongEnd`).
 * @param query - The end of the line, and what's around it
 * @return Where the end joins, or `undefined` if there's nothing in reach that it may join
 */
export function findEndJoin(query: EndJoinQuery): JoinPoint | undefined {
  const { graph, coord, outward, metersPerWorld, segments, reachOf, coordOf, ownNodeID } = query;

  const along = waysAlongEnd(query);

  interface NodeChoice { join: JoinPoint; cost: number; isMeeting: boolean; }
  let bestNode: NodeChoice | undefined;      // of every node in reach
  let bestMeeting: NodeChoice | undefined;   // of the nodes where ways meet
  let bestWayID: EntityID | undefined;
  let bestDistance = Infinity;
  for (const seg of segments) {
    const reach = reachOf(seg.wayID);
    if (reach < 0) continue;
    if (along.has(seg.wayID)) continue;
    if (ownNodeID && seg.edge.includes(ownNodeID)) continue;   // the line's own last segment

    const a = coordOf(seg.edge[0]);
    const b = coordOf(seg.edge[1]);
    if (!a || !b) continue;

    // The segment's nodes
    for (const [nodeID, nodeCoord] of [[seg.edge[0], a], [seg.edge[1], b]] as const) {
      const distance = vecLength(coord, nodeCoord) * metersPerWorld;
      if (distance > reach) continue;
      const cost = joinCost(coord, outward, nodeCoord, metersPerWorld);
      if (bestNode && bestMeeting && cost >= bestNode.cost && cost >= bestMeeting.cost) continue;
      const node = graph.hasEntity(nodeID);
      if (!node) continue;
      const way = graph.hasEntity(seg.wayID) as OsmWay | undefined;
      const isWayEnd = !!way && !way.isClosed() && (way.first() === nodeID || way.last() === nodeID);
      const isJunction = graph.parentWays(node).length >= 2;
      const isMeeting = isJunction || (isWayEnd && distance <= JOIN_SNAP_METERS);

      const choice: NodeChoice = { join: { wayID: seg.wayID, coord: nodeCoord, nodeID: nodeID }, cost: cost, isMeeting: isMeeting };
      if (!bestNode || cost < bestNode.cost || (cost === bestNode.cost && isMeeting && !bestNode.isMeeting)) bestNode = choice;
      if (isMeeting && (!bestMeeting || cost < bestMeeting.cost)) bestMeeting = choice;
    }

    const distance = (vecProject(coord, [a, b])?.distance ?? Infinity) * metersPerWorld;
    if (distance >= bestDistance) continue;
    if (distance > reach) continue;

    bestDistance = distance;
    bestWayID = seg.wayID;
  }

  const across = joinPointOnWay(bestWayID, coord, graph, coordOf, metersPerWorld);
  if (!bestNode) return across;
  if (bestNode.isMeeting || !across) return bestNode.join;
  if (bestNode.cost - joinCost(coord, outward, across.coord, metersPerWorld) <= JOIN_SNAP_METERS) return bestNode.join;
  return bestMeeting?.join ?? across;
}
