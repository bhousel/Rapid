import { EsriServerError } from '../services/EsriService.ts';
import { EventEmitter } from 'tseep/lib/ee-safe';
import { marked } from 'marked';
import { RapidDataset, USER_DATASET_PREFIX } from '../lib/RapidDataset.ts';
import { uiIcon } from './icon.ts';
import { UiModal } from './UiModal.ts';
import { UiRapidDatasetSettings } from './UiRapidDatasetSettings.ts';
import { utilNoAuto } from '../util/index.ts';

import type { Context } from '../Context.ts';
import type { D3EnterSelection, D3Selection } from 'd3-selection';
import type { DatasetLoadProgress, DatasetSourceLayer, RapidDatasetProps } from '../lib/RapidDataset.ts';
import type { EsriServerInfo, EsriServerLayer } from '../services/EsriService.ts';
import type { GeoJSONData } from '../data/GeoJSONData.ts';
import type { StorageViability } from '../core/DatabaseSystem.ts';


/**
 * The values collected on this screen, along with information about whether
 * the field values are all present and have passed validation.
 */
interface FieldInfo {
  /* `true` if we can continue (no errors), false if not */
  isOk: boolean
  /* Mapping of input element IDs to raw localized error strings, if any. */
  errors?: Record<string, string[]>;

  /** Dataset ID */
  datasetID?: DatasetID;
  /** Dataset Name */
  datasetName?: string;
  /** Dataset File */
  datasetFile?: File;
  /** Dataset Url */
  datasetUrl?: string;
  /** The layers chosen, if the Url is a server's (see `ServerInfo`) */
  datasetLayers?: DatasetSourceLayer[];
}


/**
 * The ArcGIS server whose URL the user entered, and the layers that they chose from it.
 */
interface ServerInfo {
  /** The server's URL, without a layer's number or a query */
  url: string;
  /** The layer's number at the end of the URL that the user entered, if there was one */
  layerID: number | null;
  /** What the server says it has (`null` until it answers) */
  info: EsriServerInfo | null;
  /** Why the server can't be used, if it can't (localized when it's shown) */
  error: EsriServerError | null;
  /** The layers that are checked */
  layerIDs: Set<number>;
}


/**
 * `UiRapidAddDataset` is a Modal control where the user can add a custom dataset to Rapid.
 * On this screen we collect the "Dataset Name", "Dataset ID", and "Dataset URL".
 * When these fields are acceptable, the user can press "Next" to load the data, add the Dataset to the
 * RapidSystem catalog and continue to the Dataset Settings Modal. A progress bar shows the data loading,
 * and Cancel stops it.
 *
 * If the URL is an ArcGIS server's (`…/FeatureServer` or `…/MapServer`), the server is asked for its
 * layers, and the user checks which of them to add. They become one dataset, which `EsriService`
 * loads by tile, so there's no data to load here. The layers can't be changed later, like the URL.
 *
 * Events available:
 * - `done` - Fires when the user is finished
 */
export class UiRapidAddDataset extends EventEmitter {
  public context: Context;

  // Child components
  public Modal: UiModal | null;

  /** Unique ID for field identifiers */
  protected _uuid: string;
  /** Seen names (to avoid duplicates) */
  protected _seenNames: Set<string> | null;
  /** Seen identifiers (to avoid duplicates) */
  protected _seenIDs: Set<string> | null;
  /** The current file list, if any */
  protected _fileList: FileList | null;
  /** The server whose URL is entered, if it's a server's */
  protected _server: ServerInfo | null;

  /** Error with dataset creation, if any */
  protected _dsError: string | null;
  /** Error with file storage, if any */
  protected _fileError: string | null;
  /** Data about the file storage viability, if any */
  protected _storageViability: StorageViability | null;
  /** How far the data has got with loading, after the user pressed "Next" (`null` if it isn't loading) */
  protected _progress: DatasetLoadProgress | null;
  /** The dataset whose data is loading, so that closing the modal can stop it */
  protected _loading: RapidDataset | null;

  public rerender: () => void;


  /**
   * @param  context - Global shared application context
   */
  public constructor(context: Context) {
    super();
    this.context = context;

    this._uuid = crypto.randomUUID().slice(0, 8);
    this._seenNames = null;
    this._seenIDs = null;
    this._fileList = null;
    this._server = null;
    this._dsError = null;
    this._fileError = null;
    this._storageViability = null;
    this._progress = null;
    this._loading = null;

    // Child components
    this.Modal = null;

    // Ensure methods used as callbacks always have `this` bound correctly.
    // (This is also necessary when using `d3-selection.call`)
    this.show = this.show.bind(this);
    this.close = this.close.bind(this);
    this.render = this.render.bind(this);
    this.rerender = () => this.render();
    this._setFileList = this._setFileList.bind(this);
    this._checkServer = this._checkServer.bind(this);
    this._checkFields = this._checkFields.bind(this);
    this._clickedNext = this._clickedNext.bind(this);
    this._done = this._done.bind(this);
    this._renderHeading = this._renderHeading.bind(this);
    this._renderFields = this._renderFields.bind(this);
    this._renderSource = this._renderSource.bind(this);
    this._renderLayers = this._renderLayers.bind(this);
    this._renderProgress = this._renderProgress.bind(this);
    this._renderButtons = this._renderButtons.bind(this);
  }


  /**
   * This shows the Modal if it isn't already being shown.
   * For this kind of popup component, must first `show()` to create the modal.
   */
  public show(): void {
    const context = this.context;
    const dragdrop = context.systems.dragdrop;
    const l10n = context.systems.l10n!;

    if (this.Modal?.isShown) return;

    this.Modal = new UiModal(context).show();
    this.Modal.$modal!
      .attr('class', 'modal rapid-modal modal-add-dataset');

    // Handle the various ways of closing the modal ('X' button, Esc, OK Button, etc.)
    this.Modal.once('close', this._done);

    this.render();

    // Setup event handlers
    l10n.on('localechange', this.rerender);

    // Drag-and-drop is owned centrally by `DragAndDropSystem`.
    // `priority: 1` places this above other drag and drop handlers.
    dragdrop?.register({
      id: 'ui-add-dataset',
      priority: 1,
      accepts: (payload) => payload.data.length > 0,
      handle: (payload) => {
        payload.claim();
        this._setFileList(payload.fileList);
      }
    });
  }


  /**
   * Dismisses and removes the Modal, if it exists.
   * @param [e] - the triggering event, if any
   */
  public close(e?: Event): void {
    e?.preventDefault();
    this.Modal?.close();
  }


  /**
   * Renders the content inside the Modal component.
   */
  public render(): void {
    if (!this.Modal) return;  // need to call `show()` first to create the modal.

    const $content = this.Modal.$content!;

    $content
      .call(this._renderHeading);

    /* Wrapper for main section */
    const $wrap = $content.selectAll('.add-dataset-wrap')
      .data([0])
      .join($$enter => $$enter.append('div').attr('class', 'add-dataset-wrap'));

    $wrap
      .call(this._renderFields)
      .call(this._renderSource);

    $content
      .call(this._renderProgress)
      .call(this._renderButtons);
  }


  /**
   * Emits a 'done' event and cleans up the Modal.
   * All the various ways of closing the Modal end up here.
   */
  protected _done(): void {
    const context = this.context;
    const dragdrop = context.systems.dragdrop;
    const l10n = context.systems.l10n!;

    // Closed while the data was loading: stop it (`_clickedNext` cleans up after it).
    this._loading?.cancelLoad();

    this.emit('done');
    this.Modal = null;

    l10n.off('localechange', this.rerender);
    dragdrop?.unregister('ui-add-dataset');
  }


  /**
   * When clicking "Next", test dataset for validity.
   * If it all looks ok, create the `RapidDataset` and continue to the Dataset Settings Modal.
   * If there are problems, `render()` again to surface the errors and return early.
   * @param [e] - the triggering event, if any
   */
  protected _clickedNext(e?: Event): void {
    e?.preventDefault();
    if (this._progress) return;   // loading already

    const fieldInfo = this._checkFields();
    if (!fieldInfo.isOk) {
      this.render();
      return;
    }

    const context = this.context;
    const database = context.systems.database;
    const esri = context.services.esri;
    const l10n = context.systems.l10n!;
    const rapid = context.systems.rapid!;
    const spatial = context.systems.spatial!;

    const datasetID = fieldInfo.datasetID;
    const props: Partial<RapidDatasetProps> = {
      id: datasetID,
      label: fieldInfo.datasetName,
      custom: true
    };

    // Show the progress bar while the file is stored, read and loaded.
    this._progress = { stage: 'read', done: 0, total: 0 };
    this.render();

    // Closing the modal stops the load (see `_done`).
    const checkOpen = (): void => {
      if (!this.Modal) {
        const err = new Error('Closed while loading');
        err.name = 'AbortError';
        throw err;
      }
    };

    let ds: RapidDataset | null = null;   // (once it's made)
    let geometry: EsriServerLayer['geometry'] | undefined;   // (if the features are all the same)

    Promise.resolve()
      .then((): Promise<any> => {
        if (database && fieldInfo.datasetFile instanceof File) {  // source is a File
          const file = fieldInfo.datasetFile;
          const fileID = `${this._uuid}:${datasetID}:${file.name}`;
          props.sourceFileID = fileID;
          return database.putFileAsync(file, { id: fileID });

        } else if (esri && fieldInfo.datasetUrl && fieldInfo.datasetLayers) {  // source is a server
          const layers = fieldInfo.datasetLayers;
          props.serviceID = 'esri';
          props.sourceUrl = fieldInfo.datasetUrl;
          props.sourceLayers = layers;
          return esri.getDatasetDetailsAsync(fieldInfo.datasetUrl, layers.map(layer => layer.id))
            .then(details => {
              props.idField = details.idField;
              props.extent = details.extent;
              props.description = details.description;
              geometry = details.geometry;
            });

        } else if (fieldInfo.datasetUrl) {  // source is a Url
          props.sourceUrl = fieldInfo.datasetUrl;
          return Promise.resolve();

        } else {
          return Promise.reject(new Error('no source'));   // shouldn't happen
        }
      })
      .then((): Promise<RapidDataset> => {
        checkOpen();
        const loading = ds = this._loading = new RapidDataset(context, props);

        // A service loads the data where the map is. Load some now, wherever it is, for the settings.
        if (esri && loading.serviceID) {
          esri.registerDataset(loading);
          return esri.loadSampleAsync(loading.id)
            .catch(err => { console.error(err); })   // eslint-disable-line no-console
            .then(() => loading);                    // (the settings offer to try again)
        }

        // Does it work? (Loading it picks its ID field too, before any ids are made, so the data only
        // loads once: picking one later would load it again.)
        return loading.setupCustomDatasetAsync({
          detectIDField: true,
          onProgress: progress => {
            this._progress = progress;
            if (this.Modal) {
              this._renderProgress(this.Modal.$content!);
            }
          }
        }).then(() => {
          geometry = this._geometryOf(spatial.getAllItems<GeoJSONData>(loading.spatialID));
          return loading;
        });
      })
      .then((added: RapidDataset) => {
        checkOpen();
        this._loading = null;
        this._progress = null;
        added.thumbnailUrl = added.getThumbnail(geometry);
        rapid.catalog.set(added.id, added);   // add it to the catalog
        rapid.enableDatasets(added.id);    // add it to the menu
        rapid.saveDatasetSettings(added);  // persist settings

        // Continue to the Dataset Settings modal, wire up 'done' handler too.
        const SettingsModal = new UiRapidDatasetSettings(context).once('done', this.close);
        SettingsModal.dataset = added;
        SettingsModal.show();
      })
      .catch((err: unknown) => {
        // The dataset wasn't added: forget what was loaded and stored for it.
        this._loading = null;
        this._progress = null;
        if (ds) {
          esri?.removeDataset(ds.id);
          spatial.clearCache(ds.spatialID);
        }
        if (database && props.sourceFileID) {
          database.deleteFileAsync(props.sourceFileID)
            .catch(() => {});   // (it may not have been stored)
        }

        if ((err as Error)?.name === 'AbortError') return;   // ok, the user closed the modal
        console.error(`Dataset setup failed for ${datasetID}: `, err);  // eslint-disable-line no-console
        this._dsError = (err instanceof EsriServerError) ? this._serverErrorText(err) : l10n.t('rapid_add_dataset.error', { message: (err as Error)?.message });
        this.render();
      });
  }


  /**
   * Finds out what a dataset's features are, if they're all the same.
   * @param features - The dataset's features
   * @return What they are, or `undefined` if there are different kinds (or none)
   */
  protected _geometryOf(features: GeoJSONData[]): EsriServerLayer['geometry'] | undefined {
    const types = new Set<string | undefined>();
    for (const d of features) {
      types.add(d.geoms?.parts[0]?.type);
      if (types.size > 1) return undefined;
    }
    const [type] = types;
    return (type === 'Point') ? 'point' : (type === 'LineString') ? 'line' : (type === 'Polygon') ? 'area' : undefined;
  }


  /**
   * Renders the heading section.
   * @param $parent - Parent D3Selection that this content should render itself into
   */
  protected _renderHeading($parent: D3Selection): void {
    const context = this.context;
    const l10n = context.systems.l10n!;

    /* Heading section */
    let $heading: D3Selection = $parent.selectAll('.modal-heading')
      .data([0]);

    // enter
    const $$heading: D3EnterSelection = $heading
      .enter()
      .append('div')
      .attr('class', 'modal-section modal-heading');

    $$heading
      .append('div')
      .attr('class', 'modal-heading-icon')
      .call(uiIcon('#rapid-icon-data', 'icon-30'));

    $$heading
      .append('h1')
      .attr('class', 'modal-heading-text');

    // update
    $heading = $heading.merge($$heading);

    $heading.selectAll('.modal-heading-text')
      .text(l10n.t('rapid_add_dataset.heading'));
  }


  /**
   * Renders the fields section.
   * @param $parent - Parent D3Selection that this content should render itself into
   */
  protected _renderFields($parent: D3Selection): void {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const uuid = this._uuid;
    const prefix = 'rapid_add_dataset';  // prefix for text strings

    let $fields: D3Selection = $parent.selectAll('.rapid-add-dataset-fields')
      .data([0]);

    // enter
    const $$fields: D3EnterSelection = $fields
      .enter()
      .append('div')
      .attr('class', 'modal-section rapid-add-dataset-fields');


    // Create the fields and set `.property('value', …)`
    // to their initial values, gathered from the dataset.
    // We'll avoid D3.js metaprogramming here, as each field has unique needs.

    /* Name */
    const $$name: D3EnterSelection = $$fields
      .append('div')
      .attr('class', 'field-row row-name');

    $$name
      .append('label')
      .attr('for', `name-${uuid}`)
      .attr('class', 'field-label');

    const $$nameInput: D3EnterSelection = $$name
      .append('input')
      .attr('id', `name-${uuid}`)
      .attr('class', 'field-input')
      .call(utilNoAuto)
      .on('input', this.rerender);  // rerendering will also run validation

    // set focus on enter
    const node = $$nameInput.node() as HTMLElement | null;
    node?.focus();

    $$name
      .append('div')
      .attr('class', 'field-feedback');


    /* Identifier */
    const $$identifier: D3EnterSelection = $$fields
      .append('div')
      .attr('class', 'field-row row-identifier');

    $$identifier
      .append('label')
      .attr('for', `identifier-${uuid}`)
      .attr('class', 'field-label');

    $$identifier
      .append('input')
      .attr('maxlength', 36)
      .attr('id', `identifier-${uuid}`)
      .attr('class', 'field-input')
      .call(utilNoAuto)
      .on('input', this.rerender);  // rerendering will also run validation

    $$identifier
      .append('div')
      .attr('class', 'field-instruction');

    $$identifier
      .append('div')
      .attr('class', 'field-feedback');


    // update
    $fields = $fields.merge($$fields);

    // perform field validation
    const fieldInfo = this._checkFields();
    const errors = fieldInfo.errors || {};

    $fields.selectAll('.row-name')
      .classed('has-warning', !!errors.name?.length);
    $fields.selectAll('.row-identifier')
      .classed('has-warning', !!errors.identifier?.length);

    $fields.selectAll('.row-name label')
      .text(l10n.t(`${prefix}.name.label`));
    $fields.selectAll('.row-identifier label')
      .text(l10n.t(`${prefix}.identifier.label`));
    $fields.selectAll('.row-identifier .field-instruction')
      .text(l10n.t(`${prefix}.identifier.instruction`));

    $fields.selectAll(`#name-${uuid}`)
      .attr('placeholder', l10n.t(`${prefix}.name.placeholder`));
    $fields.selectAll(`#identifier-${uuid}`)
      .attr('placeholder', l10n.t(`${prefix}.identifier.placeholder`));

    // Show errors
    $fields.selectAll('.row-name .field-feedback')
      .selectAll('.feedback-item')
      .data(errors.name || [], (d: string) => d)
      .join(
        $$enter => $$enter
          .append('div')
          .attr('class', 'feedback-item')
          .text((d: string) => `\u26a0\ufe0f ${d}`),   // U+26A0 U+FE0F = emoji warning
        $update => $update,
        $exit => $exit.remove()
      );

    $fields.selectAll('.row-identifier .field-feedback')
      .selectAll('.feedback-item')
      .data(errors.identifier || [], (d: string) => d)
      .join(
        $$enter => $$enter
          .append('div')
          .attr('class', 'feedback-item')
          .text((d: string) => `\u26a0\ufe0f ${d}`),   // U+26A0 U+FE0F = emoji warning
        $update => $update,
        $exit => $exit.remove()
      );
  }


  /**
   * Renders the "Dataset Source" section.
   * @param $parent - Parent D3Selection that this content should render itself into
   */
  protected _renderSource($parent: D3Selection): void {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const prefix = 'rapid_add_dataset';  // prefix for text strings
    const uuid = this._uuid;

    const accept = [
      '.gpx', 'application/gpx', 'application/gpx+xml',
      '.kml', 'application/vnd.google-earth.kml+xml', 'application/kml', 'application/kml+xml',
      '.geojson', '.json', 'application/geo+json', 'application/json', 'application/vnd.geo+json', 'text/x-json'
    ];

    /* Dataset Source section */
    let $source: D3Selection = $parent.selectAll('.rapid-add-dataset-source')
      .data([0]);

    // enter
    const $$source: D3EnterSelection = $source.enter()
      .append('div')
      .attr('class', 'modal-section rapid-add-dataset-source');

    $$source
      .append('h3')
      .attr('class', 'source-heading');

    $$source
      .append('div')
      .attr('class', 'file-instructions');

    $$source
      .append('div')
      .attr('class', 'file-filetypes');


    /* File */
    const $$file: D3EnterSelection = $$source
      .append('div')
      .attr('class', 'field-row row-file');

    $$file
      .append('input')
      .attr('id', `file-${uuid}`)
      .attr('class', 'field-file')
      .attr('type', 'file')
      .attr('accept', accept.join())
      .on('change', (e: Event) => {
        const files = (e.target as HTMLInputElement).files;
        this._setFileList(files);
      });

    $$file
      .append('button')
      .attr('class', 'file-remove')
      .on('click', (e: PointerEvent) => {
        e.preventDefault();
        this._setFileList(null);
      })
      .call(uiIcon('#fas-xmark'));

    $$file
      .append('div')
      .attr('class', 'file-error');


    $$source
      .append('div')
      .attr('class', 'url-instructions');

    /* Url */
    const $$url: D3EnterSelection = $$source
      .append('div')
      .attr('class', 'field-row row-url');

    $$url
      .append('textarea')
      .attr('id', `url-${uuid}`)
      .attr('class', 'field-url')
      .call(utilNoAuto)
      .on('input', this._checkServer)
      .on('change', (e: Event) => {
        this._dsError = null;   // clear any error, clicking "next" will try again.
        this.render();          // rerendering will also run validation
      });

    $$url
      .append('div')
      .attr('class', 'field-feedback');

    /* Layers, if the Url is a server's */
    $$source
      .append('div')
      .attr('class', 'field-row row-layers');


    // update
    $source = $source.merge($$source);

    // perform field validation
    const fieldInfo = this._checkFields();
    const errors = fieldInfo.errors || {};
    const hasFile = !!this._fileList;
    const hasUrl = !!fieldInfo.datasetUrl;
    const isStorageUnavailable = this._storageViability?.reason === 'unavailable';

    $source.selectAll('.row-file')
      .classed('has-warning', hasFile && !!errors.source?.length);

    $source.selectAll('.source-heading')
      .text(l10n.t(`${prefix}.source.label`));

    $source.selectAll('.file-instructions')
      .text(l10n.t(`${prefix}.file.instructions`));

    const source_supported = l10n.t(`${prefix}.file.supported`);
    const file_types = l10n.t(`${prefix}.file.types`);
    $source.selectAll('.file-filetypes')
      .html(marked.parse(`${source_supported} ${file_types}`) as string);

    $source.selectAll('.file-error')
      .text(this._fileError);  // if storage unavailable, a notice will appear here

    $source.selectAll('.url-instructions')
      .text(l10n.t(`${prefix}.url.instructions`));

    $source.selectAll(`#file-${uuid}`)
      .property('disabled', isStorageUnavailable || hasUrl)
      .classed('disabled', isStorageUnavailable || hasUrl)
      .property('files', this._fileList);

    $source.selectAll('.file-remove')
      .classed('hide', !hasFile);

    $source.selectAll('.row-url')
      .classed('has-warning', !!errors.source?.length);

    $source.selectAll(`#url-${uuid}`)
      .property('disabled', hasFile)
      .classed('disabled', hasFile)
      .attr('placeholder', !hasFile ? l10n.t(`${prefix}.url.placeholder`) : null);

    // Show errors
    $source.selectAll('.field-feedback')
      .selectAll('.feedback-item')
      .data(errors.source || [], (d: string) => d)
      .join(
        $$enter => $$enter
          .append('div')
          .attr('class', 'feedback-item')
          .text((d: string) => `\u26a0\ufe0f ${d}`),   // U+26A0 U+FE0F = emoji warning
        $update => $update,
        $exit => $exit.remove()
      );

    $source.selectAll('.row-layers')
      .call(this._renderLayers);
  }


  /**
   * Renders the layers of the server whose URL is entered, with a checkbox for each. It's hidden if
   * the URL isn't a server's. While the server is being asked for them, it says so.
   * @param $parent - Parent D3Selection that this content should render itself into
   */
  protected _renderLayers($parent: D3Selection): void {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const prefix = 'rapid_add_dataset.layers';  // prefix for text strings
    const server = this._server;
    const layers = server?.info?.layers ?? [];

    $parent
      .classed('hide', !server || !!server.error);

    let $wrap: D3Selection = $parent.selectAll('.layers-wrap')
      .data([0]);

    // enter
    const $$wrap: D3EnterSelection = $wrap.enter()
      .append('div')
      .attr('class', 'layers-wrap');

    $$wrap
      .append('div')
      .attr('class', 'layers-instructions');

    $$wrap
      .append('div')
      .attr('class', 'layers-list');

    // update
    $wrap = $wrap.merge($$wrap);

    $wrap.selectAll('.layers-instructions')
      .text(l10n.t(`${prefix}.${server?.info ? 'instructions' : 'loading'}`));

    const $list: D3Selection = $wrap.selectAll('.layers-list')
      .classed('hide', !layers.length);

    let $layers: D3Selection = $list.selectAll('.layer-item')
      .data(layers, (d: EsriServerLayer) => `${server!.url}/${d.id}`);

    // exit
    $layers.exit()
      .remove();

    // enter
    const $$layers: D3EnterSelection = $layers.enter()
      .append('label')
      .attr('class', 'layer-item');

    $$layers
      .append('input')
      .attr('type', 'checkbox')
      .on('change', (e: Event, d: EsriServerLayer) => {
        const picked = this._server?.layerIDs;
        if ((e.currentTarget as HTMLInputElement).checked) {
          picked?.add(d.id);
        } else {
          picked?.delete(d.id);
        }
        this._dsError = null;   // clear any error, clicking "next" will try again.
        this.render();          // rerendering will also run validation
      });

    $$layers
      .append('span')
      .attr('class', 'layer-name');

    $$layers
      .append('span')
      .attr('class', 'layer-details');

    // update
    $layers = $layers.merge($$layers).order();

    $layers
      .classed('zoomed-out', (d: EsriServerLayer) => d.isZoomedOut);

    $layers.select('input')
      .property('checked', (d: EsriServerLayer) => !!server?.layerIDs.has(d.id));

    $layers.select('.layer-name')
      .text((d: EsriServerLayer) => d.name);

    $layers.select('.layer-details')
      .text((d: EsriServerLayer) => {
        const geometry = l10n.t(`${prefix}.${d.geometry}`);
        return d.isZoomedOut ? l10n.t(`${prefix}.zoomed_out`, { geometry: geometry }) : geometry;
      });
  }


  /**
   * Renders the progress section: how far the data has got with loading, after the user pressed
   * "Next". It's hidden the rest of the time.
   * @param $parent - Parent D3Selection that this content should render itself into
   */
  protected _renderProgress($parent: D3Selection): void {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const progress = this._progress;
    const localeCode = l10n.localeCode;

    let $progress: D3Selection = $parent.selectAll('.rapid-add-dataset-progress')
      .data([0]);

    // enter
    const $$progress: D3EnterSelection = $progress.enter()
      .append('div')
      .attr('class', 'modal-section rapid-add-dataset-progress');

    $$progress
      .append('div')
      .attr('class', 'progress-label');

    $$progress
      .append('progress')
      .attr('class', 'progress-bar');

    // update
    $progress = $progress.merge($$progress);

    $progress
      .classed('hide', !progress);

    if (!progress) return;

    // Until there's telling how much is done, the bar is indeterminate (no value). A file that's read
    // as a stream has no count of its features yet, but says how much of it has been read.
    const isLoading = progress.stage === 'load';
    const fraction = progress.fraction ?? (progress.total ? progress.done / progress.total : undefined);
    const done = progress.done.toLocaleString(localeCode);
    let label: string;
    if (!isLoading) {
      label = l10n.t('rapid_add_dataset.progress.read');
    } else if (progress.total) {
      label = l10n.t('rapid_add_dataset.progress.load', { done: done, total: progress.total.toLocaleString(localeCode) });
    } else {
      label = l10n.t('rapid_add_dataset.progress.load_count', { done: done });
    }
    $progress.selectAll('.progress-label')
      .text(label);

    $progress.selectAll('.progress-bar')
      .attr('max', (isLoading && fraction !== undefined) ? 1 : null)
      .attr('value', (isLoading && fraction !== undefined) ? fraction : null);
  }


  /**
   * Renders the buttons section.
   * @param $parent - Parent D3Selection that this content should render itself into
   */
  protected _renderButtons($parent: D3Selection): void {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const fieldInfo = this._checkFields();

    /* Next/Cancel Buttons */
    let $buttons: D3Selection = $parent.selectAll('.modal-section.buttons')
      .data([0]);

    // enter
    const $$buttons = $buttons.enter()
      .append('div')
      .attr('class', 'modal-section buttons');

    $$buttons
      .append('button')
      .attr('class', 'button next-button action')
      .on('click', this._clickedNext);

    $$buttons
      .append('button')
      .attr('class', 'button cancel-button action')
      .on('click', this.close);

    // update
    $buttons = $buttons.merge($$buttons) as D3Selection;

    $buttons.selectAll('.next-button')
      .classed('secondary disabled', !fieldInfo.isOk || !!this._progress)
      .text(l10n.t('text.next'));

    $buttons.selectAll('.cancel-button')
      .text(l10n.t('text.cancel'));
  }


  /**
   * Called as the user enters a URL. If it's an ArcGIS server's, ask the server for its layers.
   * If the URL names a layer, or the server has only one, that layer starts out checked. The name
   * and ID of the dataset are filled in from the server's name, if they're empty.
   */
  protected _checkServer(): void {
    if (!this.Modal) return;

    const context = this.context;
    const esri = context.services.esri;   // optional
    const $content = this.Modal.$content!;
    const uuid = this._uuid;

    const urlNode = $content.selectAll(`#url-${uuid}`).node() as HTMLTextAreaElement | null;
    const parsed = esri?.parseServerUrl(urlNode?.value ?? '');
    const current = this._server;

    if (!esri || !parsed) {
      if (!current) return;
      this._server = null;
      this.render();
      return;
    }

    const isSameServer = (current?.url === parsed.url && !current.error);   // (one that failed is asked again)
    if (isSameServer && current.layerID === parsed.layerID) return;   // no change

    const server: ServerInfo = {
      url: parsed.url,
      layerID: parsed.layerID,
      info: isSameServer ? current.info : null,
      error: null,
      layerIDs: new Set<number>()
    };
    this._server = server;
    this._dsError = null;

    const checkLayer = (): void => {
      const layers = server.info?.layers ?? [];
      const layer = (layers.length === 1) ? layers[0] : layers.find(layer => layer.id === server.layerID);
      if (layer) server.layerIDs.add(layer.id);
    };
    const fillIn = (id: string, value: string): void => {
      const node = $content.selectAll(`#${id}-${uuid}`).node() as HTMLInputElement | null;
      if (node && !node.value.trim()) node.value = value;
    };

    if (server.info) {
      checkLayer();
      this.render();
      return;
    }

    this.render();
    esri.getServerInfoAsync(server.url)
      .then(info => {
        server.info = info;
        checkLayer();
        if (this._server !== server || !this.Modal) return;
        fillIn('name', info.name.replace(/_+/g, ' ').trim());
        fillIn('identifier', info.name.replace(/[^\w\-]+/g, '_').slice(0, 36));
      })
      .catch((err: unknown) => {
        server.error = (err instanceof EsriServerError) ? err : new EsriServerError('server', (err as Error)?.message);
      })
      .finally(() => {
        if (this._server === server) this.render();   // (the user may have entered another since)
      });
  }


  /**
   * Returns what to tell the user about a server that can't be used.
   * @param err - What went wrong
   * @return The localized message
   */
  protected _serverErrorText(err: EsriServerError): string {
    const l10n = this.context.systems.l10n!;
    return l10n.t(`rapid_add_dataset.layers.error.${err.code}`, { message: err.message });
  }


  /**
   * Accepts a `FileList`, either from the drag and drop handler or the file input.
   * Also check whether the `DatabaseSystem` exists and has the quota needed to store this file.
   * @param fileList - Files to process (only first one is used), or `null` to reset
   */
  protected _setFileList(fileList: FileList | null): void {
    const context = this.context;
    const database = context.systems.database;

    this._fileList = fileList;
    if (fileList?.length) this._server = null;   // (the file replaces the url)

    Promise.resolve()
      .then(() => {
        if (database && fileList?.length) {
          // Hack to make a new `FileList` with only a single file in it.
          // This handles the situation where the user might have dragged multiple files here.
          const file = fileList[0];
          const dataTransfer = new DataTransfer();
          dataTransfer.items.add(file);   // keep only the first one
          this._fileList = dataTransfer.files;

          return database.canStoreAsync(file.size)
            .then((result: StorageViability) => this._storageViability = result);
        }
      })
      .finally(() => {
        this._dsError = null;   // clear any error, clicking "next" will try again.
        this.render();          // rerendering will also run validation
      });
  }


  /**
   * Run all field validations.  Returns an object containing the current field values
   * and information about whether validation has passed or failed.
   * @returns a FieldInfo result set
   */
  protected _checkFields(): FieldInfo {
    const result: FieldInfo = { isOk: false };
    if (!this.Modal) return result;

    const context = this.context;
    const database = context.systems.database;
    const l10n = context.systems.l10n!;
    const rapid = context.systems.rapid!;
    const $content = this.Modal.$content!;
    const uuid = this._uuid;
    const file = this._fileList && this._fileList[0];
    const filename = file?.name || '';

    result.errors = {};

    // Gather existing Dataset Names and IDs if we haven't done this already.
    if (!this._seenNames || !this._seenIDs) {
      this._seenNames = new Set<string>();
      this._seenIDs = new Set<string>();
      for (const [dsID, ds] of rapid.catalog) {
        this._seenNames.add(ds.getLabel().toLowerCase());
        this._seenIDs.add(dsID.toLowerCase());
      }
    }

    // Check Dataset ID
    const idErrors = result.errors.identifier = [] as string[];
    const idNode = $content.selectAll(`#identifier-${uuid}`).node() as HTMLInputElement | null;
    let idVal = (idNode?.value || '').trim();
    if (idNode && !idVal && filename) {
      idNode.value = idVal = filename.replace(/[^\w\-]+/g, '_');  // fallback to slugified filename, if we have one
    }
    // The user's datasets get their own prefix, so they never collide with what Rapid ships.
    const datasetID = USER_DATASET_PREFIX + idVal;
    if (idVal && this._seenIDs.has(datasetID.toLowerCase())) {
      idErrors.push(l10n.t('rapid_add_dataset.identifier.taken'));
    }
    if (idVal && !/^[\w\-]+$/.test(idVal)) {
      idErrors.push(l10n.t('rapid_add_dataset.identifier.invalid'));
    }
    if (idVal && !idErrors.length) {
      result.datasetID = datasetID;
    }

    // Check Dataset Name
    const nameErrors = result.errors.name = [] as string[];
    const nameNode = $content.selectAll(`#name-${uuid}`).node() as HTMLInputElement | null;
    let nameVal = (nameNode?.value || '').trim();
    if (nameNode && !nameVal && filename) {
      nameNode.value = nameVal = filename;  // fallback to filename, if we have one
    }
    if (nameVal && this._seenNames.has(nameVal.toLowerCase())) {
      nameErrors.push(l10n.t('rapid_add_dataset.name.taken'));
    }
    if (nameVal && !nameErrors.length) {
      result.datasetName = nameVal;
    }

    // Check Dataset Source (File or URL string)
    const sourceErrors = result.errors.source = [] as string[];
    if (this._dsError) {
      sourceErrors.push(this._dsError);
    }

    // For files, we will warn the user and not proceed if we can not store the file.
    // Storage viability data may have already been set by `_setFileList()`.
    if (!database) {
      this._storageViability = { ok: false, reason: 'unavailable', requested: 0, available: 0, quota: 0, usage: 0 };
    }
    const sv = this._storageViability;
    if (sv?.reason === 'unavailable') {
      this._fileError = l10n.t('rapid_add_dataset.file.unavailable');
    } else if (sv?.reason === 'insufficient') {
      this._fileError = l10n.t('rapid_add_dataset.file.insufficient', {
        requested: sv.requested || 0,
        available: sv.available || 0
      });
    } else {
      this._fileError = null;
    }

    const urlNode = $content.selectAll(`#url-${uuid}`).node() as HTMLTextAreaElement | null;
    const fileNode = $content.selectAll(`#file-${uuid}`).node() as HTMLInputElement | null;

    if (file) {  // We have a File, use that
      if (urlNode) {
        urlNode.value = '';
      }
      if (!sourceErrors.length && !this._fileError) {
        result.datasetFile = file;
      }

    } else {   // Look for a URL string
      if (fileNode) {
        fileNode.value = '';
      }
      const urlVal = (urlNode?.value || '').trim();
      if (urlVal && !sourceErrors.length) {
        result.datasetUrl = urlVal;
      }
      this._checkLayers(result, sourceErrors);
    }

    // required values must be present
    result.isOk = !!(result.datasetID && result.datasetName && (result.datasetUrl || result.datasetFile));
    return result;
  }


  /**
   * The part of `_checkFields` for the URL of a server: it needs at least one layer.
   * @param result - The field values collected so far. If the URL is a server's, this sets the
   *   server's URL and the chosen layers, or clears the URL if it can't be used yet.
   * @param sourceErrors - The errors with the dataset's source, to add to
   */
  protected _checkLayers(result: FieldInfo, sourceErrors: string[]): void {
    const server = this._server;
    if (!server) return;

    if (server.error && !sourceErrors.length) {
      sourceErrors.push(this._serverErrorText(server.error));
    }
    const layers = (server.info?.layers ?? []).filter(layer => server.layerIDs.has(layer.id));
    result.datasetUrl = (layers.length && !sourceErrors.length) ? server.url : undefined;
    result.datasetLayers = layers.map(layer => ({ id: layer.id, name: layer.name }));
  }

}
