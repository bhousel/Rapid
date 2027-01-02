import { afterAll, afterEach, beforeAll, beforeEach, describe, it, setSystemTime, spyOn } from 'bun:test';
import { assert } from 'chai';
import { readFileSync } from 'node:fs';
import fetchMock from 'fetch-mock';
import JSON5 from 'json5';
import * as Rapid from '../../../modules/headless.js';


// Overture's data mappings, with Rapid's own tables (`data/rapid_datasets.json5`), on features as
// Overture's tiles have them: every property a string, and the nested ones JSON text.
describe('OvertureService data mappings', () => {
  const context = new Rapid.MockContext();
  const asset = JSON5.parse(readFileSync(new URL('../../../data/rapid_datasets.json5', import.meta.url), 'utf8'));
  const tables = new Map(Object.entries(asset.scopes[0].tables).map(([id, props]) => [id, Rapid.RapidLookupTable.fromJSON({ ...props, id: id })]));
  context.systems.formulas = new Rapid.FormulaSystem(context);
  context.systems.rapid = { tables: tables, tableRows: new Map([...tables].map(([id, table]) => [id, table.rows])) };
  const service = new Rapid.OvertureService(context);

  async function mapping(datasetID) {
    return service.getDataDictionaryAsync(datasetID);
  }

  it('has a mapping for each dataset, whose rows all parse', async () => {
    for (const ds of service.getAvailableDatasets()) {
      const dict = await mapping(ds.id);
      assert.isAbove(dict.transforms.length, 0, ds.id);
      for (const row of dict.transforms) {
        assert.isNull(dict.expression(row.formula).error, `${ds.id}: ${row.formula}`);
      }
      assert.includeMembers([...tables.keys()], [...dict.tablesUsed()], `${ds.id}: its tables are Rapid's own`);
    }
  });

  it('maps a building', async () => {
    const dict = await mapping('overture-buildings');
    assert.deepEqual(dict.applyTransforms({ class: 'apartments', subtype: 'residential', height: '17.25', num_floors: '4', names: '{"primary":"The Pacific Apartments"}' }),
      { building: 'apartments', height: '17.25', 'building:levels': '4', name: 'The Pacific Apartments' });
    assert.deepEqual(dict.applyTransforms({ subtype: 'commercial' }), { building: 'commercial' }, 'by its subtype, without a class');
    assert.deepEqual(dict.applyTransforms({ is_underground: 'false' }), { building: 'yes' });
  });

  it('maps a piece of a road that was cut by stretch', async () => {
    const dict = await mapping('overture-tomtom-roads');
    const piece = {
      subtype: 'road', class: 'footway', subclass: 'sidewalk',
      subclass_rules: '[{"value":"sidewalk"},{"value":"crosswalk"}]',   // (for the whole segment, then for this stretch)
      road_surface: '[{"value":"paved"}]',
      road_flags: '[{"values":["is_bridge"]}]',
      names: '{"primary":"Pike Street"}'
    };
    assert.deepEqual(dict.applyTransforms(piece), { highway: 'footway', footway: 'crossing', surface: 'paved', bridge: 'yes', name: 'Pike Street' });
  });

  it('maps a road\'s link, speed limit, and a rail line', async () => {
    const dict = await mapping('overture-tomtom-roads');
    assert.deepEqual(dict.applyTransforms({ subtype: 'road', class: 'primary', subclass: 'link', speed_limits: '[{"max_speed":{"unit":"mph","value":25}}]' }),
      { highway: 'primary_link', maxspeed: '25 mph' });
    assert.deepEqual(dict.applyTransforms({ subtype: 'road', class: 'primary', speed_limits: '[{"max_speed":{"unit":"mph","value":25},"when":{"heading":"forward"}}]' }),
      { highway: 'primary' }, 'a speed limit with conditions is left out');
    assert.deepEqual(dict.applyTransforms({ subtype: 'rail', class: 'light_rail' }), { railway: 'light_rail' });
    assert.deepEqual(dict.applyTransforms({ subtype: 'water' }), { route: 'ferry' });
  });

  it('maps a place', async () => {
    const dict = await mapping('overture-places');
    const place = {
      basic_category: 'coffee_shop',
      names: '{"primary":"Starbucks"}',
      brand: '{"names":{"primary":"Starbucks"},"wikidata":"Q37158"}',
      phones: '["+12065551234"]',
      websites: '[""]',
      addresses: '[{"country":"US","freeform":"1912 Pike Pl","locality":"Seattle","postcode":"98101","region":"WA"}]',
      confidence: '0.95'
    };
    assert.deepEqual(dict.applyTransforms(place), {
      amenity: 'cafe', name: 'Starbucks', brand: 'Starbucks', 'brand:wikidata': 'Q37158',
      phone: '+12065551234', 'addr:postcode': '98101', 'addr:city': 'Seattle'
    });
  });

  it('leaves out places that Overture isn\'t sure of or that have closed, and cuts roads by stretch', () => {
    const [places, , roads] = service.getAvailableDatasets();
    const conditions = Rapid.cleanConditions(places.clean.leaveOut);
    assert.isTrue(Rapid.cleanLeavesOut(conditions, { confidence: '0.55' }));
    assert.isTrue(Rapid.cleanLeavesOut(conditions, { confidence: '0.95', operating_status: 'permanently_closed' }));
    assert.isFalse(Rapid.cleanLeavesOut(conditions, { confidence: '0.95', operating_status: 'open' }));
    assert.isTrue(roads.clean.cutByStretch);
  });

  it('matches its datasets against OpenStreetMap by default, each with rules of its own', () => {
    for (const ds of service.getAvailableDatasets()) {
      assert.isTrue(ds.conflated, ds.id);
      assert.isFalse(ds.conflation.showMatched, ds.id);
    }

    const [places, buildings, roads] = service.getAvailableDatasets().map(ds => ds.conflation.rules);
    assert.deepEqual(places, Rapid.matchRulesFor('things'));   // (they have no house number or street)
    assert.deepEqual(buildings, Rapid.matchRulesFor('buildings'));
    assert.deepEqual(roads, [...Rapid.matchRulesFor('roads'), ...Rapid.matchRulesFor('footways')]);
  });
});


describe('OvertureService datasets', () => {
  const context = new Rapid.MockContext();
  const URL = 'https://example.com/overture.pmtiles';

  // The service, with its datasets registered as `RapidSystem` does, and the archives found so far
  function setup(themes) {
    const service = new Rapid.OvertureService(context);
    for (const theme of themes) {
      service._pmtilesUrls.set(theme, `${URL}?${theme}`);
    }
    for (const ds of service.getAvailableDatasets()) {
      service.registerDataset(ds);
    }
    const calls = [];
    service._getSourceAsync = (...args) => {
      calls.push(args);
      return new Promise(() => {});
    };
    return { service, calls };
  }

  it('loads each dataset from the archive of its theme, with its ID field and Clean settings', () => {
    const { service, calls } = setup(['buildings', 'places', 'transportation']);
    for (const ds of service.getAvailableDatasets()) {
      service.loadTiles(ds.id);
    }
    const LEAVE_OUT = ['double(source.confidence) < 0.7', 'source.operating_status == "permanently_closed"'];
    assert.deepEqual(calls, [
      [`${URL}?places`, 'overture-places', { idField: 'id', keyPoints: false, leaveOut: LEAVE_OUT, cutByStretch: false }],
      [`${URL}?buildings`, 'overture-buildings', { idField: 'id', keyPoints: false, leaveOut: [], cutByStretch: false }],
      [`${URL}?transportation`, 'overture-tomtom-roads', { idField: 'id', keyPoints: false, leaveOut: [], cutByStretch: true }]
    ]);
  });

  it('loads nothing if the release\'s archives weren\'t found', () => {
    const { service, calls } = setup([]);
    for (const ds of service.getAvailableDatasets()) {
      service.loadTiles(ds.id);
      assert.deepEqual(service.getData(ds.id), []);
    }
    assert.isEmpty(calls);
  });
});


describe('OvertureService catalog', () => {
  const ROOT = 'https://stac.overturemaps.org/catalog.json';
  const release = id => `https://stac.overturemaps.org/${id}/catalog.json`;
  const archive = (id, theme) => `https://tiles.overturemaps.org/${id}/${theme}.pmtiles`;
  const NOV = '2026-11-18.0';
  const DEC = '2026-12-16.0';
  const OCT = '2026-10-21.0';
  let _context, _service, _spyError;

  beforeAll(() => { fetchMock.mockGlobal(); });
  afterAll(() => { fetchMock.hardReset(); });

  beforeEach(() => {
    fetchMock.removeRoutes().clearHistory();
    _spyError = spyOn(console, 'error').mockImplementation(() => {});
    _context = new Rapid.MockContext();
    _context.systems = { network: new Rapid.NetworkSystem(_context), spatial: new Rapid.SpatialSystem(_context) };
    _service = new Rapid.OvertureService(_context);
    _service._getSourceAsync = () => new Promise(() => {});
  });

  afterEach(() => {
    for (const loads of _service._loads.values()) loads.clear();
    _spyError.mockRestore();
    setSystemTime();
  });

  function mockRoot() {
    fetchMock.route(ROOT, { links: [
      { rel: 'self', href: ROOT },
      { rel: 'child', href: './changelog/catalog.json', title: 'Changelog' },
      { rel: 'child', href: release(OCT) },
      { rel: 'child', href: release(NOV) },
      { rel: 'child', href: release(DEC), latest: true }
    ] });
  }

  function mockRelease(id, themes = ['buildings', 'places', 'transportation']) {
    fetchMock.route(release(id), { id: id, links: [
      { rel: 'child', href: './divisions/catalog.json', title: 'divisions' },
      ...themes.map(theme => ({ rel: 'child', href: `./${theme}/catalog.json`, title: theme }))
    ] });
    for (const theme of themes) {
      fetchMock.route(`https://stac.overturemaps.org/${id}/${theme}/catalog.json`, { id: theme, links: [{ rel: 'pmtiles', href: archive(id, theme) }] });
    }
  }

  // Registers the datasets, as `RapidSystem` does
  function register() {
    const datasets = _service.getAvailableDatasets();
    for (const ds of datasets) _service.registerDataset(ds);
    return datasets;
  }

  it('finds the archives in the latest release, without asking for the others', async () => {
    mockRoot();
    mockRelease(DEC);
    await _service._loadStacCatalogAsync();
    assert.deepEqual(register().map(ds => ds.sourceUrl), ['places', 'buildings', 'transportation'].map(theme => archive(DEC, theme)));
    assert.isNull(_service.getLoads('overture-places').problem);
    assert.lengthOf(fetchMock.callHistory.calls(), 5);
  });

  it('falls back to the release before, if the latest one can\'t be read', async () => {
    mockRoot();
    fetchMock.route(release(DEC), 410);
    mockRelease(NOV);
    await _service._loadStacCatalogAsync();
    assert.deepEqual(register().map(ds => ds.sourceUrl), ['places', 'buildings', 'transportation'].map(theme => archive(NOV, theme)));
  });

  it('falls back only for the themes that the latest release doesn\'t have', async () => {
    mockRoot();
    mockRelease(DEC, ['buildings', 'transportation']);
    mockRelease(NOV);
    await _service._loadStacCatalogAsync();
    assert.deepEqual(register().map(ds => ds.sourceUrl), [archive(NOV, 'places'), archive(DEC, 'buildings'), archive(DEC, 'transportation')]);
  });

  it('looks for the archives again later, once for all of its datasets, if none were found', async () => {
    fetchMock.route(ROOT, 404, 'down');
    await _service._loadStacCatalogAsync();   // (it doesn't reject: Rapid starts without them)
    const datasets = register();
    for (const ds of datasets) {
      assert.strictEqual(_service.getLoads(ds.id).problem, 'retrying');
      _service.loadTiles(ds.id);
    }
    assert.lengthOf(fetchMock.callHistory.calls(), 1, 'not yet');

    fetchMock.removeRoutes({ names: ['down'] }).clearHistory();
    mockRoot();
    mockRelease(DEC);
    setSystemTime(new Date(Date.now() + 5001));
    for (const ds of datasets) _service.loadTiles(ds.id);
    await _service._catalogPromise;
    await Bun.sleep(0);
    assert.lengthOf(fetchMock.callHistory.calls(ROOT), 1);
    for (const ds of datasets) {
      assert.match(ds.sourceUrl, /2026-12-16/);
      assert.isNull(_service.getLoads(ds.id).problem);
    }
  });
});
