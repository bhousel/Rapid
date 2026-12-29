import { describe, it } from 'bun:test';
import { assert } from 'chai';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dir, '../..');


describe('icons', () => {
  // A button whose icon isn't in the spritesheet is drawn empty, without an error.
  it('has a file for each FontAwesome icon that the code names', () => {
    const missing = [];
    for (const file of new Bun.Glob('modules/**/*.{js,ts}').scanSync(ROOT)) {
      for (const [, name] of readFileSync(resolve(ROOT, file), 'utf8').matchAll(/#(fa[srb]-[\w${}-]+)/g)) {
        if (!existsSync(resolve(ROOT, `svg/fontawesome/${name}.svg`))) missing.push(`${name} in ${file}`);
      }
    }
    assert.deepEqual(missing, []);
  });
});
