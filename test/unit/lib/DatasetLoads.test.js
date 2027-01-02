import { afterEach, beforeEach, describe, it, mock, setSystemTime } from 'bun:test';
import { assert } from 'chai';
import * as Rapid from '../../../modules/headless.js';
import { FetchTimeoutError } from '../../../modules/util/fetch_response.ts';


describe('DatasetLoads', () => {
  const START = new Date('2027-01-01T12:00:00Z').getTime();
  const after = ms => setSystemTime(new Date(START + ms));
  const error = new Error('410');
  let _emitted, _loads;

  beforeEach(() => {
    after(0);
    _emitted = [];
    const context = new Rapid.MockContext();
    context.systems = { rapid: { emit: (...args) => _emitted.push(args) } };
    _loads = new Rapid.DatasetLoads(context, 'roads');
  });

  afterEach(() => {
    _loads.clear();
    setSystemTime();
  });

  it('lets a load start if it hasn\'t failed', () => {
    assert.isTrue(_loads.begin('a'));
    assert.isTrue(_loads.begin('a'));
    assert.isNull(_loads.problem);
    assert.isFalse(_loads.isDue);
  });

  it('tries a failed load again after a wait that doubles, up to 2 minutes, once each time', () => {
    let now = 0;
    for (const wait of [5, 10, 20, 40, 80, 120, 120]) {
      _loads.failed('a', error);
      after(now + wait * 1000 - 1);
      assert.isFalse(_loads.isDue);
      assert.isFalse(_loads.begin('a'), `not before ${wait} s`);
      now += wait * 1000;
      after(now);
      assert.isTrue(_loads.isDue);
      assert.isTrue(_loads.begin('a'), `after ${wait} s`);
      assert.isFalse(_loads.begin('a'), 'it\'s being tried');
      assert.isFalse(_loads.isDue);
      assert.strictEqual(_loads.problem, 'retrying');
    }
    _loads.succeeded('a');
    assert.isNull(_loads.problem);
    assert.isTrue(_loads.begin('a'));
  });

  it('gives up after the retries that it\'s allowed', () => {
    _loads.failed('a', error, 1);
    assert.strictEqual(_loads.problem, 'retrying');
    after(5000);
    assert.isTrue(_loads.begin('a'));
    _loads.failed('a', error, 1);
    assert.strictEqual(_loads.problem, 'failed');
    after(1e9);
    assert.isFalse(_loads.begin('a'));

    _loads.failed('b', error);
    assert.strictEqual(_loads.problem, 'retrying', 'another one is tried again');
  });

  it('counts a load that ran out of time as failed, but not one that was cancelled', () => {
    const cancelled = Object.assign(new Error('aborted'), { name: 'AbortError' });
    _loads.failed('a', cancelled);
    assert.isNull(_loads.problem);
    _loads.failed('a', new FetchTimeoutError('a'));
    assert.strictEqual(_loads.problem, 'retrying');

    after(5000);
    assert.isTrue(_loads.begin('a'));
    _loads.failed('a', cancelled);   // a retry that was cancelled may start again
    assert.isTrue(_loads.begin('a'));
  });

  it('forgets the loads that aren\'t needed any more', () => {
    _loads.failed('a', error);
    _loads.failed('b', error);
    _loads.retain(loadID => loadID === 'b');
    assert.isTrue(_loads.begin('a'));
    assert.isFalse(_loads.begin('b'));
    _loads.clear();
    assert.isNull(_loads.problem);
  });

  it('tells the Rapid menu only when the problem changes', () => {
    _loads.failed('a', error);
    _loads.failed('b', error);
    _loads.succeeded('a');
    assert.deepEqual(_emitted, [['loadchange', 'roads']]);
    _loads.succeeded('b');
    _loads.succeeded('b');
    assert.lengthOf(_emitted, 2);
  });

  it('asks for a frame when a retry is due', async () => {
    setSystemTime();
    const spyRedraw = mock();
    _loads.context.systems.gfx = { immediateRedraw: spyRedraw };
    _loads._failed.set('a', { failures: 1, retryAt: Date.now() + 10, isFinal: false });
    _loads._scheduleRetry();
    assert.lengthOf(spyRedraw.mock.calls, 0);
    await Bun.sleep(40);
    assert.deepEqual(spyRedraw.mock.calls, [['rapid']]);
  });
});
