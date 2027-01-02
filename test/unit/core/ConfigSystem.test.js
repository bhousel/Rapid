import { afterAll, beforeAll, beforeEach, describe, it, mock } from 'bun:test';
import { assert } from 'chai';
import * as Rapid from '../../../modules/headless.js';


// An AssetSystem whose files arrive when the test says so
class MockAssets extends Rapid.MockSystem {
  constructor(context) {
    super(context);
    this.id = 'assets';
    this.sources = {};
    this.bundles = {};
    this.files = new Map();     // assetID -> the file's content, or an Error
    this.held = new Map();      // assetID -> function to call, to let it arrive
    this.holding = new Set();   // assetIDs that wait
    this.calls = [];
  }

  loadAssetAsync(assetID, options) {
    this.calls.push([assetID, options]);
    const settle = () => {
      const file = this.files.get(assetID) ?? new Error(`Unknown assetID "${assetID}"`);
      return (file instanceof Error) ? Promise.reject(file) : Promise.resolve(file);
    };
    if (!this.holding.has(assetID)) return settle();
    return new Promise(resolve => { this.held.set(assetID, resolve); }).then(settle);
  }

  registerAsset(assetID, source) { this.sources[assetID] = source; }
  registerBundleAsset(assetID, parts) { this.bundles[assetID] = parts; }

  release(assetID) {
    this.holding.delete(assetID);
    this.held.get(assetID)();
  }
}


class MockUrlHash extends Rapid.MockSystem {
  constructor(context) {
    super(context);
    this.id = 'urlhash';
    this.initialHashParams = new Map();
  }

  change(params) {
    this.emit('hashchange', new Map(Object.entries(params)), new Map());
  }
}


describe('ConfigSystem', () => {
  const origWarn = console.warn;
  const spyWarn = mock();
  let _context, _assets, _urlhash, _config, _changes;

  // Makes an input with one section
  const input = (assetID, section, items, scope = 'osm') => {
    return { assetID, scopes: [{ scope, [section]: items }] };
  };

  // Gets a section's items as `{ key: props }`
  const get = (section, scopeID = 'osm') => {
    return Object.fromEntries([..._config.items(scopeID, section)].map(([key, item]) => [key, item.props]));
  };

  beforeAll(() => { console.warn = spyWarn; });
  afterAll(() => { console.warn = origWarn; });

  beforeEach(() => {
    spyWarn.mockClear();
    _context = new Rapid.MockContext();
    _assets = new MockAssets(_context);
    _urlhash = new MockUrlHash(_context);
    _context.systems = { assets: _assets, urlhash: _urlhash };

    _assets.files.set('rapid', input('rapid', 'styles', { red: { v: 'rapid' }, blue: { v: 'rapid' } }));
    _assets.files.set('a', input('a', 'styles', { red: { v: 'a' } }));
    _assets.files.set('b', input('b', 'styles', { blue: { v: 'b' } }));
    _assets.files.set('c', input('c', 'styles', { red: { v: 'c' } }));

    _config = new Rapid.ConfigSystem(_context);
    _config.defaultAssetIDs = new Set(['rapid']);
    _changes = [];
    _config.on('configchange', sections => _changes.push([...sections]));
  });


  describe('lifecycle', () => {
    it('constructs a ConfigSystem from a context', () => {
      const config = new Rapid.ConfigSystem(_context);
      assert.instanceOf(config, Rapid.ConfigSystem);
      assert.strictEqual(config.id, 'config');
      assert.strictEqual(config.context, _context);
      assert.instanceOf(config.requiredDependencies, Set);
      assert.instanceOf(config.optionalDependencies, Set);
      assert.isTrue(config.autoStart);
      assert.isTrue(config.allowLink);
    });

    it('rejects if a dependency is missing', async () => {
      _config.requiredDependencies.add('missing');
      const err = await _config.initAsync().then(() => null, e => e);
      assert.match(err, /cannot init/i);
    });

    it('inits once, and doesn\'t wait for the files', async () => {
      _assets.holding.add('rapid');
      const prom = _config.initAsync();
      assert.strictEqual(_config.initAsync(), prom);
      await prom;
      assert.deepEqual(get('styles'), {});

      _assets.release('rapid');
      await _config.loadedAsync();
      assert.deepEqual(get('styles'), { red: { v: 'rapid' }, blue: { v: 'rapid' } });
      assert.lengthOf(_assets.calls, 1);
    });

    it('works without an AssetSystem or a UrlHashSystem', async () => {
      _context.systems = {};
      await _config.loadedAsync();
      _config.merge(input('app', 'styles', { red: { v: 'app' } }));
      assert.deepEqual(get('styles'), { red: { v: 'app' } });
    });

    it('starts and resets', async () => {
      await _config.loadedAsync();
      await _config.startAsync();
      assert.isTrue(_config.started);
      await _config.resetAsync();
      assert.deepEqual(get('styles'), { red: { v: 'rapid' }, blue: { v: 'rapid' } });
    });
  });


  describe('items', () => {
    it('says where an item comes from', async () => {
      _assets.files.get('rapid').assetVersion = '1.2.3';
      _urlhash.initialHashParams.set('config', 'a');
      await _config.loadedAsync();
      assert.deepEqual(_config.items('osm', 'styles').get('blue'),
        { id: 'blue', props: { v: 'rapid' }, assetID: 'rapid', assetVersion: '1.2.3' });
      assert.deepEqual(_config.items('osm', 'styles').get('red'),
        { id: 'red', props: { v: 'a' }, assetID: 'a', assetVersion: 'unknown' });
    });

    it('has no items for a scope or section that isn\'t there, and doesn\'t make one', async () => {
      await _config.loadedAsync();
      assert.strictEqual(_config.items('ohm', 'styles').size, 0);
      assert.strictEqual(_config.items('osm', 'presets').size, 0);
      assert.deepEqual(_config.scopeIDs, ['osm']);
    });

    it('keeps the items and the Maps that didn\'t change', async () => {
      _config.merge(input('app', 'presets', { cafe: { v: 1 } }));
      await _config.loadedAsync();
      const styles = _config.items('osm', 'styles');
      const presets = _config.items('osm', 'presets');
      const blue = styles.get('blue');

      _config.merge(input('app2', 'styles', { red: { v: 'app2' } }));
      assert.strictEqual(_config.items('osm', 'presets'), presets);
      assert.notStrictEqual(_config.items('osm', 'styles'), styles);
      assert.strictEqual(_config.items('osm', 'styles').get('blue'), blue);
    });
  });


  describe('merging', () => {
    it.each([...Rapid.configSections])('replaces, adds and removes whole items: %s', async section => {
      await _config.loadedAsync();
      _config.merge(input('one', section, { 'x/1': { tags: { a: '1' } }, 'x/2': { v: 2 }, y: { v: 3 } }, 'test'), 'builtin');
      _config.merge(input('two', section, { 'x/1': { tags: { b: '1' } }, z: { v: 4 } }, 'test'));
      assert.deepEqual(get(section, 'test'),
        { 'x/1': { tags: { b: '1' } }, 'x/2': { v: 2 }, y: { v: 3 }, z: { v: 4 } });   // (`a` is gone from the tags)

      _config.merge(input('three', section, { 'x/*': null, 'x/3': { v: 5 }, y: null, nope: null }, 'test'));
      assert.deepEqual(get(section, 'test'), { z: { v: 4 }, 'x/3': { v: 5 } });
    });

    it('allows any value but null for an item', async () => {
      await _config.loadedAsync();
      _config.merge(input('app', 'variables', { list: ['a', 'b'], no: false, zero: 0, empty: '' }));
      assert.deepEqual(get('variables'), { list: ['a', 'b'], no: false, zero: 0, empty: '' });
    });

    it('ignores case in the keys of imagery, and only there', async () => {
      await _config.loadedAsync();
      _config.merge(input('one', 'imagery', { Bing: { v: 1 }, EsriA: { v: 1 }, EsriB: { v: 1 } }));
      _config.merge(input('two', 'imagery', { BING: { v: 2 }, 'esri*': null }));
      assert.deepEqual(get('imagery'), { bing: { v: 2 } });
      assert.strictEqual(_config.items('osm', 'imagery').get('bing').id, 'BING');

      _config.merge(input('three', 'styles', { RED: null }));
      assert.property(get('styles'), 'red');
    });

    it('keeps scopes apart', async () => {
      await _config.loadedAsync();
      _config.merge(input('one', 'datasets', { roads: { v: '*' } }, '*'));
      _config.merge(input('two', 'datasets', { roads: { v: 'osm' } }));
      _config.merge(input('three', 'datasets', { '*': null }));
      assert.deepEqual(get('datasets', '*'), { roads: { v: '*' } });
      assert.deepEqual(get('datasets', 'osm'), {});
      assert.sameMembers(_config.scopeIDs, ['osm', '*']);

      _config.merge(input('four', 'datasets', { roads: null }, '*'));
      assert.deepEqual(_config.scopeIDs, ['osm']);   // `*` has nothing left
    });

    it('applies the scopes of an input in order', async () => {
      await _config.loadedAsync();
      _config.merge({ assetID: 'app', scopes: [
        { scope: 'osm', styles: { '*': null, green: { v: 1 } } },
        { scope: 'osm', styles: { green: { v: 2 } } }
      ]});
      assert.deepEqual(get('styles'), { green: { v: 2 } });
    });
  });


  describe('the order of the inputs', () => {
    it('is Rapid\'s files, builtin, the app\'s, and the link\'s, whenever they arrive', async () => {
      _urlhash.initialHashParams.set('config', 'a');
      _config.merge(input('app', 'styles', { red: { v: 'app' }, blue: { v: 'app' } }));
      await _config.loadedAsync();
      assert.deepEqual(get('styles'), { red: { v: 'a' }, blue: { v: 'app' } });

      _config.merge(input('late', 'styles', { red: { v: 'late' }, blue: { v: 'late' }, green: { v: 'late' } }), 'builtin');
      assert.deepEqual(get('styles'), { red: { v: 'a' }, blue: { v: 'app' }, green: { v: 'late' } });
    });

    it('has what the services provide below Rapid\'s files', async () => {
      await _config.loadedAsync();
      _config.merge(input('services', 'styles', { red: { v: 'service' }, green: { v: 'service' } }), 'service');
      assert.deepEqual(get('styles'), { red: { v: 'rapid' }, blue: { v: 'rapid' }, green: { v: 'service' } });

      _config.merge(input('nsi', 'styles', { green: null }), 'builtin');
      assert.deepEqual(get('styles'), { red: { v: 'rapid' }, blue: { v: 'rapid' } });
    });

    it('lets a link remove what arrives after it', async () => {
      _assets.files.set('none', input('none', 'presets', { 'brands/*': null }));
      _urlhash.initialHashParams.set('config', 'none');
      await _config.loadedAsync();

      _config.merge(input('nsi', 'presets', { 'brands/x': { v: 1 }, cafe: { v: 1 } }), 'builtin');
      assert.deepEqual(get('presets'), { cafe: { v: 1 } });
    });

    it('is the order in the link', async () => {
      _urlhash.initialHashParams.set('config', 'a,c');
      await _config.loadedAsync();
      assert.strictEqual(get('styles').red.v, 'c');

      _urlhash.change({ config: 'c,a' });
      await _config.loadedAsync();
      assert.strictEqual(get('styles').red.v, 'a');
    });
  });


  describe('merge and remove', () => {
    it('waits for the first files', async () => {
      _assets.holding.add('rapid');
      await _config.initAsync();
      _config.merge(input('app', 'styles', { red: { v: 'app' } }));
      assert.deepEqual(get('styles'), {});
      assert.lengthOf(_changes, 0);

      _assets.release('rapid');
      await _config.loadedAsync();
      assert.deepEqual(get('styles'), { red: { v: 'app' }, blue: { v: 'rapid' } });
      assert.lengthOf(_changes, 1);
    });

    it('replaces what was merged with the same assetID, in the same place', async () => {
      await _config.loadedAsync();
      _config.merge(input('one', 'styles', { red: { v: 1 }, green: { v: 1 } }));
      _config.merge(input('two', 'styles', { red: { v: 2 } }));
      _config.merge(input('one', 'styles', { red: { v: 3 }, blue: { v: 3 } }));
      assert.deepEqual(get('styles'), { red: { v: 2 }, blue: { v: 3 } });
    });

    it('removes an input, and what it covered is back', async () => {
      await _config.loadedAsync();
      _config.merge(input('app', 'styles', { red: { v: 'app' }, blue: null }));
      assert.deepEqual(get('styles'), { red: { v: 'app' } });

      assert.isFalse(_config.remove('app', 'builtin'));   // it isn't there
      assert.isFalse(_config.remove('rapid'));
      assert.deepEqual(get('styles'), { red: { v: 'app' } });

      assert.isTrue(_config.remove('app'));
      assert.deepEqual(get('styles'), { red: { v: 'rapid' }, blue: { v: 'rapid' } });
    });

    it('throws if the input isn\'t in the config format, and changes nothing', async () => {
      await _config.loadedAsync();
      _config.merge(input('app', 'styles', { red: { v: 'app' } }));
      _changes.length = 0;

      assert.throws(() => _config.merge(null), /not an object/i);
      assert.throws(() => _config.merge({ scopes: [] }), /missing assetID/i);
      assert.throws(() => _config.merge({ assetID: 'app', scopes: {} }), /not an array/i);
      assert.throws(() => _config.merge({ assetID: 'app', scopes: [null] }), /scope is not an object/i);
      assert.throws(() => _config.merge(input('app', 'deprecated', [{ old: {} }])), /deprecated is not an object/i);
      assert.strictEqual(get('styles').red.v, 'app');
      assert.lengthOf(_changes, 0);
    });

    it('ignores a section it doesn\'t know, with a warning', async () => {
      await _config.loadedAsync();
      _config.merge({ assetID: 'app', scopes: [{ scope: 'osm', preset: { a: {} }, styles: { red: null } }] });
      assert.deepEqual(get('styles'), { blue: { v: 'rapid' } });
      assert.lengthOf(spyWarn.mock.calls, 1);
      assert.match(spyWarn.mock.calls[0][0], /unknown section "preset"/i);
    });
  });


  describe('configchange', () => {
    it('fires once for a load, with the sections that changed', async () => {
      _assets.files.set('a', { assetID: 'a', scopes: [
        { scope: 'osm', styles: { red: { v: 'a' } }, presets: { cafe: {} } },
        { scope: '*', datasets: { roads: {} } }
      ]});
      _urlhash.initialHashParams.set('config', 'a,b');
      await _config.loadedAsync();
      assert.lengthOf(_changes, 1);
      assert.sameMembers(_changes[0], ['styles', 'presets', 'datasets']);

      _urlhash.change({ config: 'b' });
      await _config.loadedAsync();
      assert.lengthOf(_changes, 2);
      assert.sameMembers(_changes[1], ['styles', 'presets', 'datasets']);
    });

    it('doesn\'t fire if no items changed', async () => {
      await _config.loadedAsync();
      _changes.length = 0;
      _config.merge(input('app', 'styles', { nope: null }));
      _config.merge({ assetID: 'empty' });
      _config.remove('app');
      assert.lengthOf(_changes, 0);
    });

    it('fires if only the order changed', async () => {
      await _config.loadedAsync();
      _config.merge(input('one', 'styles', { x: 1 }));
      _config.merge(input('two', 'styles', { y: 1 }));
      _changes.length = 0;
      _config.merge(input('zero', 'styles', { x: null }), 'app');
      _config.remove('zero');
      assert.deepEqual(_changes, [['styles'], ['styles']]);
    });

    it('has the new items when it fires', async () => {
      await _config.loadedAsync();
      let red;
      _config.on('configchange', () => { red = get('styles').red.v; });
      _config.merge(input('app', 'styles', { red: { v: 'app' } }));
      assert.strictEqual(red, 'app');
    });
  });


  describe('the link', () => {
    it('takes URLs, and gives each file one short try', async () => {
      const url = 'https://example.com/my_city.json';
      _assets.files.set(url, input('my_city', 'styles', { red: { v: 'city' } }));
      _urlhash.initialHashParams.set('config', `${url},a,${url}`);
      await _config.loadedAsync();
      assert.strictEqual(get('styles').red.v, 'a');

      const options = { timeout: 10_000, retryWaits: [] };
      assert.deepEqual(_assets.calls, [['rapid', undefined], [url, options], ['a', options]]);
    });

    it('replaces only the link\'s files when it changes', async () => {
      _urlhash.initialHashParams.set('config', 'a');
      _config.merge(input('app', 'styles', { green: { v: 'app' } }));
      await _config.loadedAsync();
      assert.deepEqual(get('styles'), { red: { v: 'a' }, blue: { v: 'rapid' }, green: { v: 'app' } });

      _urlhash.change({ config: 'b' });
      await _config.loadedAsync();
      assert.deepEqual(get('styles'), { red: { v: 'rapid' }, blue: { v: 'b' }, green: { v: 'app' } });

      _urlhash.change({});
      await _config.loadedAsync();
      assert.deepEqual(get('styles'), { red: { v: 'rapid' }, blue: { v: 'rapid' }, green: { v: 'app' } });
    });

    it('keeps the items of a file that\'s still in it', async () => {
      _urlhash.initialHashParams.set('config', 'a');
      await _config.loadedAsync();
      const red = _config.items('osm', 'styles').get('red');

      _urlhash.change({ config: 'a,b' });
      await _config.loadedAsync();
      assert.strictEqual(_config.items('osm', 'styles').get('red'), red);
    });

    it('doesn\'t load again if something else in the url changed', async () => {
      _urlhash.initialHashParams.set('config', 'a');
      await _config.loadedAsync();
      const count = _assets.calls.length;
      _urlhash.change({ config: 'a', background: 'Bing' });
      await _config.loadedAsync();
      assert.lengthOf(_assets.calls, count);
    });

    it('is ignored if allowLink is false', async () => {
      _config.allowLink = false;
      _urlhash.initialHashParams.set('config', 'a');
      await _config.loadedAsync();
      _urlhash.change({ config: 'b' });
      await _config.loadedAsync();
      assert.deepEqual(get('styles'), { red: { v: 'rapid' }, blue: { v: 'rapid' } });
      assert.lengthOf(_assets.calls, 1);
    });
  });


  describe('loading', () => {
    it('skips a file that fails to load or isn\'t a config file, and uses the others', async () => {
      _assets.files.set('bad', { hello: 'world' });
      _assets.files.set('down', new Error('503'));
      _urlhash.initialHashParams.set('config', 'bad,a,down,unknown,b');
      await _config.loadedAsync();
      assert.deepEqual(get('styles'), { red: { v: 'a' }, blue: { v: 'b' } });
      assert.deepEqual(spyWarn.mock.calls.map(call => call[0]),
        ['bad', 'down', 'unknown'].map(assetID => `ConfigSystem: skipping '${assetID}':`));
    });

    it('reads a file that its server didn\'t say is JSON, and keeps its items', async () => {
      const text = `{ assetID: 'text', scopes: [{ styles: { red: { v: 'text' } } }] }   // JSON5`;
      const binary = JSON.stringify(input('binary', 'styles', { blue: { v: 'binary' } }));
      _assets.files.set('text', text);
      _assets.files.set('binary', new TextEncoder().encode(binary).buffer);
      _assets.files.set('page', 'Not found');
      _urlhash.initialHashParams.set('config', 'text,binary,page');
      await _config.loadedAsync();
      assert.deepEqual(get('styles'), { red: { v: 'text' }, blue: { v: 'binary' } });
      assert.deepEqual([..._config.linkErrors.keys()], ['page']);

      const item = _config.items('osm', 'styles').get('red');
      _urlhash.change({ config: 'text' });
      await _config.loadedAsync();
      assert.strictEqual(_config.items('osm', 'styles').get('red'), item);
    });

    it('warns about a request that timed out, and not about one that was cancelled', async () => {
      _assets.files.set('slow', new Rapid.FetchTimeoutError());
      _assets.files.set('cancelled', new DOMException('The operation was aborted.', 'AbortError'));
      _urlhash.initialHashParams.set('config', 'slow,cancelled');
      await _config.loadedAsync();
      assert.deepEqual(spyWarn.mock.calls.map(call => call[0]), ['ConfigSystem: skipping \'slow\':']);
    });

    it('keeps the old config while new files load', async () => {
      _urlhash.initialHashParams.set('config', 'a');
      await _config.loadedAsync();
      _assets.holding.add('b');
      _urlhash.change({ config: 'b' });
      assert.deepEqual(get('styles'), { red: { v: 'a' }, blue: { v: 'rapid' } });

      // Code can still merge in the meantime
      _config.merge(input('app', 'styles', { blue: { v: 'app' } }));
      assert.deepEqual(get('styles'), { red: { v: 'a' }, blue: { v: 'app' } });

      _assets.release('b');
      await _config.loadedAsync();
      assert.deepEqual(get('styles'), { red: { v: 'rapid' }, blue: { v: 'b' } });
    });

    it('uses only the newest load, and waits for it', async () => {
      _urlhash.initialHashParams.set('config', 'a,b');
      _assets.holding.add('b').add('c');
      await _config.initAsync();
      let isLoaded = false;
      const loaded = _config.loadedAsync().then(() => { isLoaded = true; });

      _urlhash.change({ config: 'c' });
      _assets.release('b');   // the older load is finished
      await new Promise(resolve => { setTimeout(resolve, 0); });
      assert.isFalse(isLoaded);
      assert.deepEqual(get('styles'), {});

      _assets.release('c');
      await loaded;
      assert.deepEqual(get('styles'), { red: { v: 'c' }, blue: { v: 'rapid' } });
      assert.lengthOf(_changes, 1);
    });

    it('ignores an older load that finishes last', async () => {
      _urlhash.initialHashParams.set('config', 'b');
      _assets.holding.add('b');
      await _config.initAsync();
      _urlhash.change({ config: 'a' });
      await _config.loadedAsync();

      _assets.release('b');
      await new Promise(resolve => { setTimeout(resolve, 0); });
      assert.deepEqual(get('styles'), { red: { v: 'a' }, blue: { v: 'rapid' } });
    });
  });


  describe('linkErrors', () => {
    let _fired;

    beforeEach(() => {
      _fired = [];
      _config.on('linkerrorschange', () => _fired.push([..._config.linkErrors.keys()]));
    });

    it('has the link\'s files that can\'t be used, and why', async () => {
      const down = new Error('503');
      _assets.files.set('bad', { hello: 'world' });
      _assets.files.set('down', down);
      _urlhash.initialHashParams.set('config', 'bad,a,down');
      await _config.loadedAsync();
      assert.deepEqual([..._config.linkErrors.keys()], ['bad', 'down']);
      assert.match(_config.linkErrors.get('bad').message, /missing assetID/);
      assert.strictEqual(_config.linkErrors.get('down'), down);
      assert.deepEqual(_fired, [['bad', 'down']]);
    });

    it('is empty if all of them can be used, and nothing fires', async () => {
      _urlhash.initialHashParams.set('config', 'a');
      await _config.loadedAsync();
      assert.strictEqual(_config.linkErrors.size, 0);
      assert.deepEqual(_fired, []);
    });

    it('doesn\'t have Rapid\'s own files, or a request that was cancelled', async () => {
      _config.defaultAssetIDs.add('missing');
      _assets.files.set('cancelled', new DOMException('The operation was aborted.', 'AbortError'));
      _urlhash.initialHashParams.set('config', 'cancelled');
      await _config.loadedAsync();
      assert.strictEqual(_config.linkErrors.size, 0);
      assert.deepEqual(_fired, []);
    });

    it('changes with the link, once the new files are in', async () => {
      _urlhash.initialHashParams.set('config', 'unknown');
      await _config.loadedAsync();
      const before = _config.linkErrors;

      _assets.holding.add('a');
      _urlhash.change({ config: 'a' });
      assert.strictEqual(_config.linkErrors, before);

      _assets.release('a');
      await _config.loadedAsync();
      assert.strictEqual(_config.linkErrors.size, 0);
      assert.deepEqual(_fired, [['unknown'], []]);
    });
  });


  describe('generation', () => {
    it('changes with each configchange', async () => {
      const before = _config.generation;
      await _config.loadedAsync();
      assert.strictEqual(_config.generation, before + 1);
      _config.merge(input('app', 'styles', { green: { v: 'app' } }));
      assert.strictEqual(_config.generation, before + 2);
      _config.merge(input('app', 'styles', { green: { v: 'app' } }));
      _config.merge({ assetID: 'empty' });
      assert.strictEqual(_config.generation, before + _changes.length);
    });
  });


  describe('Rapid\'s own files', () => {
    it('are loaded by default, and registered with the AssetSystem', async () => {
      const config = new Rapid.ConfigSystem(_context);
      const names = ['id_tagging_schema', 'rapid_config', 'rapid_schema', 'rapid_style', 'editor_layer_index', 'rapid_imagery', 'rapid_datasets'];
      assert.deepEqual([...config.defaultAssetIDs], names);
      await config.loadedAsync();
      assert.deepEqual(_assets.calls.map(([assetID]) => assetID), names);
      assert.deepEqual(_assets.sources.rapid_schema, { preferred: 'data/rapid_schema.min.json5' });
      assert.deepEqual(_assets.sources.editor_layer_index, { preferred: 'data/editor_layer_index.min.json' });
      assert.hasAllKeys(_assets.bundles.id_tagging_schema, ['fields', 'presets', 'categories', 'defaults', 'deprecated', 'discarded']);
    });

    it('can come from somewhere else, if an app registered them first', async () => {
      const mine = { preferred: 'https://example.com/schema.json' };
      const parts = { presets: { preferred: 'https://example.com/presets.json' } };
      _assets.registerAsset('rapid_schema', mine);
      _assets.registerBundleAsset('id_tagging_schema', parts);
      await _config.initAsync();
      assert.strictEqual(_assets.sources.rapid_schema, mine);
      assert.strictEqual(_assets.bundles.id_tagging_schema, parts);
    });

    it('have Rapid\'s version, if they don\'t say', async () => {
      _context.version = '1.2.3';
      _assets.files.set('rapid_style', input('rapid_style', 'styles', { red: {} }));
      _config.defaultAssetIDs = new Set(['rapid_style', 'a']);
      await _config.loadedAsync();
      assert.strictEqual(_config.items('osm', 'styles').get('red').assetVersion, 'unknown', 'from `a`');
      _assets.files.set('rapid_style', { ...input('rapid_style', 'styles', { red: {} }), assetVersion: '9' });

      const config = new Rapid.ConfigSystem(_context);
      config.defaultAssetIDs = new Set(['rapid_style']);
      await config.loadedAsync();
      assert.strictEqual(config.items('osm', 'styles').get('red').assetVersion, '9');

      _assets.files.set('rapid_style', input('rapid_style', 'styles', { red: {} }));
      const other = new Rapid.ConfigSystem(_context);
      other.defaultAssetIDs = new Set(['rapid_style']);
      await other.loadedAsync();
      assert.strictEqual(other.items('osm', 'styles').get('red').assetVersion, '1.2.3');
    });

    it('wraps the id-tagging-schema in the config format', async () => {
      const bench = { old: { capacity: '*', amenity: 'bench' }, replace: { amenity: 'bench', seats: '$1' } };
      const bundle = {
        assetID: 'id_tagging_schema',
        presets: { cafe: { name: 'Cafe' } },
        defaults: { point: ['cafe'] },
        deprecated: [{ old: { highway: 'no' } }, bench],
        discarded: { created_by: true }
        // (a part that couldn't be loaded isn't there)
      };
      const before = structuredClone(bundle);
      _assets.files.set('id_tagging_schema', bundle);
      _config.defaultAssetIDs = new Set(['id_tagging_schema']);
      await _config.loadedAsync();
      assert.deepEqual(get('presets'), { cafe: { name: 'Cafe' } });
      assert.deepEqual(get('defaults'), { point: ['cafe'] });
      assert.deepEqual(get('deprecated'), { 'highway=no': { old: { highway: 'no' } }, 'amenity=bench|capacity=*': bench });
      assert.deepEqual(get('discarded'), { created_by: true });
      assert.deepEqual(get('fields'), {});
      assert.match(_config.items('osm', 'presets').get('cafe').assetVersion, /^\d+\.\d+\.\d+/);
      assert.deepEqual(bundle, before, 'others read the bundle too');

      _config.merge(input('app', 'deprecated', { 'amenity=bench|*': null }));
      assert.deepEqual(get('deprecated'), { 'highway=no': { old: { highway: 'no' } } });
    });

    it('has a key of its own for each of the id-tagging-schema\'s deprecated tags', async () => {
      const deprecated = (await import('@openstreetmap/id-tagging-schema/dist/deprecated.json')).default;
      _assets.files.set('id_tagging_schema', { assetID: 'id_tagging_schema', deprecated });
      _config.defaultAssetIDs = new Set(['id_tagging_schema']);
      await _config.loadedAsync();
      assert.deepEqual(Object.values(get('deprecated')), deprecated);
    });
  });


  describe('with the real AssetSystem', () => {
    it('loads Rapid\'s own config files as they are', async () => {
      const names = ['rapid_config', 'rapid_schema', 'rapid_style', 'rapid_imagery', 'rapid_datasets'];
      _context.systems = { network: new Rapid.NetworkSystem(_context) };
      const assets = _context.systems.assets = new Rapid.AssetSystem(_context);
      for (const name of names) {
        assets._loaded[name] = (await import(`../../../data/${name}.json5`)).default;
      }
      _config.defaultAssetIDs = new Set(names);
      await _config.loadedAsync();
      assert.lengthOf(spyWarn.mock.calls, 0);

      for (const [scopeID, section] of [
        ['osm', 'variables'], ['osm', 'formulas'], ['osm', 'presets'], ['osm', 'fields'], ['osm', 'styles'],
        ['osm', 'selectors'], ['osm', 'imagery'], ['*', 'styles'], ['*', 'datasets'], ['*', 'tables']
      ]) {
        assert.isAbove(_config.items(scopeID, section).size, 0, `${scopeID} ${section}`);
      }
    });
  });
});
