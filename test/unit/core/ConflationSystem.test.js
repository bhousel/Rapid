import { beforeEach, describe, it, mock } from 'bun:test';
import { assert } from 'chai';
import * as Rapid from '../../../modules/headless.js';


// All test data here is synthetic: a small street grid generated in code.
// Positions are in meters east (x) and north (y) of an arbitrary origin.
const ORIGIN = [10, 40];

function loc(x, y) {
  return [
    ORIGIN[0] + Rapid.sdk.geoMetersToLon(x, ORIGIN[1]),
    ORIGIN[1] + Rapid.sdk.geoMetersToLat(y)
  ];
}

// Distance between two WGS84 locs, in meters (fine for the short distances used here).
function meters(a, b) {
  const dx = Rapid.sdk.geoLonToMeters(b[0] - a[0], ORIGIN[1]);
  const dy = Rapid.sdk.geoLatToMeters(b[1] - a[1]);
  return Math.hypot(dx, dy);
}

// Where a join is, as a WGS84 loc (joins are kept in world coordinates).
function joinLoc(join) {
  return Rapid.sdk.projWorldToWgs84(join.coord);
}

const SIDEWALK = { highway: 'footway', footway: 'sidewalk' };
const CROSSING = { highway: 'footway', footway: 'crossing' };
const LIVING_STREET = { highway: 'living_street' };
const PATH = { highway: 'path' };
const RESIDENTIAL = { highway: 'residential' };
const RAILWAY = { railway: 'rail' };


describe('ConflationSystem', () => {
  let context, editor, conflation, ds, acted;

  // Adds an OSM way to the editor's base graph, with nodes at the given [x, y] positions.
  // If the last point repeats the first, the way is closed (it reuses the first node).
  function osmWay(id, points, tags) {
    const last = points.at(-1);
    const isClosed = points.length > 2 && last[0] === points[0][0] && last[1] === points[0][1];
    const unique = isClosed ? points.slice(0, -1) : points;

    const nodes = unique.map((p, i) => new Rapid.OsmNode(context, { id: `n${id}-${i}`, loc: loc(...p) }));
    const nodeIDs = nodes.map(n => n.id);
    if (isClosed) nodeIDs.push(nodeIDs[0]);

    const way = new Rapid.OsmWay(context, { id: `w${id}`, nodes: nodeIDs, tags: tags });
    editor.merge([...nodes, way]);
    return way;
  }

  // Makes a source feature, as a custom dataset would load it.
  function feature(id, points, properties) {
    const geojson = {
      type: 'Feature',
      id: id,
      properties: properties,
      geometry: { type: 'LineString', coordinates: points.map(p => loc(...p)) }
    };
    return new Rapid.GeoJSONData(context, { id: id, spatialID: 'test', datasetID: 'test', geojson: geojson });
  }

  // A line rule like a user might set up: "same" within 3 m / 30°.
  // By default the target must be a footway.
  function lineRule(overrides = {}) {
    return Object.assign({
      source: { geometry: 'line' },
      target: { geometry: 'line', props: [{ key: 'highway', value: 'footway' }] },
      sameDist: 3,
      sameAngle: 30
    }, overrides);
  }

  // A join rule like a user might set up: an end of a line joins a footway within 3 m of it.
  function joinRule(overrides = {}) {
    return Object.assign({
      source: { geometry: 'line' },
      target: { geometry: 'line', props: [{ key: 'highway', value: 'footway' }] },
      at: 'end',
      joinDist: 3
    }, overrides);
  }

  function enable(rules, joins = [joinRule()]) {
    ds.conflated = true;
    ds.conflation = { showMatched: false, rules: rules, joins: joins };
  }

  // Says that there is an OSM service to download from. Then OSM data counts as loaded only where
  // a tile of it has been merged into the editor (see `tileMerged`): nowhere, to begin with.
  function withOsmService() {
    context.services.osm = {};
  }

  // Says that a tile of OSM data covering some [x, y] positions has been downloaded and merged.
  let tileCount = 0;
  function tileMerged(points) {
    const coords = points.map(p => Rapid.sdk.projWgs84ToWorld(loc(...p)));
    const min = [Math.min(...coords.map(c => c[0])), Math.min(...coords.map(c => c[1]))];
    const max = [Math.max(...coords.map(c => c[0])), Math.max(...coords.map(c => c[1]))];
    return editor.mergeAsync([], { id: `tile-${tileCount++}`, worldExtent: new Rapid.sdk.Extent(min, max) });
  }


  beforeEach(() => {
    context = new Rapid.MockContext();
    context.systems = {
      editor:   null,
      rapid:    new Rapid.MockSystem(context),
      spatial:  new Rapid.SpatialSystem(context),
      storage:  new Rapid.MockSystem(context)
    };
    editor = context.systems.editor = new Rapid.EditSystem(context);
    conflation = context.systems.conflation = new Rapid.ConflationSystem(context);

    // The ranges of lines that the user accepted or ignored, by data ID (see `RapidSystem.actedRanges`)
    acted = new Map();
    context.systems.rapid.actedRanges = (dataID) => acted.get(dataID) ?? [];
    context.systems.rapid.isPoweruserFeatureEnabled = () => false;   // no autoconnect on accept
    ds = new Rapid.RapidDataset(context, { id: 'test', custom: true });
    context.systems.rapid.catalog = new Map([[ds.id, ds]]);

    return conflation.initAsync()
      .then(() => editor.startAsync())
      .then(() => conflation.startAsync());
  });


  describe('lifecycle', () => {
    it('constructs with the expected id and dependencies', () => {
      assert.strictEqual(conflation.id, 'conflation');
      assert.deepEqual([...conflation.requiredDependencies], ['editor', 'rapid', 'spatial']);
    });

    it('rejects init if a dependency is missing', () => {
      const c = new Rapid.ConflationSystem(context);
      c.requiredDependencies.add('missing');
      return c.initAsync()
        .then(() => assert.fail('Promise was fulfilled but should have been rejected'))
        .catch(err => assert.match(err, /cannot init/i));
    });
  });


  describe('defaults', () => {
    it('datasets start with conflation disabled, and a line rule with no property conditions', () => {
      assert.isFalse(ds.conflated);
      assert.isFalse(conflation.isEnabled(ds));
      assert.sameMembers(ds.conflation.rules.map(r => r.source.geometry), ['line']);   // points and areas: not yet
      for (const rule of ds.conflation.rules) {
        assert.strictEqual(rule.target.geometry, rule.source.geometry);
        assert.isUndefined(rule.source.props);
        assert.isUndefined(rule.target.props);
      }
    });

    it('datasets start with a join rule for the ends of each network: lines that are walked on, and roads', () => {
      const joins = ds.conflation.joins.filter(join => join.at === 'end');
      assert.lengthOf(joins, 2);
      for (const join of joins) {
        assert.strictEqual(join.source.geometry, 'line');
        assert.strictEqual(join.target.geometry, 'line');
        assert.deepEqual(join.target.props, join.source.props);   // a network joins itself
        assert.strictEqual(join.joinDist, 3);
      }
      assert.deepEqual(joins[0].source.props, [{ key: 'highway', op: 'in', value: 'var(path_highway_values)' }]);
      assert.deepEqual(joins[1].source.props, [{ key: 'highway', op: 'in', value: 'var(major_highway_values, minor_highway_values)' }]);
    });

    it('datasets start with one join rule for crossings: a path or a road, with any path or road', () => {
      const all = ds.conflation.joins;
      const joins = all.filter(join => join.at === 'crossing');
      assert.lengthOf(all, 3);
      assert.lengthOf(joins, 1);
      const highways = [{ key: 'highway', op: 'in', value: 'var(major_highway_values, minor_highway_values, path_highway_values)' }];
      assert.deepEqual(joins[0].source, { geometry: 'line', props: highways });
      assert.deepEqual(joins[0].target, { geometry: 'line', props: highways });
    });

    it('conflationSettings fills in what settings leave out, and keeps what they have', () => {
      // Settings saved before there were join rules have none.
      const rules = [lineRule()];
      const old = Rapid.conflationSettings({ showMatched: true, rules: rules });
      assert.isTrue(old.showMatched);
      assert.deepEqual(old.rules, rules);
      assert.notStrictEqual(old.rules[0], rules[0]);   // a copy
      assert.deepEqual(old.joins, Rapid.conflationDefaults().joins);

      // No join rules is a setting too: nothing joins.
      assert.deepEqual(Rapid.conflationSettings({ joins: [] }).joins, []);
      assert.deepEqual(Rapid.conflationSettings().rules, Rapid.conflationDefaults().rules);
    });

    it('conflationSettings: a join rule that doesn\'t say where it connects is for ends', () => {
      const side = { geometry: 'line' };
      const joins = Rapid.conflationSettings({ joins: [
        { source: side, target: side },                    // written by hand, with only what's required
        { source: side, target: side, joinDist: 5 },
        { source: side, target: side, at: 'crossing' }
      ] }).joins;
      assert.deepEqual(joins.map(join => [join.at, join.joinDist]), [['end', 3], ['end', 5], ['crossing', 0]]);
    });

    it('returns undefined when conflation is disabled', () => {
      osmWay(1, [[0, 0], [100, 0]], SIDEWALK);
      assert.isUndefined(conflation.getResult(ds, feature('a', [[0, 1.5], [100, 1.5]], SIDEWALK)));
    });

    it('returns undefined when no rule covers the source geometry', () => {
      enable([{ source: { geometry: 'point' }, target: { geometry: 'point' }, sameDist: 3 }]);
      osmWay(1, [[0, 0], [100, 0]], SIDEWALK);
      assert.isUndefined(conflation.getResult(ds, feature('a', [[0, 1.5], [100, 1.5]], SIDEWALK)));
    });
  });


  describe('rules', () => {
    // The three requests that the rule shape was designed around, from least to most specific.

    it('"a nearby line counts, regardless of tagging"', () => {
      enable([lineRule({ target: { geometry: 'line' } })]);
      osmWay(1, [[0, 0], [100, 0]], RAILWAY);
      assert.strictEqual(conflation.getResult(ds, feature('a', [[0, 1.5], [100, 1.5]], SIDEWALK)).status, 'matched');
    });

    it('"both have a highway tag, any value"', () => {
      const both = [{ key: 'highway' }];
      enable([lineRule({ source: { geometry: 'line', props: both }, target: { geometry: 'line', props: both } })]);
      osmWay(1, [[0, 0], [100, 0]], LIVING_STREET);
      osmWay(2, [[0, 50], [100, 50]], RAILWAY);

      // sidewalk vs living street: both have `highway`, so this is a positive match
      assert.strictEqual(conflation.getResult(ds, feature('a', [[0, 1.5], [100, 1.5]], SIDEWALK)).status, 'matched');
      // sidewalk vs railway: the railway has no `highway`
      assert.strictEqual(conflation.getResult(ds, feature('b', [[0, 51.5], [100, 51.5]], SIDEWALK)).status, 'unmatched');
    });

    it('"both have the same highway value"', () => {
      enable([lineRule({ target: { geometry: 'line' }, sameKeys: ['highway'] })]);
      osmWay(1, [[0, 0], [100, 0]], LIVING_STREET);
      osmWay(2, [[0, 50], [100, 50]], SIDEWALK);

      // sidewalk vs living street: different `highway` values, so a negative match
      assert.strictEqual(conflation.getResult(ds, feature('a', [[0, 1.5], [100, 1.5]], SIDEWALK)).status, 'unmatched');
      // sidewalk vs sidewalk
      assert.strictEqual(conflation.getResult(ds, feature('b', [[0, 51.5], [100, 51.5]], SIDEWALK)).status, 'matched');
      // a source without `highway` can't agree with anything on it
      assert.strictEqual(conflation.getResult(ds, feature('c', [[0, 51.5], [100, 51.5]], {})).status, 'unmatched');
    });

    it('sameKeys can require several keys to agree, so a crossing never matches a sidewalk', () => {
      enable([lineRule({ target: { geometry: 'line' }, sameKeys: ['highway', 'footway'] })]);
      osmWay(1, [[0, 0], [100, 0]], SIDEWALK);
      assert.strictEqual(conflation.getResult(ds, feature('a', [[0, 1.5], [100, 1.5]], CROSSING)).status, 'unmatched');
      assert.strictEqual(conflation.getResult(ds, feature('b', [[0, 1.5], [100, 1.5]], SIDEWALK)).status, 'matched');
    });

    it('a source that fails the source conditions is still tested, and comes out new', () => {
      enable([lineRule({ source: { geometry: 'line', props: [{ key: 'highway', value: 'footway' }] } })]);
      osmWay(1, [[0, 0], [100, 0]], SIDEWALK);
      const result = conflation.getResult(ds, feature('a', [[0, 1.5], [100, 1.5]], LIVING_STREET));
      assert.isOk(result);
      assert.strictEqual(result.status, 'unmatched');
    });

    it('any one rule saying "same" is enough (OR across rules)', () => {
      enable([
        lineRule({ target: { geometry: 'line' }, sameKeys: ['highway'] }),
        lineRule({   // the source's `living_street` counts as the target's `path` or `footway`
          source: { geometry: 'line', props: [{ key: 'highway', value: 'living_street' }] },
          target: { geometry: 'line', props: [{ key: 'highway', op: 'in', value: ['path', 'footway'] }] }
        })
      ]);
      osmWay(1, [[0, 0], [100, 0]], PATH);

      assert.strictEqual(conflation.getResult(ds, feature('a', [[0, 1.5], [100, 1.5]], LIVING_STREET)).status, 'matched');
      assert.strictEqual(conflation.getResult(ds, feature('b', [[0, 1.5], [100, 1.5]], SIDEWALK)).status, 'unmatched');
    });

    it('target conditions can exclude features, like private ways', () => {
      enable([lineRule({ target: { geometry: 'line', props: [{ key: 'access', op: '!=', value: 'private' }] } })]);
      osmWay(1, [[0, 0], [100, 0]], { ...SIDEWALK, access: 'private' });
      assert.strictEqual(conflation.getResult(ds, feature('a', [[0, 1.5], [100, 1.5]], SIDEWALK)).status, 'unmatched');
    });

    it('target conditions use the OSM feature\'s tags', () => {
      enable([lineRule()]);
      osmWay(1, [[0, 0], [100, 0]], RESIDENTIAL);   // a road, not a footway
      assert.strictEqual(conflation.getResult(ds, feature('a', [[0, 1.5], [100, 1.5]], SIDEWALK)).status, 'unmatched');
    });

    it('source conditions use the tags after the data mapping', () => {
      ds.dictionary = new Rapid.RapidDataDictionary(context);
      ds.dictionary.transforms = [{ order: 0, function: 'copy', source: 'TYPE', target: 'highway' }];
      enable([lineRule({ source: { geometry: 'line', props: [{ key: 'highway', value: 'footway' }] } })]);
      osmWay(1, [[0, 0], [100, 0]], SIDEWALK);
      assert.strictEqual(conflation.getResult(ds, feature('a', [[0, 1.5], [100, 1.5]], { TYPE: 'footway' })).status, 'matched');
    });
  });


  describe('samePreset', () => {
    // "The same kind of thing": the presets that the two features' tags match are the same kind.
    // A few presets, shaped like the tagging schema's (a sidewalk only needs `footway=sidewalk`).
    const PRESETS = {
      'highway':                  { tags: { highway: '*' }, geometry: ['line'], matchScore: 0.5 },
      'highway/footway':          { tags: { highway: 'footway' }, geometry: ['line'] },
      'highway/footway/sidewalk': { tags: { footway: 'sidewalk' }, addTags: SIDEWALK, geometry: ['line'] },
      'highway/footway/crossing': { tags: { footway: 'crossing' }, addTags: CROSSING, geometry: ['line'] },
      'highway/path':             { tags: { highway: 'path' }, geometry: ['line'] },
      'highway/living_street':    { tags: { highway: 'living_street' }, geometry: ['line'] },
      'railway/rail':             { tags: { railway: 'rail' }, geometry: ['line'] }
    };
    const FOOTWAY = { highway: 'footway' };
    const sameKind = () => lineRule({ target: { geometry: 'line' }, samePreset: true });
    // A source line beside a longer OSM way with several segments. (Beside a single segment, with
    // both its ends joining that segment's nodes, a line is already mapped whatever its kind:
    // accepting it would add a second way between the same two nodes.)
    const statusBeside = (wayTags, sourceTags) => {
      osmWay(1, [[-20, 0], [30, 0], [70, 0], [120, 0]], wayTags);
      return conflation.getResult(ds, feature('a', [[0, 1.5], [100, 1.5]], sourceTags)).status;
    };

    beforeEach(() => {
      const schema = context.systems.schema = new Rapid.SchemaSystem(context);
      return schema.initAsync()
        .then(() => schema.merge({ assetID: 'test', scopes: [{ scope: 'osm', presets: PRESETS }] }));
    });

    it('a sidewalk is the same kind as a sidewalk', () => {
      enable([sameKind()]);
      assert.strictEqual(statusBeside(SIDEWALK, SIDEWALK), 'matched');
    });

    it('a sidewalk is the same kind as a plain footway, which it is a form of', () => {
      enable([sameKind()]);
      assert.strictEqual(statusBeside(FOOTWAY, SIDEWALK), 'matched');
    });

    it('a plain footway is the same kind as a sidewalk', () => {
      enable([sameKind()]);
      assert.strictEqual(statusBeside(SIDEWALK, FOOTWAY), 'matched');
    });

    it('a sidewalk is the same kind as a crossing: both are footways', () => {
      // Where a sidewalk ends and a crossing begins differs from one dataset to the next (a
      // sidewalk line often runs on across a side street that OSM has as a crossing).
      enable([sameKind()]);
      assert.strictEqual(statusBeside(CROSSING, SIDEWALK), 'matched');
    });

    it('a sidewalk is not the same kind as a path', () => {
      enable([sameKind()]);
      assert.strictEqual(statusBeside(PATH, SIDEWALK), 'unmatched');
    });

    it('a sidewalk is not the same kind as a street', () => {
      enable([sameKind()]);
      assert.strictEqual(statusBeside(LIVING_STREET, SIDEWALK), 'unmatched');
    });

    it('a sidewalk is not the same kind as a railway', () => {
      enable([sameKind()]);
      assert.strictEqual(statusBeside(RAILWAY, SIDEWALK), 'unmatched');
    });

    it('a target that only a generic preset matches is no kind of thing', () => {
      enable([sameKind()]);
      assert.strictEqual(statusBeside({ highway: 'something' }, SIDEWALK), 'unmatched');
    });

    it('a source whose tags do not say what it is matches nothing', () => {
      enable([sameKind()]);
      assert.strictEqual(statusBeside(SIDEWALK, {}), 'unmatched');
    });

    it('a source that only a generic preset matches is no kind of thing either', () => {
      enable([sameKind()]);
      assert.strictEqual(statusBeside({ highway: 'something' }, { highway: 'something' }), 'unmatched');
    });

    it('the source\'s kind comes from its tags after the data mapping', () => {
      ds.dictionary = new Rapid.RapidDataDictionary(context);
      ds.dictionary.transforms = [
        { order: 0, function: 'constant', target: 'highway', params: 'footway' },
        { order: 1, function: 'copy', source: 'TYPE', target: 'footway' }
      ];
      enable([sameKind()]);
      assert.strictEqual(statusBeside(SIDEWALK, { TYPE: 'sidewalk' }), 'matched');
    });

    it('a rule without samePreset does not compare kinds', () => {
      enable([lineRule({ target: { geometry: 'line' } })]);
      assert.strictEqual(statusBeside(PATH, SIDEWALK), 'matched');
    });

    it('without a schema there are no kinds to compare, and samePreset is not applied', () => {
      context.systems.schema = undefined;
      enable([sameKind()]);
      assert.strictEqual(statusBeside(PATH, SIDEWALK), 'matched');
    });

    it('a line end joins a target of another kind', () => {
      // A sidewalk that ends at a path: the path isn't the sidewalk, but the sidewalk connects to it.
      enable([sameKind()], [joinRule({ target: { geometry: 'line', props: [{ key: 'highway', op: 'in', value: ['footway', 'path'] }] } })]);
      osmWay(1, [[0, 0], [100, 0]], PATH);
      const a = feature('a', [[50, 0.5], [50, 40]], SIDEWALK);

      const result = conflation.getResult(ds, a);
      assert.strictEqual(result.status, 'unmatched');
      assert.strictEqual(result.runs[0].startJoin.wayID, 'w1');
    });

    it('a short diagonal that joins both ends of a way that it could never be is new', () => {
      // A short diagonal across a segment of a way, with an end at each of its nodes. Across a
      // footway, the diagonal is that segment, already mapped. A path is another `highway`: no
      // rule takes it for the sidewalk, so the sidewalk is new, and joins the path at both ends.
      const paths = joinRule({ target: { geometry: 'line', props: [{ key: 'highway', op: 'in', value: ['footway', 'path'] }] } });
      enable([lineRule({ target: { geometry: 'line' }, sameKeys: ['highway'], samePreset: true })], [paths]);
      osmWay(1, [[0, 0], [3, 0]], PATH);
      osmWay(2, [[0, 40], [3, 40]], FOOTWAY);

      const acrossPath = conflation.getResult(ds, feature('a', [[0.4, -0.8], [2.6, 0.8]], SIDEWALK));   // at 36° to it
      assert.strictEqual(acrossPath.status, 'unmatched');
      assert.strictEqual(acrossPath.runs[0].startJoin.nodeID, 'n1-0');
      assert.strictEqual(acrossPath.runs[0].endJoin.nodeID, 'n1-1');

      assert.strictEqual(conflation.getResult(ds, feature('b', [[0.4, 39.2], [2.6, 40.8]], SIDEWALK)).status, 'matched');
    });

    it('remembers the source\'s kind when OSM data changes, and works it out again when the rules or the schema do', () => {
      const schema = context.systems.schema;
      let lookups = 0;
      const matchTags = schema.matchTags.bind(schema);
      schema.matchTags = (...args) => { lookups++; return matchTags(...args); };

      enable([sameKind()]);
      osmWay(1, [[-20, 0], [30, 0], [70, 0], [120, 0]], SIDEWALK);
      const a = feature('a', [[0, 1.5], [100, 1.5]], SIDEWALK);
      assert.strictEqual(conflation.getResult(ds, a).status, 'matched');
      const first = lookups;
      assert.isAbove(first, 0);

      // More OSM data arrives: the result is worked out again, the kind isn't.
      // (The way's own preset is remembered on the way, so only the source's lookups are counted.)
      osmWay(2, [[0, 50], [100, 50]], PATH);   // (the editor's `merge` flushes the results)
      assert.strictEqual(conflation.getResult(ds, a).status, 'matched');
      assert.strictEqual(lookups, first);

      conflation.invalidate();
      assert.strictEqual(conflation.getResult(ds, a).status, 'matched');
      assert.isAbove(lookups, first);
    });

    it('does not work out the kind of a line with nothing near it', () => {
      const schema = context.systems.schema;
      let lookups = 0;
      const matchTags = schema.matchTags.bind(schema);
      schema.matchTags = (...args) => { lookups++; return matchTags(...args); };

      enable([sameKind()]);
      assert.strictEqual(conflation.getResult(ds, feature('a', [[0, 1.5], [100, 1.5]], SIDEWALK)).status, 'unmatched');
      assert.strictEqual(lookups, 0);
    });

    it('the default line rule needs the same kind', () => {
      const rule = Rapid.conflationDefaults().rules.find(r => r.source.geometry === 'line');
      assert.isTrue(rule.samePreset);
      enable(Rapid.conflationDefaults().rules);
      assert.strictEqual(statusBeside(SIDEWALK, SIDEWALK), 'matched');
    });
  });


  describe('lines', () => {
    it('a sidewalk offset 1.5 m from an OSM sidewalk is the same at sameDist 3', () => {
      enable([lineRule()]);
      osmWay(1, [[0, 0], [100, 0]], SIDEWALK);

      const result = conflation.getResult(ds, feature('a', [[0, 1.5], [100, 1.5]], SIDEWALK));
      assert.strictEqual(result.status, 'matched');
      assert.isFalse(result.partial);
      assert.strictEqual(result.score, 1);
      assert.lengthOf(result.runs, 1);

      const best = result.candidates[0];
      assert.strictEqual(best.entityID, 'w1');
      assert.closeTo(best.measures.distance, 1.5, 0.05);
      assert.closeTo(best.measures.angle, 0, 0.01);
      assert.strictEqual(best.measures.overlap, 1);
      assert.isFalse(best.measures.intersects);
    });

    it('the same sidewalk is new at sameDist 1', () => {
      enable([lineRule({ sameDist: 1 })]);
      osmWay(1, [[0, 0], [100, 0]], SIDEWALK);
      const result = conflation.getResult(ds, feature('a', [[0, 1.5], [100, 1.5]], SIDEWALK));
      assert.strictEqual(result.status, 'unmatched');
      assert.strictEqual(result.score, 0);
      assert.isEmpty(result.candidates);
    });

    it('lines never match OSM areas unless the target asks for them, like building edges along a sidewalk', () => {
      // A building whose south edge runs along y = 0, 1.5 m from the new sidewalk.
      // (`area=yes` because there is no schema here to say that `building` suggests an area.)
      osmWay(1, [[0, 0], [100, 0], [100, 20], [0, 20], [0, 0]], { building: 'yes', area: 'yes' });
      const a = feature('a', [[0, -1.5], [100, -1.5]], SIDEWALK);

      enable([lineRule({ target: { geometry: 'line' } })]);
      assert.strictEqual(conflation.getResult(ds, a).status, 'unmatched');

      enable([lineRule({ target: { geometry: 'area' } })]);   // explicitly asked for
      conflation.invalidate();
      assert.strictEqual(conflation.getResult(ds, a).status, 'matched');
    });

    it('treats untagged multipolygon outers as their relation, an area', () => {
      // A building drawn as one multipolygon with two untagged closed outers, side by side.
      osmWay(1, [[0, 0], [50, 0], [50, 20], [0, 20], [0, 0]]);
      osmWay(2, [[50, 0], [100, 0], [100, 20], [50, 20], [50, 0]]);
      const mp = new Rapid.OsmRelation(context, {
        id: 'r1',
        tags: { type: 'multipolygon', building: 'retail' },
        members: [{ id: 'w1', type: 'way', role: 'outer' }, { id: 'w2', type: 'way', role: 'outer' }]
      });
      editor.merge([mp]);
      const a = feature('a', [[0, -1.5], [100, -1.5]], SIDEWALK);

      enable([lineRule({ target: { geometry: 'line' } })]);   // a line target, no tag conditions
      assert.strictEqual(conflation.getResult(ds, a).status, 'unmatched');

      enable([lineRule({ target: { geometry: 'area' } })]);   // explicitly asked for areas
      conflation.invalidate();
      const result = conflation.getResult(ds, a);
      assert.strictEqual(result.status, 'matched');
      assert.lengthOf(result.candidates, 1);   // both outers count as one feature, the relation
      assert.strictEqual(result.candidates[0].entityID, 'r1');
      assert.strictEqual(result.candidates[0].measures.overlap, 1);
      assert.sameMembers([...new Set(result.boxes.flatMap(b => b.wayIDs))], ['w1', 'w2']);
    });

    it('does not join a new run to the edge of an area', () => {
      osmWay(1, [[0, 0], [50, 0], [50, 20], [0, 20], [0, 0]], { building: 'yes', area: 'yes' });
      const a = feature('a', [[0, -1.5], [150, -1.5]], SIDEWALK);

      enable([lineRule({ target: { geometry: 'area' } })]);
      const result = conflation.getResult(ds, a);
      assert.isTrue(result.partial);
      const run = result.runs.find(r => r.status === 'unmatched');
      assert.isUndefined(run.startJoin);   // matched an area, so nothing to connect to
    });

    it('a line within sameDist but at 40° is new, unless sameAngle allows it', () => {
      enable([lineRule()]);
      osmWay(1, [[0, 0], [100, 0]], SIDEWALK);

      // Starts 0.5 m from the OSM way and leaves it at 40° (over the 30° limit).
      const dy = 6 * Math.tan(40 * Math.PI / 180);
      const a = feature('a', [[40, 0.5], [46, 0.5 + dy]], SIDEWALK);
      let result = conflation.getResult(ds, a);
      assert.strictEqual(result.status, 'unmatched');
      assert.isFalse(result.boxes.some(b => b.status === 'matched'));

      // A looser sameAngle makes the part within 3 m the same.
      enable([lineRule({ sameAngle: 60 })]);
      conflation.invalidate();
      result = conflation.getResult(ds, a);
      assert.isTrue(result.boxes.some(b => b.status === 'matched'));
    });

    it('matches regardless of line direction', () => {
      enable([lineRule()]);
      osmWay(1, [[0, 0], [100, 0]], SIDEWALK);
      assert.strictEqual(conflation.getResult(ds, feature('a', [[100, 1.5], [0, 1.5]], SIDEWALK)).status, 'matched');
    });

    it('a crossing perpendicular to an OSM sidewalk is not matched to it', () => {
      enable([lineRule()]);
      osmWay(1, [[0, 0], [100, 0]], SIDEWALK);

      const result = conflation.getResult(ds, feature('x', [[50, -10], [50, 10]], CROSSING));
      assert.strictEqual(result.status, 'unmatched');
      assert.isEmpty(result.candidates);
    });

    it('a partly mapped sidewalk splits into runs, and the new run joins the existing way', () => {
      enable([lineRule()]);
      const way = osmWay(1, [[0, 0], [60, 0]], SIDEWALK);   // OSM sidewalk covers x = 0..60

      const result = conflation.getResult(ds, feature('a', [[0, 1.5], [150, 1.5]], SIDEWALK));
      assert.strictEqual(result.status, 'unmatched');   // there is new data to offer
      assert.isTrue(result.partial);
      assert.deepEqual(result.runs.map(r => r.status), ['matched', 'unmatched']);

      const run = result.runs[1];
      assert.isUndefined(run.endJoin);
      assert.isOk(run.startJoin);
      assert.strictEqual(run.startJoin.wayID, 'w1');
      assert.strictEqual(run.startJoin.nodeID, way.nodes.at(-1));   // reuses the existing end node
      assert.isBelow(meters(joinLoc(run.startJoin), loc(60, 0)), 0.01);

      // The new run starts inside the matched stretch, so it overlaps it a little, and ends at the line's end.
      assert.isBelow(run.coords[0][0], loc(65, 0)[0]);
      assert.isBelow(meters(run.coords.at(-1), loc(150, 1.5)), 0.01);
    });

    it('a new run between two mapped stretches of different ways joins both, reusing their end nodes', () => {
      enable([lineRule()]);
      const w1 = osmWay(1, [[0, 0], [40, 0]], SIDEWALK);
      const w2 = osmWay(2, [[100, 0], [200, 0]], SIDEWALK);

      const result = conflation.getResult(ds, feature('a', [[0, 1.5], [150, 1.5]], SIDEWALK));
      assert.deepEqual(result.runs.map(r => r.status), ['matched', 'unmatched', 'matched']);

      const run = result.runs[1];
      assert.strictEqual(run.startJoin.wayID, 'w1');
      assert.strictEqual(run.startJoin.nodeID, w1.nodes.at(-1));
      assert.strictEqual(run.endJoin.wayID, 'w2');
      assert.strictEqual(run.endJoin.nodeID, w2.nodes[0]);
    });

    it('where a new line detours away from an OSM way and back, the run joins mid-way', () => {
      enable([lineRule()]);
      osmWay(1, [[0, 0], [200, 0]], SIDEWALK);   // nodes only at x = 0 and x = 200

      const points = [[0, 1.5], [60, 1.5], [62, 20], [78, 20], [80, 1.5], [150, 1.5]];
      const result = conflation.getResult(ds, feature('a', points, SIDEWALK));
      assert.deepEqual(result.runs.map(r => r.status), ['matched', 'unmatched', 'matched']);

      const run = result.runs[1];
      for (const join of [run.startJoin, run.endJoin]) {
        assert.strictEqual(join.wayID, 'w1');
        assert.isUndefined(join.nodeID);   // no node nearby, so a new one will be added to w1
        assert.isBelow(Math.abs(joinLoc(join)[1] - ORIGIN[1]), 1e-7);   // on w1, at y = 0
      }
      // Beside the turn at x = 60. (Headings are measured over a window about one sample spacing long,
      // so near a sharp turn the boundary lands a little before the vertex.)
      assert.isBelow(meters(joinLoc(run.startJoin), loc(60, 0)), 0.5);
    });

    it('a run is trimmed to its join, so it never reaches past where it connects', () => {
      // An OSM sidewalk heading north-northeast from J = (60,0), with a node M 1.1 m along it.
      // u is its direction, and n the normal on the west side.
      const u = [1 / Math.sqrt(5), 2 / Math.sqrt(5)];
      const n = [-2 / Math.sqrt(5), 1 / Math.sqrt(5)];
      const along = (s, offset = 0) => [60 + s * u[0] + offset * n[0], s * u[1] + offset * n[1]];
      const way = osmWay(1, [along(0), along(1.1), along(33.5)], SIDEWALK);   // nodes J, M, K

      // A new sidewalk runs east, then turns to run beside the OSM one, 1 m to the west.
      // The turn is at s = -1, just before the OSM sidewalk starts at J.
      enable([lineRule()]);
      const a = feature('a', [[0, along(-1, 1)[1]], along(-1, 1), along(20, 1)], SIDEWALK);
      const result = conflation.getResult(ds, a);
      assert.deepEqual(result.runs.map(r => r.status), ['unmatched', 'matched']);

      const run = result.runs[0];
      assert.strictEqual(run.endJoin.nodeID, way.nodes[0]);   // snapped to J, where the OSM sidewalk starts
      // The run ends beside J, where the mapped stretch begins, and doesn't reach along beside it.
      assert.isBelow(meters(run.coords.at(-1), loc(...along(0, 1))), 0.2);
    });

    it('a short connector that meets a sidewalk at a right angle isn\'t that sidewalk', () => {
      // 2 m long: short, but long enough to have a heading. (Judged by distance alone, as lines under
      // `sameDist` once were, it vanished as soon as the sidewalk it connects to was accepted.)
      enable([lineRule()]);
      osmWay(1, [[0, 0], [100, 0]], SIDEWALK);
      const connector = conflation.getResult(ds, feature('c', [[50, 0], [50, 2]], SIDEWALK));
      assert.strictEqual(connector.status, 'unmatched');
      assert.deepEqual(connector.runs.map(r => r.status), ['unmatched']);
    });

    it('a stub, under a meter long, is judged by distance only, since its heading means nothing', () => {
      enable([lineRule()]);
      osmWay(1, [[0, 0], [100, 0]], SIDEWALK);

      // A 1 cm stub, perpendicular to the OSM sidewalk, at a junction 0.3 m from it.
      const stub = conflation.getResult(ds, feature('s', [[50, 0.3], [50, 0.31]], SIDEWALK));
      assert.strictEqual(stub.status, 'matched');
      assert.isUndefined(stub.runs[0].startJoin);

      // Stubs aren't thrown away: one with nothing nearby is still new.
      const far = conflation.getResult(ds, feature('f', [[50, 20], [50, 20.01]], SIDEWALK));
      assert.strictEqual(far.status, 'unmatched');
    });

    it('short misalignment at the end of a match is not reported as new', () => {
      enable([lineRule()]);
      osmWay(1, [[0, 0], [100, 0]], SIDEWALK);

      // The new sidewalk overshoots the OSM one by 2 m, less than sameDist.
      const result = conflation.getResult(ds, feature('a', [[0, 1.5], [102, 1.5]], SIDEWALK));
      assert.strictEqual(result.status, 'matched');
      assert.isFalse(result.partial);
    });

    it('a stretch that isn\'t mapped is measured between its boundaries, not between its samples', () => {
      enable([lineRule()]);
      osmWay(1, [[0, 0], [20, 0]], SIDEWALK);

      // The new sidewalk goes on 4.5 m past the end of the OSM one. Only its last two samples are past
      // that end, 2.8 m apart, but the stretch they stand for is 4.5 m of sidewalk that OSM doesn't have.
      const result = conflation.getResult(ds, feature('a', [[0, 1], [24.5, 1]], SIDEWALK));
      assert.deepEqual(result.runs.map(r => r.status), ['matched', 'unmatched']);
      const newRun = result.runs[1];
      assert.closeTo(meters(newRun.coords[0], newRun.coords.at(-1)), 4.5, 0.3);
      assert.strictEqual(newRun.startJoin?.wayID, 'w1');
      assert.notInclude(result.boxes.map(b => !!b.absorbed), true);

      // One sample past the end can stand for much less: here 1.5 m, which isn't worth a piece.
      const short = conflation.getResult(ds, feature('b', [[0, 1], [21.5, 1]], SIDEWALK));
      assert.deepEqual(short.runs.map(r => r.status), ['matched']);
      assert.isTrue(short.boxes.at(-1).absorbed);
    });

    it('scores a partial line by the share of its samples that are already mapped', () => {
      enable([lineRule()]);
      osmWay(1, [[0, 0], [60, 0]], SIDEWALK);

      const result = conflation.getResult(ds, feature('a', [[0, 1.5], [150, 1.5]], SIDEWALK));
      assert.isAbove(result.score, 0.3);
      assert.isBelow(result.score, 0.5);
      assert.isAbove(result.candidates[0].measures.overlap, 0.35);
      assert.isBelow(result.candidates[0].measures.overlap, 0.5);
    });
  });


  describe('accepting', () => {
    // The accept action looks the dataset up in the Rapid catalog, and needs a data mapping.
    function setupAccept() {
      ds.dictionary = new Rapid.RapidDataDictionary(context);
      ds.dictionary.transforms = [{ order: 0, function: 'copy', source: '*', target: '*' }];
      context.systems.rapid.catalog = new Map([[ds.id, ds]]);
    }

    // Accepts a datum the way the Rapid inspector does, and returns the new way.
    function accept(datum) {
      const action = Rapid.actionRapidAcceptFeature(datum, conflation.getJoins(ds, datum));
      editor.perform(action);
      editor.commit({ stringID:'accepted' });
      return editor.stable.graph.entity(action.getNewID());
    }

    it('a new run of a partly mapped line has its own data, carrying its joins', () => {
      enable([lineRule()]);
      osmWay(1, [[0, 0], [60, 0]], SIDEWALK);
      const a = feature('a', [[0, 1.5], [150, 1.5]], SIDEWALK);

      const result = conflation.getResult(ds, a);
      const [matchedRun, newRun] = result.runs;
      assert.instanceOf(newRun.datum, Rapid.GeoJSONData);
      assert.strictEqual(newRun.datum.dataID, Rapid.pieceID('test:a', newRun.range));
      assert.strictEqual(newRun.datum.props.sourceID, 'test:a');
      assert.strictEqual(context.systems.spatial.getData(newRun.datum.dataID), newRun.datum);
      assert.strictEqual(newRun.datum.props.datasetID, 'test');
      assert.deepEqual(newRun.datum.properties, SIDEWALK);
      assert.deepEqual(conflation.getJoins(ds, newRun.datum), { start: newRun.startJoin, end: newRun.endJoin });

      // The already-mapped run has its own data too, with no joins: when the dataset shows already-mapped
      // stretches, selecting one and pressing Add or Ignore acts on that stretch, not the whole line.
      assert.instanceOf(matchedRun.datum, Rapid.GeoJSONData);
      assert.strictEqual(matchedRun.datum.dataID, Rapid.pieceID('test:a', matchedRun.range));
      assert.isUndefined(conflation.getJoins(ds, matchedRun.datum));
      assert.isUndefined(conflation.getJoins(ds, a), 'the source line has no joins of its own');
    });

    it('accepting or ignoring an already-mapped stretch acts on that stretch only', () => {
      setupAccept();
      enable([lineRule()]);
      ds.conflation.showMatched = true;
      osmWay(1, [[0, 0], [60, 0]], SIDEWALK);
      const a = feature('a', [[0, 1.5], [150, 1.5]], SIDEWALK);
      const [matchedRun, newRun] = conflation.getResult(ds, a).runs;

      const way = accept(matchedRun.datum);
      const coords = editor.stable.graph.childNodes(way).map(node => node.loc);
      // (The stretch reaches a little past the existing sidewalk's end, within `sameDist` of it)
      assert.isBelow(meters(coords.at(-1), loc(60, 1.5)), 3, 'just the already-mapped stretch, not to x = 150');

      acted.set('test:a', [matchedRun.range]);   // what RapidSystem records for the accepted piece
      conflation.invalidate();
      const runs = conflation.getResult(ds, a).runs;
      const stillNew = runs.find(run => run.status === 'unmatched');
      assert.isOk(stillNew, 'the new stretch is still there to accept');
      assert.strictEqual(stillNew.range[1], 1);
      assert.isAbove(stillNew.range[0], newRun.range[0] - 0.01);
    });

    it('accepting the missing part of a sidewalk joins it to the part that exists', () => {
      setupAccept();
      enable([lineRule()]);
      const existing = osmWay(1, [[0, 0], [60, 0]], SIDEWALK);
      const a = feature('a', [[0, 1.5], [150, 1.5]], SIDEWALK);
      const newRun = conflation.getResult(ds, a).runs[1];

      const way = accept(newRun.datum);
      assert.strictEqual(way.first(), existing.nodes.at(-1));   // reuses the existing sidewalk's end node
      assert.deepEqual(way.tags, SIDEWALK);
      const lastNode = editor.stable.graph.entity(way.last());
      assert.isBelow(meters(lastNode.loc, loc(150, 1.5)), 0.01);

      // Now the whole line is already mapped.
      const after = conflation.getResult(ds, a);
      assert.strictEqual(after.status, 'matched');
      assert.isFalse(after.partial);
    });

    it('where there is no node to reuse, the join adds one to the existing way', () => {
      setupAccept();
      enable([lineRule()]);
      osmWay(1, [[0, 0], [200, 0]], SIDEWALK);   // nodes only at x = 0 and x = 200

      const points = [[0, 1.5], [60, 1.5], [62, 20], [78, 20], [80, 1.5], [150, 1.5]];
      const a = feature('a', points, SIDEWALK);
      const detour = conflation.getResult(ds, a).runs[1];
      assert.isOk(detour.startJoin.edge);

      const way = accept(detour.datum);
      const existing = editor.stable.graph.entity('w1');
      assert.lengthOf(existing.nodes, 4);   // two new nodes on the existing sidewalk
      assert.include(existing.nodes, way.first());
      assert.include(existing.nodes, way.last());
      assert.isBelow(meters(editor.stable.graph.entity(way.first()).loc, loc(60, 0)), 0.5);   // beside the turn
    });

    it('a crossing joins the sidewalks at both of its ends', () => {
      setupAccept();
      enable([lineRule()]);
      osmWay(1, [[0, 0], [100, 0]], SIDEWALK);
      osmWay(2, [[0, 20], [100, 20]], SIDEWALK);
      const x = feature('x', [[50, 0.5], [50, 19.5]], CROSSING);

      const result = conflation.getResult(ds, x);
      assert.strictEqual(result.status, 'unmatched');
      assert.lengthOf(result.runs, 1);
      assert.strictEqual(result.runs[0].startJoin.wayID, 'w1');
      assert.strictEqual(result.runs[0].endJoin.wayID, 'w2');

      // The whole line, trimmed to its joins: its own data, which the layer draws and the user selects
      const run = result.runs[0];
      assert.instanceOf(run.datum, Rapid.GeoJSONData);
      assert.strictEqual(run.datum.dataID, Rapid.pieceID('test:x', [0, 1]));
      const way = accept(run.datum);
      const graph = editor.stable.graph;
      assert.include(graph.entity('w1').nodes, way.first());
      assert.include(graph.entity('w2').nodes, way.last());
      assert.isBelow(meters(graph.entity(way.first()).loc, loc(50, 0)), 0.01);
      assert.isBelow(meters(graph.entity(way.last()).loc, loc(50, 20)), 0.01);
    });

    it('a whole line is accepted as trimmed to its joins, without the bits that overshoot them', () => {
      setupAccept();
      enable([lineRule()]);
      osmWay(1, [[0, 0], [100, 0]], SIDEWALK);
      osmWay(2, [[0, 20], [100, 20]], SIDEWALK);
      // Drawn curb to curb, past both sidewalks, with a vertex 1 m past each
      const x = feature('x', [[50, -2.5], [50, -1], [50, 21], [50, 22.5]], CROSSING);

      const run = conflation.getResult(ds, x).runs[0];
      const way = accept(run.datum);
      const ys = editor.stable.graph.childNodes(way).map(node => Rapid.sdk.geoLatToMeters(node.loc[1] - ORIGIN[1]));
      assert.lengthOf(ys, 2, 'no vertices past the sidewalks');
      assert.isBelow(Math.abs(ys[0]), 0.01);
      assert.isBelow(Math.abs(ys[1] - 20), 0.01);
    });

    it('a run whose ends both join the same node isn\'t closed into a loop', () => {
      setupAccept();
      enable([lineRule()]);
      osmWay(1, [[0, 0], [60.5, 0], [200, 0]], SIDEWALK);
      // A narrow detour whose two legs are 1 m apart, either side of node n1-1
      const a = feature('a', [[0, 1.5], [60, 1.5], [60, 15], [61, 15], [61, 1.5], [150, 1.5]], SIDEWALK);
      const detour = conflation.getResult(ds, a).runs.find(run => run.status === 'unmatched');
      assert.strictEqual(detour.startJoin?.nodeID, 'n1-1');
      assert.strictEqual(detour.endJoin?.nodeID, 'n1-1');

      const way = accept(detour.datum);
      assert.isFalse(way.isClosed());
      assert.include(way.nodes, 'n1-1');   // one end joins
    });

    it('a sample where the line turns a sharp corner matches a way that turns the same corner', () => {
      // An OSM sidewalk around a corner, and a new one 1 m inside it. The sample on the new line's
      // corner looks across both of its legs, and finds the OSM sidewalk's.
      enable([lineRule()]);
      osmWay(1, [[0, 0], [30, 0], [30, 30]], SIDEWALK);
      const a = feature('a', [[0, 1], [29, 1], [29, 30]], SIDEWALK);
      const result = conflation.getResult(ds, a);
      const fromCorner = b => meters(Rapid.sdk.projWorldToWgs84(b.coord), loc(29, 1));
      const corner = result.boxes.reduce((best, b) => (fromCorner(b) < fromCorner(best) ? b : best));
      assert.isBelow(fromCorner(corner), 0.5, 'a sample at the corner');
      assert.strictEqual(corner.status, 'matched');
      assert.isNotOk(corner.absorbed);
    });

    it('a line that ends in a short hook looks across the hook at its tip, not across a diagonal', () => {
      // Like ODOT sidewalks `7350_1` and `9455_1` in Albany: the line runs beside one OSM sidewalk, then
      // turns the corner and ends 1.7 m on, beside the sidewalk of the cross street. (Its direction at
      // the tip was once measured over the last 3 m, around the corner: a diagonal, 37° off the hook.
      // Its last sample looked across that, and failed the angle test.)
      enable([lineRule()]);
      osmWay(1, [[-60, 0], [0, 0]], SIDEWALK);
      const w2 = new Rapid.OsmWay(context, { id: 'w2', nodes: ['n1-1', 'n2-1'], tags: SIDEWALK });
      editor.merge([new Rapid.OsmNode(context, { id: 'n2-1', loc: loc(0, -30) }), w2]);

      const result = conflation.getResult(ds, feature('a', [[-60, 1], [1, 1], [1, -0.7]], SIDEWALK));
      const tip = result.boxes.at(-1);
      assert.strictEqual(tip.status, 'matched');
      assert.isNotOk(tip.absorbed);
      assert.include(tip.wayIDs, 'w2');
      assert.lengthOf(tip.headings, 1);
      assert.closeTo(Math.abs(Math.cos(tip.headings[0])), 0, 1e-6);   // north or south: along the hook
      assert.deepEqual(result.runs.map(r => r.status), ['matched']);
    });

    it('where a line is bendy, a target may be further off the direction of the segment a sample is on', () => {
      // Like ODOT sidewalk `4634_1` in Albany: the line comes into a straight OSM sidewalk at 35°, over
      // its first 3.3 m, then runs beside it. The sample at 2.9 m is still on that first segment, 35°
      // off the sidewalk, but the line bends right there, and the segment isn't where it's going.
      // (With one limit everywhere, its first 3.3 m were offered as a new piece of a mapped sidewalk.)
      enable([lineRule()]);
      osmWay(1, [[0, -10], [0, 60]], SIDEWALK);
      const a = conflation.getResult(ds, feature('a', [[-2.89, 0], [-1, 2.7], [-1, 60]], SIDEWALK));
      assert.deepEqual(a.runs.map(r => r.status), ['matched']);
      assert.strictEqual(a.boxes[1].status, 'matched');
      assert.isNotOk(a.boxes[1].absorbed);

      // The same segment, on a line that doesn't bend, is 35° off, and new. (A parallel 5 m off keeps
      // the rest of this line from matching anything.)
      const b = conflation.getResult(ds, feature('b', [[-2.89, 0], [-1, 2.7], [0.89, 5.4], [6, 12.7]], SIDEWALK));
      assert.strictEqual(b.boxes[1].status, 'unmatched');
    });

    it('a bendy line still doesn\'t match a way that runs across it', () => {
      // The line turns by 40° at (0, 0). An OSM footway passes 1 m from that corner, 70° off both legs.
      // The wider limit where the line bends is 60°, not anything at all.
      enable([lineRule()]);
      osmWay(1, [[3.92, -8.4], [-2.92, 10.4]], SIDEWALK);
      const result = conflation.getResult(ds, feature('a', [[-30, 0], [0, 0], [23, 19.3]], SIDEWALK));
      assert.notInclude(result.boxes.map(b => b.status), 'matched');
      assert.deepEqual(result.runs.map(r => r.status), ['unmatched']);
    });

    it('a line that ends where it meets a way at a T keeps the angle test there', () => {
      // A new sidewalk comes up from the south and ends 1 m short of an OSM sidewalk crossing its end.
      // The end is where lines meet other ways, so it must not count as the same as the one it meets.
      enable([lineRule()]);
      osmWay(1, [[-20, 0], [20, 0]], SIDEWALK);
      const a = feature('a', [[0, -30], [0, -1]], SIDEWALK);
      const result = conflation.getResult(ds, a);
      assert.strictEqual(result.boxes.at(-1).status, 'unmatched');
      assert.deepEqual(result.runs.map(r => r.status), ['unmatched']);
    });

    it('a line whose first sample alone matches has no zero-length run, and still joins there', () => {
      enable([lineRule()]);
      osmWay(1, [[-50, 0], [0, 0]], SIDEWALK);
      // Only the line's first point is within 3 m of the OSM sidewalk, and only just (in world
      // coordinates), so the boundary between the matched and new stretches is found right at the start.
      const a = feature('a', [[0, 2.989], [150, 2.989]], SIDEWALK);
      const runs = conflation.getResult(ds, a).runs;

      for (const run of runs) {
        assert.isAbove(run.range[1], run.range[0]);
        assert.isOk(Rapid.parsePieceID(run.datum.dataID), run.datum.dataID);
      }
      const newRun = runs.find(run => run.status === 'unmatched');
      assert.strictEqual(newRun.range[0], 0);
      assert.strictEqual(newRun.startJoin?.nodeID, 'n1-1');   // where the OSM sidewalk ends
    });

    it('a detour that leaves a node and comes back to it is trimmed at its own ends, not to a stub', () => {
      setupAccept();
      enable([lineRule()]);
      osmWay(1, [[0, 0], [60.5, 0], [200, 0]], SIDEWALK);
      // Legs at x = 60.2 and x = 61, either side of node n1-1: the first leg is nearer to the node,
      // so the end of the run (on the second leg) must not be cut back to it.
      const a = feature('a', [[0, 1.5], [60.2, 1.5], [60.2, 15], [61, 15], [61, 1.5], [150, 1.5]], SIDEWALK);
      const detour = conflation.getResult(ds, a).runs.find(run => run.status === 'unmatched');
      assert.strictEqual(detour.startJoin?.nodeID, 'n1-1');
      assert.strictEqual(detour.endJoin?.nodeID, 'n1-1');

      // Both legs are kept: it goes up one and down the other.
      const length = detour.coords.slice(1).reduce((sum, c, i) => sum + meters(detour.coords[i], c), 0);
      assert.isAbove(length, 25);
      assert.isBelow(meters(detour.coords[0], loc(60.2, 1.5)), 1.5);
      assert.isBelow(meters(detour.coords.at(-1), loc(61, 1.5)), 1.5);

      const way = accept(detour.datum);
      assert.isAbove(way.nodes.length, 3);
    });

    it('a join whose segment moved since it was found doesn\'t add a node there', () => {
      setupAccept();
      enable([lineRule()]);
      osmWay(1, [[0, 0], [200, 0]], SIDEWALK);   // nodes only at x = 0 and x = 200
      const points = [[0, 1.5], [60, 1.5], [62, 20], [78, 20], [80, 1.5], [150, 1.5]];
      const detour = conflation.getResult(ds, feature('a', points, SIDEWALK)).runs[1];   // held by the inspector
      assert.isOk(detour.startJoin.edge);

      // The sidewalk's far end moves, so the segment no longer passes where the join was found
      editor.perform(Rapid.actionMoveNode('n1-1', loc(200, 60)));
      editor.commit({ stringID: 'moved' });

      const way = accept(detour.datum);
      const existing = editor.stable.graph.entity('w1');
      assert.deepEqual(existing.nodes, ['n1-0', 'n1-1'], 'no node added to the sidewalk');
      assert.notInclude(existing.nodes, way.first());
    });

    it('a join to a node that moved since it was found doesn\'t use that node', () => {
      setupAccept();
      enable([lineRule()]);
      osmWay(1, [[0, 0], [60, 0]], SIDEWALK);
      const newRun = conflation.getResult(ds, feature('a', [[0, 1.5], [150, 1.5]], SIDEWALK)).runs[1];   // held by the inspector
      assert.strictEqual(newRun.startJoin?.nodeID, 'n1-1');

      // The sidewalk's end node moves away, so it's no longer where the run would join it
      editor.perform(Rapid.actionMoveNode('n1-1', loc(60, 40)));
      editor.commit({ stringID: 'moved' });

      const way = accept(newRun.datum);
      assert.notInclude(way.nodes, 'n1-1');
      assert.deepEqual(editor.stable.graph.entity('w1').nodes, ['n1-0', 'n1-1'], 'nothing added to the sidewalk');
      assert.isBelow(meters(editor.stable.graph.entity(way.first()).loc, loc(60, 0)), 3);   // its end stays put
    });

    it('a join whose segment was split goes into the closest segment now, not the first one nearby', () => {
      setupAccept();
      enable([lineRule()]);
      // A hairpin: out along y = 0, back along y = 0.4. Both sides are within 0.5 m of the join.
      osmWay(1, [[0, 0], [100, 0], [100, 0.4], [0, 0.4]], SIDEWALK);

      // A run held by the inspector, whose start joins the return side at (50, 0.3). The segment it
      // recorded is gone (e.g. the other end's join split it first), so a segment is found again.
      const geojson = { type: 'Feature', properties: SIDEWALK, geometry: { type: 'LineString', coordinates: [loc(50, 0.3), loc(50, 20)] } };
      const run = new Rapid.GeoJSONData(context, {
        id: 'a@0-1', spatialID: 'test.pieces', datasetID: 'test', sourceID: 'test:a', geojson: geojson,
        startJoin: { wayID: 'w1', coord: Rapid.sdk.projWgs84ToWorld(loc(50, 0.3)), edge: ['n1-0', 'n1-3'] }
      });

      const way = accept(run);
      const nodes = editor.stable.graph.entity('w1').nodes;
      const i = nodes.indexOf(way.first());
      assert.isAbove(i, -1, 'the run joins the hairpin');
      assert.deepEqual([nodes[i - 1], nodes[i + 1]], ['n1-2', 'n1-3'], 'on the return side, 0.1 m away, not the way out, 0.3 m away');
    });

    it('a way that dead-ends near a line isn\'t beside it, so a line that continues it isn\'t cut', () => {
      // Like accepting the pieces of an ODOT sidewalk one after another in Albany: the piece just
      // accepted is an OSM way now, ending where the next piece begins. The next piece's first meters
      // are within 3 m of that end, but the way doesn't go on beside them.
      enable([lineRule()]);
      const w1 = osmWay(1, [[-30, 0], [0, 0]], SIDEWALK);
      const a = feature('a', [[0, 0], [9.5, 0]], SIDEWALK);
      const result = conflation.getResult(ds, a);
      assert.deepEqual(result.runs.map(r => r.status), ['unmatched']);
      assert.deepEqual(result.runs[0].range, [0, 1]);
      assert.strictEqual(result.runs[0].startJoin?.nodeID, w1.nodes.at(-1));   // joined where it ends
    });

    it('a short line that only touches the end of a way isn\'t beside it, so it doesn\'t disappear', () => {
      // Like ODOT sidewalk `15586_1` in Albany, 4.7 m long, after the piece before it was accepted: its
      // first sample is on that way's end node, 0 m away. If that counted, the 2.35 m left over would be
      // too short to be new, and the whole line would come out already mapped.
      enable([lineRule()]);
      const w1 = osmWay(1, [[-30, 0], [0, 0]], SIDEWALK);
      const a = feature('a', [[0, 0], [4.7, 0]], SIDEWALK);
      const result = conflation.getResult(ds, a);
      assert.deepEqual(result.runs.map(r => r.status), ['unmatched']);
      assert.deepEqual(result.runs[0].range, [0, 1]);
      assert.isBelow(meters(result.runs[0].coords[0], loc(0, 0)), 0.001);   // starts where the line does
      assert.strictEqual(result.runs[0].startJoin?.nodeID, w1.nodes.at(-1));
    });

    it('…also with real coordinates, where a point on the end node projects a hair off it', () => {
      // ODOT `16979_1` in Albany, accepted (an OSM way now), and `15586_1`, which begins at its end.
      // World coordinates are large, so the point on the node doesn't project exactly onto it.
      enable([lineRule()]);
      const wayLocs = [[-123.0988773, 44.6252385], [-123.098867, 44.6252421], [-123.0988571, 44.6252463],
        [-123.0988478, 44.6252511], [-123.098839, 44.6252564], [-123.0988309, 44.6252622],
        [-123.0988234, 44.6252684], [-123.0988182, 44.6252737]];
      const nodes = wayLocs.map((l, i) => new Rapid.OsmNode(context, { id: `n9-${i}`, loc: l }));
      editor.merge([...nodes, new Rapid.OsmWay(context, { id: 'w9', nodes: nodes.map(n => n.id), tags: SIDEWALK })]);

      const lineLocs = [[-123.0988182, 44.6252737], [-123.0988167, 44.6252751], [-123.0988121, 44.6252798],
        [-123.0988078, 44.6252846], [-123.098804, 44.6252896], [-123.0988006, 44.6252948],
        [-123.0987976, 44.6253001], [-123.098795, 44.6253055], [-123.0987929, 44.625311], [-123.0987928, 44.6253112]];
      const geojson = { type: 'Feature', id: 'b', properties: SIDEWALK, geometry: { type: 'LineString', coordinates: lineLocs } };
      const b = new Rapid.GeoJSONData(context, { id: 'b', spatialID: 'test', datasetID: 'test', geojson: geojson });

      const result = conflation.getResult(ds, b);
      assert.deepEqual(result.runs.map(r => r.status), ['unmatched']);
      assert.strictEqual(result.runs[0].startJoin?.nodeID, 'n9-7');
    });

    it('a way that ends at a junction doesn\'t reach past its end either, so the piece after it stays', () => {
      // Like ODOT `16976_1` in Albany (3.2 m): the piece before it was accepted and snapped onto an OSM
      // junction node, so its way doesn't end at a dead end. This piece goes straight on from there.
      enable([lineRule()]);
      osmWay(1, [[-30, 0], [0, 0]], SIDEWALK);
      const w2 = new Rapid.OsmWay(context, { id: 'w2', nodes: ['n1-1', 'n2-1'], tags: SIDEWALK });   // off to the side
      editor.merge([new Rapid.OsmNode(context, { id: 'n2-1', loc: loc(0, -30) }), w2]);

      const a = feature('a', [[0.4, 0.2], [3.6, 0.2]], SIDEWALK);
      const result = conflation.getResult(ds, a);
      assert.deepEqual(result.runs.map(r => r.status), ['unmatched']);
      assert.deepEqual(result.runs[0].range, [0, 1]);
      assert.strictEqual(result.runs[0].startJoin?.nodeID, 'n1-1');   // it joins the junction
    });

    it('a line lying along a sidewalk that is split into two ways matches across the split', () => {
      // One sample lands right on the node the two ways share. It's in the middle of the line, which
      // runs along both ways, so it's beside them, not past their ends.
      enable([lineRule()]);
      osmWay(1, [[-30, 0], [0, 0]], SIDEWALK);
      const w2 = new Rapid.OsmWay(context, { id: 'w2', nodes: ['n1-1', 'n2-1'], tags: SIDEWALK });
      editor.merge([new Rapid.OsmNode(context, { id: 'n2-1', loc: loc(30, 0) }), w2]);

      const a = feature('a', [[-20, 0], [20, 0]], SIDEWALK);
      const result = conflation.getResult(ds, a);
      assert.deepEqual(result.runs.map(r => r.status), ['matched']);
      assert.isTrue(result.boxes.every(b => b.status === 'matched'));
    });

    it('where two OSM ways meet at a corner, a line around the outside of it still matches', () => {
      // Each way ends at the corner, but the corner node is shared, so the sidewalk goes on around it.
      enable([lineRule()]);
      osmWay(1, [[-30, 0], [0, 0]], SIDEWALK);
      const w2 = new Rapid.OsmWay(context, { id: 'w2', nodes: ['n1-1', 'n2-1'], tags: SIDEWALK });
      editor.merge([new Rapid.OsmNode(context, { id: 'n2-1', loc: loc(0, 30) }), w2]);
      const a = feature('a', [[-30, -1], [1, -1], [1, 30]], SIDEWALK);
      const result = conflation.getResult(ds, a);
      assert.deepEqual(result.runs.map(r => r.status), ['matched']);
      assert.notInclude(result.boxes.map(b => b.status), 'unmatched');
    });

    it('a way that\'s only ahead of a line\'s end isn\'t beside it, even a corner in the middle of the way', () => {
      // Like ODOT sidewalk `12021_1` in Albany: it ends 1.5 m short of a corner of an OSM footway, which
      // goes straight on from there, and turns off to the side. The corner is a node in the middle of
      // the way, not one of its ends. All of that way is ahead of the line, and none is beside it.
      // (Tested all around, the line's last 1.5 m were within 3 m of the corner, and already mapped.)
      enable([lineRule()]);
      const w1 = osmWay(1, [[0, -25], [0, 0], [10, 6]], SIDEWALK);
      const a = feature('a', [[0.2, 58], [0.2, 1.5]], SIDEWALK);
      const result = conflation.getResult(ds, a);
      assert.deepEqual(result.runs.map(r => r.status), ['unmatched']);
      assert.deepEqual(result.runs[0].range, [0, 1]);
      assert.notInclude(result.boxes.map(b => b.status), 'matched');
      assert.strictEqual(result.runs[0].endJoin?.nodeID, w1.nodes[1]);   // its end joins the corner
      assert.isUndefined(result.runs[0].cutOffEnd);
    });

    it('a mapped stretch begins beside where the way does, not where the line comes within reach of it', () => {
      // An OSM sidewalk begins at x = 0. A new one runs along it, 1 m to the side, from 20 m before.
      // It's new up to x = 0, and joins the way's first node.
      enable([lineRule()]);
      const w1 = osmWay(1, [[0, 0], [40, 0]], SIDEWALK);
      const result = conflation.getResult(ds, feature('a', [[-20, 1], [40, 1]], SIDEWALK));
      assert.deepEqual(result.runs.map(r => r.status), ['unmatched', 'matched']);
      assert.isBelow(meters(result.runs[0].coords.at(-1), loc(0, 1)), 0.2);
      assert.strictEqual(result.runs[0].endJoin?.nodeID, w1.nodes[0]);
    });

    it('says which way each sample looked, and which ends of the line looked for a join', () => {
      enable([lineRule()]);
      osmWay(1, [[0, 0], [40, 0]], SIDEWALK);

      // A straight line heading east: every sample looks across it, to the north and south.
      const straight = conflation.getResult(ds, feature('a', [[-20, 1], [40, 1]], SIDEWALK));
      for (const box of straight.boxes) {
        assert.lengthOf(box.headings, 1);
        assert.closeTo(Math.abs(Math.sin(box.headings[0])), 0, 1e-6);   // east or west, in world coordinates
      }
      // Its start is new, and looked for a join. Its end is already mapped.
      assert.lengthOf(straight.joinSearches, 1);
      assert.isBelow(meters(Rapid.sdk.projWorldToWgs84(straight.joinSearches[0]), loc(-20, 1)), 0.001);

      // At a sharp turn, the sample at the corner looks across both legs too.
      const bent = conflation.getResult(ds, feature('b', [[60, 21], [89, 21], [89, 50]], SIDEWALK));
      assert.isAbove(Math.max(...bent.boxes.map(box => box.headings.length)), 1);
      assert.lengthOf(bent.joinSearches, 2);

      // A stub has no heading, so it looks all around.
      const stub = conflation.getResult(ds, feature('s', [[50, 0.3], [50, 0.31]], SIDEWALK));
      assert.isTrue(stub.boxes.every(box => box.headings.length === 0));
    });

    it('a line end joins a junction of OSM ways in reach, even where another way is closer', () => {
      // An OSM sidewalk meets a crossing at J = (0, 0). A new sidewalk heads north from (2, 1): the
      // crossing is 1 m from its end, and J 2.2 m. Like an ODOT sidewalk in Albany.
      enable([lineRule()]);
      osmWay(1, [[-20, 0], [0, 0]], SIDEWALK);
      const crossing = new Rapid.OsmWay(context, { id: 'w2', nodes: ['n1-1', 'n2-1'], tags: CROSSING });
      editor.merge([new Rapid.OsmNode(context, { id: 'n2-1', loc: loc(20, 0) }), crossing]);

      const a = feature('a', [[2, 1], [2, 30]], SIDEWALK);
      const join = conflation.getResult(ds, a).runs[0].startJoin;
      assert.strictEqual(join?.nodeID, 'n1-1');   // J, not a new node on the crossing
      assert.isBelow(meters(joinLoc(join), loc(0, 0)), 0.01);
    });

    it('a line end doesn\'t prefer a node in just one way, which isn\'t a junction', () => {
      enable([lineRule()]);
      osmWay(1, [[-20, 0], [0, 0], [20, 0]], SIDEWALK);   // a vertex at (0, 0), in this way only
      const a = feature('a', [[2, 1], [2, 30]], SIDEWALK);
      const join = conflation.getResult(ds, a).runs[0].startJoin;
      assert.isUndefined(join?.nodeID);
      assert.isBelow(meters(joinLoc(join), loc(2, 0)), 0.01);   // straight across, onto the way
    });

    it('a line end joins the node it is heading for, before a junction further off to the side', () => {
      // Like ODOT sidewalk `6011_1` in Albany. An OSM sidewalk comes down to a corner vertex V, then
      // turns to the kerb K, where two crossings start. A new sidewalk arrives heading west and ends
      // 1.2 m short of V. K is a junction, in reach too, but further, and off to the side.
      enable([lineRule()]);
      const w1 = osmWay(1, [[-1, 30], [-1, 0.7], [-2.2, -1.3]], SIDEWALK);   // V = (-1, 0.7), K = (-2.2, -1.3)
      const crossing = new Rapid.OsmWay(context, { id: 'w2', nodes: ['n1-2', 'n2-1'], tags: CROSSING });
      editor.merge([new Rapid.OsmNode(context, { id: 'n2-1', loc: loc(-10, -2.5) }), crossing]);

      const a = feature('a', [[60, 0], [0, 0]], SIDEWALK);
      const join = conflation.getResult(ds, a).runs[0].endJoin;
      assert.strictEqual(join?.nodeID, w1.nodes[1]);   // V

      // Without V, the kerb is the place to join.
      const b = feature('b', [[60, -3], [0, -3]], SIDEWALK);   // 2.8 m from K, and more than 3 m from V
      assert.strictEqual(conflation.getResult(ds, b).runs[0].endJoin?.nodeID, w1.nodes[2]);   // K
    });

    it('a line end isn\'t bent to the side to reach a vertex, when it ends on the way already', () => {
      // The line ends 10 cm from an OSM sidewalk, which has a vertex 2 m along. That vertex is in
      // reach, and it's an existing node, but joining it would pull the end 2 m sideways.
      enable([lineRule()]);
      osmWay(1, [[-20, 0], [2, 0], [20, 0]], SIDEWALK);
      const a = feature('a', [[0, 30], [0, 0.1]], SIDEWALK);
      const join = conflation.getResult(ds, a).runs[0].endJoin;
      assert.isUndefined(join?.nodeID);
      assert.isBelow(meters(joinLoc(join), loc(0, 0)), 0.01);

      // A vertex that's about as near as the way itself is used, not a new node beside it.
      const b = feature('b', [[1.5, 30], [1.5, 0.1]], SIDEWALK);
      assert.strictEqual(conflation.getResult(ds, b).runs[0].endJoin?.nodeID, 'n1-1');
    });

    it('a line end joins the end of a way it touches, before a junction further on', () => {
      // An accepted piece `w3` ends at (2, 1), where the next piece begins. J = (0, 0), a junction of
      // other ways, is 2.2 m away. Joining J would leave `w3` with a loose end beside the new way.
      enable([lineRule()]);
      osmWay(1, [[-20, 0], [0, 0]], SIDEWALK);
      const crossing = new Rapid.OsmWay(context, { id: 'w2', nodes: ['n1-1', 'n2-1'], tags: CROSSING });
      editor.merge([new Rapid.OsmNode(context, { id: 'n2-1', loc: loc(20, 0) }), crossing]);
      osmWay(3, [[2, -30], [2, 1]], SIDEWALK);

      const a = feature('a', [[2, 1], [2, 30]], SIDEWALK);
      const join = conflation.getResult(ds, a).runs[0].startJoin;
      assert.strictEqual(join?.nodeID, 'n3-1');
    });

    it('a short connector that passes a junction, with both ends in reach of it, is that junction', () => {
      // Like ODOT sidewalk `6000_1` in Albany (4.7 m): where OSM has a corner as one junction node J,
      // this dataset has a short connector that passes 0.65 m from J, 1.9 m and 2.8 m from its ends.
      // Both ends would join J, with nothing of the line left between the joins.
      enable([lineRule()]);
      osmWay(1, [[-14.42, 14.24], [1.18, 1.45]], SIDEWALK);
      const crossing = new Rapid.OsmWay(context, { id: 'w2', nodes: ['n1-1', 'n2-1'], tags: CROSSING });
      editor.merge([new Rapid.OsmNode(context, { id: 'n2-1', loc: loc(14.45, 3.89) }), crossing]);

      const a = feature('a', [[0, 0], [0.55, 0.24], [1.87, 1.12], [3.6, 2.91]], SIDEWALK);
      const result = conflation.getResult(ds, a);
      assert.strictEqual(result.status, 'matched');
      assert.deepEqual(result.runs.map(r => r.status), ['matched']);
      assert.strictEqual(result.score, 1);

      // A longer line that leaves the junction's reach and comes back is a loop, and new.
      const loop = feature('l', [[0, 0], [0, -20], [3.6, -20], [3.6, 2.91]], SIDEWALK);
      const run = conflation.getResult(ds, loop).runs[0];
      assert.strictEqual(run.status, 'unmatched');
      assert.strictEqual(run.startJoin?.nodeID, 'n1-1');
      assert.strictEqual(run.endJoin?.nodeID, 'n1-1');
    });

    it('a short line whose ends would join the two nodes of one segment is that segment', () => {
      // Like ODOT sidewalk `12262_1` in Albany (3.3 m): a diagonal beside 2.6 m of OSM sidewalk between
      // two junctions, at too much of an angle to match it. Each end is in reach of the junction ahead
      // of it. Accepted with both joins, it was a second way between the same two nodes.
      enable([lineRule()]);
      osmWay(1, [[-30, 0], [0, 0], [2.6, 0], [30, 0]], SIDEWALK);
      for (const [id, nodeID, to] of [['w2', 'n1-1', [0, -20]], ['w3', 'n1-2', [2.6, 20]]]) {   // a crossing at each node
        const far = new Rapid.OsmNode(context, { id: `${id}-far`, loc: loc(...to) });
        editor.merge([far, new Rapid.OsmWay(context, { id: id, nodes: [nodeID, far.id], tags: CROSSING })]);
      }

      const a = conflation.getResult(ds, feature('a', [[-0.4, -1.1], [2.2, 1.0]], SIDEWALK));
      assert.strictEqual(a.status, 'matched');
      assert.deepEqual(a.runs.map(r => r.status), ['matched']);
      assert.strictEqual(a.candidates[0]?.entityID, 'w1');

      // With one end at its node, the line leaves from there, and is new: it keeps that join only.
      const b = conflation.getResult(ds, feature('b', [[0.1, -0.3], [2.2, 1.6]], SIDEWALK));
      assert.deepEqual(b.runs.map(r => r.status), ['unmatched']);
      assert.strictEqual(b.runs[0].startJoin?.nodeID, 'n1-1');
      assert.isUndefined(b.runs[0].endJoin);

      // A longer line between the same two nodes goes somewhere else in between, and is new with both joins.
      const c = conflation.getResult(ds, feature('c', [[-0.4, -1.1], [-8, -9], [2.2, 1.0]], SIDEWALK));
      assert.deepEqual(c.runs.map(r => r.status), ['unmatched']);
      assert.strictEqual(c.runs[0].startJoin?.nodeID, 'n1-1');
      assert.strictEqual(c.runs[0].endJoin?.nodeID, 'n1-2');
    });

    describe('where a run is cut', () => {
      // A corner like the one ODOT sidewalk `5995_1` turns in Albany. Positions are from the node
      // where an OSM sidewalk (going west) meets a crossing (going east). The new sidewalk begins
      // just south of that node, runs east for 3 m beside the first meters of the crossing, then
      // turns south. Its first 3 m are already mapped, and the rest is cut there, beside the crossing.
      const CORNER = [[-1.3, -1.2], [1.45, -2.05], [10.6, -64]];
      function corner(isOnStreet = false) {
        const nodes = [
          new Rapid.OsmNode(context, { id: 'n-west', loc: loc(-40, -6) }),
          new Rapid.OsmNode(context, { id: 'n-junction', loc: loc(0, 0) }),
          new Rapid.OsmNode(context, { id: 'n-mid', loc: loc(8.5, 1.3) }),
          new Rapid.OsmNode(context, { id: 'n-east', loc: loc(20, 3) })
        ];
        const ways = [
          new Rapid.OsmWay(context, { id: 'w-sidewalk', nodes: ['n-west', 'n-junction'], tags: SIDEWALK }),
          new Rapid.OsmWay(context, { id: 'w-crossing', nodes: ['n-junction', 'n-mid', 'n-east'], tags: CROSSING })
        ];
        if (isOnStreet) {
          // The sidewalk stops just short of the crossing, and the crossing's first node is on a street.
          nodes.push(
            new Rapid.OsmNode(context, { id: 'n-stop', loc: loc(-0.3, -0.2) }),
            new Rapid.OsmNode(context, { id: 'n-north', loc: loc(0, 30) }),
            new Rapid.OsmNode(context, { id: 'n-south', loc: loc(0, -30) })
          );
          ways[0] = new Rapid.OsmWay(context, { id: 'w-sidewalk', nodes: ['n-west', 'n-stop'], tags: SIDEWALK });
          ways.push(new Rapid.OsmWay(context, { id: 'w-street', nodes: ['n-north', 'n-junction', 'n-south'], tags: RESIDENTIAL }));
        }
        editor.merge([...nodes, ...ways]);
      }

      it('a run joins a junction of the way it was cut at, if one is in reach, before making a new node', () => {
        enable([lineRule()]);
        corner();
        const result = conflation.getResult(ds, feature('a', CORNER, SIDEWALK));
        assert.deepEqual(result.runs.map(r => r.status), ['matched', 'unmatched']);

        // Straight across from the cut is a point on the crossing 1.2 m from the junction: too far to snap.
        const run = result.runs[1];
        assert.isBelow(meters(run.coords[0], loc(1.45, -2.05)), 0.3, 'cut where the line turns');
        assert.strictEqual(run.startJoin.nodeID, 'n-junction');
        assert.strictEqual(run.startJoin.wayID, 'w-crossing');

        // The cut looked around for it, and the debug layer draws that.
        assert.isTrue(result.joinSearches.some(coord => meters(Rapid.sdk.projWorldToWgs84(coord), run.coords[0]) < 0.3));
      });

      it('a node that the way shares with a street is not a junction to join', () => {
        enable([lineRule()]);
        corner(true);
        const result = conflation.getResult(ds, feature('a', CORNER, SIDEWALK));
        assert.deepEqual(result.runs.map(r => r.status), ['matched', 'unmatched']);
        const run = result.runs[1];
        assert.strictEqual(run.startJoin.wayID, 'w-crossing');
        assert.isUndefined(run.startJoin.nodeID, 'a new node, straight across');
      });

      it('a junction behind the cut, back along the run, is not joined', () => {
        // The line runs east beside a sidewalk, then turns off to the north-east. Where it's cut,
        // the sidewalk has a junction 2 m further east: beside the new run, not ahead of it.
        enable([lineRule()]);
        editor.merge([
          new Rapid.OsmNode(context, { id: 'n-a', loc: loc(-50, 0) }),
          new Rapid.OsmNode(context, { id: 'n-b', loc: loc(2, 0) }),
          new Rapid.OsmNode(context, { id: 'n-c', loc: loc(40, 0) }),
          new Rapid.OsmNode(context, { id: 'n-d', loc: loc(2, -30) }),
          new Rapid.OsmWay(context, { id: 'w-sidewalk', nodes: ['n-a', 'n-b', 'n-c'], tags: SIDEWALK }),
          new Rapid.OsmWay(context, { id: 'w-other', nodes: ['n-b', 'n-d'], tags: SIDEWALK })
        ]);
        const result = conflation.getResult(ds, feature('a', [[-40, 1.5], [0, 1.5], [20, 36]], SIDEWALK));
        const run = result.runs.find(r => r.status === 'unmatched');
        assert.isBelow(meters(run.coords[0], loc(0, 1.5)), 1, 'cut where the line turns off');
        assert.strictEqual(run.startJoin.wayID, 'w-sidewalk');
        assert.notStrictEqual(run.startJoin.nodeID, 'n-b');
      });
    });

    it('a short line that ends on a way\'s end node, with its other end in reach of that way\'s first segment, joins the node only', () => {
      // Like ODOT sidewalk `7985_1` in Albany (2.7 m): its end is on the end node of a way just accepted,
      // and its start is 2.5 m from that way's first segment. Joined there too, with a new node a meter
      // along, it was accepted as a second way along that meter.
      enable([lineRule()]);
      const w1 = osmWay(1, [[0.4, -2.7], [3.7, -0.7], [30, 15]], SIDEWALK);
      const a = conflation.getResult(ds, feature('a', [[0, 0], [0.4, -2.7]], SIDEWALK));
      assert.deepEqual(a.runs.map(r => r.status), ['unmatched']);
      assert.strictEqual(a.runs[0].endJoin?.nodeID, w1.nodes[0]);
      assert.isUndefined(a.runs[0].startJoin);
      assert.isBelow(meters(a.runs[0].coords[0], loc(0, 0)), 0.01);   // and it isn't trimmed to that join either
    });

    it('what a join cuts off the end of a run is kept, to be drawn, and its samples aren\'t new', () => {
      // A new crossing runs over an OSM sidewalk and stops 1.5 m past it. Its end joins the sidewalk
      // there, so that last 1.5 m isn't added. The run's range still covers it.
      setupAccept();
      enable([lineRule()]);
      osmWay(1, [[-20, 0], [20, 0]], SIDEWALK);

      const x = feature('x', [[0, -20], [0, 1.5]], CROSSING);
      const result = conflation.getResult(ds, x);
      const run = result.runs[0];
      assert.deepEqual(run.range, [0, 1]);
      assert.strictEqual(run.endJoin?.wayID, 'w1');
      assert.isBelow(meters(run.coords.at(-1), loc(0, 0)), 0.01);       // trimmed to the sidewalk
      assert.isBelow(meters(run.cutOffEnd[0], loc(0, 0)), 0.01);        // and this is the rest
      assert.isBelow(meters(run.cutOffEnd.at(-1), loc(0, 1.5)), 0.01);
      assert.isUndefined(run.cutOffStart);
      assert.isTrue(result.boxes.at(-1).absorbed);
      assert.notInclude(result.boxes.slice(0, -1).map(b => !!b.absorbed), true);

      const way = accept(run.datum);
      const last = editor.stable.graph.entity(way.nodes.at(-1));
      assert.isBelow(meters(last.loc, loc(0, 0)), 0.01);
    });

    it('a line whose far end is the nearest thing to its near end joins at the far end only', () => {
      // Like ODOT sidewalk `16975_1` in Albany (1.2 m), after the piece before it was accepted: that
      // piece's way ends where this line ends, and is also the only way in reach of where it begins.
      // Joined at both ends to the same node, accepting it added nothing.
      setupAccept();
      enable([lineRule()]);
      osmWay(1, [[1.2, 0], [30, 0]], SIDEWALK);

      const a = feature('a', [[0, 0.3], [1.2, 0]], SIDEWALK);
      const run = conflation.getResult(ds, a).runs[0];
      assert.strictEqual(run.status, 'unmatched');
      assert.isUndefined(run.startJoin);
      assert.strictEqual(run.endJoin?.nodeID, 'n1-0');

      const way = accept(run.datum);
      assert.lengthOf(way.nodes, 2);
      assert.strictEqual(way.nodes[1], 'n1-0');
    });

    it('a line of a few centimeters at an existing node is that node', () => {
      // This dataset has segments a few centimeters long where lines meet. Once a way ends there,
      // accepting one would add a second node in the same place.
      enable([lineRule()]);
      osmWay(1, [[0, 0], [30, 0]], SIDEWALK);

      const tiny = conflation.getResult(ds, feature('t', [[-0.04, 0], [0, 0]], SIDEWALK));
      assert.strictEqual(tiny.status, 'matched');
      assert.strictEqual(tiny.candidates[0]?.entityID, 'w1');

      // A meter or more is a line of its own, which continues the way.
      const longer = conflation.getResult(ds, feature('l', [[-1.2, 0], [0, 0]], SIDEWALK));
      assert.strictEqual(longer.status, 'unmatched');
      assert.strictEqual(longer.runs[0].endJoin?.nodeID, 'n1-0');
    });

    it('line ends only join target lines that some rule allows', () => {
      enable([lineRule()]);   // targets must be footways
      osmWay(1, [[0, 0], [100, 0]], RESIDENTIAL);
      const x = feature('x', [[50, 0.5], [50, 19.5]], CROSSING);
      assert.isUndefined(conflation.getResult(ds, x).runs[0].startJoin);
    });

    it('line ends only join what a join rule allows, so a sidewalk never joins a stream', () => {
      enable([lineRule({ target: { geometry: 'line' }, sameKeys: ['highway'] })]);   // (the join rule: footways)
      osmWay(1, [[0, 0], [100, 0]], { waterway: 'stream' });
      osmWay(2, [[0, 20], [100, 20]], SIDEWALK);
      const x = feature('x', [[50, 0.5], [50, 19.5]], CROSSING);

      const run = conflation.getResult(ds, x).runs[0];
      assert.isUndefined(run.startJoin);
      assert.strictEqual(run.endJoin.wayID, 'w2');
    });

    it('what a line end joins is up to the join rules, not the rules for being the same thing', () => {
      // "A crossing is never the same as a sidewalk" (`sameKeys` with `footway`) says nothing about
      // what the crossing connects to: the sidewalks at its ends.
      enable([lineRule({ target: { geometry: 'line' }, sameKeys: ['highway', 'footway'] })]);
      osmWay(1, [[0, 0], [100, 0]], SIDEWALK);
      osmWay(2, [[0, 20], [100, 20]], SIDEWALK);
      const x = feature('x', [[50, 0.5], [50, 19.5]], CROSSING);

      const result = conflation.getResult(ds, x);
      assert.strictEqual(result.status, 'unmatched');
      assert.strictEqual(result.runs[0].startJoin.wayID, 'w1');
      assert.strictEqual(result.runs[0].endJoin.wayID, 'w2');
    });

    describe('a way that the line runs along', () => {
      // A sidewalk drawn along a shared path that OSM has as a cycleway. No rule says the sidewalk
      // is the cycleway (another `highway`), and the join rule says a sidewalk may end at one.
      const CYCLEWAY = { highway: 'cycleway', foot: 'designated' };
      const walkable = () => joinRule({ target: { geometry: 'line', props: [{ key: 'highway', op: 'in', value: ['footway', 'cycleway'] }] } });
      const sameHighway = () => lineRule({ target: { geometry: 'line' }, sameKeys: ['highway'] });

      it('is not joined by the ends of the line', () => {
        enable([sameHighway()], [walkable()]);
        osmWay(1, [[-50, 0], [0, 0], [50, 0], [100, 0], [150, 0]], CYCLEWAY);

        // 1.5 m to the side of it, from one of its nodes to the next: both ends are in reach of it
        const result = conflation.getResult(ds, feature('a', [[0, 1.5], [50, 1.5]], SIDEWALK));
        assert.strictEqual(result.status, 'unmatched');
        assert.isUndefined(result.runs?.[0]?.startJoin);
        assert.isUndefined(result.runs?.[0]?.endJoin);
      });

      it('is joined by a line that arrives at it', () => {
        enable([sameHighway()], [walkable()]);
        osmWay(1, [[-50, 0], [0, 0], [50, 0], [100, 0], [150, 0]], CYCLEWAY);

        const result = conflation.getResult(ds, feature('a', [[25, 0.5], [25, 40]], SIDEWALK));   // at a right angle
        assert.strictEqual(result.runs[0].startJoin.wayID, 'w1');
        const slanted = conflation.getResult(ds, feature('b', [[75, 0.5], [105, 30]], SIDEWALK));   // at 45°
        assert.strictEqual(slanted.runs[0].startJoin.wayID, 'w1');
      });

      it('is joined by a line that goes on from where it ends', () => {
        enable([sameHighway()], [walkable()]);
        osmWay(1, [[-50, 0], [0, 0]], CYCLEWAY);

        // Straight on from the cycleway's last node, half a meter after it.
        const result = conflation.getResult(ds, feature('a', [[0.5, 0], [40, 0]], SIDEWALK));
        assert.strictEqual(result.runs[0].startJoin.nodeID, 'n1-1');
      });

      it('is not joined either if it is the same kind of thing, further off than sameDist', () => {
        // A sidewalk 5 m from a mapped sidewalk, across the verge: new, and in reach of a 6 m join.
        enable([sameHighway()], [joinRule({ joinDist: 6 })]);
        osmWay(1, [[-50, 0], [0, 0], [50, 0], [100, 0], [150, 0]], SIDEWALK);

        const result = conflation.getResult(ds, feature('a', [[0, 5], [50, 5]], SIDEWALK));
        assert.strictEqual(result.status, 'unmatched');
        assert.isUndefined(result.runs?.[0]?.startJoin);
        assert.isUndefined(result.runs?.[0]?.endJoin);
      });

      it('is not joined by a piece too short to have a direction, anywhere in reach of it', () => {
        enable([sameHighway()], [walkable()]);
        osmWay(1, [[-50, 0], [0, 0], [50, 0], [100, 0], [150, 0]], CYCLEWAY);

        const result = conflation.getResult(ds, feature('a', [[25, 1], [25.4, 1.3]], SIDEWALK));   // half a meter long
        assert.strictEqual(result.status, 'unmatched');
        assert.isUndefined(result.runs?.[0]?.startJoin);
        assert.isUndefined(result.runs?.[0]?.endJoin);
      });
    });

    it('a join rule says which lines it is about, by their tags after the data mapping', () => {
      const footways = joinRule({ source: { geometry: 'line', props: [{ key: 'highway', value: 'footway' }] } });
      enable([lineRule()], [footways]);
      osmWay(1, [[0, 0], [100, 0]], SIDEWALK);

      const joined = conflation.getResult(ds, feature('a', [[50, 0.5], [50, 40]], CROSSING));
      assert.strictEqual(joined.runs[0].startJoin.wayID, 'w1');

      // A line that isn't a footway (no data mapping yet, say) has no join rule, and joins nothing.
      const unmapped = conflation.getResult(ds, feature('b', [[60, 0.5], [60, 40]], { kind: 'sidewalk' }));
      assert.strictEqual(unmapped.status, 'unmatched');
      assert.isUndefined(unmapped.runs?.[0]?.startJoin);
    });

    it('any one join rule allowing a target is enough, and each has its own reach', () => {
      const footways = joinRule();                                                                              // within 3 m
      const roads = joinRule({ target: { geometry: 'line', props: [{ key: 'highway', value: 'residential' }] }, joinDist: 1 });
      enable([lineRule()], [footways, roads]);
      osmWay(1, [[0, 0], [100, 0]], SIDEWALK);
      osmWay(2, [[0, 100], [100, 100]], RESIDENTIAL);

      // 2 m short of the sidewalk: in reach. 2 m short of the road: not in reach.
      const a = conflation.getResult(ds, feature('a', [[50, 2], [50, 98]], SIDEWALK));
      assert.strictEqual(a.runs[0].startJoin.wayID, 'w1');
      assert.isUndefined(a.runs[0].endJoin);

      // 0.5 m short of the road: in reach.
      const b = conflation.getResult(ds, feature('b', [[60, 40], [60, 99.5]], SIDEWALK));
      assert.strictEqual(b.runs[0].endJoin.wayID, 'w2');

      // An end looks as far as the join rule that reaches furthest: 3 m, which is the rule's `sameDist` too.
      assert.closeTo(a.joinRadius, a.queryRadius, 1e-9);
    });

    it('how far an end reaches is the join rule\'s to say, not the rule\'s sameDist', () => {
      enable([lineRule()], [joinRule({ joinDist: 6 })]);
      osmWay(1, [[0, 0], [100, 0]], SIDEWALK);

      const result = conflation.getResult(ds, feature('a', [[50, 5], [50, 40]], SIDEWALK));   // 5 m short
      assert.strictEqual(result.runs[0].startJoin.wayID, 'w1');
      assert.closeTo(result.joinRadius, 2 * result.queryRadius, 1e-9);
    });

    it('with no join rules, a line end joins nothing, and a cut still joins the way that matched', () => {
      enable([lineRule()], []);
      osmWay(1, [[0, 0], [50, 0]], SIDEWALK);
      osmWay(2, [[100, -20], [100, 20]], SIDEWALK);

      // Beside w1 for its first 50 m, then new, to an end 0.5 m short of w2.
      const result = conflation.getResult(ds, feature('a', [[0, 1.5], [99.5, 1.5]], SIDEWALK));
      const run = result.runs.find(r => r.status === 'unmatched');
      assert.strictEqual(run.startJoin.wayID, 'w1');
      assert.isUndefined(run.endJoin);
      assert.strictEqual(result.joinRadius, 0);
    });

    describe('where a line crosses', () => {
      const ROAD = { geometry: 'line', props: [{ key: 'highway', value: 'residential' }] };
      const crossesRoads = (overrides = {}) => joinRule({ target: ROAD, at: 'crossing', joinDist: 0, ...overrides });
      const asFeature = way => way.asFeature(editor.stable.graph);

      it('a line joins what a join rule for crossings allows', () => {
        enable([lineRule()], [crossesRoads()]);
        const road = osmWay(1, [[0, 0], [100, 0]], RESIDENTIAL);
        const stream = osmWay(2, [[0, 20], [100, 20]], { waterway: 'stream' });
        const sidewalk = feature('a', [[50, -10], [50, 30]], SIDEWALK);

        assert.isTrue(conflation.joinsAtCrossing(ds, sidewalk, asFeature(road)));
        assert.isFalse(conflation.joinsAtCrossing(ds, sidewalk, asFeature(stream)));
      });

      it('a join rule for ends says nothing about crossings, and a rule for crossings nothing about ends', () => {
        const road = osmWay(1, [[0, 0], [100, 0]], RESIDENTIAL);
        const sidewalk = feature('a', [[50, 1], [50, 30]], SIDEWALK);   // it ends 1 m from the road

        enable([lineRule()], [joinRule({ target: ROAD })]);
        assert.isFalse(conflation.joinsAtCrossing(ds, sidewalk, asFeature(road)));
        assert.strictEqual(conflation.getResult(ds, sidewalk).runs[0].startJoin?.wayID, 'w1');

        enable([lineRule()], [crossesRoads({ joinDist: 3 })]);   // (a distance means nothing at a crossing)
        conflation.invalidate();
        assert.isTrue(conflation.joinsAtCrossing(ds, sidewalk, asFeature(road)));
        assert.isUndefined(conflation.getResult(ds, sidewalk).runs?.[0]?.startJoin);
        assert.strictEqual(conflation.getResult(ds, sidewalk).joinRadius, 0);   // no end looks for anything
      });

      it('the rule must be about the line: its source conditions are checked after the data mapping', () => {
        const crossings = { geometry: 'line', props: [{ key: 'footway', value: 'crossing' }] };
        enable([lineRule()], [crossesRoads({ source: crossings })]);
        ds.dictionary = { applyTransforms: props => (props.kind === 'xwalk' ? CROSSING : SIDEWALK) };
        const road = osmWay(1, [[0, 0], [100, 0]], RESIDENTIAL);

        assert.isTrue(conflation.joinsAtCrossing(ds, feature('a', [[50, -10], [50, 10]], { kind: 'xwalk' }), asFeature(road)));
        assert.isFalse(conflation.joinsAtCrossing(ds, feature('b', [[60, -10], [60, 10]], { kind: 'walk' }), asFeature(road)));
      });

      it('a piece of a line joins what its line does', () => {
        enable([lineRule()], [crossesRoads()]);
        osmWay(1, [[0, 0], [40, 0]], SIDEWALK);                         // the first 40 m are mapped
        const road = osmWay(2, [[70, -20], [70, 20]], RESIDENTIAL);
        const result = conflation.getResult(ds, feature('a', [[0, 1], [100, 1]], SIDEWALK));
        const piece = result.runs.find(run => run.status === 'unmatched').datum;

        assert.isOk(piece);
        assert.isTrue(conflation.joinsAtCrossing(ds, piece, asFeature(road)));
      });

      it('nothing joins while conflation is off for the dataset', () => {
        enable([lineRule()], [crossesRoads()]);
        ds.conflated = false;
        const road = osmWay(1, [[0, 0], [100, 0]], RESIDENTIAL);
        assert.isFalse(conflation.joinsAtCrossing(ds, feature('a', [[50, -10], [50, 10]], SIDEWALK), asFeature(road)));
      });
    });


    describe('the default rules', () => {
      // The default join rules name lists of the schema's (see `data/osm_rulesets.json5`).
      const VARIABLES = {
        path_highway_values: ['path', 'footway', 'cycleway', 'steps'],
        major_highway_values: ['residential', 'tertiary'],
        minor_highway_values: ['service']
      };
      // The default rule asks for the same kind of thing, so there have to be kinds (see `samePreset`).
      const PRESETS = {
        'highway/footway':          { tags: { highway: 'footway' }, geometry: ['line'] },
        'highway/footway/sidewalk': { tags: { footway: 'sidewalk' }, addTags: SIDEWALK, geometry: ['line'] },
        'highway/path':             { tags: { highway: 'path' }, geometry: ['line'] }
      };
      const enableDefaults = () => {
        const defaults = Rapid.conflationDefaults();
        enable(defaults.rules, defaults.joins);
      };
      const withSchema = () => {
        const schema = context.systems.schema = new Rapid.SchemaSystem(context);
        return schema.initAsync()
          .then(() => schema.merge({ assetID: 'test', scopes: [{ scope: 'osm', variables: VARIABLES, presets: PRESETS }] }));
      };
      // What the two ends of a line from (50, 0.5) to (50, 19.5) join, between a way along y=0 and one along y=20.
      const joinsBetween = (startTags, endTags, sourceTags) => {
        osmWay(1, [[0, 0], [100, 0]], startTags);
        osmWay(2, [[0, 20], [100, 20]], endTags);
        const run = conflation.getResult(ds, feature('x', [[50, 0.5], [50, 19.5]], sourceTags)).runs[0];
        return [run.startJoin?.wayID, run.endJoin?.wayID];
      };

      it('only match lines with the same highway value', () => {
        return withSchema().then(() => {
          enableDefaults();
          osmWay(1, [[0, 0], [100, 0]], { barrier: 'fence' });
          osmWay(2, [[0, 20], [100, 20]], SIDEWALK);
          osmWay(3, [[0, 40], [100, 40]], { waterway: 'stream' });
          osmWay(4, [[0, 60], [100, 60]], PATH);

          // beside the fence, the stream and the path, a sidewalk is new; beside the sidewalk, it's already mapped
          assert.strictEqual(conflation.getResult(ds, feature('a', [[0, 1.5], [100, 1.5]], SIDEWALK)).status, 'unmatched');
          assert.strictEqual(conflation.getResult(ds, feature('b', [[0, 21.5], [100, 21.5]], SIDEWALK)).status, 'matched');
          assert.strictEqual(conflation.getResult(ds, feature('c', [[0, 41.5], [100, 41.5]], SIDEWALK)).status, 'unmatched');

          // The path is something a sidewalk may join, and the sidewalk runs along it: new, and not joined to it.
          const d = conflation.getResult(ds, feature('d', [[0, 61.5], [100, 61.5]], SIDEWALK));
          assert.strictEqual(d.status, 'unmatched');
          assert.isUndefined(d.runs?.[0]?.startJoin);
          assert.isUndefined(d.runs?.[0]?.endJoin);
        });
      });

      it('where they cross: a sidewalk joins a road and a path, a road joins a path, and neither joins a stream', () => {
        return withSchema().then(() => {
          enableDefaults();
          const graph = editor.stable.graph;
          const road = osmWay(1, [[0, 0], [100, 0]], RESIDENTIAL).asFeature(graph);
          const driveway = osmWay(2, [[0, 20], [100, 20]], { highway: 'service' }).asFeature(graph);
          const path = osmWay(3, [[0, 40], [100, 40]], PATH).asFeature(graph);
          const stream = osmWay(4, [[0, 60], [100, 60]], { waterway: 'stream' }).asFeature(graph);
          const sidewalk = feature('a', [[50, -10], [50, 70]], SIDEWALK);
          const street = feature('b', [[60, -10], [60, 70]], RESIDENTIAL);
          const fence = feature('c', [[70, -10], [70, 70]], { barrier: 'fence' });

          assert.deepEqual([road, driveway, path, stream].map(f => conflation.joinsAtCrossing(ds, sidewalk, f)), [true, true, true, false]);
          assert.deepEqual([road, driveway, path, stream].map(f => conflation.joinsAtCrossing(ds, street, f)), [true, true, true, false]);
          assert.deepEqual([road, driveway, path, stream].map(f => conflation.joinsAtCrossing(ds, fence, f)), [false, false, false, false]);
        });
      });

      it('where they cross: nothing joins without a schema to read the lists from', () => {
        enableDefaults();
        const road = osmWay(1, [[0, 0], [100, 0]], RESIDENTIAL);
        assert.isFalse(conflation.joinsAtCrossing(ds, feature('a', [[50, -10], [50, 10]], SIDEWALK), road.asFeature(editor.stable.graph)));
      });

      it('a crossing joins a sidewalk, and neither a fence nor a stream', () => {
        return withSchema().then(() => {
          enableDefaults();
          assert.deepEqual(joinsBetween({ barrier: 'fence' }, SIDEWALK, CROSSING), [undefined, 'w2']);
          assert.deepEqual(joinsBetween({ waterway: 'stream' }, SIDEWALK, CROSSING), [undefined, 'w2']);
        });
      });

      it('a sidewalk joins a path and steps, which have another highway value', () => {
        return withSchema().then(() => {
          enableDefaults();
          assert.deepEqual(joinsBetween(PATH, { highway: 'steps' }, SIDEWALK), ['w1', 'w2']);
        });
      });

      it('a sidewalk does not join a road that it ends beside', () => {
        return withSchema().then(() => {
          enableDefaults();
          assert.deepEqual(joinsBetween(RESIDENTIAL, { highway: 'service' }, SIDEWALK), [undefined, undefined]);
        });
      });

      it('a road joins roads, and not a footway', () => {
        return withSchema().then(() => {
          enableDefaults();
          assert.deepEqual(joinsBetween({ highway: 'tertiary' }, SIDEWALK, RESIDENTIAL), ['w1', undefined]);
        });
      });

      it('a line that is neither joins nothing', () => {
        return withSchema().then(() => {
          enableDefaults();
          assert.deepEqual(joinsBetween({ waterway: 'stream' }, SIDEWALK, { waterway: 'stream' }), [undefined, undefined]);
        });
      });

      it('join nothing without a schema to read the lists from', () => {
        enableDefaults();
        assert.deepEqual(joinsBetween(SIDEWALK, SIDEWALK, CROSSING), [undefined, undefined]);
      });

      it('join again once the schema has the lists', () => {
        const schema = context.systems.schema = new Rapid.SchemaSystem(context);
        enableDefaults();
        assert.deepEqual(joinsBetween(SIDEWALK, SIDEWALK, CROSSING), [undefined, undefined]);

        return schema.initAsync()
          .then(() => schema.merge({ assetID: 'test', scopes: [{ scope: 'osm', variables: VARIABLES }] }))
          .then(() => {
            conflation.invalidate();   // (what the system does on `schemachange`)
            const run = conflation.getResult(ds, feature('x', [[50, 0.5], [50, 19.5]], CROSSING)).runs[0];
            assert.deepEqual([run.startJoin?.wayID, run.endJoin?.wayID], ['w1', 'w2']);
          });
      });
    });

    it('a join that no longer fits the graph is skipped, and the line is still accepted', () => {
      setupAccept();
      enable([lineRule()]);
      osmWay(1, [[0, 0], [60, 0]], SIDEWALK);
      const a = feature('a', [[0, 1.5], [150, 1.5]], SIDEWALK);
      const newRun = conflation.getResult(ds, a).runs[1];

      editor.perform(Rapid.actionDeleteWay('w1'));   // the existing sidewalk goes away first
      editor.commit({ stringID:'deleted w1' });

      const way = accept(newRun.datum);
      assert.isOk(way);
      assert.lengthOf(way.nodes, 2);
      assert.notInclude(way.nodes, 'n1-1');
    });
  });


  describe('unknown', () => {
    it('reports unknown where OSM data is not loaded, and looks again when a tile of it is merged', () => {
      enable([lineRule()]);
      osmWay(1, [[0, 0], [100, 0]], SIDEWALK);
      const a = feature('a', [[0, 1.5], [100, 1.5]], SIDEWALK);

      withOsmService();
      const unknown = conflation.getResult(ds, a);
      assert.strictEqual(unknown.status, 'unknown');
      assert.strictEqual(conflation.getResult(ds, a), unknown, 'kept until a tile is merged');

      tileMerged([[-10, 2000], [110, 2020]]);   // another tile, somewhere else
      const still = conflation.getResult(ds, a);
      assert.strictEqual(still.status, 'unknown');
      assert.notStrictEqual(still, unknown, 'asked again');

      tileMerged([[-10, -10], [110, 10]]);
      assert.strictEqual(conflation.getResult(ds, a).status, 'matched');
    });

    it('a line across two tiles is unknown until the data of both is merged', () => {
      enable([lineRule()]);
      osmWay(1, [[0, 0], [100, 0]], SIDEWALK);
      const a = feature('a', [[0, 1.5], [100, 1.5]], SIDEWALK);

      withOsmService();
      tileMerged([[-10, -10], [50, 10]]);
      assert.strictEqual(conflation.getResult(ds, a).status, 'unknown');

      tileMerged([[50, -10], [110, 10]]);
      assert.strictEqual(conflation.getResult(ds, a).status, 'matched');
    });

    it('says that results may have changed when a tile with nothing on it is merged', async () => {
      // Nothing arrives that could make a result stale, and still the lines there are new now.
      enable([lineRule()]);
      const a = feature('a', [[0, 1.5], [100, 1.5]], SIDEWALK);
      withOsmService();
      assert.strictEqual(conflation.getResult(ds, a).status, 'unknown');

      const onChange = mock(() => {});
      conflation.on('conflationchange', onChange);
      tileMerged([[-10, -10], [110, 10]]);
      await Bun.sleep(1);   // (the spatial system reports what changed once the task that wrote it is done)

      assert.isAbove(onChange.mock.calls.length, 0);
      assert.strictEqual(conflation.getResult(ds, a).status, 'unmatched');
    });

    it('leaves out the stretches the user acted on, while OSM data is not loaded', () => {
      ds.dictionary = new Rapid.RapidDataDictionary(context);
      ds.dictionary.transforms = [{ order: 0, function: 'copy', source: '*', target: '*' }];
      enable([lineRule()]);
      const a = feature('a', [[0, 1.5], [100, 1.5]], SIDEWALK);
      acted.set('test:a', [[0, 0.6]]);   // accepted before a restart
      withOsmService();

      const result = conflation.getResult(ds, a);
      assert.strictEqual(result.status, 'unknown');
      assert.lengthOf(result.runs, 1);

      // what's left is drawn as its own run, with its own data
      const run = result.runs[0];
      assert.strictEqual(run.status, 'unknown');
      assert.deepEqual(run.range, [0.6, 1]);
      assert.isBelow(meters(run.coords[0], loc(60, 1.5)), 0.01);
      assert.isBelow(meters(run.coords.at(-1), loc(100, 1.5)), 0.01);
      assert.strictEqual(run.datum.dataID, Rapid.pieceID('test:a', [0.6, 1]));
      assert.strictEqual(context.systems.spatial.getData(run.datum.dataID), run.datum);

      // so Add accepts that stretch, not the whole line again
      const action = Rapid.actionRapidAcceptFeature(run.datum, conflation.getJoins(ds, run.datum));
      editor.perform(action);
      editor.commit({ stringID: 'accepted' });
      const way = editor.stable.graph.entity(action.getNewID());
      const [first, last] = [way.first(), way.last()].map(nodeID => editor.stable.graph.entity(nodeID).loc);
      assert.isBelow(meters(first, loc(60, 1.5)), 0.01);
      assert.isBelow(meters(last, loc(100, 1.5)), 0.01);
    });

    it('drops a sliver left over by what the user acted on, while OSM data is not loaded', () => {
      enable([lineRule()]);
      const a = feature('a', [[0, 1.5], [100, 1.5]], SIDEWALK);
      acted.set('test:a', [[0, 0.5], [0.51, 1]]);   // 1 m left between them
      withOsmService();

      const result = conflation.getResult(ds, a);
      assert.strictEqual(result.status, 'unknown');
      assert.deepEqual(result.runs, []);
    });
  });


  describe('what a change makes stale', () => {
    // Only the results near a change to the OSM data are worked out again. A result that's
    // returned as the same object wasn't.

    // Everything about a result that a user would see, as text.
    function signature(result) {
      if (!result) return 'none';
      const join = (j) => (j ? `${j.nodeID ?? 'new'}@${j.wayID}@${j.coord.map(v => v.toFixed(6))}` : '-');
      return [
        result.status, result.partial,
        (result.boxes ?? []).map(b => b.status[0] + (b.absorbed ? 'a' : '') + (b.acted ? 'x' : '') + b.entityIDs.join(',')).join('|'),
        (result.runs ?? []).map(r => `${r.status[0]}${r.range.map(v => v.toFixed(6))}:${join(r.startJoin)}:${join(r.endJoin)}:${r.datum?.id ?? ''}`).join(' ')
      ].join(' ; ');
    }

    it('data arriving far from a line leaves its result alone, and data arriving beside it does not', () => {
      enable([lineRule()]);
      osmWay(1, [[0, 0], [60, 0]], SIDEWALK);
      const a = feature('a', [[0, 1.5], [150, 1.5]], SIDEWALK);
      const before = conflation.getResult(ds, a);
      assert.isTrue(before.partial);

      osmWay(2, [[0, 2000], [150, 2000]], SIDEWALK);   // 2 km away
      assert.strictEqual(conflation.getResult(ds, a), before);

      osmWay(3, [[60, 0], [150, 0]], SIDEWALK);        // the rest of the sidewalk
      const after = conflation.getResult(ds, a);
      assert.notStrictEqual(after, before);
      assert.strictEqual(after.status, 'matched');
      assert.isFalse(after.partial);
    });

    it('a way that arrives again, as it was, leaves the results beside it alone', () => {
      // A tile brings every entity on it, including the ways that the tile before it brought.
      enable([lineRule()]);
      const way = osmWay(1, [[0, 0], [60, 0]], SIDEWALK);
      const a = feature('a', [[0, 1.5], [150, 1.5]], SIDEWALK);
      const before = conflation.getResult(ds, a);

      // The next tile: the same way again, with something new that's 2 km away.
      let merged = [];
      editor.on('merge', entityIDs => merged = [...entityIDs]);
      const n1 = new Rapid.OsmNode(context, { id: 'n9-0', loc: loc(0, 2000) });
      const n2 = new Rapid.OsmNode(context, { id: 'n9-1', loc: loc(60, 2000) });
      editor.merge([way, n1, n2, new Rapid.OsmWay(context, { id: 'w9', nodes: [n1.id, n2.id], tags: SIDEWALK })]);
      assert.includeMembers(merged, ['w1', 'w9']);
      assert.strictEqual(conflation.getResult(ds, a), before);
    });

    it('an edit far from a line leaves its result alone, and an edit beside it does not', () => {
      enable([lineRule()]);
      osmWay(1, [[0, 0], [60, 0]], SIDEWALK);
      osmWay(2, [[0, 2000], [150, 2000]], SIDEWALK);
      const a = feature('a', [[0, 1.5], [150, 1.5]], SIDEWALK);
      const before = conflation.getResult(ds, a);

      editor.perform(Rapid.actionChangeTags('w2', PATH));
      editor.commit({ stringID: 'far away' });
      assert.strictEqual(conflation.getResult(ds, a), before);

      editor.perform(Rapid.actionChangeTags('w1', PATH));   // no longer a footway
      editor.commit({ stringID: 'beside it' });
      const after = conflation.getResult(ds, a);
      assert.notStrictEqual(after, before);
      assert.strictEqual(after.status, 'unmatched');
      assert.isFalse(after.partial);

      editor.undo();
      assert.isTrue(conflation.getResult(ds, a).partial);
    });

    it('a way that moves away from a line is noted where it was', () => {
      enable([lineRule()]);
      osmWay(1, [[0, 0], [100, 0]], SIDEWALK);
      const a = feature('a', [[0, 1.5], [100, 1.5]], SIDEWALK);
      assert.strictEqual(conflation.getResult(ds, a).status, 'matched');

      // Both of its nodes go 1 km north: nothing of the way is near the line any more.
      editor.perform(Rapid.actionMoveNode('n1-0', loc(0, 1000)), Rapid.actionMoveNode('n1-1', loc(100, 1000)));
      editor.commit({ stringID: 'moved' });
      assert.strictEqual(conflation.getResult(ds, a).status, 'unmatched');
    });

    it('a way that moves next to a line is noted where it is', () => {
      enable([lineRule()]);
      osmWay(1, [[0, 1000], [100, 1000]], SIDEWALK);
      const a = feature('a', [[0, 1.5], [100, 1.5]], SIDEWALK);
      assert.strictEqual(conflation.getResult(ds, a).status, 'unmatched');

      editor.perform(Rapid.actionMoveNode('n1-0', loc(0, 0)), Rapid.actionMoveNode('n1-1', loc(100, 0)));
      editor.commit({ stringID: 'moved' });
      assert.strictEqual(conflation.getResult(ds, a).status, 'matched');
    });

    it('a change to the far end of a way is noted all along it', () => {
      // The line is beside the middle of a long way. One node of the way, 600 m off, moves: the
      // segment that passes the line swings away from it.
      enable([lineRule()]);
      osmWay(1, [[-600, 0], [600, 0]], SIDEWALK);
      const a = feature('a', [[0, 1.5], [50, 1.5]], SIDEWALK);
      assert.strictEqual(conflation.getResult(ds, a).status, 'matched');

      editor.perform(Rapid.actionMoveNode('n1-1', loc(600, 300)));
      editor.commit({ stringID: 'moved the far end' });
      assert.strictEqual(conflation.getResult(ds, a).status, 'unmatched');
    });

    it('a deleted way is noted where it was', () => {
      enable([lineRule()]);
      osmWay(1, [[0, 0], [100, 0]], SIDEWALK);
      const a = feature('a', [[0, 1.5], [100, 1.5]], SIDEWALK);
      assert.strictEqual(conflation.getResult(ds, a).status, 'matched');

      editor.perform(Rapid.actionDeleteWay('w1'));
      editor.commit({ stringID: 'deleted' });
      assert.strictEqual(conflation.getResult(ds, a).status, 'unmatched');
    });

    it('a long way that is deleted is noted between its nodes, not only at them', () => {
      enable([lineRule()]);
      osmWay(1, [[-600, 0], [600, 0]], SIDEWALK);
      const a = feature('a', [[0, 1.5], [50, 1.5]], SIDEWALK);
      assert.strictEqual(conflation.getResult(ds, a).status, 'matched');

      editor.perform(Rapid.actionDeleteWay('w1'));
      editor.commit({ stringID: 'deleted' });
      assert.strictEqual(conflation.getResult(ds, a).status, 'unmatched');
    });

    it('a long way that is added is noted between its nodes, not only at them', () => {
      enable([lineRule()]);
      const a = feature('a', [[0, 1.5], [50, 1.5]], SIDEWALK);
      assert.strictEqual(conflation.getResult(ds, a).status, 'unmatched');

      const n1 = new Rapid.OsmNode(context, { id: 'n-new-1', loc: loc(-600, 0) });
      const n2 = new Rapid.OsmNode(context, { id: 'n-new-2', loc: loc(600, 0) });
      const w = new Rapid.OsmWay(context, { id: 'w-new', nodes: [n1.id, n2.id], tags: SIDEWALK });
      editor.perform(Rapid.actionAddEntity(n1), Rapid.actionAddEntity(n2), Rapid.actionAddEntity(w));
      editor.commit({ stringID: 'added' });
      assert.strictEqual(conflation.getResult(ds, a).status, 'matched');
    });

    it('a way whose far end moves is noted where it is now', () => {
      // The other way round from the test above: the segment swings towards the line.
      enable([lineRule()]);
      osmWay(1, [[-600, 0], [600, 300]], SIDEWALK);
      const a = feature('a', [[0, 1.5], [50, 1.5]], SIDEWALK);
      assert.strictEqual(conflation.getResult(ds, a).status, 'unmatched');

      editor.perform(Rapid.actionMoveNode('n1-1', loc(600, 0)));
      editor.commit({ stringID: 'moved the far end' });
      assert.strictEqual(conflation.getResult(ds, a).status, 'matched');
    });

    it('a change across the edge of a cell of the change grid still reaches a line within sameDist', () => {
      // Changes are noted on a grid of cells 16 world units across. Find where one row of cells
      // ends and the next begins, and put the line 0.5 m on one side and the way 1 m on the other.
      const rowOf = (y) => Math.floor(Rapid.sdk.projWgs84ToWorld(loc(20, y))[1] / 16);
      let edge = 0;
      while (rowOf(edge) === rowOf(edge + 0.1)) edge += 0.1;
      edge += 0.05;
      assert.notStrictEqual(rowOf(edge - 0.5), rowOf(edge + 1), 'the line and the way are in different rows');

      enable([lineRule()]);
      const a = feature('a', [[0, edge - 0.5], [40, edge - 0.5]], SIDEWALK);
      assert.strictEqual(conflation.getResult(ds, a).status, 'unmatched');

      osmWay(1, [[0, edge + 1], [40, edge + 1]], SIDEWALK);
      assert.strictEqual(conflation.getResult(ds, a).status, 'matched');
    });

    it('accepting or ignoring part of a line makes its result stale, with no change to the OSM data', () => {
      enable([lineRule()]);
      const a = feature('a', [[0, 0], [100, 0]], SIDEWALK);
      const before = conflation.getResult(ds, a);
      assert.strictEqual(conflation.getResult(ds, a), before);

      acted.set('test:a', [[0.5, 1]]);
      const after = conflation.getResult(ds, a);
      assert.notStrictEqual(after, before);
      assert.deepEqual(after.runs.map(r => r.range), [[0, 0.5]]);

      acted.delete('test:a');   // undone
      assert.isUndefined(conflation.getResult(ds, a).runs[0].datum);   // the whole line again
    });

    it('the pieces a line was drawn as go when it is worked out again', () => {
      const spatial = context.systems.spatial;
      enable([lineRule()]);
      osmWay(1, [[0, 0], [60, 0]], SIDEWALK);
      const a = feature('a', [[0, 1.5], [150, 1.5]], SIDEWALK);
      const pieceIDs = conflation.getResult(ds, a).runs.map(r => r.datum.id);
      assert.lengthOf(pieceIDs, 2);
      for (const id of pieceIDs) assert.isTrue(spatial.hasItem('test.pieces', id));

      osmWay(3, [[60, 0], [150, 0]], SIDEWALK);   // the rest of it is mapped now
      const after = conflation.getResult(ds, a);
      const afterIDs = after.runs.map(r => r.datum?.id).filter(Boolean);
      for (const id of pieceIDs) {
        assert.strictEqual(spatial.hasItem('test.pieces', id), afterIDs.includes(id), id);
      }
    });

    it('a line too long to follow cell by cell is stale after any change', () => {
      enable([lineRule()]);
      const a = feature('a', [[0, 0], [9000, 9000]], SIDEWALK);   // 12 km on a diagonal
      const before = conflation.getResult(ds, a);
      assert.strictEqual(conflation.getResult(ds, a), before);

      osmWay(2, [[0, 20000], [150, 20000]], SIDEWALK);   // nowhere near it
      const after = conflation.getResult(ds, a);
      assert.notStrictEqual(after, before);
      assert.strictEqual(signature(after), signature(before));
    });

    // A small neighborhood, a few dozen random changes, and after each a comparison of every
    // line's result (some cached, some worked out again) with a fresh one.
    [1, 2, 3, 4, 5, 6].forEach(seed => {
      it(`whatever changes, every result is what working it out from scratch gives (seed ${seed})`, () => {
        let state = seed * 2654435761 >>> 0;
        const random = () => {   // mulberry32
          state = (state + 0x6D2B79F5) >>> 0;
          let t = state;
          t = Math.imul(t ^ (t >>> 15), t | 1);
          t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
          return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
        const pick = (array) => array[Math.floor(random() * array.length)];
        const between = (min, max) => min + random() * (max - min);

        enable([lineRule({ target: { geometry: 'line' }, sameKeys: ['highway'] })]);

        // Streets 150 m apart, with a sidewalk way along some of each, in pieces.
        let nextWay = 1;
        const wayIDs = [];
        const addBaseWay = () => {
          const y = pick([0, 150, 300, 450]) + between(-2, 2);
          const x = between(0, 500);
          const points = [[x, y], [x + between(20, 60), y + between(-1, 1)], [x + between(70, 140), y + between(-1, 1)]];
          wayIDs.push(osmWay(nextWay++, points, pick([SIDEWALK, SIDEWALK, CROSSING, PATH])).id);
        };
        for (let i = 0; i < 14; i++) addBaseWay();

        const lines = [];
        for (let i = 0; i < 30; i++) {
          const y = pick([0, 150, 300, 450]) + between(-4, 4);
          const x = between(-20, 560);
          const points = (random() < 0.2)
            ? [[x, y], [x + between(-3, 3), y + between(10, 140)]]                    // a crossing, towards the next street
            : [[x, y], [x + between(15, 70), y + between(-1.5, 1.5)], [x + between(80, 160), y + between(-1.5, 1.5)]];
          lines.push(feature(`line${i}`, points, pick([SIDEWALK, SIDEWALK, CROSSING])));
        }

        let reused = 0;
        let compared = 0;
        const last = lines.map(line => conflation.getResult(ds, line));
        for (let step = 0; step < 40; step++) {
          const graph = editor.stable.graph;
          const live = wayIDs.filter(id => graph.hasEntity(id));
          const op = pick(['move', 'move', 'tags', 'delete', 'add', 'merge', 'undo', 'acted', 'acted']);
          if (op === 'move' && live.length) {
            const way = graph.entity(pick(live));
            const node = graph.entity(pick(way.nodes));
            const [lon, lat] = node.loc;
            const to = [lon + Rapid.sdk.geoMetersToLon(between(-6, 6), lat), lat + Rapid.sdk.geoMetersToLat(between(-6, 6))];
            editor.perform(Rapid.actionMoveNode(node.id, to));
            editor.commit({ stringID: 'moved' });
          } else if (op === 'tags' && live.length) {
            editor.perform(Rapid.actionChangeTags(pick(live), pick([SIDEWALK, CROSSING, PATH, RAILWAY])));
            editor.commit({ stringID: 'retagged' });
          } else if (op === 'delete' && live.length > 6) {
            editor.perform(Rapid.actionDeleteWay(pick(live)));
            editor.commit({ stringID: 'deleted' });
          } else if (op === 'add') {
            const y = pick([0, 150, 300, 450]) + between(-2, 2);
            const x = between(0, 500);
            const n1 = new Rapid.OsmNode(context, { id: `n-add${step}a`, loc: loc(x, y) });
            const n2 = new Rapid.OsmNode(context, { id: `n-add${step}b`, loc: loc(x + between(20, 120), y + between(-1, 1)) });
            const way = new Rapid.OsmWay(context, { id: `w-add${step}`, nodes: [n1.id, n2.id], tags: SIDEWALK });
            editor.perform(Rapid.actionAddEntity(n1), Rapid.actionAddEntity(n2), Rapid.actionAddEntity(way));
            editor.commit({ stringID: 'added' });
            wayIDs.push(way.id);
          } else if (op === 'merge') {
            addBaseWay();
          } else if (op === 'undo') {
            editor.undo();
          } else if (op === 'acted') {
            const line = pick(lines);
            if (acted.has(line.dataID)) {
              acted.delete(line.dataID);
            } else {
              const from = between(0, 0.6);
              acted.set(line.dataID, [[from, from + between(0.2, 0.4)]]);
            }
          }

          if (random() < 0.3) continue;   // sometimes two or three changes before anything is asked

          const signatures = [];
          for (let i = 0; i < lines.length; i++) {
            const result = conflation.getResult(ds, lines[i]);
            if (result === last[i]) reused++;
            signatures.push(signature(result));
          }

          conflation.invalidate();
          for (let i = 0; i < lines.length; i++) {
            last[i] = conflation.getResult(ds, lines[i]);
            compared++;
            assert.strictEqual(signatures[i], signature(last[i]), `step ${step} (${op}), ${lines[i].id}`);
          }
        }
        assert.isAbove(compared, 300);
        assert.isAbove(reused / compared, 0.5, 'most results are not worked out again');
      });
    });
  });


  describe('caching and invalidation', () => {
    it('caches results', () => {
      enable([lineRule()]);
      osmWay(1, [[0, 0], [100, 0]], SIDEWALK);
      const a = feature('a', [[0, 1.5], [100, 1.5]], SIDEWALK);
      assert.strictEqual(conflation.getResult(ds, a), conflation.getResult(ds, a));
    });

    it('recomputes after an edit: accepting the missing part makes it already mapped, and undo brings it back', () => {
      enable([lineRule()]);
      osmWay(1, [[0, 0], [60, 0]], SIDEWALK);
      const a = feature('a', [[0, 1.5], [150, 1.5]], SIDEWALK);
      assert.isTrue(conflation.getResult(ds, a).partial);

      const onChange = mock(() => {});
      conflation.on('conflationchange', onChange);

      // Map the rest of the sidewalk, as accepting the new run would.
      const n1 = new Rapid.OsmNode(context, { id: 'n-new-1', loc: loc(60, 0) });
      const n2 = new Rapid.OsmNode(context, { id: 'n-new-2', loc: loc(150, 0) });
      const w = new Rapid.OsmWay(context, { id: 'w-new', nodes: ['n-new-1', 'n-new-2'], tags: SIDEWALK });
      editor.perform(Rapid.actionAddEntity(n1), Rapid.actionAddEntity(n2), Rapid.actionAddEntity(w));
      editor.commit({ stringID:'mapped the rest' });

      assert.isAbove(onChange.mock.calls.length, 0);
      const after = conflation.getResult(ds, a);
      assert.strictEqual(after.status, 'matched');
      assert.isFalse(after.partial);

      editor.undo();
      assert.isTrue(conflation.getResult(ds, a).partial);
    });

    it('picks up a rule edited in place after invalidate()', () => {
      enable([lineRule({ target: { geometry: 'line' } })]);   // no tag conditions yet
      osmWay(1, [[0, 0], [100, 0]], RESIDENTIAL);
      const a = feature('a', [[0, 1.5], [100, 1.5]], SIDEWALK);
      assert.strictEqual(conflation.getResult(ds, a).status, 'matched');   // matches the road

      // Edit the same rule object, the way a user might in the console or settings UI.
      ds.conflation.rules[0].target.props = [{ key: 'highway', value: 'footway' }];
      conflation.invalidate();
      assert.strictEqual(conflation.getResult(ds, a).status, 'unmatched');
    });

    it('invalidate(datasetID) flushes only that dataset', () => {
      enable([lineRule()]);
      osmWay(1, [[0, 0], [100, 0]], SIDEWALK);
      const a = feature('a', [[0, 1.5], [100, 1.5]], SIDEWALK);
      const first = conflation.getResult(ds, a);

      conflation.invalidate('other');
      assert.strictEqual(conflation.getResult(ds, a), first);

      conflation.invalidate('test');
      assert.notStrictEqual(conflation.getResult(ds, a), first);
    });

    it('invalidate() empties the pieces cache, and the next result fills it again', () => {
      enable([lineRule()]);
      osmWay(1, [[0, 0], [60, 0]], SIDEWALK);
      const a = feature('a', [[0, 1.5], [150, 1.5]], SIDEWALK);
      const spatial = context.systems.spatial;

      const pieceID = conflation.getResult(ds, a).runs[1].datum.dataID;
      assert.isOk(spatial.getData(pieceID));

      conflation.invalidate('test');
      assert.isUndefined(spatial.getData(pieceID));

      conflation.getResult(ds, a);
      assert.isOk(spatial.getData(pieceID));
    });

    it('invalidate(datasetID) empties the pieces cache of a dataset whose data has another spatial ID', () => {
      enable([lineRule()]);
      ds.spatialID = 'other';   // an asset dataset may give its data a spatial ID of its own
      osmWay(1, [[0, 0], [60, 0]], SIDEWALK);
      const a = feature('a', [[0, 1.5], [150, 1.5]], SIDEWALK);
      a.props.spatialID = 'other';
      const spatial = context.systems.spatial;

      const pieceID = conflation.getResult(ds, a).runs[1].datum.dataID;
      assert.match(pieceID, /^other\.pieces:/);
      conflation.invalidate('test');
      assert.isUndefined(spatial.getData(pieceID));
    });

    it('computes a new version of a feature again, though it has the same ID', () => {
      enable([lineRule()]);
      osmWay(1, [[0, 0], [60, 0]], SIDEWALK);
      const a = feature('a', [[0, 1.5], [80, 1.5]], SIDEWALK);
      const before = conflation.getResult(ds, a);

      // The same feature, longer now (e.g. tiles of a line stitched together)
      const longer = a.update({ geojson: { ...a.props.geojson, geometry: { type: 'LineString', coordinates: [loc(0, 1.5), loc(200, 1.5)] } } });
      const after = conflation.getResult(ds, longer);
      assert.notStrictEqual(after, before);
      const newRun = after.runs.find(run => run.status === 'unmatched');
      assert.isAbove(meters(newRun.coords.at(-1), loc(80, 1.5)), 100, 'the new run reaches the new end');
    });

    it('flushes results on a schema change', async () => {
      // What counts as an area may have changed (which ways are lines to match), or which preset
      // a feature matches (what `samePreset` compares).
      let onSchemaChange;
      const schema = { on: (event, fn) => { onSchemaChange = fn; } };
      context.systems.schema = schema;
      const other = new Rapid.ConflationSystem(context);
      await other.initAsync();
      let flushes = 0;
      other.on('conflationchange', () => flushes++);

      onSchemaChange();
      assert.strictEqual(flushes, 1);
    });

    it('a line with no length is a new feature as a whole, with no pieces', () => {
      enable([lineRule()]);
      const z = feature('z', [[10, 10], [10, 10]], SIDEWALK);
      const result = conflation.getResult(ds, z);
      assert.strictEqual(result.status, 'unmatched');
      assert.isUndefined(result.runs);
    });
  });


  describe('piece IDs', () => {
    it('pieceID adds `.pieces` to the spatial ID and the range along the line, rounded to 4 decimals, and parsePieceID splits it again', () => {
      const id = Rapid.pieceID('test:k1', [0.123456, 1]);
      assert.strictEqual(id, 'test.pieces:k1@0.1235-1');
      assert.deepEqual(Rapid.parsePieceID(id), { dataID: 'test:k1', range: [0.1235, 1] });

      const part = Rapid.pieceID('test:k1:2', [0, 0.5]);   // a part of a Multi* feature
      assert.strictEqual(part, 'test.pieces:k1:2@0-0.5');
      assert.deepEqual(Rapid.parsePieceID(part), { dataID: 'test:k1:2', range: [0, 0.5] });
    });

    it('pieceID rounds to about 10 cm on a long line, so the range survives the round trip', () => {
      const range = [0.50001, 0.50004];   // 3 m apart on a 100 km line
      const id = Rapid.pieceID('test:k1', range, 100000);
      const parsed = Rapid.parsePieceID(id);
      assert.isOk(parsed);
      assert.isBelow(Math.abs(parsed.range[0] - range[0]) * 100000, 0.1);
      assert.isBelow(Math.abs(parsed.range[1] - range[1]) * 100000, 0.1);
      assert.strictEqual(Rapid.pieceID('test:k1', [0.123456, 1], 800), 'test.pieces:k1@0.1235-1', 'up to 1 km: 4 decimals');
    });

    it('parsePieceID rejects ids that are not pieces, or have a range that makes no sense', () => {
      assert.isUndefined(Rapid.parsePieceID('test:k1'));
      assert.isUndefined(Rapid.parsePieceID('test:k1@0-0.5'));   // not in a pieces cache
      assert.isUndefined(Rapid.parsePieceID('test.pieces:k1@0.5-0.2'));
      assert.isUndefined(Rapid.parsePieceID('test.pieces:k1@0-1.5'));
      assert.isUndefined(Rapid.parsePieceID('test.pieces:k1@0.5-0.5'));
    });

    it('a new line is one run over all of it, with no data of its own (the line itself is accepted)', () => {
      enable([lineRule()]);
      const result = conflation.getResult(ds, feature('a', [[0, 0], [100, 0]], SIDEWALK));
      assert.lengthOf(result.runs, 1);
      assert.deepEqual(result.runs[0].range, [0, 1]);
      assert.isUndefined(result.runs[0].datum);
    });

    it('a run\'s id is the same each time it is computed from the same data', () => {
      enable([lineRule()]);
      osmWay(1, [[0, 0], [60, 0]], SIDEWALK);
      const a = feature('a', [[0, 1.5], [150, 1.5]], SIDEWALK);

      const first = conflation.getResult(ds, a).runs[1];
      assert.closeTo(first.range[0], 60 / 150, 0.02);
      assert.strictEqual(first.range[1], 1);

      conflation.invalidate();
      const second = conflation.getResult(ds, a).runs[1];
      assert.notStrictEqual(second, first);
      assert.strictEqual(second.datum.id, first.datum.id);
    });
  });


  describe('acted ranges', () => {
    it('a run the user accepted drops out, even though the line now matches there', () => {
      enable([lineRule()]);
      osmWay(1, [[0, 0], [60, 0]], SIDEWALK);
      const a = feature('a', [[0, 1.5], [150, 1.5]], SIDEWALK);
      const newRun = conflation.getResult(ds, a).runs[1];

      // Accepted: the new run is in OSM now, and the user acted on its range.
      osmWay(2, [[60, 0], [150, 0]], SIDEWALK);
      acted.set('test:a', [newRun.range]);
      conflation.invalidate();

      const after = conflation.getResult(ds, a);
      assert.deepEqual(after.runs.map(r => r.status), ['matched']);
      assert.isBelow(after.runs[0].range[1], newRun.range[0] + 1e-9);
    });

    it('the rest of a partly ignored line is its own run, which joins nothing where it was cut', () => {
      enable([lineRule()]);
      const a = feature('a', [[0, 0], [100, 0]], SIDEWALK);
      acted.set('test:a', [[0.5, 1]]);

      const runs = conflation.getResult(ds, a).runs;
      assert.lengthOf(runs, 1);
      assert.deepEqual(runs[0].range, [0, 0.5]);
      assert.strictEqual(runs[0].datum.id, 'a@0-0.5');
      assert.isUndefined(runs[0].endJoin);
      assert.isBelow(meters(runs[0].coords.at(-1), loc(50, 0)), 0.01);
    });

    it('marks the samples in a stretch the user acted on, and not the ones in the runs that are left', () => {
      enable([lineRule()]);
      const a = feature('a', [[0, 0], [100, 0]], SIDEWALK);
      const before = conflation.getResult(ds, a);
      assert.isFalse(before.boxes.some(box => box.acted));

      acted.set('test:a', [[0.5, 1]]);
      conflation.invalidate();

      const after = conflation.getResult(ds, a);
      for (const box of after.boxes) {
        const x = meters(loc(0, 0), Rapid.sdk.projWorldToWgs84(box.coord));
        // (the sample at 50 m is where the run that's left ends, so it stays)
        assert.strictEqual(!!box.acted, x > 50.01, `sample at ${x.toFixed(1)} m`);
      }
    });

    it('marks every sample of a line acted on in full', () => {
      enable([lineRule()]);
      osmWay(1, [[0, 0], [60, 0]], SIDEWALK);
      const a = feature('a', [[0, 1.5], [150, 1.5]], SIDEWALK);
      acted.set('test:a', [[0, 1]]);

      const boxes = conflation.getResult(ds, a).boxes;
      assert.isAbove(boxes.length, 10);
      assert.isTrue(boxes.every(box => box.acted));
    });

    it('marks the samples in a sliver left beside a stretch the user acted on', () => {
      enable([lineRule()]);   // sameDist 3, so samples are 3 m apart
      const a = feature('a', [[0, 0], [100, 0]], SIDEWALK);
      acted.set('test:a', [[0, 0.98]]);   // the last 2 m are too short to offer

      const result = conflation.getResult(ds, a);
      assert.lengthOf(result.runs, 0);
      assert.isTrue(result.boxes.every(box => box.acted));
    });

    it('a line acted on in full has no runs, matched or not', () => {
      enable([lineRule()]);
      osmWay(1, [[0, 0], [60, 0]], SIDEWALK);
      const a = feature('a', [[0, 1.5], [150, 1.5]], SIDEWALK);
      acted.set('test:a', [[0, 1]]);
      assert.lengthOf(conflation.getResult(ds, a).runs, 0);
    });

    it('drops a sliver left over that is shorter than the sample spacing', () => {
      enable([lineRule()]);   // sameDist 3, so samples are 3 m apart
      const a = feature('a', [[0, 0], [100, 0]], SIDEWALK);
      acted.set('test:a', [[0, 0.99]]);   // leaves 1 m
      assert.lengthOf(conflation.getResult(ds, a).runs, 0);
    });

    it('the run after a dropped sliver takes it into its range, so acting on every run covers the line', () => {
      enable([lineRule()]);
      ds.conflation.showMatched = true;
      osmWay(1, [[0, 0], [60, 0]], SIDEWALK);
      const a = feature('a', [[0, 1.5], [150, 1.5]], SIDEWALK);
      const [matchedRun, newRun] = conflation.getResult(ds, a).runs;
      const boundary = matchedRun.range[1];

      // The user acted on the already-mapped stretch, but its range came out 1 m short of where it
      // matches now (the hunt saw `@0-0.7216` followed by `@0.7519-1`).
      const cut = boundary - 1 / 150;
      acted.set('test:a', [[0, cut]]);
      conflation.invalidate();

      const runs = conflation.getResult(ds, a).runs;
      assert.lengthOf(runs, 1);
      assert.strictEqual(runs[0].status, 'unmatched');
      assert.deepEqual(runs[0].range, [cut, 1]);           // it reaches back over the sliver...
      assert.deepEqual(runs[0].coords, newRun.coords);     // ...but is drawn (and accepted) as before
      assert.strictEqual(runs[0].datum.dataID, Rapid.pieceID('test:a', [cut, 1], 150));
    });

    it('the run before a dropped sliver takes it into its range, if they touch', () => {
      enable([lineRule()]);
      ds.conflation.showMatched = true;
      osmWay(1, [[0, 0], [60, 0]], SIDEWALK);
      const a = feature('a', [[0, 1.5], [150, 1.5]], SIDEWALK);
      const [matchedRun] = conflation.getResult(ds, a).runs;
      const boundary = matchedRun.range[1];

      const cut = boundary + 1 / 150;   // the user acted on all but the first meter of the new stretch
      acted.set('test:a', [[cut, 1]]);
      conflation.invalidate();

      const runs = conflation.getResult(ds, a).runs;
      assert.lengthOf(runs, 1);
      assert.strictEqual(runs[0].status, 'matched');
      assert.deepEqual(runs[0].range, [0, cut]);
      assert.deepEqual(runs[0].coords, matchedRun.coords);
    });
  });


});
