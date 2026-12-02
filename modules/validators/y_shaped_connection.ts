import { RAD2DEG, geoSphericalDistance, vecAngle } from '@rapid-sdk/math';
import { actionDeleteNode } from '../actions/delete_node.ts';
import { ValidationIssue } from '../lib/ValidationIssue.ts';
import { ValidationFix } from '../lib/ValidationFix.ts';

import type { Context } from '../Context.ts';
import type { D3Selection } from 'd3-selection';
import type { Graph } from '../lib/Graph.ts';
import type { OsmEntity, OsmNode, OsmWay } from '../data/types.ts';
import type { ValidatorFunction, ValidatorResult } from './types.ts';
import type { Vec2 } from '@rapid-sdk/math';


/**
 * What the Y-shaped connection validator goes by.
 */
export interface YShapedConnectionOptions {
  /** An edge next to a connection is short if it's no longer than this, in meters (default 12) */
  shortEdgeDist: number;
  /** The road bends at the node if its two edges there differ by more than this, in degrees (default 5) */
  flatAngle: number;
}


/**
 * Factory that creates a validator for detecting Y-shaped road connections
 * that may appear in ML-generated roads. Flags excessive non-connection nodes
 * that create short edges around connection points, where a cleaner T-shaped
 * connection would be preferable.
 * @param context - Global shared application context
 * @param options - What counts as a short edge, and as a bend (see `YShapedConnectionOptions`)
 * @returns Validator function
 */
export function validateYShapedConnection(context: Context, options: Partial<YShapedConnectionOptions> = {}): ValidatorFunction {
  /* We want to catch and warn about the following "shapes of connections"
   * that may appear in ML-generated roads:
   * (1) Two short edges around a connection node, causing a "Y-shaped" connection
   *     ________ _______
   *             V
   *             |
   *             |
   *             |
   * (2) One short edges around a connection node. The connection is not exactly
   * "Y-shaped", but still a little too detailed.
   *               _______
   *  ___________ /
   *             |
   *             |
   *             |
   * The potential fix is to remove the non-connection nodes causing the short edges,
   * so that the shape of the connection becomes more like a "T".
   *
   * This validation will flag issues on those excessive non-connection nodes around
   * Y-shaped connections and suggest deletion or move as possible fixes.
   */

  const type = 'y_shaped_connection' as ValidatorID;
  const editor = context.systems.editor!;
  const l10n = context.systems.l10n!;
  const schema = context.systems.schema!;

  const SHORT_EDGE_THD_METERS = options.shortEdgeDist ?? 12;       // (THD means "threshold")
  const NON_FLAT_ANGLE_THD_DEGREES = options.flatAngle ?? 5;


  /**
   * Returns parent ways of the node that are major or minor highways.
   * @param node - The node to check
   * @param graph - The current graph
   * @returns Array of highway parent ways
   */
  function getRelatedHighwayParents(node: OsmNode, graph: Graph): OsmWay[] {
    const variables = schema.getScope('osm').variables;
    const majorVals = variables.get('major_highway_values')?.asSet();
    const minorVals = variables.get('minor_highway_values')?.asSet();

    const parentWays = graph.parentWays(node);
    return parentWays.filter(way => majorVals?.has(way.tags.highway) || minorVals?.has(way.tags.highway));
  }

  /**
   * Tests whether the node can be deleted to simplify the connection.
   * It can't if another way shares it, because deleting it would change that way too.
   * @param node - The node to check
   * @param graph - The graph to check it in
   * @returns `true` if the node is in only one way
   */
  function isDeletable(node: OsmNode, graph: Graph): boolean {
    return graph.parentWays(node).length === 1;
  }

  /**
   * Creates a validation issue for a node near a Y-shaped connection,
   * with a fix to delete or move the node.
   * @param node - The problematic node
   * @param graph - The graph the node was found in
   * @returns A validation issue with appropriate fixes
   */
  function createIssueAndFixForNode(node: OsmNode, graph: Graph): ValidationIssue {
    let fix;
    if (isDeletable(node, graph)) {
      fix = new ValidationFix({
        icon: 'rapid-operation-delete',
        title: l10n.t('issues.fix.delete_node_around_conn.title'),
        entityIds: [node.id],
        onClick: function(this: any) {
          const graph = editor.staging.graph;
          const nodeID = this.entityIds[0];
          const node = graph.hasEntity(nodeID) as OsmNode | undefined;
          if (!node || !isDeletable(node, graph)) return;

          editor.perform(actionDeleteNode(nodeID));
          editor.commit({ stringID: 'operations.delete.annotation.vertex', selectionAfter: [nodeID] });
          context.enter('browse');
        }
      });
    } else {
      fix = new ValidationFix({
        icon: 'rapid-operation-move',
        title: l10n.t('issues.fix.move_node_around_conn.title'),
        entityIds: [node.id]
      });
    }

    return new ValidationIssue(context, {
      type: type,
      severity: 'warning',
      message: () => {
        return l10n.t('issues.y_shaped_connection.message');
      },
      reference: ($selection: D3Selection) => {
        $selection.selectAll('.issue-reference')
          .data([0])
          .enter()
          .append('div')
          .attr('class', 'issue-reference')
          .text(l10n.t('issues.y_shaped_connection.reference'));
      },
      entityIds: [node.id],
      dynamicFixes: () => [fix]
    });
  }


  /**
   * Tests if a given segment is a short edge adjacent to a Y-shaped connection.
   * Conditions for connNode to be a possible Y-shaped connection:
   * - connecting node connects multiple highways
   * - it is a connection node with edges on both side
   * - at least one edge is short
   * - the angle between the two edges are not close to 180 degrees
   * @param graph - The current graph
   * @param way - The way containing the segment
   * @param connNodeIdx - Index of the potential connection node
   * @param edgeNodeIdx - Index of the edge node to test
   * @returns `true` if the edge is short and the connection is Y-shaped
   */
  function isCandidate(graph: Graph, way: OsmWay, connNodeIdx: number, edgeNodeIdx: number): boolean {
    if (connNodeIdx <= 0 || connNodeIdx >= way.nodes.length - 1) return false;

    // make sure the node at connNodeIdx is really a connection node
    const connNodeID = way.nodes[connNodeIdx];
    const connNode = graph.entity(connNodeID) as OsmNode;
    const parentWays = getRelatedHighwayParents(connNode, graph);
    if (parentWays.length < 2) return false;

    // check if the edge between connNode and edgeNode is short
    const edgeNodeID = way.nodes[edgeNodeIdx];
    const edgeNode = graph.entity(edgeNodeID) as OsmNode;
    const edgeLen = geoSphericalDistance(connNode.loc!, edgeNode.loc!);
    if (edgeLen > SHORT_EDGE_THD_METERS) return false;

    // check if connNode is a Y-shaped connection
    const otherNodeIdx = connNodeIdx < edgeNodeIdx ? connNodeIdx - 1 : connNodeIdx + 1;
    const otherNodeID = way.nodes[otherNodeIdx];
    const otherNode = graph.entity(otherNodeID) as OsmNode;

    // World coordinates of the nodes involved.
    const conn = graph.geometry(connNode).parts[0].world?.coords as Vec2;
    const edge = graph.geometry(edgeNode).parts[0].world?.coords as Vec2;
    const other = graph.geometry(otherNode).parts[0].world?.coords as Vec2;
    if (!conn || !edge || !other) return false;

    let prevEdgeAngle;
    let nextEdgeAngle;
    let angleBetweenEdges;

    if (otherNodeIdx < edgeNodeIdx) {
      // node order along way: otherNode -> connNode -> edgeNode
      prevEdgeAngle = vecAngle(other, conn);
      nextEdgeAngle = vecAngle(conn, edge);
      angleBetweenEdges = Math.abs(nextEdgeAngle - prevEdgeAngle);
    } else {
      // node order along way: edgeNode -> connNode -> otherNode
      prevEdgeAngle = vecAngle(edge, conn);
      nextEdgeAngle = vecAngle(conn, other);
      angleBetweenEdges = Math.abs(nextEdgeAngle - prevEdgeAngle);
    }

    return (angleBetweenEdges * RAD2DEG) > NON_FLAT_ANGLE_THD_DEGREES;
  }


  /**
   * Checks whether a node is an excessive detail node near a Y-shaped connection.
   * Only flags nodes on new ways (negative WayID) with a single highway parent.
   * @param entity - The entity to validate
   * @param graph - The current graph
   * @returns Result object containing issues detected
   */
  const validator = function checkYShapedConnection(entity: OsmEntity, graph: Graph): ValidatorResult {
    const result: ValidatorResult = { issues: [] };
    if (!schema) return result;

    if (entity.type !== 'node') return result;
    const node = entity as OsmNode;

    // Only flag this issue on non-connection nodes on negative ways
    const pways = getRelatedHighwayParents(node, graph);
    if (pways.length !== 1 || !pways[0].id.startsWith('w-')) return result;

    // Check if either neighbor node on its parent way is a connection node.
    const way = pways[0];
    const idx = way.nodes.indexOf(entity.id);
    if (idx < 0) return result;  // not found?
    if (isCandidate(graph, way, idx - 1, idx) || isCandidate(graph, way, idx + 1, idx)) {
      result.issues.push(createIssueAndFixForNode(node, graph));
    }
    return result;
  };


  validator.type = type;

  return validator;
}
