import { Extent } from '../geo/Extent.ts';
import { OsmEntity, OsmEntityProps } from './OsmEntity.ts';
import { projWgs84ToWorld } from '../geo/proj.ts';
import { RAD2DEG } from '../geo/constants.ts';
import { utilArrayUniq } from '../util/array.ts';
import { vecAngle } from '../geo/vector.ts';

import type { Context } from '../Context.ts';
import type { GeoJSONObject } from '../lib/types.ts';
import type { Graph } from '../lib/Graph.ts';
import type { Vec2 } from '../geo/types.ts';


/**
 * Properties for OsmNode data elements.
 */
export interface OsmNodeProps extends OsmEntityProps {
  /** Geographic location in WGS84 [lon, lat] */
  loc: Vec2;
}


/**
 * What a node is to the ways it's on, see `OsmNode.vertexKind()`:
 * - `'tagged'`: it has interesting tags of its own (a crossing, a gate)
 * - `'structural'`: untagged, but its ways end or intersect there
 * - `'shape'`: it only gives its way its shape
 */
export type VertexKind = 'tagged' | 'structural' | 'shape';


/**
 * This class contains the data for an OSM Node.
 * @see https://wiki.openstreetmap.org/wiki/Node
 *
 * Properties available:
 * - `geoms` - Geometry object (inherited from `AbstractData`)
 * - `props` - Properties object (inherited from `AbstractData`)
 * - `tags`  - Object containing key-value string pairs for the OSM tags (inherited from `OsmEntity`)
 * - `loc`   - Accessor for the `loc` property, used to get WGS84 coordinate for this Node
 */
export class OsmNode extends OsmEntity {

  /**
   * Data elements may be constructed by passing an application context or another data element.
   * They can also accept an optional properties object.
   * @param otherOrContext - copy another data element, or pass application context
   * @param props - Properties to assign to the data element
   * @param adopt - `true` to keep `props` as they are instead of copying them, when nothing else holds them (see `EditSystem.merge`)
   */
  public constructor(otherOrContext: OsmNode | Context, props: Partial<OsmNodeProps> = {}, adopt: boolean = false) {
    super(otherOrContext, props, adopt);
    this.props.type = 'node';

    if (!this.props.id) {  // no ID provided - generate one
      this.props.id = 'n-' + this.context.next('node');
    }

    // For consistency, offer a `this.id` property.
    this.id = this.props.id;

    // A copy at the same location keeps the other node's geometry (it's never changed in place).
    const otherLoc = (otherOrContext instanceof OsmNode) ? otherOrContext.loc : undefined;
    const loc = this.loc;
    const sameLoc = !!otherLoc && !!loc && otherLoc[0] === loc[0] && otherLoc[1] === loc[1];
    if (sameLoc) {
      this._geoms = (otherOrContext as OsmNode).geoms;
    } else {
      this._geoms = null!;    // built when it's first asked for (see `OsmEntity.geoms`)
    }
  }

  /**
   * The node's extent (in WGS84 lon/lat): its location.
   * A node whose geometry hasn't been built gets a new `Extent` each time, and stays without one.
   * @return  The Extent, or `undefined` if the node has no location
   */
  public override extent(): Extent | undefined {
    if (this._geoms) return this._geoms.orig?.extent;
    const loc = this.loc;
    return (Array.isArray(loc) && loc.length >= 2) ? new Extent(loc) : undefined;
  }

  /**
   * Whether the node's location is within the given Extent.
   * @param other - the test extent
   * @returns `true` if it is, `false` if not
   */
  public override intersects(other: Extent): boolean {
    return this.extent()?.intersects(other) ?? false;
  }

  /**
   * The node's location in world coordinates, worked out from `loc` each time.
   * For code that looks at every node and needs only this: asking for `geoms` builds the node's
   * whole `Geometry` and keeps it.
   * @return  `[x, y]` in world coordinates, or `undefined` if the node has no location
   */
  public worldCoord(): Vec2 | undefined {
    const loc = this.loc;
    return (Array.isArray(loc) && loc.length >= 2) ? projWgs84ToWorld(loc) as Vec2 : undefined;
  }


  /**
   * Geographic location in WGS84 [lon, lat]
   * @return  `[lon, lat]` coordinate pair, or `undefined` if not set
   * @readonly
   */
  public get loc(): Vec2 | undefined {
    return (this.props as Partial<OsmNodeProps>).loc;
  }

  /**
   * Returns a GeoJSON representation of the OsmNode.
   * Nodes are represented by a Feature with a Point geometry.
   * @param _graph - Unused for OsmNode
   * @returns GeoJSON representation of the OsmNode
   */
  public asGeoJSON(_graph?: Graph): GeoJSONObject {
    let geometry: GeoJSON.Point | null = null;

    const coords = this.loc;
    if (Array.isArray(coords) && coords.length >= 2) {
      geometry = {
        type: 'Point',
        coordinates: coords
      };
    }

    return {
      type: 'Feature',
      id: this.id,
      properties: this.tags,
      geometry: geometry
    };
  }

  /**
   * Returns a JXON representation of the OsmNode.
   * For OSM Entities, this is used to prepare an OSM changeset XML.
   * @param changesetID - optional changeset ID to include in the output
   * @returns JXON representation of the OsmNode
   */
  public asJXON(changesetID?: string): Record<string, unknown> {
    const loc = this.loc;
    const result: Record<string, unknown> = {
      node: {
        '@id': this.osmId(),
        '@lon': loc?.[0],
        '@lat': loc?.[1],
        '@version': (this.props.version || 0),
        tag: Object.keys(this.tags).map(k => {
          return { keyAttributes: { k: k, v: this.tags[k] } };
        })
      }
    };
    if (changesetID) {
      (result.node as Record<string, unknown>)['@changeset'] = changesetID;
    }
    return result;
  }

  /**
   * Returns 'point' if this Node is standalone, or 'vertex' if is along a parent Way.
   * @param graph - the Graph that holds the topology needed
   * @returns 'point' or 'vertex'
   */
  public geometry(graph: Graph): 'point' | 'vertex' {
    return this.memoized<'point' | 'vertex'>(graph, 'geometry') ?? this.memo(graph, 'geometry', () => {
      const parents = graph.parentWays(this);
      return parents.length === 0 ? 'point' : 'vertex';
    });
  }

  /**
   * Moves this node to a new location.
   * @param loc - the new location, in WGS84 coordinate [longitude, latitude]
   * @returns A new Node copied from this Node, but with the updated location
   */
  public move(loc: Vec2): this {
    return this.update({ loc: loc });
  }

  /**
   * A node is "degenerate" if its location is not a proper WGS84 [longitude,latitude] coordinate.
   * @returns `true` if the node is degenerate, `false` if not.
   */
  public isDegenerate(): boolean {
    const loc = this.loc;
    return !(
      Array.isArray(loc) && loc.length === 2 &&
      loc[0] >= -180 && loc[0] <= 180 &&
      loc[1] >= -90 && loc[1] <= 90
    );
  }

  /**
   * Returns the directions, in degrees, that this node points, given the tags present.
   * @param graph - the Graph that holds the topology needed
   * @returns Array of azimuth angles in degrees
   */
  public directions(graph: Graph): number[] {
    let val: string;

    // which tag to use?
    if (this.isHighwayIntersection(graph) && (this.tags.stop || '').toLowerCase() === 'all') {
      // all-way stop tag on a highway intersection
      val = 'all';

    } else {
      // Generic `direction` tag
      val = (this.tags.direction || '').toLowerCase();

      // Look for a better suffix-style `*:direction` tag
      const re = /:direction$/i;
      for (const [k, v] of Object.entries(this.tags)) {
        if (re.test(k)) {
          val = v.toLowerCase();
          break;
        }
      }
    }

    if (val === '') return [];

    const cardinal: Record<string, number> = {
      north: 0,             n: 0,
      northnortheast: 22,   nne: 22,
      northeast: 45,        ne: 45,
      eastnortheast: 67,    ene: 67,
      east: 90,             e: 90,
      eastsoutheast: 112,   ese: 112,
      southeast: 135,       se: 135,
      southsoutheast: 157,  sse: 157,
      south: 180,           s: 180,
      southsouthwest: 202,  ssw: 202,
      southwest: 225,       sw: 225,
      westsouthwest: 247,   wsw: 247,
      west: 270,            w: 270,
      westnorthwest: 292,   wnw: 292,
      northwest: 315,       nw: 315,
      northnorthwest: 337,  nnw: 337
    };


    const vals = val.split(';');
    const results: number[] = [];

    for (let v of vals) {
      // swap cardinal for numeric directions
      if (cardinal[v] !== undefined) {
        v = String(cardinal[v]);
      }

      // `v` looks like a numeric direction - just append to results
      if (v !== '' && !isNaN(+v)) {
        results.push(+v);
        continue;
      }

      // `v` looks like a string direction - look at nearby nodes
      const lookBackward = (this.tags['traffic_sign:backward'] || v === 'backward' || v === 'both' || v === 'all');
      const lookForward = (this.tags['traffic_sign:forward'] || v === 'forward' || v === 'both' || v === 'all');
      if (!lookForward && !lookBackward) continue;

      // Gather nodes to look at
      const nodeIDs = new Set<string>();
      for (const parent of graph.parentWays(this)) {
        if (parent.geometry(graph) !== 'line') continue;
        if (!(parent.tags.highway || parent.tags.railway || parent.tags.waterway || parent.tags.aeroway)) continue;  // not routable?

        if (lookForward) {
          for (const nodeID of parent.adjacentNodeIDs(this.id, 'before')) {
            nodeIDs.add(nodeID);  // look back to prev node
          }
        }
        if (lookBackward) {
          for (const nodeID of parent.adjacentNodeIDs(this.id, 'after')) {
            nodeIDs.add(nodeID);  // look ahead to next node
          }
        }
      }

      for (const nodeID of nodeIDs) {
        // +90 because vecAngle returns angle from X axis, not Y (north)
        const a = this.worldCoord();
        const b = (graph.hasEntity(nodeID) as OsmNode | undefined)?.worldCoord();
        if (!a || !b) continue;
        results.push((vecAngle(a, b) * RAD2DEG) + 90);
      }
    }

    return utilArrayUniq(results).sort((a, b) => a - b);
  }

  /**
   * Returns `true` if this node is an endpoint of a parent way.
   * @param graph - the Graph that holds the topology needed
   * @returns `true` if this node is an endpoint on a parent way, `false` if not
   */
  public isEndpoint(graph: Graph): boolean {
    return this.memo(graph, 'isEndpoint', () => {
      const id = this.id;
      return graph.parentWays(this).filter(parent => {
        return !parent.isClosed() && !!parent.affix(id);
      }).length > 0;
    });
  }

  /**
   * Returns `true` if this node is connected to multiple parent ways
   * @param graph - the Graph that holds the topology needed
   * @returns `true` if this node is connected to multiple parent ways, `false` if not
   */
  public isConnected(graph: Graph): boolean {
    return this.memo(graph, 'isConnected', () => {
      const parents = graph.parentWays(this);

      if (parents.length > 1) {  // vertex is connected to multiple parent ways
        for (const parent of parents) {
          if (parent.geometry(graph) === 'line' && parent.hasInterestingTags()) return true;
        }
      } else if (parents.length === 1) {
        const way = parents[0];
        const nodes = way.nodes.slice();
        if (way.isClosed()) {
          nodes.pop();  // ignore connecting node if closed
        }

        // return true if vertex appears multiple times (way is self intersecting)
        return nodes.indexOf(this.id) !== nodes.lastIndexOf(this.id);
      }

      return false;
    });
  }

  /**
   * Returns `true` if this node has multiple connections:
   *  - a Node with multiple parents, OR
   *  - a Node connected to a single parent in multiple places.
   * @param graph - the Graph that holds the topology needed
   * @returns `true` if this node has multiple connections
   */
  public isShared(graph: Graph): boolean {
    return this.memo(graph, 'isShared', () => {
      const parents = graph.parentWays(this);

      if (parents.length === 0) return false;  // no parents
      if (parents.length > 1) return true;     // multiple parents

      // single parent
      const parent = parents[0];

      // If parent is a closed loop, don't count the last node in the nodelist as doubly connected
      const end = parent.isClosed() ? parent.nodes.length - 1 : parent.nodes.length;
      for (let i = 0, count = 0; i < end; i++) {
        if (this.id === parent.nodes[i]) count++;
        if (count > 1) return true;
      }
      return false;
    });
  }

  /**
     * Returns `true` when a node is "interesting":
     *  - A Node shared by more than one parent way,
     *  - A member of a relation, or
     *  - Having interesting tags
     * Uninteresting nodes can generally be removed when editing.
   * @param graph - the Graph that holds the topology needed
   * @returns `true` if this Node is interesting
   */
  public isInteresting(graph: Graph): boolean {
    return graph.parentWays(this).length > 1 ||
      graph.parentRelations(this).length > 0 ||
      this.hasInterestingTags();
  }

  /**
   * Returns an array of parent ways that intersect at this node.
   * Only linear parent ways with tagging for 'highway', 'railway', 'aeroway', 'waterway' are considered.
   * @param graph - the Graph that holds the topology needed
   * @returns parent ways that intersect at this node.
   */
  public parentIntersectionWays(graph: Graph): unknown[] {
    return this.memo(graph, 'parentIntersectionWays', () => {
      return graph.parentWays(this).filter(parent => {
        return (parent.tags.highway ||
          parent.tags.waterway ||
          parent.tags.railway ||
          parent.tags.aeroway) &&
          parent.geometry(graph) === 'line';
      });
    });
  }

  /**
   * Returns `true` if this node is an intersection, see `parentIntersectionWays`.
   * @param graph - the Graph that holds the topology needed
   * @returns `true` if this node is an intersection of parent ways, `false` if not
   */
  public isIntersection(graph: Graph): boolean {
    return this.parentIntersectionWays(graph).length > 1;
  }

  /**
   * Says what this node is to the ways it's on, in one memoized answer.
   * Most nodes only give a way its shape, and a map shows those only for what's selected. A map
   * layer asks this of every node around the view, so it has to be cheap to ask again.
   * @param graph - the Graph that holds the topology needed
   * @returns the kind of vertex, or `null` if this node isn't on a way (it's a point)
   */
  public vertexKind(graph: Graph): VertexKind | null {
    return this.memo(graph, 'vertexKind', () => {
      if (this.geometry(graph) !== 'vertex') return null;
      if (this.hasInterestingTags()) return 'tagged';
      if (this.isEndpoint(graph) || this.isIntersection(graph)) return 'structural';
      return 'shape';
    });
  }

  /**
   * Like `isIntersection`, but just for highways.
   * @param graph - the Graph that holds the topology needed
   * @returns `true` if this node is an intersection of parent highways, `false` if not
   */
  public isHighwayIntersection(graph?: Graph): boolean {
    if (!graph) return false;
    return this.memo(graph, 'isHighwayIntersection', () => {
      return graph.parentWays(this).filter(parent => {
        return parent.tags.highway && parent.geometry(graph) === 'line';
      }).length > 1;
    });
  }

  /**
   * Returns `true` if this node is along an address interpolation line.
   * @param graph - the Graph that holds the topology needed
   * @returns `true` if this node is along an address interpolation line, `false` if not
   */
  public isOnAddressLine(graph: Graph): boolean {
    return this.memo(graph, 'isOnAddressLine', () => {
      return graph.parentWays(this).filter(parent => {
        return parent.tags.hasOwnProperty('addr:interpolation') && parent.geometry(graph) === 'line';
      }).length > 0;
    });
  }

}
