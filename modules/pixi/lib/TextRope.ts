import * as PIXI from 'pixi.js';
import { geomLineDistances, geomPositionAlong } from '../../geo/geom.ts';

import type { Vec2 } from '../../geo/types.ts';


/** What a `TextRope` is made from. */
export interface TextRopeOptions {
  /** The text, on one line */
  text: string;
  /** The text's style. Its `fontFamily` is an installed bitmap font. */
  style: PIXI.TextStyle;
  /** The line that the text follows, from left to right. The text goes in the middle of it. */
  coords: Vec2[];
}


/** The arrays of a mesh of rectangles, while they're being filled */
interface QuadArrays {
  texture: PIXI.Texture;
  positions: number[];
  uvs: number[];
  indices: number[];
}


/**
 * A `TextRope` draws a text along a line, from the characters of a bitmap font: a rectangle for each,
 * turned to the line under it.
 *
 * It's to a `PIXI.MeshRope` what a `PIXI.BitmapText` is to a `PIXI.Text`. A rope needs a texture of the
 * whole text; this has no texture of its own, so a new text costs nothing but these few rectangles.
 * The characters have the same places as in a `BitmapText`, measured along the line.
 *
 * It draws a mesh for each page of the font that the text has characters on (nearly always one).
 * They're always batched, so a layer's texts can go in one draw call.
 */
export class TextRope extends PIXI.Container {

  /**
   * @param options - The text, its style and the line it follows
   */
  public constructor(options: TextRopeOptions) {
    super();
    this.sortableChildren = false;

    for (const { texture, positions, uvs, indices } of this._layout(options)) {
      const geometry = new PIXI.MeshGeometry({
        positions: new Float32Array(positions),
        uvs: new Float32Array(uvs),
        indices: new Uint32Array(indices)
      });
      geometry.batchMode = 'batch';
      this.addChild(new PIXI.Mesh({ geometry: geometry, texture: texture }));
    }
  }


  /**
   * Destroys the meshes and their geometries. (A `Mesh` doesn't destroy its geometry, and Pixi keeps
   * what it built for one until it's destroyed.) The font's textures are left alone.
   */
  public override destroy(): void {
    const meshes = this.children as PIXI.Mesh[];
    const geometries = meshes.map(mesh => mesh.geometry);
    super.destroy({ children: true });
    for (const geometry of geometries) {
      geometry.destroy(true);
    }
  }


  /**
   * Works out the rectangles of the text's characters.
   * @param options - The text, its style and the line it follows
   * @return The arrays of a mesh for each page of the font that's used
   */
  protected _layout(options: TextRopeOptions): Iterable<QuadArrays> {
    const { text, style, coords } = options;
    const pages = new Map<PIXI.TextureSource, QuadArrays>();
    if (coords.length < 2) return pages.values();

    const font = PIXI.BitmapFontManager.getFont(text, style);
    const { lines, scale } = PIXI.BitmapFontManager.getLayout(text, style);   // in the font's own units
    const { chars, charPositions, width } = lines[0];
    const dist = geomLineDistances(coords);
    const start = (dist.at(-1)! - width * scale) / 2;
    const halfHeight = font.lineHeight * scale / 2;

    for (let i = 0; i < chars.length; i++) {
      const char = font.chars[chars[i]];
      const texture = char?.texture;
      if (!texture) continue;   // a space

      // The character stands on the chord from where it starts to where it ends.
      const halfAdvance = char.xAdvance * scale / 2;
      const d = start + charPositions[i] * scale;
      const a = geomPositionAlong(coords, dist, d).coord;
      const b = geomPositionAlong(coords, dist, d + halfAdvance * 2).coord;
      const x = (a[0] + b[0]) / 2;
      const y = (a[1] + b[1]) / 2;
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const cos = length ? (b[0] - a[0]) / length : 1;
      const sin = length ? (b[1] - a[1]) / length : 0;

      // The corners of its rectangle, from the middle of that chord. (It's larger than the character,
      // there's padding around it in the font.)
      const left = char.xOffset * scale - halfAdvance;
      const top = char.yOffset * scale - halfHeight;
      const right = left + texture.orig.width * scale;
      const bottom = top + texture.orig.height * scale;

      let page = pages.get(texture.source);
      if (!page) {
        const fontPage = font.pages.find(({ texture: pageTexture }) => pageTexture.source === texture.source)!;
        page = { texture: fontPage.texture, positions: [], uvs: [], indices: [] };
        pages.set(texture.source, page);
      }

      const first = page.positions.length / 2;
      page.positions.push(
        x + left * cos - top * sin,      y + left * sin + top * cos,
        x + right * cos - top * sin,     y + right * sin + top * cos,
        x + right * cos - bottom * sin,  y + right * sin + bottom * cos,
        x + left * cos - bottom * sin,   y + left * sin + bottom * cos
      );
      const { x0, y0, x1, y1, x2, y2, x3, y3 } = texture.uvs;
      page.uvs.push(x0, y0, x1, y1, x2, y2, x3, y3);
      page.indices.push(first, first + 1, first + 2, first, first + 2, first + 3);
    }

    return pages.values();
  }
}
