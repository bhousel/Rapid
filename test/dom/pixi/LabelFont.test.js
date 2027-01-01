import * as PIXI from 'pixi.js';
import { LabelFont } from '../../../modules/pixi/lib/LabelFont.ts';


describe('LabelFont', () => {
  const install = PIXI.BitmapFontManager.install;
  let font, options, pixiFont, measured;

  // Pixi's font is a stand-in (a real one needs a canvas that draws text). Its characters are 10 px wide
  // at 12 px, and an "o" goes 1 px under a "T" before it.
  beforeEach(() => {
    measured = [];
    const char = () => ({ xAdvance: 10 / 0.12, kerning: {} });
    pixiFont = {
      baseMeasurementFontSize: 100,
      chars: { T: char(), o: char(), p: char() },
      ensureCharacters: str => {
        for (const c of str) pixiFont.chars[c] ??= char();
      },
      pages: [{ canvasAndContext: { context: {
        measureText: str => {
          measured.push(str);
          return { width: str.length * 10 - (str === 'To' ? 1 : 0) };
        }
      }}}]
    };
    PIXI.BitmapFontManager.install = opts => {
      options = opts;
      return pixiFont;
    };
    font = new LabelFont('label-test', { fontWeight: '600' }, 12, 'Top');
  });

  afterEach(() => {
    PIXI.BitmapFontManager.install = install;
  });


  it('installs the font without kerning, and has the style that uses it', () => {
    assert.deepEqual(options, { name: 'label-test', style: { fontWeight: '600', fontSize: 12 }, chars: 'Top', skipKerning: true });
    assert.strictEqual(font.textStyle.fontFamily, 'label-test');
    assert.strictEqual(font.textStyle.fontSize, 12);
  });


  describe('prepare', () => {
    it('gives a pair its kerning, and not the reverse pair', () => {
      font.prepare('ToT');
      assert.closeTo(pixiFont.chars.o.kerning.T, -1 / 0.12, 1e-6);   // at the size that the font is measured in
      assert.deepEqual(pixiFont.chars.T.kerning, {});
    });

    it('measures a pair once', () => {
      font.prepare('Top');
      font.prepare('Topo');
      font.prepare('Top');
      assert.deepEqual(measured, ['To', 'op', 'po']);
    });

    it('adds the characters that the font doesn\'t have yet', () => {
      font.prepare('Tö');
      assert.hasAllKeys(pixiFont.chars, ['T', 'o', 'p', 'ö']);
      assert.deepEqual(measured, ['Tö']);
    });

    it('measures nothing for a text without a pair', () => {
      font.prepare('T');
      font.prepare('');
      assert.deepEqual(measured, []);
    });
  });


  describe('canDraw', () => {
    it('is true for Latin, Greek and Cyrillic letters, digits and punctuation', () => {
      const texts = ['1st Street', 'Þórunnartún', 'Łódź', 'Đường Trần Phú', 'Λεωφόρος Συγγρού', 'Вука Караџића', 'D’Arcy – “B”', '№ 5', ''];
      for (const text of texts) {
        assert.isTrue(LabelFont.canDraw(text), text);
      }
    });

    it('is false for a text that has to be laid out as a whole', () => {
      const texts = {
        'joined letters': 'شارع الملك',
        'right to left': 'רחוב הרצל',
        'joined signs': 'महात्मा गांधी मार्ग',
        'a combining mark': 'Tra\u0302n',
        'thousands of characters': '南京东路',
        'an emoji': 'Café ☕️',
        'a flag': '🇺🇸',
        'outside the basic plane': '𝒜',
        'a soft hyphen': 'Haupt\u00ADstraße',
        'a mark for the direction': 'A\u200EB',
        'two lines': 'A\nB'
      };
      for (const [why, text] of Object.entries(texts)) {
        assert.isFalse(LabelFont.canDraw(text), why);
      }
    });
  });
});
