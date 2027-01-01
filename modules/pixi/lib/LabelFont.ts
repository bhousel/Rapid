import * as PIXI from 'pixi.js';


// What a label font can draw, one character after another: Latin, Greek and Cyrillic letters, digits
// and punctuation. Other labels need the browser to lay out the whole text: combining marks, letters
// that join (Arabic, Indic scripts), text from right to left, emoji. Chinese, Japanese and Korean would
// come out right, but have thousands of characters, and a font keeps every character it was given.
const LABEL_CHARS = /^[\x20-\x7E\xA0-\xAC\xAE-\u024F\u0370-\u0482\u048A-\u052F\u1E00-\u1FFF\u2010-\u2027\u2030-\u205E\u20A0-\u20BF\u2116]*$/;


/**
 * A `LabelFont` is a bitmap font that labels are drawn from, character by character (with a
 * `PIXI.BitmapText` or a `TextRope`), so that they need no texture of their own.
 *
 * It gets its characters and their kerning from the labels: whatever draws a text calls `prepare()` with it
 * first. Pixi would add a new character by itself, but it measures the kerning of a new character with
 * all the others. For the 95 ASCII characters that was half of the time that installing the font took,
 * and labels use few of the pairs. (Pixi 8.23 also gives some pairs the kerning of the reverse pair,
 * pixijs/pixijs#12655.)
 */
export class LabelFont {

  /** The style for a text that's drawn with this font */
  public textStyle: PIXI.TextStyle;
  /** Pixi's font: the characters, and the textures they're on */
  protected _font: PIXI.DynamicBitmapFont;
  /** The font's size, in pixels */
  protected _fontSize: number;
  /** Pairs of characters (e.g. "To") whose kerning is in the font already */
  protected _kernedPairs: Set<string>;


  /**
   * @param name - The name to install the font under
   * @param style - How its characters look
   * @param fontSize - The font's size, in pixels
   * @param chars - The characters to start with (at least one)
   */
  public constructor(name: string, style: PIXI.TextStyleOptions, fontSize: number, chars: PIXI.BitmapFontInstallOptions['chars']) {
    this._font = PIXI.BitmapFontManager.install({
      name: name,
      style: { ...style, fontSize: fontSize },
      chars: chars,
      skipKerning: true
    }) as unknown as PIXI.DynamicBitmapFont;
    this._fontSize = fontSize;
    this._kernedPairs = new Set<string>();
    this.textStyle = new PIXI.TextStyle({ fontFamily: name, fontSize: fontSize });
  }


  /**
   * Whether a label can be drawn character by character. The others need a texture of the whole text.
   * @param str - The label text
   * @return `true` if a label font can draw it
   */
  public static canDraw(str: string): boolean {
    return LABEL_CHARS.test(str);
  }


  /**
   * Puts the characters and the kerning that a text needs in the font. Call this before drawing the text.
   * @param str - The label text, one that `canDraw()`
   */
  public prepare(str: string): void {
    const font = this._font;
    const { baseMeasurementFontSize, chars, pages } = font;
    const context = pages[0].canvasAndContext!.context;   // has the font set
    const scale = this._fontSize / baseMeasurementFontSize;

    for (let i = 1; i < str.length; i++) {
      const pair = str.slice(i - 1, i + 1);
      if (this._kernedPairs.has(pair)) continue;
      this._kernedPairs.add(pair);
      if (!chars[pair[0]] || !chars[pair[1]]) {
        font.ensureCharacters(str);
      }

      const prev = chars[pair[0]];
      const curr = chars[pair[1]];
      const kerning = context.measureText(pair).width / scale - prev.xAdvance - curr.xAdvance;
      if (Math.abs(kerning) > 0.001) {   // (otherwise it's what rounding left)
        curr.kerning[pair[0]] = kerning;
      }
    }
  }
}
