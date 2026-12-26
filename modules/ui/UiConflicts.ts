import { EventEmitter } from 'tseep/lib/ee-safe';
import { select } from 'd3-selection';
import { Extent } from '../geo/Extent.ts';
import { numWrap } from '../geo/number.ts';
import { JXON } from '../util/jxon.ts';
import { OsmChangeset } from '../data/OsmChangeset.ts';
import { uiIcon } from './icon.ts';
import { utilHighlightEntities, utilSanitizeHTML } from '../util/index.ts';

import type { ConflictChoice, UploadConflict } from '../core/UploaderSystem.ts';
import type { Context } from '../Context.ts';
import type { D3Selection } from 'd3-selection';
import type { OsmChanges } from '../data/OsmChangeset.ts';


/**
 * `UiConflicts` renders the conflict-resolution screen shown when a save fails
 * because of upstream edits. Set the conflict list and original changes via the public
 * `conflictList()` / `origChanges()` setters, then call `.render($selection)`.
 * Emits `cancel` and `save`.
 */
export class UiConflicts extends EventEmitter {
  public context: Context;

  protected _origChanges: OsmChanges | null;
  protected _conflictList: UploadConflict[] | null;
  protected _shownConflictIndex: number | null;


  /**
   * @param  context - Global shared application context
   */
  public constructor(context: Context) {
    super();
    this.context = context;
    this._origChanges = null;
    this._conflictList = null;
    this._shownConflictIndex = null;

    // Ensure methods used as callbacks always have `this` bound correctly.
    this.render = this.render.bind(this);
    this._cancel = this._cancel.bind(this);
    this._tryAgain = this._tryAgain.bind(this);
    this._showConflict = this._showConflict.bind(this);
    this._addChoices = this._addChoices.bind(this);
  }


  /** Binds the keyboard shortcuts used by the conflict screen. */
  protected _keybindingOn(): void {
    const keyboard = this.context.systems.keyboard!;
    keyboard.scope('conflicts')
      .on('⎋', this._cancel, { capture: true })
      .enable();
  }

  /** Unbinds the keyboard shortcuts used by the conflict screen. */
  protected _keybindingOff(): void {
    const keyboard = this.context.systems.keyboard!;
    keyboard.scope('conflicts').disable();
  }

  /** Releases the keyboard shortcuts, when the owner closes the conflict screen. */
  public close(): void {
    this._keybindingOff();
  }

  /** Dismisses the conflict screen and retries the save. */
  protected _tryAgain(): void {
    this._keybindingOff();
    this.emit('save');
  }

  /** Dismisses the conflict screen and cancels the save. */
  protected _cancel(): void {
    this._keybindingOff();
    this.emit('cancel');
  }


  /**
   * Renders the content into the given selection.
   * This component is handed its target selection by its parent (the save flow /
   *  `UiCommit`) on each render, so it renders into `$selection` directly rather than
   *  capturing `$parent` for re-render.
   * @param $selection - A d3-selection to the HTMLElement this component renders into
   */
  public render($selection: D3Selection): void {
    const context = this.context;
    const l10n = context.systems.l10n!;

    this._keybindingOn();

    const $$heading = $selection.selectAll('.heading')
      .data([0])
      .enter()
      .append('div')
      .attr('class', 'heading fillL');

    $$heading
      .append('button')
      .attr('class', 'fr')
      .on('click', this._cancel)
      .call(uiIcon('#rapid-icon-close'));

    $$heading
      .append('h3')
      .text(l10n.t('save.conflict.heading'));

    const $$body = $selection.selectAll('.body')
      .data([0])
      .enter()
      .append('div')
      .attr('class', 'body fillL');

    const $$conflictsHelp = $$body
      .append('div')
      .attr('class', 'conflicts-help')
      .text(l10n.t('save.conflict.help'));


    // Download changes link
    const changeset = new OsmChangeset(context);
    delete (changeset as { id?: string }).id;  // Export without changeset_id

    const data = JXON.stringify(changeset.osmChangeJXON(this._origChanges!));
    const blob = new Blob([data], { type: 'text/xml;charset=utf-8;' });
    const fileName = 'changes.osc';

    const $$link = $$conflictsHelp
      .append('a')
      .attr('class', 'download-changes');

    // All except IE11 and Edge
    $$link
      .attr('href', URL.createObjectURL(blob)) // download the data as a file
      .attr('download', fileName);

    $$link
      .call(uiIcon('#rapid-icon-load', 'inline'))
      .append('span')
      .text(l10n.t('save.conflict.download_changes'));

    $$body
      .append('div')
      .attr('class', 'conflict-container fillL3')
      .call(this._showConflict, 0);

    $$body
      .append('div')
      .attr('class', 'conflicts-done')
      .attr('opacity', 0)
      .style('display', 'none')
      .text(l10n.t('save.conflict.done'));

    const $$buttons = $$body
      .append('div')
      .attr('class','buttons col12 joined conflicts-buttons');

    $$buttons
      .append('button')
      .attr('disabled', this._conflictList!.length > 1 ? true : null)   // (`false` would still set the attribute)
      .attr('class', 'action conflicts-button col6')
      .text(l10n.t('text.save'))
      .on('click.try_again', this._tryAgain);

    $$buttons
      .append('button')
      .attr('class', 'secondary-action conflicts-button col6')
      .text(l10n.t('text.cancel'))
      .on('click.cancel', this._cancel);
  }


  /**
   * Renders a single conflict (by index) with its details and navigation.
   * @param $selection - A d3-selection to the HTMLElement this conflict renders into
   * @param index - the index of the conflict to show
   */
  protected _showConflict($selection: D3Selection, index: number): void {
    const context = this.context;
    const l10n = context.systems.l10n!;
    const scheduler = context.systems.scheduler;

    index = numWrap(index, 0, this._conflictList!.length);
    this._shownConflictIndex = index;

    const $parent = select(($selection.node() as HTMLElement).parentNode as HTMLElement);

    // enable save button if this is the last conflict being reviewed..
    // (scheduler waits a moment, so the user sees the last conflict first; without it, do it now)
    if (index === this._conflictList!.length - 1) {
      const enableSave = () => {
        $parent.select('.conflicts-button')
          .attr('disabled', null);

        $parent.select('.conflicts-done')
          .transition()
          .attr('opacity', 1)
          .style('display', 'block');
      };
      if (scheduler) {
        scheduler.setTimeout('conflicts-enable-save', enableSave, { ms: 250 });
      } else {
        enableSave();
      }
    }

    const $conflict = $selection
      .selectAll('.conflict')
      .data([this._conflictList![index]]);

    $conflict.exit()
      .remove();

    const $$conflict = $conflict.enter()
      .append('div')
      .attr('class', 'conflict');

    $$conflict
      .append('h4')
      .attr('class', 'conflict-count')
      .text(l10n.t('save.conflict.count', { num: index + 1, total: this._conflictList!.length }));

    $$conflict
      .append('a')
      .attr('class', 'conflict-description')
      .attr('href', '#')
      .text((d: UploadConflict) => d.name)
      .on('click', (e: PointerEvent, d: UploadConflict) => {
        e.preventDefault();
        this._showEntityID(d.id);
      });

    const $$details = $$conflict
      .append('div')
      .attr('class', 'conflict-detail-container');

    $$details
      .append('ul')
      .attr('class', 'conflict-detail-list')
      .selectAll('li')
      .data((d: UploadConflict) => d.details || [])
      .enter()
      .append('li')
      .attr('class', 'conflict-detail-item')
      .html((d: string) => utilSanitizeHTML(d));

    $$details
      .append('div')
      .attr('class', 'conflict-choices')
      .call(this._addChoices);

    $$details
      .append('div')
      .attr('class', 'conflict-nav-buttons joined')
      .selectAll('button')
      .data(['previous', 'next'])
      .enter()
      .append('button')
      .text((d: string) => l10n.t(`text.${d}`))
      .attr('class', 'conflict-nav-button action col6')
      .attr('disabled', (d: string, i: number) => {
        return (i === 0 && index === 0) || (i === 1 && index === this._conflictList!.length - 1) || null;
      })
      .on('click', (e: PointerEvent, d: string) => {
        e.preventDefault();

        const $container = $parent.selectAll('.conflict-container');
        const sign = (d === 'previous') ? -1 : 1;

        $container
          .selectAll('.conflict')
          .remove();

        $container
          .call(this._showConflict, index + sign);
      });
  }


  /**
   * Renders the resolution choices (radio buttons) for a conflict.
   * @param $selection - A d3-selection to the HTMLElement the choices render into
   */
  protected _addChoices($selection: D3Selection): void {
    const $choices: D3Selection = $selection
      .append('ul')
      .attr('class', 'layer-list')
      .selectAll('li')
      .data((d: UploadConflict) => d.choices || []);

    // enter
    const $$choices = $choices.enter()
      .append('li')
      .attr('class', 'layer');

    const $$label = $$choices
      .append('label');

    $$label
      .append('input')
      .attr('type', 'radio')
      .attr('name', (d: ConflictChoice) => d.id)
      .on('change', (e: Event, d: ConflictChoice) => {
        const ul = (e.currentTarget as HTMLElement).parentNode!.parentNode!.parentNode as HTMLUListElement;
        (ul as any).__data__.chosen = d.type;
        this._choose(e, ul, d);
      });

    $$label
      .append('span')
      .text((d: ConflictChoice) => d.text);

    // update
    $$choices
      .merge($choices)
      .each((d: ConflictChoice, i: number, nodes: ArrayLike<HTMLElement>) => {
        const ul = (nodes[i] as HTMLElement).parentNode as HTMLUListElement;
        if ((ul as any).__data__.chosen === d.type) {
          this._choose(null, ul, d);
        }
      });
  }


  /**
   * Applies the selected resolution choice and highlights the affected entity.
   * @param e - the triggering event, or `null` when applied programmatically
   * @param ul - the `<ul>` element holding the choices
   * @param datum - the chosen resolution datum
   */
  protected _choose(e: Event | null, ul: HTMLUListElement, datum: ConflictChoice): void {
    const context = this.context;
    const editor = context.systems.editor!;

    if (e) e.preventDefault();

    select(ul)
      .selectAll('li')
      .classed('active', (d: ConflictChoice) => d === datum)
      .selectAll('input')
      .property('checked', (d: ConflictChoice) => d === datum);

    // Gather the extent of the change (check entity pre- and post- action)
    const extent = new Extent();

    let graph = editor.staging.graph;
    let entity = graph.hasEntity(datum.id);
    let other = entity ? graph.extent(entity) : undefined;
    if (other) {
      extent.extendSelf(other);
    }

    datum.action();

    graph = editor.staging.graph;
    entity = graph.hasEntity(datum.id);
    other = entity ? graph.extent(entity) : undefined;
    if (other) {
      extent.extendSelf(other);
    }

    this._showEntityID(datum.id, extent);
  }


  /**
   * Highlights the given entity and moves the map to it.
   * @param id - the entity ID to show
   * @param extent - an optional extent to fit the map to
   */
  protected _showEntityID(id: EntityID, extent?: Extent): void {
    const context = this.context;
    const editor = context.systems.editor!;
    const map = context.systems.map!;

    utilHighlightEntities(context, [], false);   // unhighlight

    const graph = editor.staging.graph;
    const entity = graph.hasEntity(id);
    if (entity) {
      if (extent) {
        map.trimmedExtent(extent);
      } else {
        map.fitEntitiesEase(entity);
      }
      utilHighlightEntities(context, [id], true);
    }
  }


  // The conflict list should be an Array of Objects like:
  // {
  //   id: id,
  //   name: entityName(local),
  //   details: merge.conflicts(),
  //   chosen: 'remote',
  //   choices: [
  //     { id: id, type: 'local', text: keepMine, action: forceLocal },
  //     { id: id, type: 'remote', text: keepTheirs, action: forceRemote }
  //   ]
  // }
  // (`chosen` holds the `type` of the chosen option; both options share the entity `id`)
  /**
   * Gets or sets the list of conflicts to resolve.
   * @param val - the conflict list to set; omit to get the current value
   */
  public conflictList(val?: UploadConflict[]): any {
    if (val === undefined) return this._conflictList;
    this._conflictList = val;
    return this;
  }


  /**
   * Gets or sets the original changes captured before the conflict.
   * @param val - the original changes to set; omit to get the current value
   */
  public origChanges(val?: OsmChanges): any {
    if (val === undefined) return this._origChanges;
    this._origChanges = val;
    return this;
  }


  /** Returns the entity IDs for the currently shown conflict. */
  public shownEntityIds(): EntityID[] {
    if (this._conflictList && typeof this._shownConflictIndex === 'number') {
      return [this._conflictList[this._shownConflictIndex].id];
    }
    return [];
  }
}
