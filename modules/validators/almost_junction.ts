import {
  Extent, geoMetersToLat, geoMetersToLon, geoSphericalDistance, geoSphericalClosestPoint,
  geomLineIntersection, vecAngle, vecEqual, vecInterp
} from '@rapid-sdk/math';

import { actionAddMidpoint } from '../actions/add_midpoint.ts';
import { actionChangeTags } from '../actions/change_tags.ts';
import { actionMergeNodes } from '../actions/merge_nodes.ts';
import { geoHasSelfIntersections } from '../geo/geom.ts';
import { ValidationIssue } from '../lib/ValidationIssue.ts';
import { ValidationFix } from '../lib/ValidationFix.ts';

import type { Action } from '../actions/types.ts';
import type { Context } from '../Context.ts';
import type { D3Selection } from 'd3-selection';
import type { EditLabel } from '../lib/Edit.ts';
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
  /** The node next to the end node */
  midID: EntityID;
  /** The way to connect to */
  targetID: EntityID;
  /** The segment of that way to connect to */
  edge: [EntityID, EntityID],
  /** Where the extended way crosses that segment */
  cross_loc: Vec2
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
   * How far the end of a way is extended, along its last segment, to reach another way, in meters
   * (default 5). Ways are looked for in a box of this size around the end, half of it to each side,
   * so a way straight ahead is found from half as far unless a segment's box comes nearer.
   */
  extendDist: number;
  /**
   * How near the extended end must come to a node of the other way to be merged with that node,
   * and not connected with a new node, in meters (default 0.75). Keep it well under `extendDist`.
   */
  weldDist: number;
}


/**
 * Factory that creates a validator to detect roads that can
 * be connected to other roads with a short extension
 * @param context - Global shared application context
 * @param options - How far an end reaches, and when it merges with a node (see `AlmostJunctionOptions`)
 */
export function validateAlmostJunction(context: Context, options: Partial<AlmostJunctionOptions> = {}): ValidatorFunction {
  const type = 'almost_junction' as ValidatorID;
  const editor = context.systems.editor!;
  const l10n = context.systems.l10n!;
  const schema = context.systems.schema;

  const EXTEND_TH_METERS = options.extendDist ?? 5;
  const WELD_TH_METERS = options.weldDist ?? 0.75;
  // Comes from considering bounding case of parallel ways
  const CLOSE_NODE_TH = EXTEND_TH_METERS - WELD_TH_METERS;
  // Comes from considering bounding case of perpendicular ways
  const SIG_ANGLE_TH = Math.atan(WELD_TH_METERS / EXTEND_TH_METERS);

  /**
   * Tests whether the entity is a routable highway.
   * @param entity
   */
  function isHighway(entity: OsmEntity): boolean {
    if (entity.type !== 'way') return false;
    return !!schema!.getScope('osm').rulesets.get('connected_highway')?.match({ highway: entity.tags.highway });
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
          cross_loc: extendableNodeInfo.cross_loc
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

      // The end node must still be where it was, at the end of the way, and not connected to anything
      if (!vecEqual(endNode.loc!, info.loc)) return null;
      if (graph.parentWays(endNode).length !== 1) return null;
      let midID;
      if (way.first() === endNode.id) {
        midID = way.nodes[1];
      } else if (way.last() === endNode.id) {
        midID = way.nodes[way.nodes.length - 2];
      }
      if (midID !== info.midID) return null;
      const midNode = graph.hasEntity(midID) as OsmNode | undefined;
      if (!midNode) return null;

      // When endpoints are close, just join if resulting small change in angle (iD#7201)
      const nearEndNodes = findNearbyEndNodes(endNode, crossWay, graph);
      if (nearEndNodes.length > 0) {
        const colinear = findSmallJoinAngle(midNode, endNode, nearEndNodes, graph);
        if (colinear) {
          return {
            action: actionMergeNodes([colinear.id, endNode.id], colinear.loc!),
            selection: [colinear.id, endNode.id]
          };
        }
      }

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
      if (closest && closest.distance < WELD_TH_METERS) {
        const node = edgeNodes[closest.index];
        return {
          action: actionMergeNodes([node.id, endNode.id], closest.point),
          selection: [node.id, endNode.id]
        };
      } else {   // create a midpoint on the target way
        return {
          action: actionAddMidpoint({ loc: crossLoc, edge: targetEdge }, endNode),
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
          const { midId, edge, cross_loc } = this.issue.data;
          const info: ConnectionInfo = { wayID, nodeID, loc: this.issue.loc, midID: midId, targetID: targetID, edge, cross_loc };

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
      const osm = context.services.osm;
      if (osm && !osm.isDataLoaded(node.loc!)) return false;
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

        const connectionInfo = canConnectByExtend(way, i);
        if (!connectionInfo) continue;

        // Try moving the node - would it create a self intersection?  If so, skip it.
        const testNodes = graph.childNodes(way).slice();   // shallow copy
        testNodes[i] = testNodes[i].move(connectionInfo.cross_loc);
        if (geoHasSelfIntersections(testNodes, nodeID)) continue;

        results.push(connectionInfo);
      }

      return results;
    }


    /**
     * Finds endpoints of the target way that are near the given node.
     * @param node - The node to search around
     * @param way - The way whose endpoints to check
     * @param graph - The current graph
     * @returns Array of nearby endpoint nodes
     */
    function findNearbyEndNodes(node: OsmNode, way: OsmWay, graph: Graph): OsmNode[] {
      return [way.first()!, way.last()!]
        .map(d => graph.entity(d) as OsmNode)
        .filter((d: OsmNode) => {
          // Node cannot be near to itself, but other endnode of same way could be
          return d.id !== node.id && geoSphericalDistance(node.loc!, d.loc!) <= CLOSE_NODE_TH;
        });
    }


    /**
     * Finds the endpoint most colinear with the mid→tip direction.
     * Used to determine if merging with a nearby endpoint is preferable to
     * adding a midpoint to the target edge.
     * @param midNode - The interior node of the extending edge
     * @param tipNode - The endpoint being extended
     * @param endNodes - Candidate nearby endpoints
     * @param graph - The graph that holds these nodes
     * @returns The most colinear endpoint, or `null` if none within threshold
     */
    function findSmallJoinAngle(midNode: OsmNode, tipNode: OsmNode, endNodes: OsmNode[], graph: Graph): OsmNode | null {
      // Both nodes could be close, so want to join whichever is closest to colinear
      let joinTo: OsmNode | undefined;
      let minAngle = Infinity;

      // World coordinates of the nodes involved.
      const mid = graph.geometry(midNode).parts[0].world?.coords as Vec2;
      const tip = graph.geometry(tipNode).parts[0].world?.coords as Vec2;
      if (!mid || !tip) return null;

      for (const endNode of endNodes) {
        const end = graph.geometry(endNode).parts[0].world?.coords as Vec2;
        if (!end)  continue;

        const a1 = vecAngle(mid, tip) + Math.PI;
        const a2 = vecAngle(mid, end) + Math.PI;
        const diff = Math.max(a1, a2) - Math.min(a1, a2);

        if (diff < minAngle) {
          joinTo = endNode;
          minAngle = diff;
        }
      }

      return (minAngle <= SIG_ANGLE_TH) ? joinTo! : null;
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
     * Tests whether extending a way's endpoint would intersect a nearby way segment.
     * @param   way - The way to extend
     * @param   endIndex - Index of the endpoint node (0 or last)
     * @return  Connection info with edge and crossing location, or `null`
     */
    function canConnectByExtend(way: OsmWay, endIndex: number): ConnectionInfo | null {
      const tipNodeID = way.nodes[endIndex];  // the 'tip' node for extension point
      const midNodeID = endIndex === 0 ? way.nodes[1] : way.nodes[way.nodes.length - 2];  // the other node of the edge
      const tipNode = graph.hasEntity(tipNodeID) as OsmNode;
      const midNode = graph.hasEntity(midNodeID) as OsmNode;
      if (!tipNode || !midNode) return null;

      const lon = tipNode.loc![0];
      const lat = tipNode.loc![1];
      const lon_range = geoMetersToLon(EXTEND_TH_METERS, lat) / 2;
      const lat_range = geoMetersToLat(EXTEND_TH_METERS) / 2;
      const queryExtent = new Extent(
        [lon - lon_range, lat - lat_range],
        [lon + lon_range, lat + lat_range]
      );

      // Extend the endpoint along [midNode -> tipNode] by EXTEND_TH_METERS
      const segLength = geoSphericalDistance(midNode.loc!, tipNode.loc!);
      const t1 = 1 + (EXTEND_TH_METERS / segLength);
      const farLoc = vecInterp(midNode.loc!, tipNode.loc!, t1);
      // We'll also test a position where the endpoint is pulled back by a small amount
      const t2 = 0.95;
      const nearLoc = vecInterp(midNode.loc!, tipNode.loc!, t2);

      // Check if the test [nearLoc -> farLoc] intersects any other ways
      const segmentInfos = editor.waySegments(queryExtent, graph);
      for (const segmentInfo of segmentInfos) {
        const way2 = graph.hasEntity(segmentInfo.wayID) as OsmWay | undefined;
        if (!way2) continue;   // the index can be for another graph

        if (!isHighway(way2)) continue;
        if (!canConnectWays(way, way2)) continue;

        const edge: [EntityID, EntityID] = segmentInfo.edge;
        if (edge[0] === tipNodeID || edge[1] === tipNodeID) continue;  // skip self

        const nA = graph.hasEntity(edge[0]) as OsmNode | undefined;
        const nB = graph.hasEntity(edge[1]) as OsmNode | undefined;
        if (!nA || !nB) continue;

        // Check if nodes are coincident first (geomLineIntersection misses this!)
        let crossLoc: Vec2 | undefined | null;
        if (vecEqual(nA.loc!, tipNode.loc!, 1e-7)) {
          crossLoc = nA.loc;
        } else if (vecEqual(nB.loc!, tipNode.loc!, 1e-7)) {
          crossLoc = nB.loc;
        } else {
          crossLoc = geomLineIntersection([nearLoc, farLoc], [nA.loc!, nB.loc!]);
        }

        if (crossLoc) {
          return {
            wayID: way.id,
            nodeID: tipNodeID,
            loc: tipNode.loc!,
            midID: midNodeID,
            targetID: way2.id,
            edge: [nA.id, nB.id],
            cross_loc: crossLoc
          };
        }
      }
      return null;
    }
  };


  validator.type = type;
  return validator;
}
