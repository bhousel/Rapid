import { selection } from 'd3-selection';
import { geoArea, geoLength, geoCentroid } from 'd3-geo';
import geojsonRewind from '@mapbox/geojson-rewind';
import { Extent } from '../../geo/Extent.ts';
import { geoSphericalDistance } from '../../geo/geo.ts';
import { utilGetAllNodes } from '../../util/osm.ts';

import { AbstractUiCard } from './AbstractUiCard.ts';
import { MarkerData } from '../../data/MarkerData.ts';
import { OsmEntity } from '../../data/OsmEntity.ts';
import { uiIcon } from '../icon.ts';
import { utilCmd } from '../../util/cmd.ts';

import type { AbstractData } from '../../data/AbstractData.ts';
import type { Context } from '../../Context.ts';
import type { D3EnterSelection, D3Selection } from 'd3-selection';
import type { Graph } from '../../lib/Graph.ts';
import type { OsmNode } from '../../data/OsmNode.ts';
import type { OsmWay } from '../../data/OsmWay.ts';
import type { Vec2 } from '../../geo/types.ts';


// using WGS84 authalic radius (6371007.1809 m)
function radiansToMeters(r: number): number {
  return r * 6371007.1809;
}

// http://gis.stackexchange.com/a/124857/40446
function steradiansToSqmeters(r: number): number {
  return r / (4 * Math.PI) * 510065621724000;
}


function asLineString(feature: any): any {
  const geom = feature.geometry;
  if (geom.type === 'LineString' || geom.type === 'MultiLineString') return geom;

  // get an outer ring
  const result: any = { type: 'LineString', coordinates: [] };
  if (geom.type === 'Polygon') {
    result.coordinates = geom.coordinates[0];
  } else if (geom.type === 'MultiPolygon') {
    result.coordinates = geom.coordinates[0][0];
  }

  return result;
}


/** What the card measures of one selected feature (see `UiMeasurementCard._measure`) */
interface Measured {
  /** The feature's ID */
  id: DataID;
  /** The feature's shape, with an area's outer ring clockwise (how D3 wants it) */
  geojson: any;
  /** `point`, `vertex`, `line`, `area` or `relation` */
  geometry: string;
  /** Whether it's a closed line or an area: it has an area */
  isClosed: boolean;
  /** Its bounds, if known */
  extent?: Extent;
  /** Where it is, if it's a single point */
  loc?: Vec2;
  /** For an OSM entity, the graph it's in (its nodes are counted from there) */
  graph?: Graph;
  /** For a line or area, how many vertices it has */
  vertexCount: number;
}


/**
 * `UiMeasurementCard` shows measurements (length, area, distance, coordinates) for the selection:
 * OSM entities, and the features of other data too (a dataset's, a custom data layer's).
 */
export class UiMeasurementCard extends AbstractUiCard {
  public id: string;
  public rerender: () => void;

  protected _isImperial: boolean;
  protected _keys: string[] | null;


  /**
   * @param  context - Global shared application context
   */
  public constructor(context: Context) {
    super(context);
    this.id = 'measurement';

    const gfx = context.systems.gfx!;
    const l10n = context.systems.l10n!;

    this._isImperial = !l10n.isMetric;
    this._keys = null;

    // Ensure methods used as callbacks always have `this` bound correctly.
    // (This is also necessary when using `d3-selection.call`)
    this.render = this.render.bind(this);
    this.rerender = () => this.render();
    this._setupKeybinding = this._setupKeybinding.bind(this);

    // Event listeners
    gfx.on('draw', this.rerender);
    context.on('modechange', this.rerender);
    l10n.on('localechange', this._setupKeybinding);

    this._setupKeybinding();
  }


  /**
   * Accepts a parent selection, and renders the content under it.
   * (The parent selection is required the first time, but can be inferred on subsequent renders)
   * @param $parent - A d3-selection to a HTMLElement that this component should render itself into
   */
  public override render($parent: D3Selection | null = this.$parent): void {
    if ($parent instanceof selection) {
      this.$parent = $parent;
    } else {
      return;   // no parent - called too early?
    }

    if (!this.visible) return;

    const context = this.context;
    const editor = context.systems.editor!;
    const l10n = context.systems.l10n!;

    const graph = editor.staging.graph;
    const localeCode = l10n.localeCode;

    // .card-container
    let $wrap: D3Selection = $parent.selectAll('.card-container')
      .data([this.id], d => d);

    // enter
    const $$wrap: D3EnterSelection = $wrap.enter()
      .append('div')
      .attr('class', d => `fillD2 card-container card-container-${d}`);

    const $$title: D3EnterSelection = $$wrap
      .append('div')
      .attr('class', 'fillD2 card-title');

    $$title
      .append('h3');

    $$title
      .append('button')
      .attr('class', 'close')
      .on('click', this.toggle)
      .call(uiIcon('#rapid-icon-close'));

    $$wrap
      .append('div')
      .attr('class', d => `card-content card-content-${d}`);


    // update
    this.$wrap = $wrap = $wrap.merge($$wrap);

    $wrap.selectAll('h3')
      .text(l10n.t('info_panels.measurement.title'));


    // .card-content
    const $content: D3Selection = $wrap.selectAll('.card-content');

    // Empty out the DOM content and rebuild from scratch..
    $content.html('');

    let heading: string | undefined;
    let center: any, location: any, centroid: any;
    let isClosed: boolean | null | undefined, geometry: string | null | undefined;
    let totalVertexCount: number | undefined;
    let length = 0;
    let area = 0;
    let distance: number | undefined;

    const selectedIDs = context.selectedIDs();
    const selectedData = context.selectedData();
    const [selectedItem] = selectedData.values();  // first item
    const isNote = (selectedItem instanceof MarkerData && selectedItem.serviceID === 'osm');

    if (selectedData.size === 1 && isNote) {   // selected 1 OSM Note
      const note = selectedItem;
      heading = l10n.t('text.note') + ' ' + note.id;
      location = note.loc;
      geometry = 'note';

    } else {  // selected 0…n features: OSM entities, or features of other data (a dataset, a custom data layer)
      const measured = selectedIDs
        .map(id => this._measure(id, selectedData.get(id), graph))
        .filter(Boolean) as Measured[];

      if (measured.length === 1) {
        heading = measured[0].id;
      } else {
        heading = l10n.t('info_panels.selected', { n: measured.length });
      }

      if (measured.length > 0) {    // 1…n
        const allExtent = new Extent();

        for (const item of measured) {
          if (item.extent) {
            allExtent.extendSelf(item.extent);
          }
          geometry = item.geometry;

          if (geometry === 'line' || geometry === 'area') {
            isClosed = item.isClosed;

            length += radiansToMeters(geoLength(asLineString(item.geojson)));

            centroid = geoCentroid(item.geojson);
            if ((!centroid  || !isFinite(centroid[0]) || !isFinite(centroid[1])) && item.extent) {
              centroid = item.extent.center();
            }

            if (isClosed) {
              area += steradiansToSqmeters(geoArea(item.geojson));
            }
          }
        }

        if (measured.length > 1) {  // 2…n
          geometry = null;
          isClosed = null;
          centroid = null;
        }

        if (measured.length === 2 && measured[0].loc && measured[1].loc) {
          distance = geoSphericalDistance(measured[0].loc, measured[1].loc);
        }

        if (measured.length === 1 && measured[0].loc) {
          location = measured[0].loc;
        } else {
          // An OSM node shared by two selected ways is counted once
          const osmIDs = new Map<Graph, DataID[]>();
          let count = 0;
          for (const item of measured) {
            if (item.graph) {
              osmIDs.set(item.graph, [...(osmIDs.get(item.graph) ?? []), item.id]);
            } else {
              count += item.vertexCount;
            }
          }
          for (const [g, ids] of osmIDs) {
            count += utilGetAllNodes(ids, g).length;
          }
          totalVertexCount = count;
        }

        if (!location && !centroid) {
          center = allExtent.center();
        }
      }
    }

    if (heading) {
      $content
        .append('h4')
        .attr('class', 'measurement-heading')
        .text(heading);
    }

    const $list = $content.append('ul');
    let $item: D3Selection;

    if (geometry) {
      $list
        .append('li')
        .text(l10n.t('info_panels.measurement.geometry') + ':')
        .append('span')
        .text(isClosed ? l10n.t('info_panels.measurement.closed_' + geometry) : l10n.t('geometry.' + geometry));
    }

    if (totalVertexCount) {
      $list
        .append('li')
        .text(l10n.t('info_panels.measurement.points') + ':')
        .append('span')
        .text(totalVertexCount.toLocaleString(localeCode));
    }

    if (area) {
      $list
        .append('li')
        .text(l10n.t('info_panels.measurement.area') + ':')
        .append('span')
        .text(l10n.displayArea(area, this._isImperial));
    }

    if (length) {
      $list
        .append('li')
        .text(l10n.t('info_panels.measurement.' + (isClosed ? 'perimeter' : 'length')) + ':')
        .append('span')
        .text(l10n.displayLength(length, this._isImperial));
    }

    if (typeof distance === 'number') {
      $list
        .append('li')
        .text(l10n.t('info_panels.measurement.distance') + ':')
        .append('span')
        .text(l10n.displayLength(distance, this._isImperial));
    }

    if (location) {
      $item = $list
        .append('li')
        .text(l10n.t('info_panels.measurement.location') + ':');
      $item.append('span')
        .text(l10n.dmsCoordinatePair(location));
      $item.append('span')
        .text(l10n.decimalCoordinatePair(location));
    }

    if (centroid) {
      $item = $list
        .append('li')
        .text(l10n.t('info_panels.measurement.centroid') + ':');
      $item.append('span')
        .text(l10n.dmsCoordinatePair(centroid));
      $item.append('span')
        .text(l10n.decimalCoordinatePair(centroid));
    }

    if (center) {
      $item = $list
        .append('li')
        .text(l10n.t('info_panels.measurement.center') + ':');
      $item.append('span')
        .text(l10n.dmsCoordinatePair(center));
      $item.append('span')
        .text(l10n.decimalCoordinatePair(center));
    }

    // Add Imperial/Metric toggle
    if (length || area || typeof distance === 'number') {
      const toggle = this._isImperial ? 'imperial' : 'metric';
      $content
        .append('a')
        .text(l10n.t(`info_panels.measurement.${toggle}`))
        .attr('href', '#')
        .attr('class', 'button button-toggle-units')
        .on('click', (e: PointerEvent) => {
          e.preventDefault();
          this._isImperial = !this._isImperial;
          this.render();
        });
    }
  }


  /**
   * Measures one selected feature: an OSM entity (in the graph being edited, or a dataset's own
   * graph for a dataset that arrives as OSM entities), or a feature of other data, from its GeoJSON.
   * @param id - The feature's ID
   * @param datum - The selected data element, if the mode has it
   * @param graph - The graph being edited
   * @return What there is to measure, or `undefined` if there's nothing (no shape, not loaded)
   */
  protected _measure(id: DataID, datum: AbstractData | undefined, graph: Graph): Measured | undefined {
    const context = this.context;
    const mapwithai = context.services.mapwithai;   // optional

    const entity = graph.hasEntity(id) ?? (datum instanceof OsmEntity ? datum : undefined);
    if (entity) {
      const datasetID = entity.props.datasetID as DatasetID | undefined;
      const g = graph.hasEntity(id) ? graph : (datasetID && mapwithai) ? mapwithai.graph(datasetID) : undefined;
      if (!g?.hasEntity(entity.id)) return undefined;

      const geometry = entity.geometry(g);
      const isLinear = (geometry === 'line' || geometry === 'area');
      return {
        id: id,
        // Rewind a copy: `asGeoJSON` returns the entity's memoized GeoJSON, shared by every graph
        geojson: geojsonRewind(structuredClone(entity.asGeoJSON(g)), true),  // true = outer ring clockwise (how D3 wants it)
        geometry: geometry,
        isClosed: isLinear && ((entity.type === 'relation') || ((entity as OsmWay).isClosed() && !(entity as OsmWay).isDegenerate())),
        extent: g.extent(entity),   // undefined e.g. for a relation whose members aren't loaded
        loc: (entity.type === 'node') ? (entity as OsmNode).loc : undefined,
        graph: g,
        vertexCount: 0
      };
    }

    const geojson = datum?.asGeoJSON() as any;
    const geom = geojson?.geometry ?? (geojson?.type !== 'Feature' ? geojson : null);
    if (!geom?.coordinates) return undefined;

    const type: string = geom.type;
    const geometry = /Point/.test(type) ? 'point' : /LineString/.test(type) ? 'line' : 'area';
    const feature = { type: 'Feature', properties: {}, geometry: structuredClone(geom) };

    // Count the points, but not the first point of a ring again at its end
    let nodeCount = 0;
    const count = (coords: any, depth: number): void => {
      if (depth === 0) {
        nodeCount++;
      } else if (depth === 1) {
        nodeCount += (geometry === 'area') ? Math.max(0, coords.length - 1) : coords.length;
      } else {
        coords.forEach((c: any) => count(c, depth - 1));
      }
    };
    const depths: Record<string, number> = { Point: 0, MultiPoint: 1, LineString: 1, MultiLineString: 2, Polygon: 2, MultiPolygon: 3 };
    count(geom.coordinates, depths[type] ?? 0);

    return {
      id: id,
      geojson: geojsonRewind(feature, true),  // true = outer ring clockwise (how D3 wants it)
      geometry: geometry,
      isClosed: (geometry === 'area'),
      extent: datum!.extent(),
      loc: (type === 'Point') ? geom.coordinates : undefined,
      vertexCount: nodeCount
    };
  }


  /**
   * This sets up the keybinding, replacing existing if needed
   */
  protected _setupKeybinding(): void {
    const context = this.context;
    const keyboard = context.systems.keyboard!;
    const l10n = context.systems.l10n!;

    if (Array.isArray(this._keys)) {
      keyboard.global.off(this._keys);
    }

    this._keys = [utilCmd('⌘⇧' + l10n.t('shortcuts.command.toggle_measurement_card.key'))];
    keyboard.global.on(this._keys, this.toggle);
  }

}
