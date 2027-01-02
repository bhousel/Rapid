import { beforeEach, describe, it } from 'bun:test';
import { assert } from 'chai';
import { buildIDPresets } from 'name-suggestion-index';
import * as Rapid from '../../../modules/headless.js';


describe('NsiService', () => {
  const data = {
    'brands/amenity/bank': {
      properties: { path: 'brands/amenity/bank' },
      items: [{ id: 'bank-1', displayName: 'First Bank', locationSet: { include: ['001'] }, tags: { amenity: 'bank', name: 'First Bank' } }]
    },
    'brands/amenity/cafe': {
      properties: { path: 'brands/amenity/cafe' },
      items: [{ id: 'cafe-1', displayName: 'Second Cafe', locationSet: { include: ['001'] }, tags: { amenity: 'cafe', name: 'Second Cafe' } }]
    },
    'brands/shop/books': {
      properties: { path: 'brands/shop/books' },
      items: [{ id: 'books-1', displayName: 'Third Books', locationSet: { include: ['001'] }, tags: { shop: 'books', name: 'Third Books' } }]
    }
  };
  let context, nsi;

  /** Runs idle tasks when told to, with no time left in the tick */
  class ManualScheduler {
    constructor() {
      this.queue = [];
    }
    timeRemaining() {
      return 0;
    }
    schedule(fn, opts) {
      assert.strictEqual(opts.priority, 'idle');
      return new Promise((resolve, reject) => { this.queue.push({ fn, resolve, reject }); });
    }
    async runOne() {
      const task = this.queue.shift();
      try {
        task.fn();
        task.resolve();
      } catch (err) {
        task.reject(err);
      }
      await new Promise(resolve => { setImmediate(resolve); });
    }
  }

  beforeEach(() => {
    context = new Rapid.MockContext();
    nsi = new Rapid.NsiService(context);
    nsi._nsi = { data };
  });


  describe('_buildMatcherAsync', () => {
    const assertFindsAll = matcher => {
      assert.strictEqual(matcher.match('amenity', 'bank', 'First Bank')[0].itemID, 'bank-1');
      assert.strictEqual(matcher.match('amenity', 'cafe', 'Second Cafe')[0].itemID, 'cafe-1');
      assert.strictEqual(matcher.match('shop', 'books', 'Third Books')[0].itemID, 'books-1');
    };

    it('builds the whole index without a scheduler', async () => {
      await nsi._buildMatcherAsync();
      assertFindsAll(nsi._nsi.matcher);
    });

    it('builds the index over several idle tasks, and keeps the matcher back until it is complete', async () => {
      const scheduler = context.systems.scheduler = new ManualScheduler();
      const now = performance.now;
      let time = 0;
      performance.now = () => (time += 100);   // each category takes longer than a slice
      try {
        const done = nsi._buildMatcherAsync();
        for (let i = 0; i < 3; i++) {
          assert.isUndefined(nsi._nsi.matcher);
          assert.lengthOf(scheduler.queue, 1);
          await scheduler.runOne();
        }
        await done;
        assert.lengthOf(scheduler.queue, 0);
      } finally {
        performance.now = now;
      }
      assertFindsAll(nsi._nsi.matcher);
    });

    it('carries on when a reset cancels a task', async () => {
      const scheduler = context.systems.scheduler = new ManualScheduler();
      const done = nsi._buildMatcherAsync();
      const cancelled = scheduler.queue.shift();
      cancelled.reject(new DOMException('cancelled', 'AbortError'));
      await new Promise(resolve => { setImmediate(resolve); });

      while (scheduler.queue.length) await scheduler.runOne();
      await done;
      assertFindsAll(nsi._nsi.matcher);
    });
  });


  describe('_generateNsiPresetsAsync', () => {
    const sourcePresets = {
      'amenity/bank': { name: 'Bank', geometry: ['point', 'area'], tags: { amenity: 'bank' } },
      'amenity/cafe': { name: 'Cafe', geometry: ['point', 'area'], tags: { amenity: 'cafe' } },
      'shop/books':   { name: 'Bookstore', geometry: ['point', 'area'], tags: { shop: 'books' } }
    };
    let presetData, merged;

    const makeItems = (k, v, count) => Array.from({ length: count }, (_, i) => ({
      id: `${v}-${i}`,
      displayName: `${v} ${i}`,
      locationSet: { include: ['001'] },
      tags: { [k]: v, name: `${v} ${i}`, brand: `${v} ${i}`, 'brand:wikidata': `Q${i + 1}` }
    }));

    /** What one call with all the data makes */
    const expectedPresets = () => {
      const presets = buildIDPresets(presetData, { sourcePresets }).presets;
      for (const preset of Object.values(presets)) {
        preset.suggestion = true;
      }
      return presets;
    };

    /** Checks for a single merge, with all the presets, in the same order */
    const assertMergedOnce = () => {
      assert.lengthOf(merged, 1);
      const presets = merged[0].scopes[0].presets;
      const expected = expectedPresets();
      assert.lengthOf(Object.keys(expected), 605);
      assert.deepEqual(Object.keys(presets), Object.keys(expected));
      assert.deepEqual(presets, expected);
    };

    beforeEach(() => {
      presetData = {   // not in sorted order, and one category is too large for one batch
        'brands/shop/books':   { properties: { path: 'brands/shop/books' },   items: makeItems('shop', 'books', 2) },
        'brands/amenity/cafe': { properties: { path: 'brands/amenity/cafe' }, items: makeItems('amenity', 'cafe', 600) },
        'brands/amenity/bank': { properties: { path: 'brands/amenity/bank' }, items: makeItems('amenity', 'bank', 3) }
      };
      merged = [];
      context.systems.assets = { loadAssetAsync: () => Promise.resolve({ presets: sourcePresets }) };
      context.systems.config = { merge: (input, part) => { assert.strictEqual(part, 'builtin'); merged.push(input); } };
      context.systems.schema = { updatedAsync: () => Promise.resolve() };
      nsi._nsi = { data: presetData, wikidata: {}, dissolved: {} };
    });

    it('makes and merges the presets without a scheduler', async () => {
      await nsi._generateNsiPresetsAsync();
      assertMergedOnce();
    });

    it('makes the presets over several idle tasks, then merges them once', async () => {
      const scheduler = context.systems.scheduler = new ManualScheduler();
      const now = performance.now;
      let time = 0;
      performance.now = () => (time += 100);   // each batch takes longer than a slice
      try {
        const done = nsi._generateNsiPresetsAsync();
        await new Promise(resolve => { setImmediate(resolve); });
        for (let i = 0; i < 6; i++) {   // bank, cafe (3 batches), books, and the merge
          assert.lengthOf(merged, 0);
          assert.lengthOf(scheduler.queue, 1);
          await scheduler.runOne();
        }
        await done;
        assert.lengthOf(scheduler.queue, 0);
      } finally {
        performance.now = now;
      }
      assertMergedOnce();
    });
  });
});
