import { beforeEach, describe, it } from 'bun:test';
import { assert } from 'chai';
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
});
