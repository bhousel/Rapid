import { Extent } from '../geo/Extent.ts';
import { geoSphericalDistance } from '../geo/geo.ts';

import { actionDeleteWay } from '../actions/delete_way.ts';
import { ValidationIssue } from '../lib/ValidationIssue.ts';
import { ValidationFix } from '../lib/ValidationFix.ts';

import type { Context } from '../Context.ts';
import type { D3Selection } from 'd3-selection';
import type { Graph } from '../lib/Graph.ts';
import type { OsmEntity, OsmNode, OsmWay } from '../data/types.ts';
import type { ValidatorFunction, ValidatorResult } from './types.ts';


/**
 * Factory that creates a validator for detecting short roads that may
 * have been drawn by mistake or left incomplete.
 * @param context
 * @returns Validator function
 */
export function validateShortRoad(context: Context): ValidatorFunction {
  const type = 'short_road' as ValidatorID;
  const editor = context.systems.editor!;
  const l10n = context.systems.l10n!;
  const map = context.systems.map;

  // Thresholds for number of nodes and total length for a short road. A road
  // is considered as "short" only if it has less than 7 nodes and is shorter
  // than 20 meters.
  const SHORT_WAY_NODES_THD = 7;
  const SHORT_WAY_LENGTH_THD_METERS = 20;


  /**
   * Computes the total length of a way in meters.
   * @param way - The way to measure
   * @param graph - The current graph
   * @returns Total length in meters
   */
  function wayLength(way: OsmWay, graph: Graph): number {
    let length = 0;
    for (let i = 0; i < way.nodes.length - 1; i++) {
      const n1 = graph.entity(way.nodes[i]) as OsmNode;
      const n2 = graph.entity(way.nodes[i + 1]) as OsmNode;
      length += geoSphericalDistance(n1.loc!, n2.loc!);
    }
    return length;
  }

  /**
   * Activates draw-line mode to continue drawing from the given vertex.
   * Also attempts to pas the map if the vertex is not visible.
   * Does nothing if the vertex isn't at an end of the way anymore.
   * @param wayID - The way to continue
   * @param vertexID - The end node to continue it from
   */
  function continueDrawing(wayID: EntityID, vertexID: EntityID): void {
    if (!context.editable()) return;

    const graph = editor.staging.graph;
    const way = graph.hasEntity(wayID) as OsmWay | undefined;
    const vertex = graph.hasEntity(vertexID) as OsmNode | undefined;
    if (!way || !vertex || way.isClosed()) return;
    if (way.first() !== vertexID && way.last() !== vertexID) return;

    // make sure the vertex is actually visible and editable
    if (map && !(map.trimmedExtent() as Extent).contains(new Extent(vertex.loc!))) {
      map.fitEntitiesEase(vertex);
    }

    context.enter('draw-line', { continueWayID: wayID, continueNodeID: vertexID });
  }


  /**
   * Checks whether a way is a short road with open endpoints.
   * @param entity - The entity to validate
   * @param graph - The current graph
   * @returns  Result object containing issues detected
   */
  const validator = function checkShortRoad(entity: OsmEntity, graph: Graph): ValidatorResult {
    const result: ValidatorResult = { issues: [] };
    if (entity.type !== 'way') return result;

    const way = entity as OsmWay;
    if (!way.tags.highway || way.isClosed() || way.nodes.length >= SHORT_WAY_NODES_THD) return result;

    const firstNode = graph.entity(way.first()!) as OsmNode;
    const lastNode = graph.entity(way.last()!) as OsmNode;
    const pwaysStart = graph.parentWays(firstNode);
    const pwaysEnd = graph.parentWays(lastNode);
    const firstNodeOK = pwaysStart.length > 1 || firstNode.tags.noexit === 'yes';
    const lastNodeOK = pwaysEnd.length > 1 || lastNode.tags.noexit === 'yes';

    // only do check on roads with open ends
    if ((firstNodeOK && lastNodeOK) || wayLength(way, graph) >= SHORT_WAY_LENGTH_THD_METERS) return result;

    const fixes: ValidationFix[] = [];
    if (!firstNodeOK) {
      fixes.push(new ValidationFix({
        icon: 'rapid-operation-continue-left',
        title: l10n.t('issues.fix.continue_from_start.title'),
        entityIds: [way.first()!],
        onClick: function(this: any) {
          continueDrawing(this.issue.entityIds[0], this.entityIds[0]);
        }
      }));
    }

    if (!lastNodeOK) {
      fixes.push(new ValidationFix({
        icon: 'rapid-operation-continue',
        title: l10n.t('issues.fix.continue_from_end.title'),
        entityIds: [way.last()!],
        onClick: function(this: any) {
          continueDrawing(this.issue.entityIds[0], this.entityIds[0]);
        }
      }));
    }

    // Deleting a way that's in a relation (e.g. a route) would change the relation too
    if (!graph.parentRelations(way).length) {
      fixes.push(new ValidationFix({
        icon: 'rapid-operation-delete',
        title: l10n.t('issues.fix.delete_feature.title'),
        entityIds: [way.id],
        onClick: function(this: any) {
          const graph = editor.staging.graph;
          const wayID = this.issue.entityIds[0];
          const way = graph.hasEntity(wayID);
          if (!way || graph.parentRelations(way).length) return;

          editor.perform(actionDeleteWay(wayID));
          editor.commit({ stringID: 'operations.delete.annotation.line', selectionAfter: [wayID] });
          context.enter('browse');
        }
      }));
    }

    result.issues = [new ValidationIssue(context, {
      type: type,
      severity: 'warning',
      message: function(this: any) {
        const graph = editor.staging.graph;
        const entity = graph.hasEntity(this.entityIds[0]);
        if (!entity) return '';
        const entityLabel = l10n.displayLabel(entity, graph);
        return l10n.t('issues.short_road.message', { highway: entityLabel });
      },
      reference: ($selection: D3Selection) => {
        $selection.selectAll('.issue-reference')
          .data([0])
          .enter()
          .append('div')
          .attr('class', 'issue-reference')
          .text(l10n.t('issues.short_road.reference'));
      },
      entityIds: [way.id],
      dynamicFixes: function(this: any) {
        return fixes;
      }
    })];

    return result;
  };


  validator.type = type;
  return validator;
}
