import { uiIcon } from './icon.ts';
import { UiModal } from './UiModal.ts';

import type { Context } from '../Context.ts';
import type { D3EnterSelection, D3Selection } from 'd3-selection';


/** What to ask, and what to do about it */
export interface AreYouSureOptions {
  /** Returns the text, localized: it's asked again if the language changes */
  text: () => { heading: string, instructions: string, ok: string, cancel: string };
  /** The icon of the button that goes ahead */
  icon: string;
  /** Called when the user goes ahead, once this is closed */
  onOK: () => void;
}


/**
 * `UiAreYouSure` asks before doing something that can't be undone: a small modal with a button that
 * goes ahead and one that doesn't, which has the focus.
 */
export class UiAreYouSure {
  public context: Context;
  public Modal: UiModal | null;

  /** What's asked, while it's shown */
  protected _options: AreYouSureOptions | null;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    this.context = context;
    this.Modal = null;
    this._options = null;

    this.close = this.close.bind(this);
  }


  /**
   * @return `true` if it's asking
   */
  public get isShown(): boolean {
    return !!this.Modal?.isShown;
  }


  /**
   * Asks, unless it's asking something already.
   * @param options - What to ask, and what to do about it
   */
  public show(options: AreYouSureOptions): void {
    const context = this.context;
    if (this.isShown) return;

    this._options = options;
    this.Modal = new UiModal(context, true /*isBlocking*/ ).show();
    this.Modal.$modal!
      .attr('class', 'modal rapid-modal');
    this.Modal.once('close', () => {
      this.Modal = null;
      this._options = null;
    });

    this.render();
    (this.Modal.$content?.select('.cancel-button').node() as HTMLElement | null)?.focus();
  }


  /**
   * Closes it, without going ahead.
   */
  public close(): void {
    this.Modal?.close();
  }


  /**
   * Renders the question, if it's shown.
   * (It renders into its own modal, which `show` makes.)
   */
  public render(): void {
    const $content: D3Selection | null | undefined = this.Modal?.$content;
    const options = this._options;
    if (!$content || !options) return;

    if ($content.select('.modal-heading').empty()) {
      $content
        .append('div')
        .attr('class', 'modal-section modal-heading')
        .append('h1')
        .attr('class', 'modal-heading-text');

      $content
        .append('div')
        .attr('class', 'modal-section modal-text');

      const $$buttons: D3EnterSelection = $content
        .append('div')
        .attr('class', 'modal-section buttons');

      $$buttons
        .append('button')
        .attr('class', 'button ok-button action danger')
        .call(uiIcon(options.icon))
        .on('click', () => {
          this.close();
          options.onOK();
        })
        .append('div')
        .attr('class', 'button-label');

      $$buttons
        .append('button')
        .attr('class', 'button cancel-button action')
        .on('click', this.close)
        .append('div')
        .attr('class', 'button-label');
    }

    const text = options.text();
    $content.select('.modal-heading-text')
      .text(text.heading);
    $content.select('.modal-text')
      .text(text.instructions);
    $content.select('.ok-button .button-label')
      .text(text.ok);
    $content.select('.cancel-button .button-label')
      .text(text.cancel);
  }
}
