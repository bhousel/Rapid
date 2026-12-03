//import { actionChangeTags } from '../actions/change_tags.ts';
import { actionOrthogonalize } from '../actions/orthogonalize.ts';
import { geoOrthoCanOrthogonalize } from '../geo/ortho.ts';
import { ValidationIssue } from '../lib/ValidationIssue.ts';
import { ValidationFix } from '../lib/ValidationFix.ts';

import type { Action } from '../actions/types.ts';
import type { Context } from '../Context.ts';
import type { D3Selection } from 'd3-selection';
import type { EditLabel } from '../lib/Edit.ts';
import type { Graph } from '../lib/Graph.ts';
import type { OsmEntity, OsmWay } from '../data/types.ts';
import type { ValidatorFunction, ValidatorResult } from './types.ts';
import type { Vec2 } from '@rapid-sdk/math';


/**
 * What the unsquare way validator goes by.
 */
export interface UnsquareWayOptions {
  /**
   * A corner counts as meant to be square if it's within this many degrees of 90 (default 5).
   * The user can change it: `ValidationSystem` makes the validator with their setting
   * (`validator.squareDegrees`, see also `UiSectionValidationRules`).
   */
  degreeThreshold: number;
  /** A building with more nodes than this isn't checked: it's likely mapped in detail (default 10) */
  maxNodes: number;
}


/**
 * Factory that creates a validator for detecting building outlines that have
 * near-right angles that should be squared. Uses orthogonalization to
 * determine if corners deviate from 90 degrees beyond a configurable threshold.
 * @param context - Global shared application context
 * @param options - The threshold, and which buildings to check (see `UnsquareWayOptions`)
 * @returns Validator function
 */
export function validateUnsquareWay(context: Context, options: Partial<UnsquareWayOptions> = {}): ValidatorFunction {
  const type = 'unsquare_way' as ValidatorID;
  const editor = context.systems.editor!;
  const l10n = context.systems.l10n!;

  const degreeThreshold = options.degreeThreshold ?? 5;
  const nodeThreshold = options.maxNodes ?? 10;

  // use looser epsilon for detection to reduce warnings of buildings that are essentially square already
  const epsilon = 0.05;

  /**
   * Tests whether the entity is a building area.
   * @param entity - The entity to check
   * @param graph - The current graph
   * @returns `true` if the entity is a building polygon
   */
  function isBuilding(entity: OsmEntity, graph: Graph): boolean {
    if (entity.type !== 'way' || entity.geometry(graph) !== 'area') return false;
    return !!entity.tags.building && entity.tags.building !== 'no';
  }


  /**
   * Checks whether a building outline has corners out of square.
   * @param entity - The entity to validate
   * @param graph - The current graph
   * @returns  Result object containing issues detected
   */
  const validator = function checkUnsquareWay(entity: OsmEntity, graph: Graph): ValidatorResult {
    const result: ValidatorResult = { issues: [] };
    if (!isBuilding(entity, graph)) return result;

    // don't flag ways marked as physically unsquare
    if (entity.tags.nonsquare === 'yes') return result;

    const way = entity as OsmWay;
    const isClosed = way.isClosed();
    if (!isClosed) return result;   // this building has bigger problems

    // A way will have LineString or Polygon geometry. We can use 'outer' to get these points.
    const points = graph.geometry(way).parts[0]?.local?.outer as Vec2[];
    if (!points) return result;

    // don't flag ways with lots of nodes since they are likely detail-mapped
    const nodes = graph.childNodes(way).slice();    // shallow copy
    if (nodes.length > nodeThreshold + 1) return result;   // +1 because closing node appears twice

    // Bail out if map not fully loaded here - we won't know all the node's parentWays.
    // Don't worry, as more map tiles are loaded, we'll have additional chances to validate it.
    // (Merged, not only downloaded: see `EditSystem.isDataMergedAt`.)
    const osm = context.services.osm;
    if (!osm || nodes.some(node => !editor.isDataMergedAtLoc(node.loc!))) return result;

    // don't flag connected ways to avoid unresolvable unsquare loops
    const hasConnectedSquarableWays = nodes.some(node => {
      return graph.parentWays(node).some(parentWay => {
        if (parentWay.id === entity.id) return false;
        if (isBuilding(parentWay, graph)) return true;

        return graph.parentRelations(parentWay).some(parentRelation => {
          return parentRelation.isMultipolygon() &&
            parentRelation.tags.building &&
            parentRelation.tags.building !== 'no';
        });
      });
    });
    if (hasConnectedSquarableWays) return result;


    if (!geoOrthoCanOrthogonalize(points, isClosed, epsilon, degreeThreshold, true)) return result;

    let autoArgs: [Action, EditLabel] | undefined;
    // don't allow autosquaring features linked to wikidata
    if (!entity.tags.wikidata) {
      // important to use the same `degreeThreshold` as for detection:
      const action = actionOrthogonalize(entity.id, undefined, degreeThreshold);
      const label = { stringID: 'operations.orthogonalize.annotation.feature', stringParams: { n: 1 } };
      autoArgs = [ action, label ];
    }

    result.issues = [new ValidationIssue(context, {
      type: type,
      subtype: 'building',
      severity: 'warning',
      message: function(this: any) {
        const graph = editor.staging.graph;
        const entity = graph.hasEntity(this.entityIds[0]);
        return entity ? l10n.t('issues.unsquare_way.message', {
          feature: l10n.displayLabel(entity, graph)
        }) : '';
      },
      reference: showReference,
      entityIds: [entity.id],
      hash: String(degreeThreshold),
      autoArgs: autoArgs,
      dynamicFixes: function(this: any) {
        return [
          new ValidationFix({
            icon: 'rapid-operation-orthogonalize',
            title: l10n.t('issues.fix.square_feature.title'),
            onClick: function(this: any) {
              const entityID = this.issue.entityIds[0];
              // important to use the same `degreeThreshold` as for detection:
              const action = actionOrthogonalize(entityID, undefined, degreeThreshold);
              editor.animateAndCommitAsync(action, {
                stringID: 'operations.orthogonalize.annotation.feature',
                stringParams: { n: 1 },
                selectionAfter: [entityID]
              });
            }
          }),
/*
          new ValidationFix({     // Tag as unnsquare
            title: l10n.t('issues.fix.tag_as_unsquare.title'),
            onClick: function() {
              const graph = editor.staging.graph;
              const entityID = this.issue.entityIds[0];
              const entity = graph.entity(entityID);
              const tags = { ...entity.tags };  // shallow copy
              tags.nonsquare = 'yes';
              editor.perform(actionChangeTags(entityID, tags));
              editor.commit({
                stringID: 'issues.fix.tag_as_unsquare.annotation',
                selection: [entityID]
              });
            }
          })
*/
        ];
      }
    })];

    return result;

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
        .text(l10n.t('issues.unsquare_way.buildings.reference'));
    }
  };


  validator.type = type;
  return validator;
}
