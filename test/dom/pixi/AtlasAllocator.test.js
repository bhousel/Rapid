import { AtlasAllocator } from '../../../modules/pixi/lib/AtlasAllocator.ts';


describe('AtlasAllocator', () => {
  const pixels = (width, height) => new ImageData(width, height);

  // A slab that's full gets another, and one that's empty again is destroyed, except the first:
  // point batches draw from that one.
  it('makes another slab when one is full, and destroys it once it\'s empty again', () => {
    const atlas = new AtlasAllocator({ label: 'test', size: 64 });
    const first = atlas.allocate(pixels(60, 60), 60, 60, false);
    assert.strictEqual(atlas.slabs.length, 1);

    const second = atlas.allocate(pixels(60, 60), 60, 60, false);
    assert.strictEqual(atlas.slabs.length, 2);
    const secondSlab = second.source;
    assert.notStrictEqual(secondSlab, first.source);

    atlas.free(second);
    assert.deepEqual(atlas.slabs, [first.source]);
    assert.isTrue(secondSlab.destroyed);

    // The first stays, empty or not
    atlas.free(first);
    assert.strictEqual(atlas.slabs.length, 1);
    assert.isFalse(atlas.slabs[0].destroyed);
    assert.strictEqual(atlas.allocate(pixels(60, 60), 60, 60, false).source, atlas.slabs[0]);
  });
});
