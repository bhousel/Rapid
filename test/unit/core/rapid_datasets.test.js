import { describe, it } from 'bun:test';
import { assert } from 'chai';
import { readFileSync } from 'node:fs';
import JSON5 from 'json5';
import * as Rapid from '../../../modules/headless.js';


// The datasets that Rapid ships in `data/rapid_datasets.json5`, on features as their servers have them.
describe('rapid_datasets', () => {
  const context = new Rapid.MockContext();
  const asset = JSON5.parse(readFileSync(new URL('../../../data/rapid_datasets.json5', import.meta.url), 'utf8'));
  const tables = new Map(Object.entries(asset.scopes[0].tables).map(([id, props]) => [id, Rapid.RapidLookupTable.fromJSON({ ...props, id: id })]));
  context.systems.formulas = new Rapid.FormulaSystem(context);
  context.systems.rapid = { tables: tables, tableRows: new Map([...tables].map(([id, table]) => [id, table.rows])) };

  const datasets = new Map(Object.entries(asset.scopes[0].datasets).map(([id, props]) => [id, Rapid.RapidDataset.fromJSON(context, { ...props, id: id })]));
  const tagsOf = (datasetID, source) => datasets.get(datasetID).dictionary.applyTransforms(source);

  it('has rows that parse, and tables that exist', () => {
    for (const [id, ds] of datasets) {
      for (const row of ds.dictionary.transforms) {
        assert.isNull(ds.dictionary.expression(row.formula).error, `${id}: ${row.formula}`);
      }
      assert.includeMembers([...tables.keys()], [...ds.dictionary.tablesUsed()], id);
    }
  });

  it('has match rules that parse, and a link to a license', () => {
    // (with the variables that the schema has, so a misspelled one is an error)
    const vars = JSON5.parse(readFileSync(new URL('../../../data/rapid_config.json5', import.meta.url), 'utf8')).scopes[0].variables;
    const environment = Rapid.Expression.environment({ maps: ['source', 'tags', 'candidate'], vars: vars, functions: { 'sameKind(map, map): bool': () => true } });
    for (const [id, ds] of datasets) {
      assert.isNotEmpty(ds.conflation.rules, id);
      for (const rule of ds.conflation.rules) {
        assert.isNull(new Rapid.Expression(rule.formula, environment).error, `${id}: ${rule.formula}`);
      }
      assert.match(ds.licenseUrl, /^https:/, id);
    }
  });

  it('writes the names of TIGER roads in full', () => {
    const road = (fields) => tagsOf('tiger-roads', {
      MTFCC: 'S1400', PREQUAL: null, PREQUALABRV: null, PREDIR: null, PREDIRABRV: null, PRETYP: null, PRETYPEABRV: null,
      SUFTYP: null, SUFTYPEABRV: null, SUFDIR: null, SUFDIRABRV: null, SUFQUAL: null, SUFQUALABRV: null, ...fields
    });

    assert.deepEqual(road({ PREDIR: '13', PREDIRABRV: 'E', BASENAME: 'Locust', SUFTYP: '595', SUFTYPEABRV: 'St' }),
      { highway: 'residential', name: 'East Locust Street' });
    assert.strictEqual(road({ PRETYP: '124', PRETYPEABRV: 'Ave', BASENAME: 'César Chávez', SUFDIR: '17', SUFDIRABRV: 'SE' }).name,
      'Avenida César Chávez Southeast', 'the Spanish Ave');
    assert.strictEqual(road({ PREQUAL: '20', PREQUALABRV: 'Old', BASENAME: 'Mill', SUFTYP: '531', SUFTYPEABRV: 'Rd', SUFQUAL: '17', SUFQUALABRV: 'Exn' }).name,
      'Old Mill Road Extension');
    assert.strictEqual(road({ BASENAME: 'Rosa Parks', SUFTYP: '661', SUFTYPEABRV: 'Way' }).name, 'Rosa Parks Way', 'a type that isn\'t abbreviated');
    assert.deepEqual(road({ MTFCC: 'S1730', BASENAME: null }), { highway: 'service', service: 'alley' }, 'no name');
  });

  it('tags NHD streams, canals and lakes', () => {
    assert.deepEqual(tagsOf('nhd-streams', { fcode: 46003, gnis_name: 'Dry Creek' }), { waterway: 'stream', intermittent: 'yes', name: 'Dry Creek' });
    assert.deepEqual(tagsOf('nhd-streams', { fcode: 33600, gnis_name: null }), { waterway: 'ditch' });
    assert.deepEqual(tagsOf('nhd-streams', { fcode: 56600, gnis_name: null }), {}, 'not a coastline');
    assert.deepEqual(tagsOf('nhd-waterbodies', { FCODE: 39004, GNIS_NAME: 'Gates Lake' }), { natural: 'water', name: 'Gates Lake' });
    assert.deepEqual(tagsOf('nhd-waterbodies', { FCODE: 44500, GNIS_NAME: null }), {}, 'not the sea');
  });
});
