import { utilGetAllNodes } from '../util/osm.ts';

import { KeyOperationBehavior } from '../behaviors/KeyOperationBehavior.ts';
import { AbstractOperation } from './AbstractOperation.ts';
import { utilTotalExtent } from '../util/util.ts';

import type { Context } from '../Context.ts';
import type { EditLabel } from '../lib/Edit.ts';
import type { Extent } from '../geo/Extent.ts';
import type { OsmEntity, OsmNode } from '../data/types.ts';
import type { Vec2 } from '../geo/types.ts';


/**
 * `RotateOperation` puts the user into the rotate mode to spin the selected features.
 */
export class RotateOperation extends AbstractOperation {

  /** The selected entities */
  protected _entities: OsmEntity[];
  /** Whether every selected entity is new (unsaved) */
  protected _isNew: boolean;
  /** The locations of all involved nodes */
  protected _coords: Vec2[];
  /** The combined extent of the selection */
  protected _extent: Extent;


  /**
   * @param  context - Global shared application context
   * @param  selectedIDs - The entityIDs to rotate
   */
  public constructor(context: Context, selectedIDs: EntityID[]) {
    super(context, selectedIDs);

    const editor = context.systems.editor!;
    const l10n = context.systems.l10n!;

    const graph = editor.staging.graph;
    this._entities = selectedIDs.map(entityID => graph.hasEntity(entityID)).filter(Boolean) as OsmEntity[];
    this._isNew = this._entities.every(entity => entity.isNew());
    this._extent = utilTotalExtent(this._entities, graph);
    this._coords = (utilGetAllNodes(selectedIDs, graph) as OsmNode[]).map(node => node.loc!);

    this.id = 'rotate';
    this.keys = [ l10n.t('shortcuts.command.rotate.key') ];
    this.title = l10n.t('operations.rotate.title');
    this.behavior = new KeyOperationBehavior(context, this);
    this.mouseOnly = true;
  }


  public run(): void {
    this.context.enter('rotate', { selection: this.selectedIDs });
  }


  public available(): boolean {
    return this._coords.length >= 2;
  }


  public disabled(): string | false {
    const context = this.context;
    const editor = context.systems.editor!;
    const rapid = context.systems.rapid;
    const viewport = context.viewport;

    const graph = editor.staging.graph;
    const coords = this._coords;
    const extent = this._extent;
    const isNew = this._isNew;

    if (!isNew && tooLarge()) {
      return 'too_large';
    } else if (!isNew && !editor.ensureDataMergedAt(coords)) {
      return 'not_downloaded';
    } else if (this.selectedIDs.some(context.hasHiddenConnections)) {
      return 'connected_to_hidden';
    } else if (this._entities.some(incompleteRelation)) {
      return 'incomplete_relation';
    }

    return false;

    // If the selection is not 80% contained in view
    function tooLarge(): boolean {
      const allowLargeEdits = rapid?.isPoweruserFeatureEnabled('allowLargeEdits') ?? false;
      return !allowLargeEdits && extent.percentContainedIn(viewport.visibleExtent()) < 0.8;
    }


    // If fhe selection involves a relation that has not been completely downloaded
    function incompleteRelation(entity: OsmEntity): boolean {
      return entity.type === 'relation' && !entity.isComplete(graph);
    }
  }


  public tooltip(): string {
    const l10n = this.context.systems.l10n!;

    const disabledReason = this.disabled();
    return disabledReason ?
      l10n.t(`operations.rotate.${disabledReason}`, { n: this.selectedIDs.length }) :
      l10n.t(`operations.rotate.description`, { n: this.selectedIDs.length });
  }


  public editLabel(): EditLabel {
    const editor = this.context.systems.editor!;

    if (this.selectedIDs.length === 1) {
      const graph = editor.staging.graph;
      const entity = graph.entity(this.selectedIDs[0]);
      return { stringID: 'operations.rotate.annotation.' + entity.geometry(graph) };
    } else {
      return { stringID: 'operations.rotate.annotation.feature', stringParams: { n: this.selectedIDs.length } };
    }
  }
}
