import {
  Extent, geoMetersToLat, geoMetersToLon, geoSphericalDistance, geoSphericalClosestPoint,
  projWorldToWgs84, vecAngle, vecEqual, vecLength, vecProject
} from '@rapid-sdk/math';

import { actionAddMidpoint } from '../actions/add_midpoint.ts';
import { actionChangeTags } from '../actions/change_tags.ts';
import { actionMergeNodes } from '../actions/merge_nodes.ts';
import { findEndJoin } from '../lib/end_join.ts';
import { geoHasSelfIntersections, geoMetersToWorld } from '../geo/geom.ts';
import { ValidationIssue } from '../lib/ValidationIssue.ts';
import { ValidationFix } from '../lib/ValidationFix.ts';

import type { Action } from '../actions/types.ts';
import type { Context } from '../Context.ts';
import type { D3Selection } from 'd3-selection';
import type { EditLabel } from '../lib/Edit.ts';
import type { EndJoinQuery } from '../lib/end_join.ts';
import type { Graph } from '../lib/Graph.ts';
import type { OsmEntity, OsmNode, OsmTags, OsmWay } from '../data/types.ts';
import type { ValidatorFunction, ValidatorResult } from './types.ts';
import type { Vec2 } from '@rapid-sdk/math';

interface ConnectionInfo {
  /** The way to extend */
  wayID: EntityID;
  /** Its end node */
  nodeID: EntityID;
  /** Where the end node was when the issue was found */
  loc: Vec2;
  /** The node next to the end node, once the nodes of `trimIDs` are gone */
  midID: EntityID;
  /** The way to connect to */
  targetID: EntityID;
  /** The segment of that way to connect to */
  edge: [EntityID, EntityID],
  /** Where the end connects, on that segment: at one of its nodes, or between them */
  cross_loc: Vec2
  /**
   * The nodes of the way that are past where its end connects, from the one next to the end node
   * inward: the way went a little further than the way it stops at, and they go when it's connected
   */
  trimIDs?: EntityID[];
};

/** How to connect the end node in a graph, and what to select afterward */
interface ExtendPlan {
  action: Action;
  selection: EntityID[];
}


/**
 * What the almost junction validator goes by.
 */
export interface AlmostJunctionOptions {
  /**
   * How far the end of a way reaches for something to connect to, all around it, in meters
   * (default 3). What it connects to of the things in reach is `findEndJoin`'s to say (see
   * `lib/end_join.ts`): a node before a new one, and what the way arrives at, not what it runs along.
   */
  reachDist: number;
  /**
   * Whether an end only connects to a way of its own kind (default `false`): a way that's
   * walked on to ways that are walked on, and a road to roads, by the highway classes in
   * `osm_rulesets.json5`. (Not "the same kind" as the presets have it, which tells a sidewalk
   * from a path: see `ConflationRule.samePreset`. A sidewalk connects to a path.)
   * With it, the end of a sidewalk isn't put on the driveway or the street that it stops short
   * of. That's a call for a mapper to make, so it's a warning by default, and it's left alone
   * when the fix runs without asking (see `actionRapidAcceptFeature`).
   */
  sameKind: boolean;
}

/** A way within this many degrees of the last segment of another runs along it (see `waysAlongEnd`) */
const ALONG_ANGLE_DEGREES = 30;
/** A way shorter than this has no direction worth comparing, in meters */
const STUB_METERS = 1;
/** A node of the segment that an end connects to is merged with the end if it's this near to where the end connects, in meters */
const WELD_METERS = 0.75;


/**
 * Factory that creates a validator to detect ways whose end stops just short of, or a little
 * past, a node or a way that it should connect to.
 * @param context - Global shared application context
 * @param options - How far an end reaches, and for what (see `AlmostJunctionOptions`)
 */
export function validateAlmostJunction(context: Context, options: Partial<AlmostJunctionOptions> = {}): ValidatorFunction {
  const type = 'almost_junction' as ValidatorID;
  const editor = context.systems.editor!;
  const l10n = context.systems.l10n!;
  const schema = context.systems.schema;

  const reachDist = options.reachDist ?? 3;
  const sameKind = options.sameKind ?? false;

  /**
   * Tests whether the entity is a routable highway.
   * @param entity
   */
  function isHighway(entity: OsmEntity): boolean {
    if (entity.type !== 'way') return false;
    return !!schema!.getScope('osm').rulesets.get('connected_highway')?.match({ highway: entity.tags.highway });
  }

  /**
   * Returns the kind of highway that a way is, for what it connects to: a way that's walked on, or a road.
   * @param entity - A routable highway (see `isHighway`)
   * @returns `path` or `road`
   */
  function kindOf(entity: OsmEntity): 'path' | 'road' {
    const isPath = !!schema!.getScope('osm').rulesets.get('path_highway')?.match({ highway: entity.tags.highway });
    return isPath ? 'path' : 'road';
  }

  /**
   * Tests whether the node is tagged as not continuing (noexit, entrance, or parking entrance).
   * @param node
   */
  function isTaggedAsNotContinuing(node: OsmNode): boolean {
    return node.tags.noexit === 'yes'
      || node.tags.amenity === 'parking_entrance'
      || !!(node.tags.entrance && node.tags.entrance !== 'no');
  }


  /**
   * Tests whether a node of a way can go when the way is trimmed: nothing else uses it, and it
   * says nothing.
   * @param nodeID - The node
   * @param graph - The graph that holds it
   * @returns `true` if the node can be removed
   */
  function canTrim(nodeID: EntityID, graph: Graph): boolean {
    const node = graph.hasEntity(nodeID) as OsmNode | undefined;
    if (!node || node.hasInterestingTags()) return false;
    return graph.parentWays(node).length === 1 && graph.parentRelations(node).length === 0;
  }


  /**
   * Checks whether a highway could be connected to a nearby highway by
   * extending one of its endpoints a short distance.
   * @param entity - The entity to validate
   * @param graph - The current graph
   * @returns Result object containing issues detected
   */
  const validator = function checkAlmostJunction(entity: OsmEntity, graph: Graph): ValidatorResult {
    const result: ValidatorResult = { issues: [] };
    if (!schema) return result;
    if (!isHighway(entity)) return result;
    if (entity.isDegenerate()) return result;

    const way = entity as OsmWay;
    if (way.isClosed()) return result;

    const extendableNodeInfos = findConnectableEndNodesByExtension(way, graph);
    for (const extendableNodeInfo of extendableNodeInfos) {
      const autoArgs : [Action, EditLabel] = [
        actionExtendNode(extendableNodeInfo),
        { stringID: 'issues.fix.connect_almost_junction.annotation' }
      ];

      const issue = new ValidationIssue(context, {
        type,
        subtype: 'highway-highway',
        severity: 'warning',
        message: function (this: any) {
          const graph = editor.staging.graph;
          const entity1 = graph.hasEntity(this.entityIds[0]);
          if (this.entityIds[0] === this.entityIds[2]) {
            return entity1 ? l10n.t('issues.almost_junction.self.message', {
              feature: l10n.displayLabel(entity1, graph)
            }) : '';
          } else {
            const entity2 = graph.hasEntity(this.entityIds[2]);
            return (entity1 && entity2) ? l10n.t('issues.almost_junction.message', {
              feature: l10n.displayLabel(entity1, graph),
              feature2: l10n.displayLabel(entity2, graph)
            }) : '';
          }
        },
        reference: showReference as any,
        entityIds: [
          entity.id,
          extendableNodeInfo.nodeID,
          extendableNodeInfo.targetID,
        ],
        loc: extendableNodeInfo.loc,
        hash: JSON.stringify(extendableNodeInfo.loc),
        autoArgs: autoArgs,
        data: {
          midId: extendableNodeInfo.midID,
          edge: extendableNodeInfo.edge,
          cross_loc: extendableNodeInfo.cross_loc,
          ...(extendableNodeInfo.trimIDs ? { trimIDs: extendableNodeInfo.trimIDs } : {})
        },
        dynamicFixes: makeFixes
      });

      result.issues.push(issue);
    }

    return result;


    /**
     * An action to perform the steps to extend the endpoint.
     * @param info - What the issue found
     * @returns an Action function that accepts a graph and returns a modified graph.
     */
    function actionExtendNode(info: ConnectionInfo): Action {
      return (graph: Graph) => {
        const plan = planExtendNode(info, graph);
        return plan ? plan.action(graph) : graph;
      };
    }


    /**
     * Works out how to connect the end node in the graph as it is now, which may have changed
     * since the issue was found (by the user, or an earlier fix in Autofix All).
     * @param info - What the issue found
     * @param graph - The graph to connect the end node in
     * @returns How to connect it, or `null` if the graph doesn't fit the issue anymore
     */
    function planExtendNode(info: ConnectionInfo, graph: Graph): ExtendPlan | null {
      const way = graph.hasEntity(info.wayID) as OsmWay | undefined;
      const endNode = graph.hasEntity(info.nodeID) as OsmNode | undefined;
      const crossWay = graph.hasEntity(info.targetID) as OsmWay | undefined;
      if (!way || !endNode || !crossWay) return null;

      // The end node must still be where it was, at the end of the way, and not connected to anything,
      // with the nodes to trim next to it, and after them the node that it was found from.
      if (!vecEqual(endNode.loc!, info.loc)) return null;
      if (graph.parentWays(endNode).length !== 1) return null;
      const trimIDs = info.trimIDs ?? [];
      const inward = (way.first() === endNode.id) ? way.nodes : (way.last() === endNode.id) ? [...way.nodes].reverse() : [];
      const midID = inward[1 + trimIDs.length];
      if (midID !== info.midID) return null;
      if (trimIDs.some((trimID, i) => inward[1 + i] !== trimID || !canTrim(trimID, graph))) return null;
      if (!graph.hasEntity(midID)) return null;

      // Drops the nodes that are past where the end connects, before it's connected.
      const trimmed = (action: Action): Action => {
        if (!trimIDs.length) return action;
        return (graph: Graph): Graph => {
          const current = graph.entity(info.wayID) as OsmWay;
          graph.replace(current.update({ nodes: current.nodes.filter(nodeID => !trimIDs.includes(nodeID)) }));
          for (const trimID of trimIDs) {
            graph.remove(graph.entity(trimID));
          }
          return action(graph);
        };
      };

      // Connected at `joinNode`, would the end's own segment lie along a segment that's there already?
      // (The node next to the end is next to `joinNode` in some way too.) That's a second way
      // between the same two nodes: typically a short way whose other end is on that way already.
      // Or would the way fold onto itself? (`joinNode` is a node of the way already, and the way is
      // too short to be a ring: connected there, a way of three nodes goes out and back along one
      // segment, and nothing is left of a way of two.)
      const wouldDouble = (joinNode: OsmNode): boolean => {
        if (way.nodes.includes(joinNode.id) && way.nodes.length - trimIDs.length < 4) return true;
        return graph.parentWays(joinNode).some(parent => parent.isAdjacent(joinNode.id, midID));
      };

      const targetEdge = info.edge;
      const crossLoc = info.cross_loc;
      const edgeA = graph.hasEntity(targetEdge[0]) as OsmNode | undefined;
      const edgeB = graph.hasEntity(targetEdge[1]) as OsmNode | undefined;
      if (!edgeA || !edgeB) return null;
      if (!crossWay.nodes.includes(edgeA.id) || !crossWay.nodes.includes(edgeB.id)) return null;

      const edgeNodes = [edgeA, edgeB];
      const points = edgeNodes.map(node => node.loc!);
      const closest = geoSphericalClosestPoint(points, crossLoc);  // note: using wgs84, should change this

      // already a point nearby, just connect to that
      if (closest && closest.distance < WELD_METERS) {
        const node = edgeNodes[closest.index];
        if (wouldDouble(node)) return null;
        return {
          action: trimmed(actionMergeNodes([node.id, endNode.id], closest.point)),
          selection: [node.id, endNode.id]
        };
      } else {   // create a midpoint on the target way
        if (targetEdge.includes(midID)) return null;   // (the same, for a new node on a segment that the end's neighbor is on)
        return {
          action: trimmed(actionAddMidpoint({ loc: crossLoc, edge: targetEdge }, endNode)),
          selection: [endNode.id]
        };
      }
    }


    /**
     * Generates fixes for an almost-junction: connect the features or tag as disconnected.
     * @returns Array of validation fixes
     */
    function makeFixes(this: any) {
      const graph = editor.staging.graph;

      const fixes = [new ValidationFix({
        icon: 'rapid-icon-abutment',
        title: l10n.t('issues.fix.connect_features.title'),
        onClick: function(this: any) {
          const [wayID, nodeID, targetID] = this.issue.entityIds;
          const { midId, edge, cross_loc, trimIDs } = this.issue.data;
          const info: ConnectionInfo = { wayID, nodeID, loc: this.issue.loc, midID: midId, targetID: targetID, edge, cross_loc, trimIDs };

          const plan = planExtendNode(info, editor.staging.graph);
          if (!plan) return;

          editor.perform(plan.action);
          editor.commit({
            stringID: 'issues.fix.connect_almost_junction.annotation',
            selectionAfter: plan.selection
          });
        }
      })];

      const node = graph.hasEntity(this.entityIds[1]);
      if (node && !node.hasInterestingTags()) {
        // node has no descriptive tags, suggest noexit fix
        fixes.push(new ValidationFix({
          icon: 'maki-barrier',
          title: l10n.t('issues.fix.tag_as_disconnected.title'),
          onClick: function(this: any) {
            const nodeID = this.issue.entityIds[1];
            const node = editor.staging.graph.hasEntity(nodeID);
            if (!node) return;

            const tags = { ...node.tags };
            tags.noexit = 'yes';
            editor.perform(actionChangeTags(nodeID, tags));
            editor.commit({
              stringID: 'issues.fix.tag_as_disconnected.annotation',
              selectionAfter: [nodeID]
            });
          }
        }));
      }

      return fixes;
    }

    /**
     * Renders the issue reference text into the given selection.
     * @param $selection
     */
    function showReference($selection: D3Selection): void {
      $selection.selectAll('.issue-reference')
        .data([0])
        .enter()
        .append('div')
        .attr('class', 'issue-reference')
        .text(l10n.t('issues.almost_junction.highway-highway.reference'));
    }


    /**
     * Tests whether a node is a valid candidate for extension.
     * Must be loaded, not tagged as not-continuing, and have exactly one parent way.
     * @param node - The endpoint node to check
     * @param way - The way containing the node
     * @returns `true` if the node can be extended
     */
    function isExtendableCandidate(node: OsmNode, way: OsmWay): boolean {
      // Bail out if map not fully loaded here - we won't know all the node's parentWays. - iD#5938
      // Don't worry, as more map tiles are loaded, we'll have additional chances to validate it.
      // (Merged, not only downloaded: see `EditSystem.isDataMergedAt`.)
      const osm = context.services.osm;
      if (osm && !editor.isDataMergedAtLoc(node.loc!)) return false;
      if (isTaggedAsNotContinuing(node)) return false;                      // node is tagged as not continuing
      if (graph.parentWays(node).length !== 1) return false;                // node has several parents already
      if (way.nodes.filter(id => id === node.id).length > 1) return false;  // node appears multiple times in way
      return true;
    }


    /**
     * Finds endpoints of a way that could be connected to nearby roads
     * by extending them a short distance.
     * @param way - The way to check
     * @param graph - The current graph
     * @returns Array of connection info objects for extendable endpoints
     */
    function findConnectableEndNodesByExtension(way: OsmWay, graph: Graph): ConnectionInfo[] {
      const results: ConnectionInfo[] = [];

      for (const i of [0, way.nodes.length - 1]) {     // first, last
        const nodeID = way.nodes[i];
        const node = graph.hasEntity(nodeID) as OsmNode;
        if (!node) continue;
        if (!isExtendableCandidate(node, way)) continue;

        const connectionInfo = canConnectNearby(way, i);
        if (!connectionInfo) continue;

        // An end that can't be connected without doubling a segment isn't an almost junction
        if (!planExtendNode(connectionInfo, graph)) continue;

        // Try moving the node - would it create a self intersection?  If so, skip it.
        const trimIDs = connectionInfo.trimIDs ?? [];
        const testNodes = graph.childNodes(way).map(child => (child.id === nodeID) ? child.move(connectionInfo.cross_loc) : child)
          .filter(child => !trimIDs.includes(child.id));
        if (geoHasSelfIntersections(testNodes, nodeID)) continue;

        results.push(connectionInfo);
      }

      // The two ends of a way don't both connect at one spot: the same node, or two points of one
      // way that are closer together than an end reaches. That's a short way with one thing in
      // reach of both its ends, and connected twice it would be folded back onto that thing.
      // Only the end that's nearer to it connects, and the other stays where it is.
      if (results.length === 2) {
        const [a, b] = results;
        const apart = geoSphericalDistance(a.cross_loc, b.cross_loc);
        if (apart < 0.1 || (a.targetID === b.targetID && apart < reachDist)) {
          const metersOf = (info: ConnectionInfo) => geoSphericalDistance(info.loc, info.cross_loc);
          return [(metersOf(a) <= metersOf(b)) ? a : b];
        }
      }

      return results;
    }


    /**
     * Tests whether a tag value is defined and not `'no'`.
     * @param tags
     * @param key
     */
    function hasTag(tags: OsmTags, key: string): boolean {
      return tags[key] !== undefined && tags[key] !== 'no';
    }


    /**
     * Tests whether two ways can be connected based on bridge/tunnel status and layer/level compatibility.
     * @param way - The first way
     * @param way2 - The second way
     * @returns `true` if the ways are compatible for connection
     */
    function canConnectWays(way: OsmWay, way2: OsmWay): boolean {
      // allow self-connections
      if (way.id === way2.id) return true;

      // if one is bridge or tunnel, both must be bridge or tunnel
      if ((hasTag(way.tags, 'bridge') || hasTag(way2.tags, 'bridge')) &&
        !(hasTag(way.tags, 'bridge') && hasTag(way2.tags, 'bridge'))) return false;
      if ((hasTag(way.tags, 'tunnel') || hasTag(way2.tags, 'tunnel')) &&
        !(hasTag(way.tags, 'tunnel') && hasTag(way2.tags, 'tunnel'))) return false;

      // must have equivalent layers and levels
      const layer1 = way.tags.layer || '0';
      const layer2 = way2.tags.layer || '0';
      if (layer1 !== layer2) return false;

      const level1 = way.tags.level || '0';
      const level2 = way2.tags.level || '0';
      if (level1 !== level2) return false;

      return true;
    }


    /**
     * Finds what a way's endpoint could connect to within `reachDist` of it, in any direction.
     * @param   way - The way to connect
     * @param   endIndex - Index of the endpoint node (0 or last)
     * @return  Connection info, with the segment and the location to connect at, or `null`
     */
    function canConnectNearby(way: OsmWay, endIndex: number): ConnectionInfo | null {
      const tipNodeID = way.nodes[endIndex];
      const midNodeID = endIndex === 0 ? way.nodes[1] : way.nodes[way.nodes.length - 2];
      const tipNode = graph.hasEntity(tipNodeID) as OsmNode | undefined;
      const midNode = graph.hasEntity(midNodeID) as OsmNode | undefined;
      if (!tipNode?.loc || !midNode?.loc) return null;

      const coordOf = (nodeID: EntityID): Vec2 | undefined => {
        const node = graph.hasEntity(nodeID);
        return node && graph.geometry(node).parts[0]?.world?.coords as Vec2 | undefined;   // A node should have a single world coord
      };
      const tip = coordOf(tipNodeID);
      const mid = coordOf(midNodeID);
      if (!tip || !mid) return null;

      const [lon, lat] = tipNode.loc;
      const lonRange = geoMetersToLon(reachDist, lat);
      const latRange = geoMetersToLat(reachDist);
      const queryExtent = new Extent([lon - lonRange, lat - latRange], [lon + lonRange, lat + latRange]);

      // How far the end may be from a way and still connect to it: not at all, for a way that it
      // may not connect to.
      const reachOf = (wayID: EntityID): number => {
        const way2 = graph.hasEntity(wayID) as OsmWay | undefined;
        if (!way2 || !isHighway(way2)) return -1;
        if (way2.geometry(graph) !== 'line') return -1;   // not the edge of an area
        if (!canConnectWays(way, way2)) return -1;
        if (sameKind && kindOf(way) !== kindOf(way2)) return -1;
        return reachDist;
      };

      const openWayCoordsOf = (wayID: EntityID): Vec2[] | null => {
        const way2 = graph.hasEntity(wayID) as OsmWay | undefined;
        if (!way2 || way2.isClosed() || way2.nodes.length < 2) return null;
        const coords = way2.nodes.map(nodeID => coordOf(nodeID));
        return coords.every(coord => coord) ? coords as Vec2[] : null;
      };

      // An end may connect to its own way, where the way comes back around to it (a ring that was
      // left open). Not to the stretch that it's the end of: the segments within twice its reach
      // back along the way are always near it.
      const ownEndIDs = new Set<EntityID>([tipNodeID]);
      const inward = (endIndex === 0) ? way.nodes : [...way.nodes].reverse();
      for (let k = 1, back = 0; k < inward.length && back <= 2 * reachDist; k++) {
        const a = graph.hasEntity(inward[k - 1]) as OsmNode | undefined;
        const b = graph.hasEntity(inward[k]) as OsmNode | undefined;
        if (!a?.loc || !b?.loc) break;
        back += geoSphericalDistance(a.loc, b.loc);
        ownEndIDs.add(inward[k]);
      }
      const isOwnEnd = (segment: { wayID: EntityID, edge: [EntityID, EntityID] }): boolean => {
        return segment.wayID === way.id && (ownEndIDs.has(segment.edge[0]) || ownEndIDs.has(segment.edge[1]));
      };

      let wayMeters = 0;
      const nodes = graph.childNodes(way);
      for (let i = 1; i < nodes.length && wayMeters < STUB_METERS; i++) {
        wayMeters += geoSphericalDistance(nodes[i - 1].loc!, nodes[i].loc!);
      }

      const query: EndJoinQuery = {
        graph: graph,
        coord: tip,
        outward: vecAngle(mid, tip),
        local: [vecAngle(mid, tip)],
        maxAngle: ALONG_ANGLE_DEGREES,
        isStub: wayMeters < STUB_METERS,
        metersPerWorld: 1 / geoMetersToWorld(1, lat),
        segments: editor.waySegments(queryExtent, graph).filter(segment => !isOwnEnd(segment)),
        reachOf: reachOf,
        coordOf: (nodeID: EntityID) => (ownEndIDs.has(nodeID) ? undefined : coordOf(nodeID)),   // (its own end isn't there to connect to)
        openWayCoordsOf: openWayCoordsOf,
        ownNodeID: tipNodeID
      };
      const join = findEndJoin(query);
      const target = join && graph.hasEntity(join.wayID) as OsmWay | undefined;
      if (!join || !target) return null;

      // At a node of the target: a segment that the node is on, and the node's own location
      // (the fix merges the end with a node of the segment that's at the location).
      let edge = join.edge;
      let crossLoc = projWorldToWgs84(join.coord);
      if (join.nodeID) {
        const joinNode = graph.hasEntity(join.nodeID) as OsmNode | undefined;
        const index = target.nodes.indexOf(join.nodeID);
        const neighborID = target.nodes[index + 1] ?? target.nodes[index - 1];
        if (!joinNode?.loc || index === -1 || !neighborID) return null;
        edge = [join.nodeID, neighborID];
        crossLoc = joinNode.loc;
      }
      if (!edge) return null;

      // The same goes when the other end is connected already (see `findConnectableEndNodesByExtension`):
      // this end doesn't connect to the way that the other end is on, within reach of that end.
      const otherEnd = graph.hasEntity(inward.at(-1)!) as OsmNode | undefined;
      if (target.id !== way.id && otherEnd?.loc && target.nodes.includes(otherEnd.id) && geoSphericalDistance(otherEnd.loc, crossLoc) < reachDist) return null;

      // And an end doesn't connect to a spot that the way's other end is nearer to: that end is the
      // one that's there, whether or not it connects (it may run along the way). This end would
      // be sent back past it, and the way turned around. (Not for a way that comes back around
      // to itself: there the spot is the other end.)
      if (target.id !== way.id && otherEnd?.loc && geoSphericalDistance(otherEnd.loc, crossLoc) < geoSphericalDistance(tipNode.loc, crossLoc)) return null;

      // Where the way goes a little past what it connects to, the nodes in the stretch that's past
      // it go: the way ends where it connects. They're the nodes between the end and the point of
      // the way that's nearest to where it connects, looking back along it as far as the end reaches.
      const inwardIDs = inward;
      const trimIDs: EntityID[] = [];
      let nearest = Infinity;
      let nearestIndex = 0;
      let backMeters = 0;
      for (let k = 0; k + 1 < inwardIDs.length && backMeters <= reachDist; k++) {
        const a = coordOf(inwardIDs[k]);
        const b = coordOf(inwardIDs[k + 1]);
        if (!a || !b) break;
        const distance = vecProject(join.coord, [a, b])?.distance ?? Infinity;
        if (distance < nearest - 1e-12) {
          nearest = distance;
          nearestIndex = k;
        }
        backMeters += vecLength(a, b) * query.metersPerWorld;
      }
      for (let k = 1; k <= nearestIndex; k++) {
        if (!canTrim(inwardIDs[k], graph) || inwardIDs[k] === join.nodeID) return null;   // something's there: a mapper's call
        trimIDs.push(inwardIDs[k]);
      }

      return {
        wayID: way.id,
        nodeID: tipNodeID,
        loc: tipNode.loc,
        midID: inwardIDs[1 + trimIDs.length],
        targetID: target.id,
        edge: edge,
        cross_loc: crossLoc,
        trimIDs: trimIDs.length ? trimIDs : undefined
      };
    }
  };


  validator.type = type;
  return validator;
}
