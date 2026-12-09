import { formatOpeningHoursText } from '../lib/opening_hours.ts';
import { selection } from 'd3-selection';
import { uiIcon } from './icon.ts';

import type { Context } from '../Context.ts';
import type { D3EnterSelection, D3Selection } from 'd3-selection';
import type { FetchEnvelope } from '../util/fetch_response.ts';


/** A box on a photo, as fractions of its width and height: `[left, top, width, height]`. */
type PhotoBox = [number, number, number, number];

/** A rectangle on the page, in pixels. */
interface PageRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * What the reader is doing.
 * - `off`: nothing
 * - `picking`: waiting for the user to drag a box on the photo
 * - `reading`: waiting for Fotoshi to read the text in the box
 * - `done`: showing the text (or why there isn't any)
 */
type OcrState = 'off' | 'picking' | 'reading' | 'done';

// Fotoshi's gateway gives up on the OCR service after 25 seconds, so this waits a bit longer.
const OCR_TIMEOUT = 30_000;

// A box smaller than this, in pixels, was probably a click.
const MIN_BOX = 8;


/**
 * `UiFotoshiOcr` reads the text in a box on a Fotoshi photo, such as a sign or its opening hours.
 * The user drags a box on the photo, Fotoshi reads the text in it, and the text is shown under
 * the photo, which stays visible (with the box on it) so the user can check what was read.
 * The text can be copied, and opening hours on it can be turned into an `opening_hours` value.
 * Nothing is written to OSM.
 *
 * It renders into the Fotoshi viewer (`.fotoshi-wrapper`):
 * - the box, and a hint while picking, over the photo (`.fotoshi-image-frame`)
 * - the text, in a panel under the photo
 */
export class UiFotoshiOcr {
  public context: Context;
  public $parent: D3Selection | null;
  protected _box: PhotoBox | null;
  protected _generation: number;
  protected _photoID: PhotoID | null;
  protected _start: { x: number; y: number } | null;
  protected _state: OcrState;
  protected _statusID: string | null;
  protected _undoText: string | null;

  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    this.context = context;
    this.$parent = null;
    this._box = null;
    this._generation = 0;
    this._photoID = null;
    this._start = null;
    this._state = 'off';
    this._statusID = null;
    this._undoText = null;

    // Ensure methods used as callbacks always have `this` bound correctly.
    // (This is also necessary when using `d3-selection.call`)
    this.render = this.render.bind(this);
    this._pointerdown = this._pointerdown.bind(this);
    this._pointermove = this._pointermove.bind(this);
    this._pointerup = this._pointerup.bind(this);
  }


  /**
   * Accepts a parent selection, and renders the content under it.
   * (The parent selection is required the first time, but can be inferred on subsequent renders)
   * @param $parent - A d3-selection to the Fotoshi viewer's wrapper
   */
  public render($parent: D3Selection | null = this.$parent): void {
    if ($parent instanceof selection) {
      this.$parent = $parent;
    } else {
      return;   // no parent - called too early?
    }

    const context = this.context;
    const l10n = context.systems.l10n!;
    const state = this._state;

    const $frame: D3Selection = $parent.select('.fotoshi-image-frame');

    // The layer over the photo, where the box is drawn
    let $layer: D3Selection = $frame.selectAll('.fotoshi-ocr-layer')
      .data([0]);

    const $$layer: D3EnterSelection = $layer.enter()
      .append('div')
      .attr('class', 'fotoshi-ocr-layer')
      .on('pointerdown', this._pointerdown)
      .on('pointermove', this._pointermove)
      .on('pointerup', this._pointerup)
      .on('pointercancel', () => {
        this._start = null;
        this.render();
      });

    $$layer
      .append('div')
      .attr('class', 'fotoshi-ocr-box');

    $layer = $layer.merge($$layer)
      .classed('hide', state === 'off')
      .classed('picking', state === 'picking');

    // The hint, while picking
    let $hint: D3Selection = $frame.selectAll('.fotoshi-ocr-hint')
      .data([0]);

    const $$hint: D3EnterSelection = $hint.enter()
      .append('div')
      .attr('class', 'fotoshi-ocr-hint');

    $$hint
      .append('span')
      .attr('class', 'fotoshi-ocr-hint-text');

    $$hint
      .append('button')
      .attr('class', 'fotoshi-ocr-whole')
      .on('click', () => this._read([0, 0, 1, 1]));

    $hint = $hint.merge($$hint)
      .classed('hide', state !== 'picking');

    $hint.select('.fotoshi-ocr-hint-text')
      .text(l10n.t(this._statusID === 'fotoshi.ocr.small' ? 'fotoshi.ocr.small' : 'fotoshi.ocr.select'));

    $hint.select('.fotoshi-ocr-whole')
      .text(l10n.t('fotoshi.ocr.whole'));

    // The panel under the photo, with the text
    let $panel: D3Selection = $parent.selectAll('.fotoshi-ocr-panel')
      .data([0]);

    const $$panel: D3EnterSelection = $panel.enter()
      .insert('div', '.fotoshi-thumbnails')
      .attr('class', 'fotoshi-ocr-panel');

    const $$header: D3EnterSelection = $$panel
      .append('div')
      .attr('class', 'fotoshi-ocr-header');

    $$header
      .append('strong')
      .attr('class', 'fotoshi-ocr-title');

    $$header
      .append('span')
      .attr('class', 'fotoshi-ocr-status')
      .attr('role', 'status');

    $$header
      .append('button')
      .attr('class', 'fotoshi-ocr-close')
      .on('click', () => this.reset())
      .call(uiIcon('#rapid-icon-close'));

    $$panel
      .append('textarea')
      .attr('class', 'fotoshi-ocr-text')
      .attr('dir', 'auto')
      .attr('spellcheck', 'false')
      .on('input', () => {
        this._undoText = null;   // formatting can't be undone over the user's own changes
        this._statusID = 'fotoshi.ocr.review';
        this.render();
      });

    const $$actions: D3EnterSelection = $$panel
      .append('div')
      .attr('class', 'fotoshi-ocr-actions');

    $$actions
      .append('button')
      .attr('class', 'fotoshi-ocr-format')
      .on('mousedown', (e: MouseEvent) => e.preventDefault())   // keep the text's selection
      .on('click', () => this._format());

    $$actions
      .append('button')
      .attr('class', 'fotoshi-ocr-undo')
      .on('click', () => this._undo())
      .call(uiIcon('#rapid-icon-undo'));

    $$actions
      .append('button')
      .attr('class', 'fotoshi-ocr-copy')
      .on('click', () => this._copy())
      .call(uiIcon('#rapid-operation-copy'));

    $panel = $panel.merge($$panel)
      .classed('hide', state !== 'reading' && state !== 'done')
      .attr('aria-busy', state === 'reading' ? 'true' : 'false');

    const $text: D3Selection = $panel.select('.fotoshi-ocr-text');
    const text = ($text.node() as HTMLTextAreaElement | null)?.value ?? '';
    const hasText = state === 'done' && !!text.trim();

    $panel.select('.fotoshi-ocr-title')
      .text(l10n.t('fotoshi.ocr.result'));
    $panel.select('.fotoshi-ocr-status')
      .text(this._statusID ? l10n.t(this._statusID) : '');
    $panel.select('.fotoshi-ocr-close')
      .attr('title', l10n.t('fotoshi.ocr.close'));
    $text
      .classed('hide', state !== 'done' || this._statusID === 'fotoshi.ocr.empty' || this._statusID === 'fotoshi.ocr.error' || this._statusID === 'fotoshi.ocr.limit')
      .attr('aria-label', l10n.t('fotoshi.ocr.result'));
    $panel.select('.fotoshi-ocr-format')
      .property('disabled', !hasText)
      .text(l10n.t('fotoshi.ocr.format'));
    $panel.select('.fotoshi-ocr-undo')
      .property('disabled', this._undoText === null)
      .attr('title', l10n.t('fotoshi.ocr.undo'));
    $panel.select('.fotoshi-ocr-copy')
      .property('disabled', !hasText)
      .attr('title', l10n.t('fotoshi.ocr.copy'));

    // The toggle button, in the viewer's controls
    $parent.select('.fotoshi-ocr-toggle')
      .classed('active', state !== 'off')
      .attr('aria-pressed', state !== 'off' ? 'true' : 'false');

    this.redrawBox();
  }


  /**
   * Starts picking a box on the photo, or stops reading if it's already started.
   */
  public toggle(): void {
    if (this._state === 'off') {
      this._startPicking();
    } else {
      this.reset();
    }
  }


  /**
   * Stops picking a box, if the user is picking one (for the Escape key).
   * @return `true` if it was picking
   */
  public cancelPicking(): boolean {
    if (this._state !== 'picking') return false;
    this.reset();
    return true;
  }


  /**
   * Stops reading, forgets the text, and hides the box and the panel.
   * Called when the photo changes, so text from one photo is never shown with another.
   */
  public reset(): void {
    const network = this.context.systems.network;

    this._generation++;
    network?.abort('fotoshi-ocr');
    this._box = null;
    this._photoID = null;
    this._start = null;
    this._state = 'off';
    this._statusID = null;
    this._undoText = null;
    this.$parent?.select('.fotoshi-ocr-text').property('value', '');
    this.render();
  }


  /**
   * Draws the box on the photo, where it is on the photo now (the user may have zoomed or panned it).
   */
  public redrawBox(): void {
    const $parent = this.$parent;
    if (!$parent) return;

    const $box: D3Selection = $parent.select('.fotoshi-ocr-box');
    const box = this._box;
    const photo = box && this._photoRect();
    const frame = ($parent.select('.fotoshi-image-frame').node() as HTMLElement | null)?.getBoundingClientRect();

    if (!box || !photo || !frame) {
      $box.classed('hide', true);
      return;
    }

    $box
      .classed('hide', false)
      .style('left', `${photo.left + box[0] * photo.width - frame.left}px`)
      .style('top', `${photo.top + box[1] * photo.height - frame.top}px`)
      .style('width', `${box[2] * photo.width}px`)
      .style('height', `${box[3] * photo.height}px`);
  }


  /**
   * Waits for the user to drag a box on the photo.
   */
  protected _startPicking(): void {
    const photos = this.context.systems.photos!;
    const $image = this.$parent?.select('.fotoshi-image');
    if (!photos.currPhotoID || !($image?.node() as HTMLImageElement | null)?.naturalWidth) return;  // no photo yet

    this.reset();
    this._state = 'picking';
    this.render();
  }


  /**
   * Where the photo is on the page, as it's drawn now.
   * The image element's rectangle includes the viewer's zoom and pan, and `object-fit`
   * centers the photo in it, so the photo itself can be smaller than the element.
   * @return The photo's rectangle, or `null` if there's no photo
   */
  protected _photoRect(): PageRect | null {
    const img = this.$parent?.select('.fotoshi-image').node() as HTMLImageElement | null;
    if (!img?.naturalWidth || !img.naturalHeight) return null;

    const rect = img.getBoundingClientRect();
    const fit = globalThis.getComputedStyle?.(img).objectFit;
    const scaleFn = fit === 'cover' ? Math.max : Math.min;
    const scale = scaleFn(rect.width / img.naturalWidth, rect.height / img.naturalHeight);
    const width = img.naturalWidth * scale;
    const height = img.naturalHeight * scale;
    return { left: rect.left + (rect.width - width) / 2, top: rect.top + (rect.height - height) / 2, width, height };
  }


  /**
   * The box between where the drag started and where it is, clipped to the photo and the frame.
   * @param end - Where the pointer is now
   * @return The box, or `null` if it's too small
   */
  protected _boxTo(end: { x: number; y: number }): PhotoBox | null {
    const start = this._start;
    const photo = this._photoRect();
    const frame = (this.$parent?.select('.fotoshi-image-frame').node() as HTMLElement | null)?.getBoundingClientRect();
    if (!start || !photo || !frame) return null;

    const left = Math.max(Math.min(start.x, end.x), photo.left, frame.left);
    const top = Math.max(Math.min(start.y, end.y), photo.top, frame.top);
    const right = Math.min(Math.max(start.x, end.x), photo.left + photo.width, frame.right);
    const bottom = Math.min(Math.max(start.y, end.y), photo.top + photo.height, frame.bottom);
    if (right - left < MIN_BOX || bottom - top < MIN_BOX) return null;

    return [(left - photo.left) / photo.width, (top - photo.top) / photo.height, (right - left) / photo.width, (bottom - top) / photo.height];
  }


  /**
   * Starts dragging a box, if the pointer is on the photo.
   * @param e - The pointer event
   */
  protected _pointerdown(e: PointerEvent): void {
    if (this._state !== 'picking' || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();

    const photo = this._photoRect();
    if (!photo) return;
    if (e.clientX < photo.left || e.clientY < photo.top || e.clientX > photo.left + photo.width || e.clientY > photo.top + photo.height) return;

    this._start = { x: e.clientX, y: e.clientY };
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  }


  /**
   * Draws the box as the user drags it.
   * @param e - The pointer event
   */
  protected _pointermove(e: PointerEvent): void {
    if (!this._start) return;
    this._box = this._boxTo({ x: e.clientX, y: e.clientY });
    this.redrawBox();
  }


  /**
   * Reads the text in the box when the user lets go.
   * @param e - The pointer event
   */
  protected _pointerup(e: PointerEvent): void {
    if (!this._start) return;
    const box = this._boxTo({ x: e.clientX, y: e.clientY });
    this._start = null;

    if (box) {
      this._read(box);
    } else {
      this._box = null;
      this._statusID = 'fotoshi.ocr.small';
      this.render();
    }
  }


  /**
   * Asks Fotoshi to read the text in a box on the current photo.
   * @param box - The box, as fractions of the photo's width and height
   */
  protected _read(box: PhotoBox): void {
    const context = this.context;
    const network = context.systems.network!;
    const photos = context.systems.photos!;
    const service = context.services.fotoshi;

    const photoID = photos.currPhotoID;
    const oid = photoID ? service?.getImage(photoID)?.props.source.oid : undefined;   // Fotoshi's own ID for it
    if (!service || !photoID || !oid) return;

    const generation = ++this._generation;
    network.abort('fotoshi-ocr');

    this._box = box;
    this._photoID = photoID;
    this._state = 'reading';
    this._statusID = 'fotoshi.ocr.loading';
    this._undoText = null;
    this.$parent?.select('.fotoshi-ocr-text').property('value', '');
    this.render();

    network.fetchEnvelope<{ text?: string }>(`${service.apiURL}/ocr`, {
      requestID: 'fotoshi-ocr',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ photo_id: oid, box: box }),
      timeout: OCR_TIMEOUT,
      mainThread: true
    })
      .then((result: FetchEnvelope<{ text?: string }>) => {
        if (generation !== this._generation) return;   // the user moved on

        if (!result.ok) {
          this._statusID = result.status === 429 ? 'fotoshi.ocr.limit' : 'fotoshi.ocr.error';
        } else if (typeof result.value?.text !== 'string') {
          this._statusID = 'fotoshi.ocr.error';
        } else {
          const text = result.value.text;
          this.$parent?.select('.fotoshi-ocr-text').property('value', text);
          this._statusID = text.trim() ? 'fotoshi.ocr.review' : 'fotoshi.ocr.empty';
        }
      })
      .catch(() => {
        if (generation !== this._generation) return;   // the user moved on
        this._statusID = 'fotoshi.ocr.error';           // a timeout, or the network
      })
      .finally(() => {
        if (generation !== this._generation) return;
        this._state = 'done';
        this.render();
      });
  }


  /**
   * Turns the opening hours in the text (or in the selected part of it) into an `opening_hours` value.
   * The rest of the text is kept, and the change can be undone.
   */
  protected _format(): void {
    const textarea = this.$parent?.select('.fotoshi-ocr-text').node() as HTMLTextAreaElement | null;
    if (!textarea) return;

    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const isSelection = end > start;
    const result = formatOpeningHoursText(isSelection ? textarea.value.slice(start, end) : textarea.value);

    if (result.error || result.value === undefined) {
      this._statusID = 'fotoshi.ocr.format_failed';
    } else {
      this._undoText = textarea.value;
      if (isSelection) {
        textarea.setRangeText(result.value, start, end, 'select');
      } else {
        textarea.value = result.value;
      }
      this._statusID = 'fotoshi.ocr.review';
      textarea.focus();
    }
    this.render();
  }


  /**
   * Puts back the text from before it was formatted.
   */
  protected _undo(): void {
    const textarea = this.$parent?.select('.fotoshi-ocr-text').node() as HTMLTextAreaElement | null;
    if (!textarea || this._undoText === null) return;

    textarea.value = this._undoText;
    this._undoText = null;
    this._statusID = 'fotoshi.ocr.review';
    this.render();
  }


  /**
   * Copies the text to the clipboard, or selects it for the user to copy if the browser won't.
   */
  protected _copy(): void {
    const textarea = this.$parent?.select('.fotoshi-ocr-text').node() as HTMLTextAreaElement | null;
    if (!textarea) return;

    const generation = this._generation;
    const selectForUser = () => {
      textarea.focus();
      textarea.select();
      this._statusID = 'fotoshi.ocr.clipboard';
    };

    const clipboard = globalThis.navigator?.clipboard;
    if (!clipboard) {
      selectForUser();
      this.render();
      return;
    }

    clipboard.writeText(textarea.value)
      .then(() => { this._statusID = 'fotoshi.ocr.copied'; })
      .catch(selectForUser)
      .finally(() => {
        if (generation === this._generation) this.render();
      });
  }
}
