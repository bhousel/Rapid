import * as PIXI from 'pixi.js';
import { TextRope } from '../../../modules/pixi/lib/TextRope.ts';


// The font is a stand-in, measured at 100 px: its characters are 50 wide, 100 high, with 10 of padding.
// The text is drawn at 10 px: each character is 5 wide, in a rectangle of 7 by 12.
describe('TextRope', () => {
  const style = new PIXI.TextStyle({ fontFamily: 'rope-test', fontSize: 10 });
  let pages;

  function char(page, x) {
    return {
      xAdvance: 50, xOffset: -10, yOffset: -10, kerning: {},
      texture: new PIXI.Texture({ source: page.texture.source, frame: new PIXI.Rectangle(x, 0, 70, 120) })
    };
  }

  beforeEach(() => {
    pages = [1, 2].map(() => ({ texture: new PIXI.Texture({ source: new PIXI.TextureSource({ width: 1000, height: 1000 }) }) }));
    PIXI.Cache.set('rope-test-bitmap', {
      baseMeasurementFontSize: 100,
      baseLineOffset: 0,
      lineHeight: 100,
      pages: pages,
      chars: {
        'A': char(pages[0], 0),
        'B': char(pages[0], 100),
        'Ж': char(pages[1], 0),
        ' ': { xAdvance: 50, xOffset: -10, yOffset: -10, kerning: {} }
      }
    });
    PIXI.BitmapFontManager.measureCache.clear();
  });

  afterEach(() => {
    PIXI.Cache.remove('rope-test-bitmap');
  });

  // The corners of each rectangle of a mesh (top left, top right, bottom right, bottom left), to 3 decimals
  function quadsOf(mesh) {
    const points = [];
    const positions = mesh.geometry.positions;
    for (let i = 0; i < positions.length; i += 2) {
      points.push([positions[i], positions[i + 1]].map(n => Math.round(n * 1000) / 1000 + 0));
    }
    return Array.from({ length: points.length / 4 }, (_, i) => points.slice(i * 4, i * 4 + 4));
  }


  it('puts the text in the middle of a straight line', () => {
    const rope = new TextRope({ text: 'AB', style, coords: [[0, 0], [30, 0]] });
    assert.lengthOf(rope.children, 1);
    assert.deepEqual(quadsOf(rope.children[0]), [
      [[9, -6], [16, -6], [16, 6], [9, 6]],        // from 10 to 15, and a padding of 1
      [[14, -6], [21, -6], [21, 6], [14, 6]]       // from 15 to 20
    ]);
    rope.destroy();
  });

  it('turns each character to the line under it', () => {
    const rope = new TextRope({ text: 'A B', style, coords: [[0, 0], [10, 0], [10, 10]] });   // a corner in the space
    const [a, b] = quadsOf(rope.children[0]);
    assert.deepEqual(a, [[1.5, -6], [8.5, -6], [8.5, 6], [1.5, 6]]);
    assert.deepEqual(b, [[16, 1.5], [16, 8.5], [4, 8.5], [4, 1.5]]);      // it reads downward
    rope.destroy();
  });

  it('takes the kerning from the font', () => {
    PIXI.Cache.get('rope-test-bitmap').chars.B.kerning.A = -10;
    const rope = new TextRope({ text: 'AB', style, coords: [[0, 0], [29, 0]] });
    const [a, b] = quadsOf(rope.children[0]);
    assert.strictEqual(a[0][0], 9);
    assert.strictEqual(b[0][0], 13);
    rope.destroy();
  });

  it('draws from the page of the font, where the characters are on it', () => {
    const rope = new TextRope({ text: 'B', style, coords: [[0, 0], [30, 0]] });
    const [mesh] = rope.children;
    assert.strictEqual(mesh.texture, pages[0].texture);
    assert.deepEqual([...mesh.geometry.uvs].map(n => Math.round(n * 100) / 100), [0.1, 0, 0.17, 0, 0.17, 0.12, 0.1, 0.12]);
    assert.deepEqual([...mesh.geometry.indices], [0, 1, 2, 0, 2, 3]);
    rope.destroy();
  });

  it('makes a mesh for each page that the text has characters on', () => {
    const rope = new TextRope({ text: 'AЖB', style, coords: [[0, 0], [30, 0]] });
    assert.deepEqual(rope.children.map(mesh => mesh.texture), [pages[0].texture, pages[1].texture]);
    assert.deepEqual(rope.children.map(mesh => quadsOf(mesh).length), [2, 1]);
    rope.destroy();
  });

  it('is always batched, however long the text', () => {
    const rope = new TextRope({ text: 'AB'.repeat(30), style, coords: [[0, 0], [400, 0]] });
    assert.isAbove(rope.children[0].geometry.positions.length / 2, 100);
    assert.isTrue(rope.children[0].batched);
    rope.destroy();
  });

  it('draws nothing for a text of spaces, or without a line', () => {
    for (const options of [{ text: ' ', coords: [[0, 0], [30, 0]] }, { text: 'AB', coords: [[0, 0]] }, { text: 'AB', coords: [] }]) {
      const rope = new TextRope({ style, ...options });
      assert.lengthOf(rope.children, 0);
      rope.destroy();
    }
  });

  it('destroys its geometries, and leaves the font alone', () => {
    const rope = new TextRope({ text: 'AB', style, coords: [[0, 0], [30, 0]] });
    const geometry = rope.children[0].geometry;
    let destroyed = false;
    geometry.on('destroy', () => destroyed = true);
    rope.destroy();
    assert.isTrue(destroyed);
    assert.isFalse(pages[0].texture.destroyed);
    assert.isFalse(pages[0].texture.source.destroyed);
  });
});
