import type { D3Selection } from 'd3-selection';
import type { ExpressionToken } from '../lib/Expression.ts';


/**
 * Renders text in colors: a span for each of its pieces, classed by its kind (`cel-key`,
 * `cel-string`, …). Under a textarea, whose own text is clear, it shows the textarea's text in colors.
 * @param $pre - The element to render the text into
 * @param tokens - The text's pieces, in order (see `Expression.tokens`)
 * @param underTextarea - `true` if it's under a textarea: then a last empty line shows, as it does in the textarea
 */
export function uiHighlight($pre: D3Selection, tokens: ExpressionToken[], underTextarea = false): void {
  // (a last empty line shows only if something follows it)
  const all: ExpressionToken[] = underTextarea ? [...tokens, { text: '\u200b', kind: 'space' }] : tokens;
  $pre.selectAll('span')
    .data(all)
    .join('span')
    .attr('class', d => `cel-${d.kind}`)
    .text(d => d.text);
}


/**
 * Keeps the colors under a textarea scrolled as the textarea is (see `uiHighlight`).
 * @param textarea - The textarea
 * @param pre - The element under it, with its text in colors
 */
export function uiHighlightScroll(textarea: HTMLTextAreaElement, pre: HTMLElement | null | undefined): void {
  if (!pre) return;
  pre.scrollTop = textarea.scrollTop;
  pre.scrollLeft = textarea.scrollLeft;
}
