import { actionAddMidpoint } from './add_midpoint.ts';
import { actionAutofix } from './autofix.ts';
import { GeoJSONData, OsmEntity, OsmNode, OsmRelation, OsmWay } from '../data/index.ts';
import { geoMetersToWorld } from '../geo/geom.ts';
import { Graph } from '../lib/Graph.ts';
import { Extent, geoMetersToLat, geoMetersToLon, projWorldToWgs84, vecAdd, vecLength, vecProject, vecSubtract } from '@rapid-sdk/math';
import { validateAlmostJunction } from '../validators/almost_junction.ts';
import { validateCrossingWays } from '../validators/crossing_ways.ts';

import type { Action } from './types.ts';
import type { AlmostJunctionOptions } from '../validators/almost_junction.ts';
import type { Context } from '../Context.ts';
import type { EntityType, OsmRelationMember, OsmTags } from '../data/types.ts';
import type { JoinPoint } from '../lib/end_join.ts';
import type { LineJoins } from '../core/ConflationSystem.ts';
import type { RapidDataDictionary } from '../lib/index.ts';
import type { ValidationIssue } from '../lib/ValidationIssue.ts';
import type { Vec2 } from '@rapid-sdk/math';

/** How close a join's location must be to a segment of the target way to be inserted there, in meters */
const ON_EDGE_METERS = 0.5;
/** How far around an accepted line to look for ways whose ends may stop at it, in meters (see `joinEnds`) */
const END_SEARCH_METERS = 5;
/** The almost junction validator's options, for the ends of an accepted line (see `joinEnds`) */
const ACCEPT_END_OPTIONS: Partial<AlmostJunctionOptions> = { sameKind: true };


/**
 * Extended Action that includes additional methods.
 */
export interface RapidAcceptAction extends Action {
  /** Returns the set of _original_ dataIDs that were accepted */
  getAcceptedIDs(): Set<DataID>;
  /** Returns the id of the newly-accepted feature - used to select it */
  getNewID(): EntityID | undefined;
}


/**
 * Accepts a Rapid feature from an external dataset into the main graph.
 * Handles nodes, ways, and relations, including connection points to existing ways.
 * @param   datum  - Data to accept - should be OSMEntity-like or GeoJSONData-like.
 * @param   joins  - Optional: where an end of the accepted line should connect to the existing way
 *                   that it was cut from: the line is a run of a longer line, and the stretch next
 *                   to it is already mapped (see `ConflationSystem.getJoins`). A join that no
 *                   longer fits the graph is skipped. (What the other ends connect to isn't
 *                   passed in: see `joinEnds`.)
 *                   (Where the line crosses a way isn't passed in: see `joinCrossings`.)
 * @return  An Action function that adds the given Rapid feature to the main graph
 */
export function actionRapidAcceptFeature(datum: OsmEntity | GeoJSONData, joins?: LineJoins): RapidAcceptAction {

  // Mapping of oldid -> newid.  Not all old ids will be in here!
  // (e.g. In the case of a GeoJSON line, we will create a lot of new OsmNodes for the coordinates.)
  const old2new = new Map<DataID, EntityID>();  // oldid to newid
  // All original IDs that were accepted
  const acceptedIDs = new Set<DataID>();
  // The newID of the accepted feature, if any.
  let newID: EntityID | undefined;

  /**
   * Accepts a Rapid feature from an external dataset into the main graph.
   * @param   graph - the starting Graph
   * @return  The modified Graph
   */
  const action: RapidAcceptAction = ((graph: Graph): Graph => {

    const context = graph.context;
    const rapid = context.systems.rapid!;

    const datasetID = datum.props.datasetID as DatasetID;
    const dataset = rapid.catalog.get(datasetID);
    const dictionary = dataset?.dictionary;
    const spatialID = dataset?.spatialID;
    if (!dataset || !dictionary || !spatialID) return graph;

    // If we end up accepting a new way, trigger the autoconnect code below.
    let newEntities: OsmEntity[] | undefined | null;

    // Data is "GeoJSON-like".  Convert it to OSM Entities.
    if (datum instanceof GeoJSONData) {
      newEntities = acceptGeoJSON(context, dictionary, datum);

    // Data is already "OSM-like" - we should expect to find a graph that holds the OSM Entities.
    } else if (datum instanceof OsmEntity) {
      const serviceID = datum.props.serviceID as ServiceID;
      const service = context.services[serviceID] as any;
      if (typeof service?.graph !== 'function') return graph;  // bail out

      const extGraph = service.graph(datasetID);
      const extEntity = extGraph?.entity(datum.id);
      if (!extEntity || !extGraph) return graph;   // bail out

      if (extEntity.type === 'node') {
        newEntities = acceptNode(extEntity as OsmNode, extGraph);
      } else if (extEntity.type === 'way') {
        newEntities = acceptWay(extEntity as OsmWay, extGraph);
      } else if (extEntity.type === 'relation') {
        newEntities = acceptRelation(extEntity as OsmRelation, extGraph);
      }
    }

    if (!newEntities?.length) return graph;  // nothing to do
    graph.replace(newEntities);

    const newEntity = newEntities.at(-1);   // the last one is the main one.
    newID = newEntity?.id;

    if (newEntity instanceof OsmWay) {
      if (joins?.start) applyJoin(newEntity.id, 'start', joins.start);
      if (joins?.end) applyJoin(newEntity.id, 'end', joins.end);
      joinEnds(newEntity.id);
      joinCrossings(newEntity.id);
      const accepted = graph.hasEntity(newEntity.id);   // (a join can leave nothing of a short way)
      if (accepted instanceof OsmWay) attemptAutoconnect(accepted, graph);
    }

    return graph.commit();


    /**
     * Connects the ends of the newly accepted way to what they stop at, with the fix of the
     * almost junction validator, if its dataset is matched against the map and says that its ends
     * join (`ConflationSettings.joinEnds`). The joins that were handed in come first: where the
     * way was cut from a longer line, only the matcher knows what it joins.
     *
     * Then the same from the other side: an end of a way nearby that stops at the new way joins
     * it. The validator checks the ends of the way it's given, so it's given those ways too, and
     * only what they'd connect to the new way is fixed.
     * @param  wayID - The newly accepted way
     */
    function joinEnds(wayID: EntityID): void {
      const conflation = context.systems.conflation;
      const editor = context.systems.editor;
      if (!conflation?.isEnabled(dataset!) || !dataset!.conflation.joinEnds) return;
      if (!editor) return;

      graph.commit();
      const validator = validateAlmostJunction(context, ACCEPT_END_OPTIONS);
      actionAutofix([{ entityID: wayID, validator: validator }])(graph);

      const way = graph.hasEntity(wayID) as OsmWay | undefined;
      const extent = way && graph.extent(way);
      if (!extent) return;
      const lat = extent.center()[1];
      const pad: Vec2 = [geoMetersToLon(END_SEARCH_METERS, lat), geoMetersToLat(END_SEARCH_METERS)];
      const around = new Extent(vecSubtract(extent.min, pad), vecAdd(extent.max, pad));
      const nearbyIDs = new Set<EntityID>(editor.waySegments(around, graph).map(segment => segment.wayID));
      nearbyIDs.delete(wayID);

      // (An issue lists the way, its end node, and the way that the end would connect to.)
      const reachesNewWay = (issue: ValidationIssue): boolean => issue.entityIds?.[2] === wayID;
      const targets = [...nearbyIDs].map(nearbyID => ({ entityID: nearbyID, validator: validator }));
      actionAutofix(targets, reachesNewWay)(graph);
    }


    /**
     * Connects the newly accepted way to the ways that it crosses, if its dataset is matched
     * against the map and says that its lines join where they cross (`ConflationSettings.joinCrossings`).
     * The crossing ways validator finds the crossings and its fix connects them, every one that it
     * can fix without asking. So a join is what the validator would have asked the user for: it
     * leaves a bridge over a road alone, tags the node where a path crosses a street as a crossing,
     * and reuses a node that's close by. Nothing else says what may connect.
     * The ends are joined first: an end that was put on a way doesn't cross it.
     * @param  wayID - The newly accepted way
     */
    function joinCrossings(wayID: EntityID): void {
      const conflation = context.systems.conflation;
      if (!conflation?.isEnabled(dataset!) || !dataset!.conflation.joinCrossings) return;

      graph.commit();
      actionAutofix([{ entityID: wayID, validator: validateCrossingWays(context) }])(graph);
    }


    /**
     * Connects one end of the newly accepted way to an existing way.
     * Either the end reuses an existing node of that way, or the end node moves onto the way's
     * segment and is inserted there. If the graph no longer matches the join (the way or node is
     * gone, the node moved, or the segment was changed), the join is skipped and the end stays where it is.
     * @param  wayID - The newly accepted way
     * @param  which - Which end of it to connect
     * @param  join  - Where to connect it
     */
    function applyJoin(wayID: EntityID, which: 'start' | 'end', join: JoinPoint): void {
      const way = graph.entity(wayID) as OsmWay;
      const target = graph.hasEntity(join.wayID) as OsmWay | undefined;
      if (!target) return;

      const endNodeID = (which === 'start' ? way.first() : way.last())!;
      if (way.isClosed()) return;   // don't join the ends of a ring

      // A node that moved since the join was found is no longer where the run connects, so it's
      // treated like a node that's gone: the run joins the segment at `coord`, if there still is one.
      if (join.nodeID && target.nodes.includes(join.nodeID) && distanceToNode(join.nodeID, join.coord) <= ON_EDGE_METERS) {
        // The other end may have joined this same node already (both ends near one corner):
        // joining this end there too would close the way, so this end stays where it is.
        if (way.nodes.includes(join.nodeID)) return;

        // Reuse the existing node, and drop the end node we created for this end.
        graph.replace(way.replaceNode(endNodeID, join.nodeID));
        graph.remove(graph.entity(endNodeID));

      } else {
        // Move our end node onto the existing way's segment, and insert it there.
        // The recorded edge may have been split already (e.g. by the other end's join), or its nodes
        // moved since the join was found, so fall back to the segment that `coord` lies on now.
        const isOnEdge = join.edge && target.isAdjacent(join.edge[0], join.edge[1]) && distanceToEdge(join.edge, join.coord) <= ON_EDGE_METERS;
        const edge = isOnEdge ? join.edge : edgeAt(target, join.coord);
        if (!edge) return;
        const endNode = graph.entity(endNodeID) as OsmNode;
        actionAddMidpoint({ loc: projWorldToWgs84(join.coord), edge: edge }, endNode)(graph);
      }
    }


    /**
     * Finds the segment of a way that a point lies on: the closest one, since a way that doubles back
     * (a thin ring, a hairpin) can have more than one within `ON_EDGE_METERS`.
     * @param  way - The way to search
     * @param  coord - The point, in world coordinates
     * @return The segment's node ids, or `undefined` if `coord` isn't on the way (within `ON_EDGE_METERS`)
     */
    function edgeAt(way: OsmWay, coord: Vec2): [EntityID, EntityID] | undefined {
      let best: [EntityID, EntityID] | undefined;
      let bestDistance = ON_EDGE_METERS;
      for (let i = 0; i < way.nodes.length - 1; i++) {
        const edge: [EntityID, EntityID] = [way.nodes[i], way.nodes[i + 1]];
        const distance = distanceToEdge(edge, coord);
        if (distance <= bestDistance) {
          best = edge;
          bestDistance = distance;
        }
      }
      return best;
    }


    /**
     * Returns how far a point is from a node, as the graph has it now.
     * @param  nodeID - The node's id
     * @param  coord - The point, in world coordinates
     * @return The distance in meters, or `Infinity` if the node is missing
     */
    function distanceToNode(nodeID: EntityID, coord: Vec2): number {
      const node = graph.hasEntity(nodeID) as OsmNode | undefined;
      if (!node?.loc) return Infinity;
      const nodeCoord = graph.geometry(node).parts[0].world?.coords as Vec2 | undefined;  // A node should have a single world coord
      if (!nodeCoord) return Infinity;
      return vecLength(nodeCoord, coord) / geoMetersToWorld(1, node.loc[1]);
    }


    /**
     * Returns how far a point is from a segment, as the graph has it now.
     * @param  edge - The segment's node ids
     * @param  coord - The point, in world coordinates
     * @return The distance in meters, or `Infinity` if a node of the segment is missing
     */
    function distanceToEdge(edge: [EntityID, EntityID], coord: Vec2): number {
      const a = graph.hasEntity(edge[0]) as OsmNode | undefined;
      const b = graph.hasEntity(edge[1]) as OsmNode | undefined;
      if (!a?.loc || !b?.loc) return Infinity;
      const coordA = graph.geometry(a).parts[0].world?.coords as Vec2 | undefined;  // A node should have a single world coord
      const coordB = graph.geometry(b).parts[0].world?.coords as Vec2 | undefined;
      if (!coordA || !coordB) return Infinity;
      const closest = vecProject(coord, [coordA, coordB]);
      return closest ? closest.distance / geoMetersToWorld(1, a.loc[1]) : Infinity;
    }


    /**
     * Copies an external node, stripping any metadata.
     * @param   extNode - The external OsmNode to accept
     * @param   extGraph - The external Graph to accept from
     * @return  Array containing the newly-created node
     */
    function acceptNode(extNode: OsmNode, extGraph: Graph): OsmEntity[] {
      acceptedIDs.add(extNode.dataID);
      const n = new OsmNode(extNode, { id: undefined });   // copy external node, generate new ID
      old2new.set(extNode.id, n.id);
      n.props.tags = dictionary!.applyTransforms(extNode.tags);
      removeMetadata(n);
      return [n];
    }


    /**
     * Copies an external way and child nodes, stripping any metadata.
     * @param   extWay - The external OsmWay to accept
     * @param   extGraph - The external Graph to accept from
     * @return  Array containing newly-created nodes and ways
     */
    function acceptWay(extWay: OsmWay, extGraph: Graph): OsmEntity[] {
      acceptedIDs.add(extWay.dataID);
      const w = new OsmWay(extWay, { id: undefined });   // copy external way, generate new ID
      old2new.set(extWay.id, w.id);
      w.props.tags = dictionary!.applyTransforms(extWay.tags);
      removeMetadata(w);

      const newEntities: OsmEntity[] = [];
      const newNodeIDs: EntityID[] = [];
      for (const extNodeID of w.nodes) {
        const newNodes = acceptNode(extGraph!.entity(extNodeID) as OsmNode, extGraph);
        newEntities.push(newNodes[0]);
        newNodeIDs.push(newNodes[0].id);
      }

      w.props.nodes = newNodeIDs;
      newEntities.push(w);
      return newEntities;
    }


    /**
     * Recursively copies an external Relation and all child members, stripping metadata.
     * @param   extRelation - The external OsmRelation to accept
     * @param   extGraph - The external Graph to accept from
     * @return  Array containing the newly-created Entities
     */
    function acceptRelation(extRelation: OsmRelation, extGraph: Graph): OsmEntity[] {
      if (old2new.has(extRelation.id)) return [];   // done already, avoid recursion

      acceptedIDs.add(extRelation.dataID);
      const r = new OsmRelation(extRelation, { id: undefined });  // copy external relation, generate new ID
      old2new.set(extRelation.id, r.id);
      r.props.tags = dictionary!.applyTransforms(extRelation.tags);
      removeMetadata(r);

      const newEntities: OsmEntity[] = [];
      const newMembers: OsmRelationMember[] = [];
      for (const extMember of r.members) {
        const extEntity = extGraph!.entity(extMember.id);

        if (extEntity.type === 'node') {
          newEntities.push( ...acceptNode(extEntity as OsmNode, extGraph) );
        } else if (extEntity.type === 'way') {
          newEntities.push( ...acceptWay(extEntity as OsmWay, extGraph) );
        } else if (extEntity.type === 'relation') {
          newEntities.push( ...acceptRelation(extEntity as OsmRelation, extGraph) );
        } else {
          continue;  // skip unknown types
        }

        const replaceID = old2new.get(extMember.id);
        if (replaceID) {
          newMembers.push(Object.assign(extMember, { id: replaceID }));
        }
      }

      r.props.members = newMembers;
      newEntities.push(r);
      return newEntities;
    }


    /**
     * After adding a way, automatically connect it to existing features (the `autoConnect`
     * poweruser feature).
     * @param  way   - the newly accepted OsmWay
     * @param  graph - the current Graph
     */
    function attemptAutoconnect(way: OsmWay, graph: Graph): void {
      const context = graph.context;
      const conflation = context.systems.conflation;
      const rapid = context.systems.rapid;
      const spatial = context.systems.spatial;

      if (!rapid?.isPoweruserFeatureEnabled('autoConnect') || !spatial) return;

      graph = graph.commit();

      // 1. If there are unaccepted nodes in the external dataset at the same location as
      // the node that we just added, mark them accepted also and import their tags.
      for (const nodeID of way.nodes) {
        const coord = graph.geometry(graph.entity(nodeID)).parts[0].world?.coords as Vec2;  // A node should have a single world coord
        if (!coord) continue;

        const extHits = spatial.getItemsAtCoord(spatialID!, coord);
        for (const hit of extHits) {
          const other = hit.contents as OsmEntity | GeoJSONData;
          const otherID = other.dataID;
          // TODO this should work for geojson-like data too
          if (other.type !== 'node') continue;
          if (rapid.isAcceptedOrIgnored(otherID) || acceptedIDs.has(otherID)) continue;

          // Treat this node as accepted, but not actually accept it into the graph.
          // We only really want it for its tags.
          const extNode = other as OsmNode;
          acceptedIDs.add(extNode.dataID);
          const copy = new OsmNode(extNode);
          copy.props.tags = dictionary!.applyTransforms(extNode.tags);
          removeMetadata(copy);
          // merge the external node's tags into the existing node (a new node, entities aren't changed in place)
          const node = graph.entity(nodeID) as OsmNode;
          graph.replace(node.update({ tags: { ...node.tags, ...copy.tags } }));
        }
      }

      // 2. Run the validator for almost junction and autofix whatever it found,
      // 3. then the validator for crossing ways, on the way as the first fixes left it.
      // With conflation on for the dataset, both are left out: what the way connects to is the
      // dataset's to say (`ConflationSettings.joinEnds` and `joinCrossings`, see `joinCrossings` above).
      // The almost junction fix isn't what joins its ends. It moves a free end up to 5 m onto any
      // highway it points at: a sidewalk's end into the street beside it, or over the first meters
      // of the next line of the dataset.
      if (dataset && conflation?.isEnabled(dataset)) return;

      actionAutofix([
        { entityID: way.id, validator: validateAlmostJunction(context) },
        { entityID: way.id, validator: validateCrossingWays(context) }
      ])(graph);
    }

  }) as RapidAcceptAction;


  /**
   * Accessor to get _all_ the ids that were accepted by the action.
   * When accepting a way, we also accept child nodes.
   * When accepting a relation, we also accept child members.
   * When autoconnecting, we also try to accept other nodes that are in the same place as the accepted nodes.
   * @return  Set of all ids that were accepted (not just the Entity that the user clicked on)
   */
  action.getAcceptedIDs = () => acceptedIDs;

  /**
   * Accessor to get the new id that the action created.
   * @return  The newID of the accepted feature, if any.
   */
  action.getNewID = () => newID;

  return action;


  /**
   * Deletes all Rapid-specific metadata from an entity's props and tags in place.
   * @param  entity - The entity to strip metadata from (mutated in place)
   */
  function removeMetadata(entity: OsmEntity): void {
    const props = entity.props as Record<string, unknown>;
    const tags = props.tags as OsmTags;

    delete props.fbID;
    delete props.serviceID;
    delete props.datasetID;
    delete props.spatialID;   // the accepted entity is OSM data now
    delete tags.conn;
    delete tags.orig_id;
    delete tags.debug_way_id;
    delete tags.import;
    delete tags.dupe;
  }


  /**
   * Convert a GeoJSONData feature to OSM Entities.
   * @param context
   * @param dictionary - data dictionary, needed to convert source tags into target tags
   * @param data - the GeoJSON feature that we fetched
   * @return An array of OSMEntities for that feature, or `null` if we skipped it
   */
  function acceptGeoJSON(context: Context, dictionary: RapidDataDictionary, data: GeoJSONData): OsmEntity[] | null {

    // NOTE:  Expect a single part - No Multitypes for now (maybe not needed)
    const geom = data.geoms.parts[0];
    const orig = geom?.orig;   // original WGS84 data
    if (!orig) return null;

    const newEntities: OsmEntity[] = [];
    const nodemap = new Map<string, OsmNode>();

    // Accept the original id
    acceptedIDs.add(data.dataID);

    // Convert source properties to target tags
    const tags = dictionary.applyTransforms(data.properties ?? {});

    // Point:  make a single node
    if (geom.type === 'Point') {
      const n = new OsmNode(context, { loc: orig.coords as Vec2, tags: tags });
      return [n];

    // LineString:  make nodes, single way
    } else if (geom.type === 'LineString') {
      const nodelist = acceptCoordinates(orig.coords as Vec2[]);
      if (nodelist.length < 2) return null;

      const w = new OsmWay(context, { nodes: nodelist, tags: tags });
      newEntities.push(w);
      return newEntities;

    // Polygon:  make nodes, way(s), possibly a relation
    } else if (geom.type === 'Polygon') {
      const ways: OsmWay[] = [];
      for (const ring of orig.coords ?? []) {
        const nodelist = acceptCoordinates(ring as Vec2[]);
        if (nodelist.length < 3) continue;

        const first = nodelist.at(0)!;
        const last = nodelist.at(-1)!;
        if (first !== last) {
          nodelist.push(first);   // sanity check, ensure rings are closed
        }

        const w = new OsmWay(context, { nodes: nodelist });
        ways.push(w);
      }

      if (ways.length === 1) {  // single ring, assign tags and return
        const w = ways[0];
        w.props.tags = tags;
        newEntities.push(w);
      } else {  // multiple rings, make a multipolygon relation with inner/outer members
        const members = ways.map((w, i) => {
          newEntities.push(w);
          return {
            id: w.id,
            role: (i === 0 ? 'outer' : 'inner'),
            type: 'way' as EntityType
          };
        });
        tags.type = 'multipolygon';
        const r = new OsmRelation(context, { members: members, tags: tags });
        newEntities.push(r);
      }

      return newEntities;
    }

    return null;


    /**
     * Parse GeoJSON coordinate data into OSM Nodes.
     * Accepts a LineString coordinates or single Polygon coordinate ring
     * @param coords
     */
    function acceptCoordinates(coords: GeoJSON.Position[]): EntityID[] {
      const nodelist: EntityID[] = [];
      for (const coord of coords) {
        const key = coord.toString();
        let n = nodemap.get(key);
        if (!n) {
          n = new OsmNode(context, { loc: coord as Vec2 });
          newEntities.push(n);
          nodemap.set(key, n);
        }
        nodelist.push(n.id);
      }
      return nodelist;
    }
  }

}

