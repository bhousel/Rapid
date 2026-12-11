import { describe, it } from 'bun:test';
import { assert } from 'chai';
import { readdirSync, readFileSync } from 'node:fs';


// A relative `url()` in our CSS resolves against wherever the stylesheet is served (`dist/css/`),
// and `context.assetPath` and `assetMap` can't change that. Draw it in CSS, or set it from code.
describe('css', () => {
  it('has no url() that points at a file', () => {
    const found = [];
    for (const file of readdirSync('css').filter(f => f.endsWith('.css'))) {
      const css = readFileSync(`css/${file}`, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');  // skip comments
      for (const match of css.matchAll(/url\(\s*['"]?([^'")]*)/g)) {
        const target = match[1];
        if (target.startsWith('data:') || target.startsWith('#')) continue;
        found.push(`${file}: url(${target})`);
      }
    }
    assert.deepEqual(found, []);
  });
});
