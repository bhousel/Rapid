import { beforeEach, describe, it } from 'bun:test';
import { assert } from 'chai';
import * as Rapid from '../../../modules/headless.js';


describe('slices', () => {
  const tick = () => new Promise(resolve => { setImmediate(resolve); });
  let scheduler, queue;

  /** Runs the next idle task */
  async function runOne() {
    const task = queue.shift();
    try {
      task.fn();
      task.resolve();
    } catch (err) {
      task.reject(err);
    }
    await tick();
  }

  beforeEach(() => {
    queue = [];
    scheduler = {   // runs idle tasks when told to, with no time left in the tick
      timeRemaining: () => 0,
      schedule: (fn, opts) => {
        assert.strictEqual(opts.priority, 'idle');
        return new Promise((resolve, reject) => { queue.push({ fn, resolve, reject }); });
      }
    };
  });


  describe('utilRunIdleAsync', () => {
    it('runs the function without a scheduler', async () => {
      let ran = 0;
      await Rapid.utilRunIdleAsync(undefined, () => { ran++; });
      assert.strictEqual(ran, 1);
    });

    it('queues the function again if a reset cancels it', async () => {
      let ran = 0;
      const done = Rapid.utilRunIdleAsync(scheduler, () => { ran++; });
      queue.shift().reject(new DOMException('cancelled', 'AbortError'));
      await tick();
      assert.strictEqual(ran, 0);
      await runOne();
      await done;
      assert.strictEqual(ran, 1);
    });

    it('rejects if the function throws', async () => {
      const done = Rapid.utilRunIdleAsync(scheduler, () => { throw new Error('oops'); });
      const message = done.then(() => 'fulfilled', err => err.message);
      await runOne();
      assert.strictEqual(await message, 'oops');
      assert.lengthOf(queue, 0);
    });
  });


  describe('utilRunSlicesAsync', () => {
    it('does all the items without a scheduler', async () => {
      const done = [];
      await Rapid.utilRunSlicesAsync(undefined, [1, 2, 3], item => done.push(item));
      assert.deepEqual(done, [1, 2, 3]);
    });

    it('does the items in order, over several tasks', async () => {
      const now = performance.now;
      const items = [];
      let time = 0;
      performance.now = () => time;
      try {
        const promise = Rapid.utilRunSlicesAsync(scheduler, [1, 2, 3, 4, 5], item => { items.push(item); time += 2; });
        await runOne();
        assert.deepEqual(items, [1, 2]);   // 4 ms, the least a slice takes
        await runOne();
        assert.deepEqual(items, [1, 2, 3, 4]);
        await runOne();
        await promise;
      } finally {
        performance.now = now;
      }
      assert.deepEqual(items, [1, 2, 3, 4, 5]);
      assert.lengthOf(queue, 0);
    });

    it('stops at an item that throws', async () => {
      const items = [];
      const promise = Rapid.utilRunSlicesAsync(scheduler, [1, 2, 3], item => {
        if (item === 2) throw new Error('oops');
        items.push(item);
      });
      const message = promise.then(() => 'fulfilled', err => err.message);
      await runOne();
      assert.strictEqual(await message, 'oops');
      assert.deepEqual(items, [1]);
      assert.lengthOf(queue, 0);
    });
  });
});
