import { select, selection } from 'd3-selection';
import { actionNoop, actionRapidAcceptFeature } from '../actions/index.ts';
import { GeoJSONData, OsmEntity } from '../data/index.ts';
import { rapidRenderNames } from './rapid_names.ts';
import { uiIcon } from './icon.ts';
//import { uiRapidFirstEditDialog } from './rapid_first_edit_dialog.ts';
import { UiRapidSourceFields } from './UiRapidSourceFields.ts';
import { UiTooltip } from './UiTooltip.ts';

import type { Context } from '../Context.ts';
import type { D3EnterSelection, D3Selection } from 'd3-selection';
import type { KeyBindingScope } from '../core/KeyboardSystem.ts';
import type { RapidAcceptEditProps, RapidIgnoreEditProps } from '../core/RapidSystem.ts';
import type { RapidName } from './rapid_names.ts';

const ACCEPT_FEATURES_LIMIT = 50;


/**
 * The Accept/Ignore choices on the inspector view.
 */
interface ChoiceData {
  /** Identifying key for this choice */
  key: 'accept' | 'ignore';
  /** Icon name to use for this choice */
  iconName: string;
  /** StringID to use for the label "Add This Feature" / "Ignore This Feature" */
  labelStringID: StringID;
  /** StringID to use for the popup reference, if the user presses the 'i' info button */
  referenceStringID: StringID,
  /** Tooltip component to attach to the button */
  tooltip: UiTooltip;
  /** Handler to call when pressing the button */
  onClick: (e?: Event, d?: ChoiceData, nextMode?: ModeID) => void;
}


/**
 * `UiRapidInspector` is a UI component for viewing/editing Rapid data in the sidebar.
 *
 * @example
 *  <div class='rapid-inspector'>
 *    <div class='heading'>…</div>
 *    <div class='body'>
 *      <div class='feature-info'/>              // Dataset name, e.g. "Microsoft Buildings"
 *      <div class='feature-data'/>              // Its `source` fields, and the `tags` it would get
 *      <div class='rapid-inspector-choices'/>   // Accept/Ignore buttons
 *    </div>
 *  </div>
 */
export class UiRapidInspector {
  /** Global shared application context */
  public context: Context;
  /** The data element that was selected */
  protected _datum: OsmEntity | GeoJSONData | null;

  protected _keys: string[] | null;
  /** Which of `source` and `tags` the user has opened (`true`) or closed (`false`): they stay so for the next feature */
  protected _openNames: Map<string, boolean>;
  /**
   * Isolated keyboard scope.  Its keys ('A','D','M','R') collide with the OSM operation
   * shortcuts, so this scope is enabled only while a Rapid feature is being inspected
   * (see the `datum` setter).
   */
  protected _scope: KeyBindingScope | null;

  // D3 selections
  public $parent: D3Selection | null;
  public $inspector: D3Selection | null;

  // Child components
  public AcceptTooltip: UiTooltip;
  public IgnoreTooltip: UiTooltip;
  public SourceFields: UiRapidSourceFields;

  // accept and enter one of these modes:
  public moveFeature: (e?: Event, d?: any) => void;
  public rotateFeature: (e?: Event, d?: any) => void;


  /**
   * @param  context - Global shared application context
   */
  public constructor(context: Context) {
    this.context = context;

    // Need a "private" keyboard scope for this component because these keys conflict with
    // the main keys used by the operations when editing OSM. ('A','D','M','R').
    // The scope is enabled only while a Rapid feature is being inspected (see the `datum` setter).
    this._scope = context.systems.keyboard?.scope('rapid-inspector') ?? null;

    this._datum = null;
    this._keys = null;
    this._openNames = new Map<string, boolean>();

    // D3 selections
    this.$parent = null;
    this.$inspector = null;

    // Create child components
    this.AcceptTooltip = new UiTooltip(context).placement('bottom');
    this.IgnoreTooltip = new UiTooltip(context).placement('bottom');
    this.SourceFields = new UiRapidSourceFields(context);

    // Ensure methods used as callbacks always have `this` bound correctly.
    // (This is also necessary when using `d3-selection.call`)
    this.acceptFeature = this.acceptFeature.bind(this);
    this.ignoreFeature = this.ignoreFeature.bind(this);
    this.render = this.render.bind(this);
    this._renderFeatureInfo = this._renderFeatureInfo.bind(this);
    this._renderFeatureData = this._renderFeatureData.bind(this);
    this._renderChoices = this._renderChoices.bind(this);
    this._renderChoice = this._renderChoice.bind(this);
    this._setupKeybinding = this._setupKeybinding.bind(this);

    // accept and enter one of these modes:
    this.moveFeature = (e, d) => this.acceptFeature(e, d, 'move');
    this.rotateFeature = (e, d) => this.acceptFeature(e, d, 'rotate');

    // Setup event handlers
    this.SourceFields.on('change', () => this.render());
    const l10n = context.systems.l10n!;
    l10n.on('localechange', this._setupKeybinding);
    this._setupKeybinding();
  }


  /**
   * The data element currently being inspected.
   * @return The inspected data element, or `null` when nothing is inspected
   */
  public get datum(): OsmEntity | GeoJSONData | null {
    return this._datum;
  }

  /**
   * Set the inspected data element.  Enables this component's isolated keyboard scope only while a
   * feature is being inspected, so its shortcuts don't collide with the OSM operation shortcuts.
   * @param val - The data element being inspected, or `null` when nothing is inspected
   */
  public set datum(val: OsmEntity | GeoJSONData | null) {
    this._datum = val;
    if (val) {
      this._scope?.enable();
    } else {
      this._scope?.disable();
    }
  }


  /**
   * Accepts a parent selection, and renders the content under it.
   * (The parent selection is required the first time, but can be inferred on subsequent renders.)
   * @param $parent - A d3-selection to a HTMLElement that this component should render itself into
   */
  public render($parent: D3Selection | null = this.$parent): void {
    if ($parent instanceof selection) {
      this.$parent = $parent;
    } else {
      return;   // no parent - called too early?
    }

    const context = this.context;
    const l10n = context.systems.l10n!;
    const rapid = context.systems.rapid!;
    const rtl = l10n.isRTL ? '-rtl' : '';

    let $inspector: D3Selection = $parent.selectAll('.rapid-inspector')
      .data([0]);

    const $$inspector: D3EnterSelection = $inspector.enter()
      .append('div')
      .attr('class', 'rapid-inspector');


    // add `.heading`
    const $$heading: D3EnterSelection = $$inspector
      .append('div')
      .attr('class', 'heading');

    $$heading
      .append('h3')
      .append('svg')
      .attr('class', 'logo-rapid')
      .append('use');

    $$heading
      .append('button')
      .attr('class', 'rapid-inspector-close')
      .on('click', (e: PointerEvent) => context.enter('browse'))
      .call(uiIcon('#rapid-icon-close'));

    // update
    this.$inspector = $inspector = $inspector
      .merge($$inspector);

    // localize logo
    $inspector.selectAll('.logo-rapid > use')
      .attr('xlink:href', `#rapid-logo-rapid-wordmark${rtl}`);


    // Require datum and dataset to show anything in the 'body' section.
    const datum = this.datum;
    const datasetID = datum?.props?.datasetID as DatasetID;
    const ds = datasetID ? rapid.catalog.get(datasetID) : undefined;

    // add `.body`
    let $body: D3Selection = $inspector.selectAll('.body')
      .data(ds ? [0] : []);

    $body.exit()
      .remove();

    $body = $body.enter()
      .append('div')
      .attr('class', 'body')
      .merge($body);

    $body
      .call(this._renderFeatureInfo)
      .call(this._renderFeatureData)
      .call(this._renderChoices);
  }


  /**
   * Renders the 'feature-info' section (the dataset name)
   * @param $parent - Parent D3Selection that this content should render itself into
   */
  public _renderFeatureInfo($parent: D3Selection): void {
    const datum = this.datum;
    if (!datum) return;

    const context = this.context;
    const l10n = context.systems.l10n!;
    const rapid = context.systems.rapid!;

    const datasetID = datum.props.datasetID as DatasetID;
    const ds = rapid.catalog.get(datasetID);
    if (!ds) return;   // Need a dataset to do anything

    const color = ds.color;

    let $featureInfo: D3Selection = $parent.selectAll('.feature-info')
      .data([0]);

    // enter
    const $$featureInfo: D3EnterSelection = $featureInfo.enter()
      .append('div')
      .attr('class', 'feature-info');

    $$featureInfo
      .append('div')
      .attr('class', 'dataset-label');

    if (ds.beta) {
      $$featureInfo
        .append('div')
        .attr('class', 'dataset-beta beta');
    }

    // update
    $featureInfo = $featureInfo.merge($$featureInfo);

    $featureInfo
      .style('background', color)
      .style('color', this.getBrightness(color) > 140.5 ? '#333' : '#fff');

    $featureInfo.selectAll('.dataset-label')
      .text(ds.getLabel());

    $featureInfo.selectAll('.dataset-beta')
      .attr('title', l10n.t('rapid_poweruser.beta'));   // alt text
  }


  /**
   * Renders the 'feature-data' section: what the feature has, as the formula editor's Environment
   * shows it. `source` is its data as it came. `tags` is what the dataset's Transform makes of it,
   * the tags it gets when it's accepted (if there is a Transform).
   * @param $parent - Parent D3Selection that this content should render itself into
   */
  public _renderFeatureData($parent: D3Selection): void {
    const datum = this.datum;
    if (!datum) return;

    const context = this.context;
    const rapid = context.systems.rapid!;

    const datasetID = datum.props.datasetID as DatasetID;
    const ds = rapid.catalog.get(datasetID);
    if (!ds) return;   // Need a dataset to do anything

    // OSM-like data has `tags`, GeoJSON-like data has `properties`.
    const source: Record<string, unknown> = datum instanceof OsmEntity ? datum.tags : datum.properties;
    const names: RapidName[] = [{ name: 'source', render: $body => this._renderSource($body, source) }];

    const dictionary = ds.dictionary;
    if (dictionary) {
      const tags = dictionary.applyTransforms(source);
      names.push({ name: 'tags', render: $body => this._renderTags($body, tags) });
    }

    // Until the user opens or closes them, only the last one is open: the tags, if there are any to show.
    const isOpen = (name: string): boolean => this._openNames.get(name) ?? (name === names.at(-1)!.name);

    const $data: D3Selection = $parent.selectAll('.feature-data')
      .data([0])
      .join('div')
      .attr('class', 'feature-data');

    rapidRenderNames(context, $data, names, {
      isOpen: isOpen,
      onToggle: name => {
        this._openNames.set(name, !isOpen(name));
        this.render();
      },
      onInsert: null
    });
  }


  /**
   * Renders the feature's source fields, under `source`.
   * @param $parent - Parent D3Selection that this content should render itself into
   * @param source - The feature's source values
   */
  protected _renderSource($parent: D3Selection, source: Record<string, unknown>): void {
    this.SourceFields.renderTree($parent, {
      features: [{ properties: source }],
      loaded: 1,
      loadState: null,
      sampleIndex: 0,
      readBy: null,
      readAll: [],
      showCounts: false,
      canInsert: false,
      isLocked: true,
      isOneFeature: true
    });
  }


  /**
   * Renders the feature's tags, under `tags`.
   * @param $parent - Parent D3Selection that this content should render itself into
   * @param tags - The tags that the feature gets when it's accepted
   */
  protected _renderTags($parent: D3Selection, tags: Record<string, string>): void {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const entries = Object.entries(tags);

    const $tree: D3Selection = $parent.selectAll('.transform-tree')
      .data([0])
      .join('div')
      .attr('class', 'transform-tree');

    let $rows: D3Selection = $tree.selectAll('.tree-row')
      .data(entries, (d: [string, string]) => d[0]);

    // exit
    $rows.exit()
      .remove();

    // enter
    const $$rows: D3EnterSelection = $rows.enter()
      .append('div')
      .attr('class', 'tree-row leaf');

    const $$name: D3EnterSelection = $$rows
      .append('div')
      .attr('class', 'tree-name');

    $$name
      .append('span')
      .attr('class', 'tree-toggle');

    $$name
      .append('span')
      .attr('class', 'tree-key');

    $$name
      .append('span')
      .attr('class', 'tree-value text');

    // update
    $rows = $rows.merge($$rows).order();

    $rows.select('.tree-key')
      .text((d: [string, string]) => d[0]);
    $rows.select('.tree-value')
      .text((d: [string, string]) => JSON.stringify(d[1]));

    $parent.selectAll('.no-tags')
      .data(entries.length ? [] : [0])
      .join('div')
      .attr('class', 'no-tags')
      .text(l10n.t('rapid_dataset_settings.transform.preview.nothing'));
  }


  /**
   * Renders the 'rapid-inspector-choices' section
   * @param $parent - Parent D3Selection that this content should render itself into
   */
  public _renderChoices($parent: D3Selection): void {
    const datum = this.datum;
    if (!datum) return;

    const context = this.context;
    const l10n = context.systems.l10n!;
    const rapid = context.systems.rapid!;

    const datasetID = datum.props.datasetID as DatasetID;
    const ds = rapid.catalog.get(datasetID);
    if (!ds) return;   // Need a dataset to do anything

    const choiceData: ChoiceData[] = [
      {
        key: 'accept',
        iconName: '#rapid-icon-rapid-plus-circle',
        labelStringID: 'rapid_inspector.option_accept.label',
        referenceStringID: 'rapid_inspector.option_accept.description',
        tooltip: this.AcceptTooltip,
        onClick: this.acceptFeature
      }, {
        key: 'ignore',
        iconName: '#rapid-icon-rapid-minus-circle',
        labelStringID: 'rapid_inspector.option_ignore.label',
        referenceStringID: 'rapid_inspector.option_ignore.description',
        tooltip: this.IgnoreTooltip,
        onClick: this.ignoreFeature
      }
    ];

    // Only datasets with a data dictionary will allow accept/ignore buttons.
    const dictionary = ds.dictionary;
    let $choices: D3Selection = $parent.selectAll('.rapid-inspector-choices')
      .data(dictionary ? [0] : []);

    // exit
    $choices.exit()
      .remove();

    // enter
    const $$choices: D3EnterSelection = $choices.enter()
      .append('div')
      .attr('class', 'rapid-inspector-choices');

    $$choices
      .append('p')
      .attr('class', 'rapid-inspector-prompt');

    $$choices.selectAll('.rapid-inspector-choice')
      .data(choiceData, (d: ChoiceData) => d.key)
      .enter()
      .append('div')
      .attr('class', (d: ChoiceData) => `rapid-inspector-choice rapid-inspector-choice-${d.key}`);

    // update
    $choices = $choices.merge($$choices);

    $choices.selectAll('.rapid-inspector-prompt')
      .text(l10n.t('rapid_inspector.prompt'));

    $choices.selectAll('.rapid-inspector-choice')
      .each(this._renderChoice);
  }


  /**
   * Renders a choice - This should be called within a d3-selection.each
   * @param  d - bound datum
   * @param  i - iterator
   * @param  nodes - the nodes in the selection
   */
  public _renderChoice(d: ChoiceData, i: number, nodes: ArrayLike<HTMLElement>): void {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const $choice = select(nodes[i]);
    const isOverLimit = (d.key === 'accept' && this.isAcceptFeatureDisabled());
    const isIncomplete = (d.key === 'accept' && !this.isFeatureComplete());
    const isDisabled = isOverLimit || isIncomplete;

    // .choice-wrap
    let $choiceWrap: D3Selection = $choice.selectAll('.choice-wrap')
      .data([d]);

    // enter
    const $$choiceWrap: D3EnterSelection = $choiceWrap.enter()
      .append('div')
      .attr('class', 'choice-wrap');

    // action button
    const $$choiceButton: D3EnterSelection = $$choiceWrap
      .append('button')
      .attr('class', 'choice-button')
      .on('click', d.onClick)
      .call(d.tooltip.attach);

    $$choiceButton
      .append('svg')
      .attr('class', 'choice-icon icon')
      .append('use')
      .attr('xlink:href', d.iconName);

    $$choiceButton
      .append('div')
      .attr('class', 'choice-label');

    // reference button
    $$choiceWrap
      .append('button')
      .attr('class', 'tag-reference-button')
      .attr('tabindex', '-1')
      .on('click', (e: PointerEvent) => {
        (e.currentTarget as HTMLElement).blur();    // avoid keeping focus on the button - iD#4641
        const $tagReference = $choice.selectAll('.tag-reference-body');
        $tagReference.classed('expanded', !$tagReference.classed('expanded'));
      })
      .call(uiIcon('#rapid-icon-inspect'));


    // update
    $choiceWrap = $choiceWrap.merge($$choiceWrap);

    $choiceWrap.selectAll('button')
      .classed('secondary disabled', isDisabled);

    $choiceWrap.selectAll('.choice-label')
      .text(l10n.t(d.labelStringID));

    $choiceWrap.selectAll('.tag-reference-button')
      .attr('title', l10n.t('icons.information'));  // localize alt text

    // Localize tooltips
    let title: string | null = null;
    let shortcut: string | null = null;
    if (d.key === 'accept') {
      if (isOverLimit) {
        title = l10n.t('rapid_inspector.option_accept.disabled', { n: ACCEPT_FEATURES_LIMIT } );
        shortcut = '';
      } else if (isIncomplete) {
        title = l10n.t('rapid_inspector.option_accept.incomplete');
        shortcut = '';
      } else {
        title = l10n.t('rapid_inspector.option_accept.tooltip');
        shortcut = l10n.t('shortcuts.command.accept_feature.key');
      }
    } else if (d.key === 'ignore') {
      title = l10n.t('rapid_inspector.option_ignore.tooltip');
      shortcut = l10n.t('shortcuts.command.ignore_feature.key');
    }

    d.tooltip.title(title).shortcut(shortcut);


    // .tag-reference-body
    let $tagReference: D3Selection = $choice.selectAll('.tag-reference-body')
      .data([d]);

    // enter
    const $$tagReference: D3EnterSelection = $tagReference.enter()
      .append('div')
      .attr('class', 'tag-reference-body');

    // update
    $tagReference = $tagReference.merge($$tagReference);

    $tagReference
      .text(l10n.t(d.referenceStringID));
  }


  /**
   * The "Add Feature" button is disabled if the user has already added more than the
   *  ACCEPT_FEATURES_LIMIT - unless they are working on a task, or in poweruser mode.
   * @return  `true` if Add Feature is disabled, `false` if enabled.
   */
  public isAcceptFeatureDisabled(): boolean {
    const context = this.context;
    const rapid = context.systems.rapid!;

    // If Rapid is working with on a task, "add roads" is always enabled
    if (rapid.taskExtent) return false;

    // Power users aren't limited by the max features limit
    if (rapid.isPoweruser()) return false;

    return rapid.acceptIDs.size >= ACCEPT_FEATURES_LIMIT;
  }


  /**
   * Whether the feature is all here: a feature from vector tiles isn't until every tile it goes on
   * into is loaded (see `GeoJSONData.isComplete`). Accepting it before then would add only part of
   * it, so accept waits (decided Dec 10 2026, see `design/vector-tiles.md`).
   * (It looks at the newest copy of the feature: the one the inspector has may be older.)
   * @return `true` if it can be accepted as it is
   */
  public isFeatureComplete(): boolean {
    const datum = this.datum;
    if (!(datum instanceof GeoJSONData)) return true;

    const context = this.context;
    const spatial = context.systems.spatial!;

    const newest = spatial.getData<GeoJSONData>(datum.dataID) ?? datum;
    return newest.isComplete();
  }


  /**
   * Called when the user presses Add Feature.
   * @param  [e] - the triggering event, if any
   * @param  [d] - object bound to the selection (i.e. the command) (not used)
   * @param  [nextMode] - optional next mode to enter after accepting ('move' or 'rotate')
   */
  public acceptFeature(e?: Event, d?: ChoiceData, nextMode?: ModeID): void {
    const datum = this.datum;
    if (!datum) return;

    const context = this.context;
    const editor = context.systems.editor!;
    const l10n = context.systems.l10n!;
    const rapid = context.systems.rapid!;
    const scene = context.systems.gfx!.scene;
    const ui = context.systems.ui;

    const datasetID = datum.props.datasetID as DatasetID;
    const dataset = rapid.catalog.get(datasetID);

    if (this.isAcceptFeatureDisabled()) {
      ui?.Flash.show({
        duration: 5000,
        label: l10n.t(
          'rapid_inspector.option_accept.disabled_flash',
          { n: ACCEPT_FEATURES_LIMIT }
        )
      });
      return;
    }

    // A feature from tiles that isn't all here yet: ask for the rest, and wait.
    if (!this.isFeatureComplete()) {
      const service = (datum instanceof GeoJSONData) ? context.services[datum.props.serviceID as ServiceID] as { loadMissingTiles?: (d: GeoJSONData) => void } | undefined : undefined;
      service?.loadMissingTiles?.(datum as GeoJSONData);
      ui?.Flash.show({ duration: 5000, label: l10n.t('rapid_inspector.option_accept.incomplete_flash') });
      return;
    }

    const action = actionRapidAcceptFeature(datum);
    editor.perform(action);
    const acceptIDs = [...action.getAcceptedIDs()];
    const newID = action.getNewID();

    // The edit's `type` and `acceptIDs` record what the user accepted, `RapidSystem` reads them
    // back from the history. These props are saved as JSON in backups.
    editor.commit<RapidAcceptEditProps>({
      type: 'rapid_accept_feature',
      stringID: 'rapid_inspector.option_accept.annotation',
      acceptIDs: acceptIDs,
      selectionAfter: newID ? [newID] : undefined,
      sources: { data: dataset?.dataUsed.length ? dataset.dataUsed : [datasetID] }
    });

    // What next
    // - If we were in select mode, stay in select mode
    // - Or, if we are passed a `nextMode` do that.
    // - Or, if the feature was hovered, keep it hovered
    const currMode = context.mode?.id || '';
    if (!nextMode && currMode === 'select') {   // if it is selected, stay selected
      nextMode = 'select';
    }

    if (nextMode) {   // should be one of 'select', 'move', or 'rotate'
      context.enter(nextMode, { selection: newID ? [newID] : [] });

    } else {  // if it was hovered, hover the newly added item (this is hacky):
      // 1. get the `lastMove` event, and make it appear to target the new entity on the 'osm' layer
      // 2. tell the hover behavior to emit a new 'hoverchange' event.
      const hover = context.behaviors.hover as any;
      const lastMove = hover.lastMove;
      const graph = editor.staging.graph;
      const entity = newID && graph.hasEntity(newID);  // get the newly accepted entity
      const layer = (scene as any).layers.get('osm');
      lastMove.target = {
        container: null,
        feature: null,
        featureID: null,
        layer: layer,
        layerID: layer.id,
        data: entity ?? null,
        dataID: newID ?? null
      };
      hover._doHover();
    }

    this.datum = null;

    if (context.inIntro) return;
    if (window.sessionStorage.getItem('acknowledgedLogin') === 'true') return;
    window.sessionStorage.setItem('acknowledgedLogin', 'true');

    // This dialog box looks kind of old and could use a refresh
    // It it to tell new users that they need to log into OSM.
    //    const osm = context.services.osm;
    //    if (!osm.authenticated()) {
    //      context.container()
    //        .call(uiRapidFirstEditDialog(context));
    //    }
  }


  /**
   * Called when the user presses "Ignore Feature".
   * @param  [e] - the triggering event, if any
   * @param  [d] - object bound to the selection (i.e. the command) (not used)
   * @param  [nextMode] - optional next mode (not used)
   */
  public ignoreFeature(e?: Event, d?: ChoiceData, nextMode?: ModeID): void {
    const datum = this.datum;
    if (!datum) return;

    const context = this.context;
    const editor = context.systems.editor!;
    const mapwithai = context.services.mapwithai;

    // An OSM-like Rapid feature lives in its dataset's graph, not in staging.
    const datasetID = datum.props.datasetID as DatasetID;
    const extent = (datum instanceof OsmEntity && mapwithai) ? mapwithai.graph(datasetID).extent(datum) : datum.extent();

    // An ignore changes nothing in the graph, so it gives its own extent for undo and redo to show.
    editor.perform(actionNoop());
    editor.commit<RapidIgnoreEditProps>({
      type: 'rapid_ignore_feature',
      stringID: 'rapid_inspector.option_ignore.annotation',
      ignoreID: datum.dataID,
      extent: extent?.rectangle()
    });
    context.enter('browse');
    this.datum = null;
  }


  /**
   * This is used to get the brightness of the given hex color.
   * (We use this to know whether text written over this color should be light or dark).
   * https://www.w3.org/TR/AERT#color-contrast
   * https://stackoverflow.com/questions/49437263/contrast-between-label-and-background-determine-if-color-is-light-or-dark/49437644#49437644
   * @param  color - a hexstring like '#rgb', '#rgba', '#rrggbb', '#rrggbbaa'  (alpha values are ignored)
   * @return A number representing the perceived brightness
   */
  public getBrightness(color: string): number {
    const short = (color.length < 6);
    const r = parseInt(short ? color[1] + color[1] : color[1] + color[2], 16);
    const g = parseInt(short ? color[2] + color[2] : color[3] + color[4], 16);
    const b = parseInt(short ? color[3] + color[3] : color[5] + color[6], 16);
    return ((r * 299) + (g * 587) + (b * 114)) / 1000;
  }


  /**
   * This sets up the keybinding, replacing existing if needed
   */
  protected _setupKeybinding(): void {
    const context = this.context;
    const l10n = context.systems.l10n!;
    const scope = this._scope;
    if (!scope) return;

    if (Array.isArray(this._keys)) {
      scope.off(this._keys);
    }

    const acceptKey = l10n.t('shortcuts.command.accept_feature.key');
    const ignoreKey = l10n.t('shortcuts.command.ignore_feature.key');
    const moveKey = l10n.t('shortcuts.command.move.key');
    const rotateKey = l10n.t('shortcuts.command.rotate.key');
    this._keys = [acceptKey, ignoreKey, moveKey, rotateKey];

    scope.on(acceptKey, this.acceptFeature);
    scope.on(ignoreKey, this.ignoreFeature);
    scope.on(moveKey, this.moveFeature);
    scope.on(rotateKey, this.rotateFeature);
  }

}
