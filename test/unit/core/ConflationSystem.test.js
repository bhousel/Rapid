import { afterEach, beforeEach, describe, it, mock, spyOn } from 'bun:test';
import { assert } from 'chai';
import * as Rapid from '../../../modules/headless.js';
import osmRulesets from '../../../data/osm_rulesets.json5';


// All test data here is synthetic: a small street grid generated in code.
// Positions are in meters east (x) and north (y) of an arbitrary origin.
const ORIGIN = [10, 40];

function loc(x, y) {
  return [
    ORIGIN[0] + Rapid.geoMetersToLon(x, ORIGIN[1]),
    ORIGIN[1] + Rapid.geoMetersToLat(y)
  ];
}

// Distance between two WGS84 locs, in meters (fine for the short distances used here).
function meters(a, b) {
  const dx = Rapid.geoLonToMeters(b[0] - a[0], ORIGIN[1]);
  const dy = Rapid.geoLatToMeters(b[1] - a[1]);
  return Math.hypot(dx, dy);
}

// Where a join is, as a WGS84 loc (joins are kept in world coordinates).
function joinLoc(join) {
  return Rapid.projWorldToWgs84(join.coord);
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

  // Makes a source area, as a custom dataset would load it: an outer ring of [x, y] positions, and
  // any holes after it.
  function area(id, rings, properties) {
    const geojson = {
      type: 'Feature',
      id: id,
      properties: properties,
      geometry: { type: 'Polygon', coordinates: rings.map(ring => ring.map(p => loc(...p))) }
    };
    return new Rapid.GeoJSONData(context, { id: id, spatialID: 'test', datasetID: 'test', geojson: geojson });
  }

  // Makes a source point, as a custom dataset would load it.
  function point(id, p, properties) {
    const geojson = { type: 'Feature', id: id, properties: properties, geometry: { type: 'Point', coordinates: loc(...p) } };
    return new Rapid.GeoJSONData(context, { id: id, spatialID: 'test', datasetID: 'test', geojson: geojson });
  }

  // Adds an OSM node to the editor's base graph, at an [x, y] position.
  function osmNode(id, p, tags) {
    const node = new Rapid.OsmNode(context, { id: `n${id}`, loc: loc(...p), tags: tags });
    editor.merge([node]);
    return node;
  }

  // A square ring of [x, y] positions, from a corner and a size (meters).
  function square(x, y, size) {
    return [[x, y], [x + size, y], [x + size, y + size], [x, y + size], [x, y]];
  }

  // A line rule like a user might set up: "same" within 3 m / 30°.
  // By default the candidate must be a footway.
  const SAME_HIGHWAY_AND_KIND = 'same(tags.highway, candidate.highway) && sameKind(tags, candidate)';

  function lineRule(overrides = {}) {
    return Object.assign({
      source: { geometry: 'line' },
      candidate: { geometry: 'line' },
      formula: 'candidate.highway == "footway"',
      sameDist: 3,
      sameAngle: 30
    }, overrides);
  }

  // The ends of a line join lines of its own kind, and the kinds are lists of the schema's
  // (see `data/osm_rulesets.json5`): a line that's walked on joins lines that are walked on, a road joins roads.
  const KIND_LISTS = {
    path_highway_values: ['path', 'footway', 'cycleway', 'steps'],
    major_highway_values: ['residential', 'tertiary'],
    minor_highway_values: ['service']
  };

  function enable(rules, joinEnds = true) {
    ds.conflated = true;
    ds.conflation = { showMatched: false, rules: rules, joinEnds: joinEnds, joinCrossings: true };
  }

  // Replaces the schema with one that has these presets too, for the rules that ask what kind of
  // thing a feature is (`sameKind()`).
  function withSchema(presets = {}) {
    const schema = context.systems.schema = new Rapid.SchemaSystem(context);
    schema.requestedAssetIDs = '';
    return schema.initAsync()
      .then(() => schema.merge(osmRulesets))   // the validators that join an accepted line go by these
      .then(() => schema.merge({ assetID: 'test', scopes: [{ scope: 'osm', variables: KIND_LISTS, presets: presets }] }))
      .then(() => conflation.invalidate());
  }

  // What a line of the dataset joins when it's accepted, for the tests that ask about joins.
  // The conflation knows what a run joins where it was cut from a longer line (`LineRun.startJoin`,
  // `endJoin`). What the ends of the line itself join is found when the line is accepted, by the
  // almost junction validator, with the function that the conflation calls too (`findEndJoin`).
  // So this accepts each new run that has an end of the line on a scratch graph, looks at what its
  // ends got connected to, and returns the conflation's result with those joins on its runs too.
  function withEndJoins(datum) {
    const result = conflation.getResult(ds, datum);
    if (!result?.runs) return result;

    const runs = result.runs.map(run => {
      const atStart = run.range[0] === 0;
      const atEnd = run.range[1] === 1;
      if (run.status !== 'unmatched' || (!atStart && !atEnd)) return run;

      const ends = acceptedEnds(run.datum ?? datum);
      const copy = { ...run };
      if (atStart && !copy.startJoin && ends.start) copy.startJoin = ends.start;
      if (atEnd && !copy.endJoin && ends.end) copy.endJoin = ends.end;
      return copy;
    });
    return { ...result, runs: runs };
  }

  // Accepts a line on a scratch graph, and returns what each end of the new way is connected to:
  // an existing node of a way (`nodeID`), or a new node on one (`edge`).
  function acceptedEnds(datum) {
    const stable = editor.stable.graph;
    const catalog = context.systems.rapid.catalog;
    const osm = context.services.osm;
    const dictionary = ds.dictionary;
    if (!dictionary) {
      ds.dictionary = new Rapid.RapidDataDictionary(context);
      ds.dictionary.transforms = [{ order: 0, value: 'source' }];
    }
    context.systems.rapid.catalog = new Map([[ds.id, ds]]);
    context.services.osm = undefined;   // with no OSM service, the validators take the map's data as all here

    try {
      const graph = new Rapid.Graph(stable);
      const action = Rapid.actionRapidAcceptFeature(datum);
      action(graph);
      const way = graph.hasEntity(action.getNewID());
      if (!way) return {};

      const joinAt = (nodeID) => {
        const node = graph.entity(nodeID);
        const others = graph.parentWays(node).filter(other => other.id !== way.id);
        if (!others.length) return undefined;
        const join = { wayID: others[0].id, wayIDs: others.map(other => other.id), coord: Rapid.projWgs84ToWorld(node.loc) };

        // Was a node of that way there already? (A merge keeps the ID of a node with a version,
        // and these tests' nodes have none, so the node is told by where it is.)
        for (const other of others) {
          const before = stable.hasEntity(other.id);
          const was = before?.nodes.find(id => Rapid.vecEqual(stable.entity(id).loc, node.loc, 1e-9));
          if (was) {
            join.nodeID = was;
            join.wayID = other.id;
            return join;
          }
        }
        const i = others[0].nodes.indexOf(nodeID);
        join.edge = [others[0].nodes[i - 1], others[0].nodes[i + 1]];
        return join;
      };
      return { start: joinAt(way.first()), end: joinAt(way.last()), way: way, graph: graph };

    } finally {
      ds.dictionary = dictionary;
      context.systems.rapid.catalog = catalog;
      context.services.osm = osm;
    }
  }

  // Says that there is an OSM service to download from. Then OSM data counts as loaded only where
  // a tile of it has been merged into the editor (see `tileMerged`): nowhere, to begin with.
  // An OSM service whose tiles are 100 m squares, with ids from where they are
  function withOsmService() {
    context.services.osm = {
      isDataLoaded: () => false,   // (what the validators ask, when a line is accepted)
      maxWantedTiles: 50,
      getTileAtLoc: wgs84 => {
        const [x, y] = [100, 100].map((size, i) => Math.floor((i ? Rapid.geoLatToMeters(wgs84[1] - ORIGIN[1]) : Rapid.geoLonToMeters(wgs84[0] - ORIGIN[0], ORIGIN[1])) / size));
        const min = loc(100 * x, 100 * y);
        const max = loc(100 * (x + 1), 100 * (y + 1));
        return { id: `${x},${y}`, wgs84Extent: new Rapid.Extent(min, max) };
      }
    };
  }

  // Says that a tile of OSM data covering some [x, y] positions has been downloaded and merged.
  let tileCount = 0;
  function tileMerged(points) {
    const coords = points.map(p => Rapid.projWgs84ToWorld(loc(...p)));
    const min = [Math.min(...coords.map(c => c[0])), Math.min(...coords.map(c => c[1]))];
    const max = [Math.max(...coords.map(c => c[0])), Math.max(...coords.map(c => c[1]))];
    return editor.mergeAsync([], { id: `tile-${tileCount++}`, worldExtent: new Rapid.Extent(min, max) });
  }


  beforeEach(() => {
    context = new Rapid.MockContext();
    context.systems = {
      editor:   null,
      l10n:     new Rapid.LocalizationSystem(context),   // (a validator names features to put two issues in order)
      rapid:    new Rapid.MockSystem(context),
      spatial:  new Rapid.SpatialSystem(context),
      storage:  new Rapid.MockSystem(context)
    };
    editor = context.systems.editor = new Rapid.EditSystem(context);
    conflation = context.systems.conflation = new Rapid.ConflationSystem(context);

    // The ranges of lines that the user accepted or ignored, by data ID (see `RapidSystem.actedRanges`)
    acted = new Map();
    context.systems.rapid.actedRanges = (dataID) => acted.get(dataID) ?? [];
    context.systems.rapid.tables = new Map();      // (the lookup tables, and their rows as formulas read them, see `saveTable`)
    context.systems.rapid.tableRows = new Map();
    ds = new Rapid.RapidDataset(context, { id: 'test', custom: true });
    context.systems.rapid.catalog = new Map([[ds.id, ds]]);

    return conflation.initAsync()
      .then(() => editor.startAsync())
      .then(() => conflation.startAsync())
      .then(() => withSchema());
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
    it('datasets start with conflation disabled, and no rules', () => {
      assert.isFalse(ds.conflated);
      assert.isFalse(conflation.isEnabled(ds));
      assert.deepEqual(ds.conflation.rules, []);
    });

    it('matchRulesFor gives rules for addresses, footways, buildings and things', () => {
      const [address, ...rest] = Rapid.matchRulesFor('addresses');
      assert.lengthOf(rest, 1);
      assert.deepEqual([address, ...rest].map(r => `${r.source.geometry}>${r.candidate.geometry}`), ['point>point', 'point>area']);
      assert.strictEqual(address.formula, 'same(tags["addr:housenumber"], candidate["addr:housenumber"]) && same(tags["addr:street"], candidate["addr:street"])');
      assert.strictEqual(rest[0].formula, address.formula);

      const [footway] = Rapid.matchRulesFor('footways');
      assert.strictEqual(footway.formula, 'tags.highway in lists.path_highway_values && candidate.highway in lists.path_highway_values && (candidate.foot != "no" || same(tags.highway, candidate.highway))');

      const [building] = Rapid.matchRulesFor('buildings');
      assert.strictEqual(building.formula, 'tags.building != null && tags.building != "no" && candidate.building != null && candidate.building != "no"');
      assert.strictEqual(building.sameDist, 0);
      assert.isAbove(building.minOverlap, 0);

      const things = Rapid.matchRulesFor('things');
      assert.deepEqual(things.map(r => `${r.source.geometry}>${r.candidate.geometry}`), ['point>point', 'point>area']);
      assert.deepEqual(things.map(r => r.formula), ['sameKind(tags, candidate)', 'sameKind(tags, candidate)']);
    });

    it('matchRulesFor gives new rules for roads: a road beside a road of any class', () => {
      enable(Rapid.matchRulesFor('roads'));
      osmWay(1, [[0, 0], [100, 0]], { highway: 'service' });
      osmWay(2, [[0, 20], [100, 20]], SIDEWALK);
      const statusAt = (id, y, tags) => conflation.getResult(ds, feature(id, [[0, y], [100, y]], tags)).status;

      assert.strictEqual(statusAt('a', 9.5, { highway: 'residential' }), 'matched', 'another class');
      assert.strictEqual(statusAt('b', 10.5, { highway: 'residential' }), 'unmatched', 'too far to the side');
      assert.strictEqual(statusAt('c', 21.5, { highway: 'residential' }), 'unmatched', 'a sidewalk');
      assert.strictEqual(statusAt('d', 1.5, SIDEWALK), 'unmatched', 'the source is a sidewalk');
    });

    it('datasets start with their lines joining what\'s there, at their ends and where they cross', () => {
      assert.isTrue(ds.conflation.joinEnds);
      assert.isTrue(ds.conflation.joinCrossings);
    });

    it('conflationSettings fills in what settings leave out, and keeps what they have', () => {
      // Settings saved before a setting existed have none for it.
      const rules = [lineRule()];
      const old = Rapid.conflationSettings({ showMatched: true, rules: rules });
      assert.isTrue(old.showMatched);
      assert.deepEqual(old.rules, rules);
      assert.notStrictEqual(old.rules[0], rules[0]);   // a copy
      assert.isTrue(old.joinEnds);
      assert.isTrue(old.joinCrossings);

      // Off is a setting too.
      assert.isFalse(Rapid.conflationSettings({ joinEnds: false }).joinEnds);
      assert.isFalse(Rapid.conflationSettings({ joinCrossings: false }).joinCrossings);
    });

    it('a dataset starts with no rules, and matches nothing until it has some', () => {
      assert.deepEqual(Rapid.conflationSettings().rules, []);
      osmWay(1, [[0, 0], [100, 0]], SIDEWALK);
      enable([]);
      assert.notStrictEqual(conflation.getResult(ds, feature('a', [[0, 1.5], [100, 1.5]], SIDEWALK))?.status, 'matched');
    });

    it('matchRulesFor gives new rules for footways: a path beside any path that people may walk on', () => {
      const rules = Rapid.matchRulesFor('footways');
      assert.notStrictEqual(rules[0], Rapid.matchRulesFor('footways')[0]);   // a copy
      enable(rules);

      osmWay(1, [[0, 0], [100, 0]], { highway: 'path' });
      osmWay(2, [[0, 20], [100, 20]], { highway: 'cycleway', foot: 'no' });
      osmWay(3, [[0, 40], [100, 40]], { highway: 'residential' });
      osmWay(4, [[0, 60], [100, 60]], { barrier: 'fence' });
      const statusAt = (id, y, tags = SIDEWALK) => conflation.getResult(ds, feature(id, [[0, y], [100, y]], tags)).status;

      assert.strictEqual(statusAt('a', 3.5), 'matched');
      assert.strictEqual(statusAt('b', 4.5), 'unmatched', 'too far to the side');
      assert.strictEqual(statusAt('c', 21.5), 'unmatched', 'not for people walking');
      assert.strictEqual(statusAt('h', 21.5, { highway: 'cycleway' }), 'matched', 'the same cycleway');
      assert.strictEqual(statusAt('d', 41.5), 'unmatched', 'a road');
      assert.strictEqual(statusAt('e', 61.5), 'unmatched', 'a fence');
      assert.strictEqual(statusAt('f', 1.5, { highway: 'residential' }), 'unmatched', 'the source is a road');
      assert.strictEqual(statusAt('g', 1.5, {}), 'unmatched', 'the source has no highway');
    });

    it('a rule\'s conditions are CEL, with the schema\'s lists, and a condition that fails isn\'t met', () => {
      osmWay(1, [[0, 0], [100, 0]], { highway: 'path', foot: 'designated' });
      const a = feature('a', [[0, 1.5], [100, 1.5]], SIDEWALK);
      const status = formula => {
        enable([lineRule({ formula: formula })]);
        conflation.invalidate();
        return conflation.getResult(ds, a).status;
      };
      assert.strictEqual(status('candidate.highway in lists.path_highway_values && candidate.foot != "no"'), 'matched');
      assert.strictEqual(status('candidate.highway in lists["path_highway_values"]'), 'matched', 'in brackets too');
      assert.strictEqual(status('candidate.highway in lists.path_highway_values && candidate.tunnel == null'), 'matched', 'a tag that isn\'t there is null');
      assert.strictEqual(status('candidate.highway in lists.major_highway_values'), 'unmatched');
      assert.strictEqual(status('candidate.highway in path_highway_values'), 'unmatched', 'a list by itself is an unknown name: it\'s in `lists`');
      assert.strictEqual(status('double(candidate.width) > 2.0'), 'unmatched', 'fails: there\'s no width');
      assert.strictEqual(status('candidate.highway'), 'unmatched', 'not true: a string');
      assert.strictEqual(status('candidate.highway ='), 'unmatched', 'can\'t be parsed');
      assert.strictEqual(status(''), 'matched', 'none: any tags');
    });

    it('a rule\'s formula reads both features\' tags, as `tags` and `candidate`, and the source\'s fields as `source`', () => {
      osmWay(1, [[0, 0], [100, 0]], { highway: 'footway', footway: 'sidewalk', surface: 'asphalt' });
      ds.dictionary = new Rapid.RapidDataDictionary(context);
      ds.dictionary.transforms = [{ order: 0, value: 'source' }, { order: 1, value: '{"SURFACE": null, "surface": source.SURFACE}' }];
      const a = feature('a', [[0, 1.5], [100, 1.5]], { highway: 'footway', SURFACE: 'asphalt' });
      const status = formula => {
        enable([{ source: { geometry: 'line' }, candidate: { geometry: 'line' }, formula: formula, sameDist: 3, sameAngle: 30 }]);
        conflation.invalidate();
        return conflation.getResult(ds, a).status;
      };
      assert.strictEqual(status('same(tags.highway, candidate.highway) && same(tags.surface, candidate.surface)'), 'matched');
      assert.strictEqual(status('tags.highway == "footway" && candidate.footway == "sidewalk"'), 'matched', 'a part about one side alone');
      assert.strictEqual(status('same(tags.footway, candidate.footway)'), 'unmatched', 'same() needs both values');
      assert.strictEqual(status('tags.footway == candidate.crossing'), 'matched', 'two tags that aren\'t there are both null');
      assert.strictEqual(status('tags.highway == "path" || same(tags.surface, candidate.surface)'), 'matched');
      assert.strictEqual(status('same(source.SURFACE, candidate.surface) && tags.SURFACE == null'), 'matched', 'the source\'s fields, before the Transform step');
      assert.strictEqual(status('candidate.highway in lists.major_highway_values'), 'unmatched', 'the schema\'s lists');
      assert.strictEqual(status('tags.highway =='), 'unmatched', 'can\'t be parsed');
      assert.strictEqual(status('highway == "footway"'), 'unmatched', 'a name by itself is nothing');
      assert.strictEqual(status('tags.highway == "footway" && !(candidate.highway == "cycleway")'), 'matched', 'a part in brackets');
      assert.strictEqual(status('!(tags.highway in ["path", "cycleway"]) && ((candidate.footway) == "sidewalk" || (candidate.foot) == "yes")'), 'matched');
      assert.strictEqual(status('tags.highway == "footway" && !(candidate.highway == "footway")'), 'unmatched');
      assert.strictEqual(status(''), 'matched', 'none: any tags');
    });

    describe('conflationSettings brings a rule of Rapid 3.0.0-pre.5 up to date', () => {
      const LINES = { source: { geometry: 'line' }, candidate: { geometry: 'line' }, sameDist: 3 };
      const read = rule => Rapid.conflationSettings({ rules: [{ ...LINES, ...rule }] }).rules[0];

      it('writes its conditions as one formula', () => {
        const rule = {
          source: { geometry: 'line', props: [{ key: 'highway', op: 'in', value: 'var(path_highway_values)' }, { key: 'addr:street' }] },
          candidate: { geometry: 'line', props: [{ key: 'foot', op: '!=', value: 'no' }, { key: 'highway', op: 'in', value: ['footway', 'path'] }] },
          sameKeys: ['highway', 'addr:street'],
          samePreset: true
        };
        const before = structuredClone(rule);
        assert.deepEqual(read(rule), {
          ...LINES,
          formula: 'tags.highway in lists.path_highway_values && tags["addr:street"] != null && tags["addr:street"] != "no" && ' +
            'candidate.foot != "no" && candidate.highway in ["footway", "path"] && ' +
            'same(tags.highway, candidate.highway) && same(tags["addr:street"], candidate["addr:street"]) && sameKind(tags, candidate)'
        });
        assert.deepEqual(rule, before, 'the given settings aren\'t changed');
      });

      it('reads `target` as `candidate`, with its conditions', () => {
        const rule = Rapid.conflationSettings({ rules: [
          { source: { geometry: 'line' }, target: { geometry: 'area', props: [{ key: 'building', value: 'yes' }] }, sameDist: 3 }
        ] }).rules[0];
        assert.deepEqual(rule, { source: { geometry: 'line' }, candidate: { geometry: 'area' }, formula: 'candidate.building == "yes"', sameDist: 3 });
      });

      it('has no formula for a rule with no conditions', () => {
        assert.deepEqual(read({ samePreset: false, sameKeys: [] }), LINES);
      });

      it('leaves a rule of today as it is, and one that\'s up to date already', () => {
        assert.deepEqual(read({ formula: 'same(tags.a, candidate.a)' }), { ...LINES, formula: 'same(tags.a, candidate.a)' });
        assert.deepEqual(read({ formula: '' }), { ...LINES, formula: '' });
        assert.deepEqual(read({ formula: 'same(tags.a, candidate.a)', sameKeys: ['b'] }), { ...LINES, formula: 'same(tags.a, candidate.a)' }, 'its formula is what counts');
        const once = read({ sameKeys: ['highway'], samePreset: true });
        assert.deepEqual(read(once), once);
      });

      it('matches nothing by a condition that can\'t be read, rather than failing to load', () => {
        assert.strictEqual(read({ source: { geometry: 'line', props: [{ value: 'x' }] }, sameKeys: ['highway'] }).formula, 'false && same(tags.highway, candidate.highway)');
      });
    });

    it('testRule says whether a condition holds for two features\' tags, and which parts do', () => {
      const result = conflation.testRule('same(tags.highway, candidate.highway) && source.WIDTH == "2" && candidate.surface == "paved"',
        { tags: { highway: 'footway' }, fields: { WIDTH: '2' }, geometry: 'line' }, { tags: { highway: 'footway', surface: 'gravel' }, geometry: 'line' });
      assert.isFalse(result.value);
      assert.deepEqual(result.parts, [
        { text: 'same(tags.highway, candidate.highway)', holds: true },
        { text: 'source.WIDTH == "2"', holds: true },
        { text: 'candidate.surface == "paved"', holds: false }
      ]);
      assert.isNull(result.error);

      const bracketed = conflation.testRule('tags.highway == "footway" && !(candidate.highway == "cycleway")',
        { tags: { highway: 'footway' }, fields: {}, geometry: 'line' }, { tags: { highway: 'footway' }, geometry: 'line' });
      assert.isTrue(bracketed.value);
      assert.deepEqual(bracketed.parts, [
        { text: 'tags.highway == "footway"', holds: true },
        { text: '!(candidate.highway == "cycleway")', holds: true }
      ]);
      assert.isNull(bracketed.error);
      assert.match(conflation.testRule('tags.highway ==', { tags: {}, fields: {}, geometry: 'line' }, { tags: {}, geometry: 'line' }).error, /./);

      // A part that fails doesn't fail a rule that's false anyway, as when it matches
      const width = conflation.testRule('tags.highway == "road" && double(tags.width) > 2.0',
        { tags: { highway: 'path', width: '3 m' }, fields: {}, geometry: 'line' }, { tags: {}, geometry: 'line' });
      assert.isFalse(width.value);
      assert.isNull(width.error);
    });

    it('ruleTester tests a condition on many sources with one candidate, and throws for one it fails for', () => {
      const test = conflation.ruleTester('tags.highway == candidate.highway && int(source.WIDTH) > 1', 'line', { tags: { highway: 'footway' }, geometry: 'line' });
      assert.isTrue(test({ tags: { highway: 'footway' }, fields: { WIDTH: '2' } }));
      assert.isFalse(test({ tags: { highway: 'path' }, fields: { WIDTH: '2' } }));
      assert.throws(() => test({ tags: { highway: 'footway' }, fields: { WIDTH: 'wide' } }));
      assert.isNull(conflation.ruleTester('tags.highway ==', 'line', { tags: {}, geometry: 'line' }), 'one that can\'t be read');
    });

    it('conflationSettings drops the "near" band that old rules carry', () => {
      const rule = { ...lineRule(), nearDist: 10, nearAngle: 45 };
      const settings = Rapid.conflationSettings({ rules: [rule] });
      assert.notProperty(settings.rules[0], 'nearDist');
      assert.notProperty(settings.rules[0], 'nearAngle');
      assert.strictEqual(settings.rules[0].sameDist, rule.sameDist);
      assert.property(rule, 'nearDist');   // the given settings aren't changed
    });

    it('returns undefined when conflation is disabled', () => {
      osmWay(1, [[0, 0], [100, 0]], SIDEWALK);
      assert.isUndefined(conflation.getResult(ds, feature('a', [[0, 1.5], [100, 1.5]], SIDEWALK)));
    });

    it('returns undefined when no rule covers the source geometry', () => {
      enable([{ source: { geometry: 'point' }, candidate: { geometry: 'point' }, sameDist: 3 }]);
      osmWay(1, [[0, 0], [100, 0]], SIDEWALK);
      assert.isUndefined(conflation.getResult(ds, feature('a', [[0, 1.5], [100, 1.5]], SIDEWALK)));
    });
  });


  describe('rules', () => {
    // The three requests that the rule shape was designed around, from least to most specific.

    it('"a nearby line counts, regardless of tagging"', () => {
      enable([lineRule({ formula: '' })]);
      osmWay(1, [[0, 0], [100, 0]], RAILWAY);
      assert.strictEqual(conflation.getResult(ds, feature('a', [[0, 1.5], [100, 1.5]], SIDEWALK)).status, 'matched');
    });

    it('"both have a highway tag, any value"', () => {
      enable([lineRule({ formula: 'tags.highway != null && candidate.highway != null' })]);
      osmWay(1, [[0, 0], [100, 0]], LIVING_STREET);
      osmWay(2, [[0, 50], [100, 50]], RAILWAY);

      // sidewalk vs living street: both have `highway`, so this is a positive match
      assert.strictEqual(conflation.getResult(ds, feature('a', [[0, 1.5], [100, 1.5]], SIDEWALK)).status, 'matched');
      // sidewalk vs railway: the railway has no `highway`
      assert.strictEqual(conflation.getResult(ds, feature('b', [[0, 51.5], [100, 51.5]], SIDEWALK)).status, 'unmatched');
    });

    it('"both have the same highway value"', () => {
      enable([lineRule({ formula: 'same(tags.highway, candidate.highway)' })]);
      osmWay(1, [[0, 0], [100, 0]], LIVING_STREET);
      osmWay(2, [[0, 50], [100, 50]], SIDEWALK);

      // sidewalk vs living street: different `highway` values, so a negative match
      assert.strictEqual(conflation.getResult(ds, feature('a', [[0, 1.5], [100, 1.5]], SIDEWALK)).status, 'unmatched');
      // sidewalk vs sidewalk
      assert.strictEqual(conflation.getResult(ds, feature('b', [[0, 51.5], [100, 51.5]], SIDEWALK)).status, 'matched');
      // a source without `highway` can't agree with anything on it
      assert.strictEqual(conflation.getResult(ds, feature('c', [[0, 51.5], [100, 51.5]], {})).status, 'unmatched');
    });

    it('a rule can require several keys to agree, so a crossing never matches a sidewalk', () => {
      enable([lineRule({ formula: 'same(tags.highway, candidate.highway) && same(tags.footway, candidate.footway)' })]);
      osmWay(1, [[0, 0], [100, 0]], SIDEWALK);
      assert.strictEqual(conflation.getResult(ds, feature('a', [[0, 1.5], [100, 1.5]], CROSSING)).status, 'unmatched');
      assert.strictEqual(conflation.getResult(ds, feature('b', [[0, 1.5], [100, 1.5]], SIDEWALK)).status, 'matched');
    });

    it('a source that fails the source conditions is still tested, and comes out new', () => {
      enable([lineRule({ formula: 'tags.highway == "footway" && candidate.highway == "footway"' })]);
      osmWay(1, [[0, 0], [100, 0]], SIDEWALK);
      const result = conflation.getResult(ds, feature('a', [[0, 1.5], [100, 1.5]], LIVING_STREET));
      assert.isOk(result);
      assert.strictEqual(result.status, 'unmatched');
    });

    it('any one rule saying "same" is enough (OR across rules)', () => {
      enable([
        lineRule({ formula: 'same(tags.highway, candidate.highway)' }),
        lineRule({   // the source's `living_street` counts as the candidate's `path` or `footway`
          formula: 'tags.highway == "living_street" && candidate.highway in ["path", "footway"]'
        })
      ]);
      osmWay(1, [[0, 0], [100, 0]], PATH);

      assert.strictEqual(conflation.getResult(ds, feature('a', [[0, 1.5], [100, 1.5]], LIVING_STREET)).status, 'matched');
      assert.strictEqual(conflation.getResult(ds, feature('b', [[0, 1.5], [100, 1.5]], SIDEWALK)).status, 'unmatched');
    });

    it('candidate conditions can exclude features, like private ways', () => {
      enable([lineRule({ formula: 'candidate.access != "private"' })]);
      osmWay(1, [[0, 0], [100, 0]], { ...SIDEWALK, access: 'private' });
      assert.strictEqual(conflation.getResult(ds, feature('a', [[0, 1.5], [100, 1.5]], SIDEWALK)).status, 'unmatched');
    });

    it('candidate conditions use the OSM feature\'s tags', () => {
      enable([lineRule()]);
      osmWay(1, [[0, 0], [100, 0]], RESIDENTIAL);   // a road, not a footway
      assert.strictEqual(conflation.getResult(ds, feature('a', [[0, 1.5], [100, 1.5]], SIDEWALK)).status, 'unmatched');
    });

    it('source conditions use the tags after the data mapping', () => {
      ds.dictionary = new Rapid.RapidDataDictionary(context);
      ds.dictionary.transforms = [{ order: 0, value: '{"highway": source.TYPE}' }];
      enable([lineRule({ formula: 'tags.highway == "footway" && candidate.highway == "footway"' })]);
      osmWay(1, [[0, 0], [100, 0]], SIDEWALK);
      assert.strictEqual(conflation.getResult(ds, feature('a', [[0, 1.5], [100, 1.5]], { TYPE: 'footway' })).status, 'matched');
    });
  });


  describe('sameKind()', () => {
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
    const sameKind = () => lineRule({ formula: 'sameKind(tags, candidate)' });
    // A source line beside a longer OSM way with several segments. (Beside a single segment, with
    // both its ends joining that segment's nodes, a line is already mapped whatever its kind:
    // accepting it would add a second way between the same two nodes.)
    const statusBeside = (wayTags, sourceTags) => {
      osmWay(1, [[-20, 0], [30, 0], [70, 0], [120, 0]], wayTags);
      return withEndJoins(feature('a', [[0, 1.5], [100, 1.5]], sourceTags)).status;
    };

    beforeEach(() => withSchema(PRESETS));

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

    it('a candidate that only a generic preset matches is no kind of thing', () => {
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
        { order: 0, value: '{"highway": "footway"}' },
        { order: 1, value: '{"footway": source.TYPE}' }
      ];
      enable([sameKind()]);
      assert.strictEqual(statusBeside(SIDEWALK, { TYPE: 'sidewalk' }), 'matched');
    });

    it('a rule without sameKind() does not compare kinds', () => {
      enable([lineRule({ formula: '' })]);
      assert.strictEqual(statusBeside(PATH, SIDEWALK), 'matched');
    });

    it('without a schema there are no kinds to compare, and sameKind() is not applied', () => {
      context.systems.schema = undefined;
      enable([sameKind()]);
      assert.strictEqual(statusBeside(PATH, SIDEWALK), 'matched');
    });

    it('a line end joins a candidate of another kind', () => {
      // A sidewalk that ends at a path: the path isn't the sidewalk, but the sidewalk connects to it.
      enable([sameKind()]);
      osmWay(1, [[0, 0], [100, 0]], PATH);
      const a = feature('a', [[50, 0.5], [50, 40]], SIDEWALK);

      const result = withEndJoins(a);
      assert.strictEqual(result.status, 'unmatched');
      assert.strictEqual(result.runs[0].startJoin.wayID, 'w1');
    });

    it('a short diagonal across both ends of a way that it could never be is new', () => {
      // A short diagonal across a segment of a way, with an end at each of its nodes. Across a
      // footway, the diagonal is that segment, already mapped. A path is another `highway`: no
      // rule takes it for the sidewalk, so the sidewalk is new.
      enable([lineRule({ formula: SAME_HIGHWAY_AND_KIND })]);
      osmWay(1, [[0, 0], [3, 0]], PATH);
      osmWay(2, [[0, 40], [3, 40]], FOOTWAY);

      const acrossPath = withEndJoins(feature('a', [[0.4, -0.8], [2.6, 0.8]], SIDEWALK));   // at 36° to it
      assert.strictEqual(acrossPath.status, 'unmatched');

      assert.strictEqual(withEndJoins(feature('b', [[0.4, 39.2], [2.6, 40.8]], SIDEWALK)).status, 'matched');
    });

    it('remembers the source\'s kind when OSM data changes, and works it out again when the rules or the schema do', () => {
      const schema = context.systems.schema;
      let lookups = 0;
      const matchTags = schema.matchTags.bind(schema);
      schema.matchTags = (...args) => { lookups++; return matchTags(...args); };

      enable([sameKind()]);
      osmWay(1, [[-20, 0], [30, 0], [70, 0], [120, 0]], SIDEWALK);
      const a = feature('a', [[0, 1.5], [100, 1.5]], SIDEWALK);
      assert.strictEqual(withEndJoins(a).status, 'matched');
      const first = lookups;
      assert.isAbove(first, 0);

      // More OSM data arrives: the result is worked out again, the kind isn't.
      // (The way's own preset is remembered on the way, so only the source's lookups are counted.)
      osmWay(2, [[0, 50], [100, 50]], PATH);   // (the editor's `merge` flushes the results)
      assert.strictEqual(withEndJoins(a).status, 'matched');
      assert.strictEqual(lookups, first);

      conflation.invalidate();
      assert.strictEqual(withEndJoins(a).status, 'matched');
      assert.isAbove(lookups, first);
    });

    it('does not work out the kind of a line with nothing near it', () => {
      const schema = context.systems.schema;
      let lookups = 0;
      const matchTags = schema.matchTags.bind(schema);
      schema.matchTags = (...args) => { lookups++; return matchTags(...args); };

      enable([sameKind()]);
      assert.strictEqual(withEndJoins(feature('a', [[0, 1.5], [100, 1.5]], SIDEWALK)).status, 'unmatched');
      assert.strictEqual(lookups, 0);
    });

    it('works in a formula, with the same highway too', () => {
      enable([lineRule({ formula: SAME_HIGHWAY_AND_KIND })]);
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
      assert.lengthOf(result.runs, 1);

      assert.isEmpty(result.candidates);   // a line's samples say what matched
      assert.isTrue(result.samples.every(sample => sample.entityIDs.length === 1 && sample.entityIDs[0] === 'w1'));
      assert.isTrue(result.samples.every(sample => sample.wayIDs[0] === 'w1'));
    });

    it('the same sidewalk is new at sameDist 1', () => {
      enable([lineRule({ sameDist: 1 })]);
      osmWay(1, [[0, 0], [100, 0]], SIDEWALK);
      const result = conflation.getResult(ds, feature('a', [[0, 1.5], [100, 1.5]], SIDEWALK));
      assert.strictEqual(result.status, 'unmatched');
      assert.isTrue(result.samples.every(sample => !sample.entityIDs.length));
    });

    it('lines never match OSM areas unless the candidate asks for them, like building edges along a sidewalk', () => {
      // A building whose south edge runs along y = 0, 1.5 m from the new sidewalk.
      // (`area=yes` because there is no schema here to say that `building` suggests an area.)
      osmWay(1, [[0, 0], [100, 0], [100, 20], [0, 20], [0, 0]], { building: 'yes', area: 'yes' });
      const a = feature('a', [[0, -1.5], [100, -1.5]], SIDEWALK);

      enable([lineRule({ formula: '' })]);
      assert.strictEqual(conflation.getResult(ds, a).status, 'unmatched');

      enable([lineRule({ candidate: { geometry: 'area' }, formula: '' })]);   // explicitly asked for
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

      enable([lineRule({ formula: '' })]);   // a line candidate, no tag conditions
      assert.strictEqual(conflation.getResult(ds, a).status, 'unmatched');

      enable([lineRule({ candidate: { geometry: 'area' }, formula: '' })]);   // explicitly asked for areas
      conflation.invalidate();
      const result = conflation.getResult(ds, a);
      assert.strictEqual(result.status, 'matched');
      assert.deepEqual([...new Set(result.samples.flatMap(b => b.entityIDs))], ['r1']);   // both outers count as one feature, the relation
      assert.sameMembers([...new Set(result.samples.flatMap(b => b.wayIDs))], ['w1', 'w2']);
    });

    it('does not join a new run to the edge of an area', () => {
      osmWay(1, [[0, 0], [50, 0], [50, 20], [0, 20], [0, 0]], { building: 'yes', area: 'yes' });
      const a = feature('a', [[0, -1.5], [150, -1.5]], SIDEWALK);

      enable([lineRule({ candidate: { geometry: 'area' }, formula: '' })]);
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
      assert.isFalse(result.samples.some(b => b.status === 'matched'));

      // A looser sameAngle makes the part within 3 m the same.
      enable([lineRule({ sameAngle: 60 })]);
      conflation.invalidate();
      result = conflation.getResult(ds, a);
      assert.isTrue(result.samples.some(b => b.status === 'matched'));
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
      assert.isTrue(result.samples.every(sample => !sample.entityIDs.length));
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

    it('a line under a meter long is matched like any other, by its heading too', () => {
      enable([lineRule()]);
      osmWay(1, [[0, 0], [100, 0]], SIDEWALK);

      // 0.5 m long, 0.3 m from the OSM sidewalk: beside it, or at a right angle to it.
      const beside = conflation.getResult(ds, feature('b', [[50, 0.3], [50.5, 0.3]], SIDEWALK));
      assert.strictEqual(beside.status, 'matched');
      const across = conflation.getResult(ds, feature('c', [[50, 0.3], [50, 0.8]], SIDEWALK));
      assert.strictEqual(across.status, 'unmatched');

      // It isn't thrown away: with nothing nearby, it's new.
      const far = conflation.getResult(ds, feature('f', [[50, 20], [50.5, 20]], SIDEWALK));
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
      assert.notInclude(result.samples.map(b => !!b.absorbed), true);

      // One sample past the end can stand for much less: here 1.5 m, which isn't worth a piece.
      const short = conflation.getResult(ds, feature('b', [[0, 1], [21.5, 1]], SIDEWALK));
      assert.deepEqual(short.runs.map(r => r.status), ['matched']);
      assert.isTrue(short.samples.at(-1).absorbed);
    });

    it('a gap between two matches is new only from twice sameDist', () => {
      enable([lineRule()]);
      osmWay(1, [[0, 0], [30, 0]], SIDEWALK);
      osmWay(2, [[35, 0], [60, 0]], SIDEWALK);      // 5 m further on
      osmWay(3, [[0, 50], [30, 50]], SIDEWALK);
      osmWay(4, [[37, 50], [60, 50]], SIDEWALK);    // 7 m further on

      // All of a 5 m gap is within 3 m of where the line matched, so the line isn't cut.
      const short = conflation.getResult(ds, feature('a', [[0, 1], [60, 1]], SIDEWALK));
      assert.strictEqual(short.status, 'matched');
      assert.deepEqual(short.runs.map(r => r.status), ['matched']);
      assert.isTrue(short.samples.some(sample => sample.absorbed));

      const long = conflation.getResult(ds, feature('b', [[0, 51], [60, 51]], SIDEWALK));
      assert.deepEqual(long.runs.map(r => r.status), ['matched', 'unmatched', 'matched']);
    });

    it('a road isn\'t cut where the OSM road turns to its junction', () => {
      // Like Lamar St in Winona, Mississippi. For its last 24 m the OSM road is 42° off the TIGER road,
      // which goes straight on over the cross street, and ends beside the road on the other side of it.
      const ROAD = { highway: 'residential' };
      enable([lineRule({ formula: 'candidate.highway == "residential"', sameDist: 20 })]);
      osmWay(1, [[0, 15], [130, 15], [147.7, -0.9]], ROAD);
      osmWay(2, [[156, 8], [250, 8]], ROAD);

      const result = conflation.getResult(ds, feature('a', [[0, 0], [160.7, 0]], ROAD));
      assert.include(result.samples.map(sample => sample.status), 'unmatched');
      assert.strictEqual(result.status, 'matched');
      assert.isFalse(result.partial);
    });

    it('a line goes by the distances of the rules that apply to it, not of the others', () => {
      // A dataset of roads and paths: 20 m for roads, 10 m for paths. A road past the end of OSM's
      // road by 15 m is already mapped, whether or not there's a rule for paths.
      const ROAD = { highway: 'residential' };
      const roads = lineRule({ sameDist: 20, formula: 'tags.highway == "residential"' });
      const paths = lineRule({ sameDist: 10, formula: 'tags.highway == "path"' });
      osmWay(1, [[0, 0], [100, 0]], ROAD);
      for (const rules of [[roads], [roads, paths]]) {
        enable(rules);
        const result = conflation.getResult(ds, feature(`a${rules.length}`, [[0, 5], [115, 5]], ROAD));
        assert.deepEqual(result.runs.map(r => r.status), ['matched'], `${rules.length} rules`);
      }
    });

    it('a short line that only touches a way with its end isn\'t already mapped', () => {
      // Like a TIGER road in Winona, Mississippi: 16 m between a road and a loop. Its end is on the
      // loop, which runs on to both sides of it.
      const ROAD = { highway: 'residential' };
      enable([lineRule({ formula: '', sameDist: 20 })]);
      const loop = [[0, 0], [20, 8], [40, 30], [70, 0], [40, -30], [20, -8]];
      editor.merge([
        ...loop.map((c, i) => new Rapid.OsmNode(context, { id: `n-loop${i}`, loc: loc(...c) })),
        new Rapid.OsmWay(context, { id: 'w-loop', nodes: [0, 1, 2, 3, 4, 5, 0].map(i => `n-loop${i}`), tags: ROAD })
      ]);
      const stub = conflation.getResult(ds, feature('a', [[-16, 0], [0, 0]], ROAD));
      assert.strictEqual(stub.status, 'unmatched');

      // A line along the loop is the loop, though its ends are on it.
      const along = conflation.getResult(ds, feature('b', [[0, 0], [20, 8], [40, 30]], ROAD));
      assert.strictEqual(along.status, 'matched');
    });

    it('a line whose end is on a short way that ends just after it is cut there', () => {
      // Like ODOT sidewalks `3272_1` and `12127_1` in Albany. Way 2 is the first bit of a branch, accepted,
      // and joined to the sidewalk (way 1) a little past where the bit ended. The next piece of
      // the branch begins where it ended, 0.4 m before the sidewalk.
      enable([lineRule({ formula: '', sameDist: 4 })]);
      osmWay(1, [[0, -20], [0, 0], [0, 20]], SIDEWALK);
      editor.merge([
        new Rapid.OsmNode(context, { id: 'n2-0', loc: loc(1, 0) }),
        new Rapid.OsmWay(context, { id: 'w2', nodes: ['n2-0', 'n1-1'], tags: SIDEWALK })
      ]);
      for (const [id, length] of [['long', 12], ['short', 3.5]]) {   // 3.5 m: shorter than a sample spacing
        const result = conflation.getResult(ds, feature(id, [[0.4, 0], [-length, 0]], SIDEWALK));
        assert.strictEqual(result.samples[0].status, 'matched', id);
        const runs = result.runs.filter(run => run.status === 'unmatched');
        assert.lengthOf(runs, 1, id);
        assert.strictEqual(runs[0].startJoin?.nodeID, 'n1-1', id);   // the sidewalk, not the other end of way 2
      }
    });

    it('a partial line has the share of its samples that are already mapped', () => {
      enable([lineRule()]);
      osmWay(1, [[0, 0], [60, 0]], SIDEWALK);

      const result = conflation.getResult(ds, feature('a', [[0, 1.5], [150, 1.5]], SIDEWALK));
      const share = result.samples.filter(sample => sample.status === 'matched').length / result.samples.length;
      assert.isTrue(result.partial);
      assert.isAbove(share, 0.3);
      assert.isBelow(share, 0.5);
    });
  });


  describe('areas', () => {
    const BUILDING = { building: 'yes' };

    // The schema says what's an area: a closed way with a `building` tag is one.
    beforeEach(() => withSchema({
      'building': { tags: { building: '*' }, geometry: ['area'] },
      'building_part': { tags: { 'building:part': '*' }, geometry: ['area'] },
      'amenity/school': { tags: { amenity: 'school' }, geometry: ['area'] },
      'amenity/parking': { tags: { amenity: 'parking' }, geometry: ['area'] }
    }));

    // The rule for buildings (see `matchRulesFor`): a building on both sides, overlapping by half the smaller one.
    function buildingRule() {
      return Rapid.matchRulesFor('buildings')[0];
    }

    it('a building that OSM has, drawn a little off, is already mapped', () => {
      enable([buildingRule()]);
      osmWay(1, square(0, 0, 20), BUILDING);
      const result = conflation.getResult(ds, area('a', [square(1, 1, 20)], BUILDING));
      assert.strictEqual(result.status, 'matched');
      assert.isFalse(result.partial);
      assert.isUndefined(result.runs);
      assert.lengthOf(result.candidates, 1);

      const best = result.candidates[0];
      assert.strictEqual(best.entityID, 'w1');
      assert.closeTo(best.overlap, (19 * 19) / (20 * 20), 0.001);
      assert.strictEqual(best.distance, 0);
      assert.strictEqual(result.covered, best.overlap);
      assert.isBelow(meters(Rapid.projWorldToWgs84(best.coord), loc(10, 10)), 1);   // inside the OSM building, for the debug layer
    });

    it('a building that isn\'t complete (from vector tiles, some not loaded) is unknown until it is', () => {
      enable([buildingRule()]);
      osmWay(1, square(0, 0, 20), BUILDING);
      const partial = area('a', [square(1, 1, 20)], BUILDING).update({ missingTileIDs: ['1,2,14'] });
      assert.strictEqual(conflation.getResult(ds, partial).status, 'unknown');

      const whole = partial.update({ missingTileIDs: undefined });   // (the tile arrived)
      assert.strictEqual(conflation.getResult(ds, whole).status, 'matched');
    });

    it('doesn\'t wait for the rest of an area that no rule could match', () => {
      enable([buildingRule()]);
      const partial = area('a', [square(1, 1, 20)], { leisure: 'park' }).update({ missingTileIDs: ['1,2,14'] });
      assert.strictEqual(conflation.getResult(ds, partial).status, 'unmatched');
    });

    it('a building that overlaps too little is new, with what it nearly matched as a candidate', () => {
      enable([buildingRule()]);
      osmWay(1, square(0, 0, 20), BUILDING);
      const result = conflation.getResult(ds, area('a', [square(16, 0, 20)], BUILDING));   // 4 m of 20 overlap
      assert.strictEqual(result.status, 'unmatched');
      assert.lengthOf(result.candidates, 1);
      assert.closeTo(result.candidates[0].overlap, 0.2, 0.001);
    });

    it('the overlap is the share of the source that OSM covers: a building around a shed is new', () => {
      enable([buildingRule()]);
      osmWay(1, square(0, 0, 40), BUILDING);
      osmWay(2, square(100, 0, 10), BUILDING);
      // A small building in a big one is mapped, and a big one around a small one isn't.
      assert.strictEqual(conflation.getResult(ds, area('a', [square(5, 5, 10)], BUILDING)).status, 'matched');
      const around = conflation.getResult(ds, area('b', [square(95, -5, 20)], BUILDING));
      assert.strictEqual(around.status, 'unmatched');
      assert.closeTo(around.candidates[0].overlap, 0.25, 0.001);
    });

    it('a building that OSM has as several buildings is mapped, by what they cover together', () => {
      enable([buildingRule()]);
      // Three buildings in a row, where the dataset has one: none covers half of it alone.
      osmWay(1, [[0, 0], [10, 0], [10, 20], [0, 20], [0, 0]], BUILDING);
      osmWay(2, [[10, 0], [20, 0], [20, 20], [10, 20], [10, 0]], BUILDING);
      osmWay(3, [[20, 0], [30, 0], [30, 20], [20, 20], [20, 0]], BUILDING);
      const result = conflation.getResult(ds, area('a', [[[0, 0], [30, 0], [30, 20], [0, 20], [0, 0]]], BUILDING));
      assert.strictEqual(result.status, 'matched');
      assert.lengthOf(result.candidates, 3);
      for (const candidate of result.candidates) {
        assert.closeTo(candidate.overlap, 1 / 3, 0.001);
      }
      assert.closeTo(result.covered, 1, 0.001);
    });

    it('a building beside one that OSM has is new: touching is no overlap, and a gap is too far', () => {
      enable([buildingRule()]);
      osmWay(1, square(0, 0, 20), BUILDING);
      const touching = conflation.getResult(ds, area('a', [square(20, 0, 20)], BUILDING));
      assert.strictEqual(touching.status, 'unmatched');
      assert.lengthOf(touching.candidates, 1);   // within `sameDist` (0: touching)
      assert.strictEqual(touching.candidates[0].overlap, 0);
      assert.strictEqual(touching.candidates[0].distance, 0);

      const apart = conflation.getResult(ds, area('b', [square(22, 0, 20)], BUILDING));
      assert.strictEqual(apart.status, 'unmatched');
      assert.lengthOf(apart.candidates, 0);
    });

    it('without minOverlap, an area within sameDist is the same', () => {
      enable([{ ...buildingRule(), sameDist: 3, minOverlap: undefined }]);
      osmWay(1, square(0, 0, 20), BUILDING);
      const result = conflation.getResult(ds, area('a', [square(22, 0, 20)], BUILDING));
      assert.strictEqual(result.status, 'matched');
      assert.closeTo(result.candidates[0].distance, 2, 0.01);
    });

    it('only buildings match buildings: not a building part, grounds, or building=no', () => {
      enable([buildingRule()]);
      osmWay(1, square(0, 0, 20), { 'building:part': 'yes' });
      osmWay(2, square(100, 0, 20), { amenity: 'school' });
      osmWay(3, square(200, 0, 20), { building: 'no', amenity: 'parking' });
      for (const [id, x] of [['a', 0], ['b', 100], ['c', 200]]) {
        const result = conflation.getResult(ds, area(id, [square(x, 0, 20)], BUILDING));
        assert.strictEqual(result.status, 'unmatched', id);
        assert.lengthOf(result.candidates, 0, id);
      }
    });

    it('a source area that isn\'t a building matches nothing', () => {
      enable([buildingRule()]);
      osmWay(1, square(0, 0, 20), BUILDING);
      osmWay(2, square(100, 0, 20), { amenity: 'school' });
      assert.strictEqual(conflation.getResult(ds, area('a', [square(0, 0, 20)], { amenity: 'school' })).status, 'unmatched');
      assert.strictEqual(conflation.getResult(ds, area('b', [square(100, 0, 20)], { 'building:part': 'yes' })).status, 'unmatched');
    });

    it('a building drawn as a multipolygon is its relation, and its courtyard is no part of it', () => {
      enable([buildingRule()]);
      osmWay(1, square(0, 0, 40));
      osmWay(2, square(10, 10, 20));
      const mp = new Rapid.OsmRelation(context, {
        id: 'r1',
        tags: { type: 'multipolygon', building: 'apartments' },
        members: [{ id: 'w1', type: 'way', role: 'outer' }, { id: 'w2', type: 'way', role: 'inner' }]
      });
      editor.merge([mp]);

      const whole = conflation.getResult(ds, area('a', [square(0, 0, 40), square(10, 10, 20)], BUILDING));
      assert.strictEqual(whole.status, 'matched');
      assert.deepEqual(whole.candidates.map(c => c.entityID), ['r1']);
      assert.closeTo(whole.candidates[0].overlap, 1, 0.001);

      // Drawn without its courtyard, three quarters of it are OSM's.
      const solid = conflation.getResult(ds, area('b', [square(0, 0, 40)], BUILDING));
      assert.strictEqual(solid.status, 'matched');
      assert.closeTo(solid.covered, 0.75, 0.001);

      // A building in the courtyard only touches it.
      const inside = conflation.getResult(ds, area('c', [square(12, 12, 16)], BUILDING));
      assert.strictEqual(inside.status, 'unmatched');
      assert.lengthOf(inside.candidates, 0);
    });

    it('sameKind() compares what kind of thing each area is', async () => {
      await withSchema({
        'building': { tags: { building: '*' }, geometry: ['area'] },
        'building/house': { tags: { building: 'house' }, geometry: ['area'] },
        'building/garage': { tags: { building: 'garage' }, geometry: ['area'] }
      });
      enable([{ ...buildingRule(), formula: buildingRule().formula + ' && sameKind(tags, candidate)' }]);
      osmWay(1, square(0, 0, 20), { building: 'house' });
      assert.strictEqual(conflation.getResult(ds, area('a', [square(0, 0, 20)], { building: 'house' })).status, 'matched');
      assert.strictEqual(conflation.getResult(ds, area('b', [square(0, 0, 20)], { building: 'garage' })).status, 'unmatched');
    });

    it('is unknown where OSM data is not loaded', () => {
      enable([buildingRule()]);
      osmWay(1, square(0, 0, 20), BUILDING);
      const a = area('a', [square(1, 1, 20)], BUILDING);
      withOsmService();
      assert.strictEqual(conflation.getResult(ds, a).status, 'unknown');
      tileMerged([[-10, -10], [30, 30]]);
      assert.strictEqual(conflation.getResult(ds, a).status, 'matched');
    });

    it('a building added in the middle of a big area makes its result stale', () => {
      enable([buildingRule()]);
      const a = area('a', [square(0, 0, 300)], BUILDING);   // many cells of the change grid across
      assert.lengthOf(conflation.getResult(ds, a).candidates, 0);

      editor.perform(graph => {
        const nodes = square(140, 140, 20).slice(0, -1).map((p, i) => new Rapid.OsmNode(context, { id: `n-${i}`, loc: loc(...p) }));
        const way = new Rapid.OsmWay(context, { id: 'w-1', nodes: [...nodes.map(n => n.id), nodes[0].id], tags: BUILDING });
        return graph.replace([...nodes, way]);
      });
      editor.commit({ annotation: 'added a building' });
      assert.deepEqual(conflation.getResult(ds, a).candidates.map(c => c.entityID), ['w-1']);
    });
  });


  describe('points', () => {
    const TREE = { natural: 'tree' };
    const SCHOOL = { amenity: 'school' };
    const ADDRESS = { 'addr:housenumber': '11', 'addr:street': 'Main Street' };

    beforeEach(() => withSchema({
      'address': { tags: { 'addr:*': '*' }, geometry: ['point', 'vertex', 'area'] },
      'amenity/bench': { tags: { amenity: 'bench' }, geometry: ['point', 'vertex'] },
      'amenity/school': { tags: { amenity: 'school' }, geometry: ['point', 'area'] },
      'building': { tags: { building: '*' }, geometry: ['area'] },
      'natural/tree': { tags: { natural: 'tree' }, geometry: ['point', 'vertex'] }
    }));

    // The rules for addresses (see `matchRulesFor`), and rules for things of a kind.
    function pointRules() {
      return [
        ...Rapid.matchRulesFor('addresses'),
        ...Rapid.matchRulesFor('things')
      ];
    }

    it('a tree that OSM has within 3 m is already mapped, and one further off is new', () => {
      enable(pointRules());
      osmNode(1, [0, 0], TREE);
      osmNode(2, [100, 0], { amenity: 'bench' });

      const near = conflation.getResult(ds, point('a', [2, 0], TREE));
      assert.strictEqual(near.status, 'matched');
      assert.isFalse(near.partial);
      assert.isUndefined(near.runs);
      assert.deepEqual(near.candidates.map(c => c.entityID), ['n1']);
      assert.closeTo(near.candidates[0].distance, 2, 0.01);

      // For the debug layer: where the tree is, and how far the point looked (the largest sameDist of the
      // rules that apply: 3 m. A tree has no address, so the address rules' 50 m don't count.)
      assert.closeTo(meters(Rapid.projWorldToWgs84(near.candidates[0].coord), loc(0, 0)), 0, 0.01);
      assert.closeTo(near.queryRadius / Rapid.geoMetersToWorld(1, ORIGIN[1]), 3, 0.05);

      const far = conflation.getResult(ds, point('b', [5, 0], TREE));
      assert.strictEqual(far.status, 'unmatched');
      assert.lengthOf(far.candidates, 0);

      // A bench is another kind of thing.
      assert.strictEqual(conflation.getResult(ds, point('c', [101, 0], TREE)).status, 'unmatched');
    });

    it('a point inside an area of its kind is already mapped', () => {
      enable(pointRules());
      osmWay(1, square(0, 0, 100), SCHOOL);
      const inside = conflation.getResult(ds, point('a', [50, 50], SCHOOL));
      assert.strictEqual(inside.status, 'matched');
      assert.strictEqual(inside.candidates[0].entityID, 'w1');
      assert.strictEqual(inside.candidates[0].distance, 0);
      assert.closeTo(meters(Rapid.projWorldToWgs84(inside.candidates[0].coord), loc(50, 50)), 0, 0.01);   // inside: the point itself

      assert.strictEqual(conflation.getResult(ds, point('b', [101, 50], SCHOOL)).status, 'unmatched');
      assert.strictEqual(conflation.getResult(ds, point('c', [50, 50], TREE)).status, 'unmatched');
    });

    it('a point in the hole of a multipolygon isn\'t inside it', () => {
      enable(pointRules());
      osmWay(1, square(0, 0, 100));
      osmWay(2, square(20, 20, 60));
      const mp = new Rapid.OsmRelation(context, {
        id: 'r1',
        tags: { type: 'multipolygon', amenity: 'school' },
        members: [{ id: 'w1', type: 'way', role: 'outer' }, { id: 'w2', type: 'way', role: 'inner' }]
      });
      editor.merge([mp]);
      assert.deepEqual(conflation.getResult(ds, point('a', [10, 10], SCHOOL)).candidates.map(c => c.entityID), ['r1']);
      assert.strictEqual(conflation.getResult(ds, point('b', [50, 50], SCHOOL)).status, 'unmatched');
    });

    it('an address is mapped if OSM has it on the building it\'s in, or on a node nearby', () => {
      enable(pointRules());
      osmWay(1, square(0, 0, 20), { building: 'yes', ...ADDRESS });
      osmNode(2, [230, 0], { 'addr:housenumber': '20', 'addr:street': 'Main Street' });

      const inBuilding = conflation.getResult(ds, point('a', [10, 10], { ...ADDRESS, 'addr:unit': '3' }));   // a unit isn't compared
      assert.strictEqual(inBuilding.status, 'matched');
      assert.deepEqual(inBuilding.candidates.map(c => c.entityID), ['w1']);

      // At the door, or on the lot: OSM's may be some way off
      const onLot = conflation.getResult(ds, point('b', [10, 50], ADDRESS));
      assert.strictEqual(onLot.status, 'matched');
      assert.closeTo(onLot.candidates[0].distance, 30, 0.5);
      assert.strictEqual(conflation.getResult(ds, point('c', [200, 0], { 'addr:housenumber': '20', 'addr:street': 'Main Street' })).status, 'matched');

      // Too far, another number, or another street
      assert.strictEqual(conflation.getResult(ds, point('d', [10, 80], ADDRESS)).status, 'unmatched');
      assert.strictEqual(conflation.getResult(ds, point('e', [10, 10], { ...ADDRESS, 'addr:housenumber': '13' })).status, 'unmatched');
      assert.strictEqual(conflation.getResult(ds, point('f', [10, 10], { ...ADDRESS, 'addr:street': 'Oak Street' })).status, 'unmatched');
    });

    it('an address is mapped if it\'s one of a list that OSM has', () => {
      enable(pointRules());
      osmWay(1, square(0, 0, 20), { building: 'yes', 'addr:housenumber': '9;11; 13', 'addr:street': 'Main Street' });
      assert.strictEqual(conflation.getResult(ds, point('a', [10, 10], ADDRESS)).status, 'matched');
      assert.strictEqual(conflation.getResult(ds, point('b', [10, 10], { ...ADDRESS, 'addr:housenumber': '13' })).status, 'matched');
      assert.strictEqual(conflation.getResult(ds, point('c', [10, 10], { ...ADDRESS, 'addr:housenumber': '1' })).status, 'unmatched');
    });

    it('an address only is no kind: the neighbor\'s address next to it isn\'t it', () => {
      enable(pointRules());
      osmNode(1, [1, 0], { 'addr:housenumber': '13', 'addr:street': 'Main Street' });
      const result = conflation.getResult(ds, point('a', [0, 0], ADDRESS));
      assert.strictEqual(result.status, 'unmatched');
      assert.lengthOf(result.candidates, 0);
    });

    it('the nodes of ways, with no tags of their own, are no candidates', () => {
      enable([{ source: { geometry: 'point' }, candidate: { geometry: 'point' }, sameDist: 3 }]);
      osmWay(1, [[0, 0], [100, 0]], SIDEWALK);
      assert.strictEqual(conflation.getResult(ds, point('a', [0, 1], TREE)).status, 'unmatched');
      osmNode(2, [50, 1], { highway: 'street_lamp' });
      assert.strictEqual(conflation.getResult(ds, point('b', [50, 0], TREE)).status, 'matched');   // a rule with no conditions
    });

    it('a point can match a line, by the distance to it', () => {
      enable([{ source: { geometry: 'point' }, candidate: { geometry: 'line' }, sameDist: 3 }]);
      osmWay(1, [[0, 0], [100, 0]], SIDEWALK);
      const result = conflation.getResult(ds, point('a', [50, 2], TREE));
      assert.strictEqual(result.status, 'matched');
      assert.closeTo(result.candidates[0].distance, 2, 0.01);
      assert.closeTo(meters(Rapid.projWorldToWgs84(result.candidates[0].coord), loc(50, 0)), 0, 0.05);   // straight across, on the line
    });

    it('is unknown until OSM data is loaded all around it, as far as the rules look', () => {
      enable(pointRules());
      osmWay(1, square(0, 0, 20), { building: 'yes', ...ADDRESS });
      const a = point('a', [10, 10], ADDRESS);
      withOsmService();
      assert.strictEqual(conflation.getResult(ds, a).status, 'unknown');
      tileMerged([[0, 0], [20, 20]]);   // where it is, but not 50 m around
      assert.strictEqual(conflation.getResult(ds, a).status, 'unknown');
      tileMerged([[-60, -60], [80, 80]]);
      assert.strictEqual(conflation.getResult(ds, a).status, 'matched');
    });

    it('a building that gets the address, far from the point, makes its result stale', () => {
      enable(pointRules());
      const building = osmWay(1, square(0, 0, 300), { building: 'yes' });   // its edges are 150 m from the point
      const a = point('a', [150, 150], ADDRESS);
      assert.strictEqual(conflation.getResult(ds, a).status, 'unmatched');

      editor.perform(graph => graph.replace(building.update({ tags: { building: 'yes', ...ADDRESS } })));
      editor.commit({ annotation: 'added an address' });
      assert.strictEqual(conflation.getResult(ds, a).status, 'matched');
    });
  });


  describe('accepting', () => {
    // The accept action looks the dataset up in the Rapid catalog, and needs a data mapping.
    function setupAccept() {
      ds.dictionary = new Rapid.RapidDataDictionary(context);
      ds.dictionary.transforms = [{ order: 0, value: 'source' }];
      context.systems.rapid.catalog = new Map([[ds.id, ds]]);
    }

    // Accepts a datum the way the Rapid inspector does, and returns the new way.
    function accept(datum) {
      const action = Rapid.actionRapidAcceptFeature(datum);
      editor.perform(action);
      editor.commit({ stringID:'accepted' });
      return editor.stable.graph.entity(action.getNewID());
    }

    it('a new run of a partly mapped line has its own data, carrying its joins', () => {
      enable([lineRule()]);
      osmWay(1, [[0, 0], [60, 0]], SIDEWALK);
      const a = feature('a', [[0, 1.5], [150, 1.5]], SIDEWALK);

      const result = withEndJoins(a);
      const [matchedRun, newRun] = result.runs;
      assert.instanceOf(newRun.datum, Rapid.GeoJSONData);
      assert.strictEqual(newRun.datum.dataID, Rapid.pieceID('test:a', newRun.range));
      assert.strictEqual(newRun.datum.props.sourceID, 'test:a');
      assert.strictEqual(context.systems.spatial.getData(newRun.datum.dataID), newRun.datum);
      assert.strictEqual(newRun.datum.props.datasetID, 'test');
      assert.deepEqual(newRun.datum.properties, SIDEWALK);
      assert.deepEqual(newRun.datum.props.startJoin, newRun.startJoin);
      assert.deepEqual(newRun.datum.props.endJoin, newRun.endJoin);

      // The already-mapped run has its own data too, with no joins: when the dataset shows already-mapped
      // stretches, selecting one and pressing Add or Ignore acts on that stretch, not the whole line.
      assert.instanceOf(matchedRun.datum, Rapid.GeoJSONData);
      assert.strictEqual(matchedRun.datum.dataID, Rapid.pieceID('test:a', matchedRun.range));
      assert.isUndefined(matchedRun.datum.props.startJoin);
      assert.isUndefined(matchedRun.datum.props.endJoin);
      assert.isUndefined(a.props.startJoin, 'the source line has no joins of its own');
      assert.isUndefined(a.props.endJoin);
    });

    it('accepting or ignoring an already-mapped stretch acts on that stretch only', () => {
      setupAccept();
      enable([lineRule()]);
      ds.conflation.showMatched = true;
      osmWay(1, [[0, 0], [60, 0]], SIDEWALK);
      const a = feature('a', [[0, 1.5], [150, 1.5]], SIDEWALK);
      const [matchedRun, newRun] = withEndJoins(a).runs;

      const way = accept(matchedRun.datum);
      const coords = editor.stable.graph.childNodes(way).map(node => node.loc);
      // (The stretch reaches a little past the existing sidewalk's end, within `sameDist` of it)
      assert.isBelow(meters(coords.at(-1), loc(60, 1.5)), 3, 'just the already-mapped stretch, not to x = 150');

      acted.set('test:a', [matchedRun.range]);   // what RapidSystem records for the accepted piece
      conflation.invalidate();
      const runs = withEndJoins(a).runs;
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
      const newRun = withEndJoins(a).runs[1];

      const way = accept(newRun.datum);
      assert.strictEqual(way.first(), existing.nodes.at(-1));   // reuses the existing sidewalk's end node
      assert.deepEqual(way.tags, SIDEWALK);
      const lastNode = editor.stable.graph.entity(way.last());
      assert.isBelow(meters(lastNode.loc, loc(150, 1.5)), 0.01);

      // Now the whole line is already mapped.
      const after = withEndJoins(a);
      assert.strictEqual(after.status, 'matched');
      assert.isFalse(after.partial);
    });

    it('where there is no node to reuse, the join adds one to the existing way', () => {
      setupAccept();
      enable([lineRule()]);
      osmWay(1, [[0, 0], [200, 0]], SIDEWALK);   // nodes only at x = 0 and x = 200

      const points = [[0, 1.5], [60, 1.5], [62, 20], [78, 20], [80, 1.5], [150, 1.5]];
      const a = feature('a', points, SIDEWALK);
      const detour = withEndJoins(a).runs[1];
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

      const result = withEndJoins(x);
      assert.strictEqual(result.status, 'unmatched');
      assert.lengthOf(result.runs, 1);
      assert.strictEqual(result.runs[0].startJoin.wayID, 'w1');
      assert.strictEqual(result.runs[0].endJoin.wayID, 'w2');

      // The whole line is the source line itself: its ends are joined when it's accepted
      assert.isUndefined(conflation.getResult(ds, x).runs[0].datum);
      const way = accept(x);
      const graph = editor.stable.graph;
      assert.include(graph.entity('w1').nodes, way.first());
      assert.include(graph.entity('w2').nodes, way.last());
      assert.isBelow(meters(graph.entity(way.first()).loc, loc(50, 0)), 0.01);
      assert.isBelow(meters(graph.entity(way.last()).loc, loc(50, 20)), 0.01);
    });

    it('a whole line is trimmed to its joins when it\'s accepted, without the bits that overshoot them', () => {
      setupAccept();
      enable([lineRule()]);
      osmWay(1, [[0, 0], [100, 0]], SIDEWALK);
      osmWay(2, [[0, 20], [100, 20]], SIDEWALK);
      // Drawn curb to curb, past both sidewalks, with a vertex 1 m past each
      const x = feature('x', [[50, -2.5], [50, -1], [50, 21], [50, 22.5]], CROSSING);

      const way = accept(x);
      const ys = editor.stable.graph.childNodes(way).map(node => Rapid.geoLatToMeters(node.loc[1] - ORIGIN[1]));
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
      const detour = withEndJoins(a).runs.find(run => run.status === 'unmatched');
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
      const result = withEndJoins(a);
      const fromCorner = b => meters(Rapid.projWorldToWgs84(b.coord), loc(29, 1));
      const corner = result.samples.reduce((best, b) => (fromCorner(b) < fromCorner(best) ? b : best));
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

      const result = withEndJoins(feature('a', [[-60, 1], [1, 1], [1, -0.7]], SIDEWALK));
      const tip = result.samples.at(-1);
      assert.strictEqual(tip.status, 'matched');
      assert.isNotOk(tip.absorbed);
      assert.include(tip.wayIDs, 'w2');
      assert.lengthOf(tip.headings, 1);
      assert.closeTo(Math.abs(Math.cos(tip.headings[0])), 0, 1e-6);   // north or south: along the hook
      assert.deepEqual(result.runs.map(r => r.status), ['matched']);
    });

    it('where a line is bendy, a candidate may be further off the direction of the segment a sample is on', () => {
      // Like ODOT sidewalk `4634_1` in Albany: the line comes into a straight OSM sidewalk at 35°, over
      // its first 3.3 m, then runs beside it. The sample at 2.9 m is still on that first segment, 35°
      // off the sidewalk, but the line bends right there, and the segment isn't where it's going.
      // (With one limit everywhere, its first 3.3 m were offered as a new piece of a mapped sidewalk.)
      enable([lineRule()]);
      osmWay(1, [[0, -10], [0, 60]], SIDEWALK);
      const a = withEndJoins(feature('a', [[-2.89, 0], [-1, 2.7], [-1, 60]], SIDEWALK));
      assert.deepEqual(a.runs.map(r => r.status), ['matched']);
      assert.strictEqual(a.samples[1].status, 'matched');
      assert.isNotOk(a.samples[1].absorbed);

      // The same segment, on a line that doesn't bend, is 35° off, and new. (A parallel 5 m off keeps
      // the rest of this line from matching anything.)
      const b = withEndJoins(feature('b', [[-2.89, 0], [-1, 2.7], [0.89, 5.4], [6, 12.7]], SIDEWALK));
      assert.strictEqual(b.samples[1].status, 'unmatched');
    });

    it('a bendy line still doesn\'t match a way that runs across it', () => {
      // The line turns by 40° at (0, 0). An OSM footway passes 1 m from that corner, 70° off both legs.
      // The wider limit where the line bends is 60°, not anything at all.
      enable([lineRule()]);
      osmWay(1, [[3.92, -8.4], [-2.92, 10.4]], SIDEWALK);
      const result = withEndJoins(feature('a', [[-30, 0], [0, 0], [23, 19.3]], SIDEWALK));
      assert.notInclude(result.samples.map(b => b.status), 'matched');
      assert.deepEqual(result.runs.map(r => r.status), ['unmatched']);
    });

    it('a line that ends where it meets a way at a T keeps the angle test there', () => {
      // A new sidewalk comes up from the south and ends 1 m short of an OSM sidewalk crossing its end.
      // The end is where lines meet other ways, so it must not count as the same as the one it meets.
      enable([lineRule()]);
      osmWay(1, [[-20, 0], [20, 0]], SIDEWALK);
      const a = feature('a', [[0, -30], [0, -1]], SIDEWALK);
      const result = withEndJoins(a);
      assert.strictEqual(result.samples.at(-1).status, 'unmatched');
      assert.deepEqual(result.runs.map(r => r.status), ['unmatched']);
    });

    it('a line whose first sample alone matches has no zero-length run, and still joins there', () => {
      enable([lineRule()]);
      osmWay(1, [[-50, 0], [0, 0]], SIDEWALK);
      // Only the line's first point is within 3 m of the OSM sidewalk, and only just (in world
      // coordinates), so the boundary between the matched and new stretches is found right at the start.
      const a = feature('a', [[0, 2.989], [150, 2.989]], SIDEWALK);
      const runs = withEndJoins(a).runs;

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
      const detour = withEndJoins(a).runs.find(run => run.status === 'unmatched');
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
      const detour = withEndJoins(feature('a', points, SIDEWALK)).runs[1];   // held by the inspector
      assert.isOk(detour.startJoin.edge);

      // The sidewalk's far end moves, so the segment no longer passes where the join was found
      editor.perform(Rapid.actionMoveNode('n1-1', loc(200, 60)));
      editor.commit({ stringID: 'moved' });

      const way = accept(detour.datum);
      const graph = editor.stable.graph;
      const existing = graph.entity('w1');
      // (The sidewalk crosses the new way now, and gets a node where it does. None is where the
      // join was found, and the new way doesn't start on the sidewalk.)
      for (const nodeID of existing.nodes) {
        assert.isAbove(meters(graph.entity(nodeID).loc, loc(60, 0)), 5, 'no node added where the join was');
      }
      assert.notInclude(existing.nodes, way.first());
    });

    it('a join to a node that moved since it was found doesn\'t use that node', () => {
      setupAccept();
      enable([lineRule()]);
      osmWay(1, [[0, 0], [60, 0]], SIDEWALK);
      const newRun = withEndJoins(feature('a', [[0, 1.5], [150, 1.5]], SIDEWALK)).runs[1];   // held by the inspector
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
        startJoin: { wayID: 'w1', coord: Rapid.projWgs84ToWorld(loc(50, 0.3)), edge: ['n1-0', 'n1-3'] }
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
      const result = withEndJoins(a);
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
      const result = withEndJoins(a);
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

      const result = withEndJoins(b);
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
      const result = withEndJoins(a);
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
      const result = withEndJoins(a);
      assert.deepEqual(result.runs.map(r => r.status), ['matched']);
      assert.isTrue(result.samples.every(b => b.status === 'matched'));
    });

    it('where two OSM ways meet at a corner, a line around the outside of it still matches', () => {
      // Each way ends at the corner, but the corner node is shared, so the sidewalk goes on around it.
      enable([lineRule()]);
      osmWay(1, [[-30, 0], [0, 0]], SIDEWALK);
      const w2 = new Rapid.OsmWay(context, { id: 'w2', nodes: ['n1-1', 'n2-1'], tags: SIDEWALK });
      editor.merge([new Rapid.OsmNode(context, { id: 'n2-1', loc: loc(0, 30) }), w2]);
      const a = feature('a', [[-30, -1], [1, -1], [1, 30]], SIDEWALK);
      const result = withEndJoins(a);
      assert.deepEqual(result.runs.map(r => r.status), ['matched']);
      assert.notInclude(result.samples.map(b => b.status), 'unmatched');
    });

    it('a way that\'s only ahead of a line\'s end isn\'t beside it, even a corner in the middle of the way', () => {
      // Like ODOT sidewalk `12021_1` in Albany: it ends 1.5 m short of a corner of an OSM footway, which
      // goes straight on from there, and turns off to the side. The corner is a node in the middle of
      // the way, not one of its ends. All of that way is ahead of the line, and none is beside it.
      // (Tested all around, the line's last 1.5 m were within 3 m of the corner, and already mapped.)
      enable([lineRule()]);
      const w1 = osmWay(1, [[0, -25], [0, 0], [10, 6]], SIDEWALK);
      const a = feature('a', [[0.2, 58], [0.2, 1.5]], SIDEWALK);
      const result = withEndJoins(a);
      assert.deepEqual(result.runs.map(r => r.status), ['unmatched']);
      assert.deepEqual(result.runs[0].range, [0, 1]);
      assert.notInclude(result.samples.map(b => b.status), 'matched');
      assert.strictEqual(result.runs[0].endJoin?.nodeID, w1.nodes[1]);   // its end joins the corner
      assert.isUndefined(result.runs[0].trimmedEnd);
    });

    it('a mapped stretch begins beside where the way does, not where the line comes within reach of it', () => {
      // An OSM sidewalk begins at x = 0. A new one runs along it, 1 m to the side, from 20 m before.
      // It's new up to x = 0, and joins the way's first node.
      enable([lineRule()]);
      const w1 = osmWay(1, [[0, 0], [40, 0]], SIDEWALK);
      const result = withEndJoins(feature('a', [[-20, 1], [40, 1]], SIDEWALK));
      assert.deepEqual(result.runs.map(r => r.status), ['unmatched', 'matched']);
      assert.isBelow(meters(result.runs[0].coords.at(-1), loc(0, 1)), 0.2);
      assert.strictEqual(result.runs[0].endJoin?.nodeID, w1.nodes[0]);
    });

    it('says which way each sample looked', () => {
      enable([lineRule()]);
      osmWay(1, [[0, 0], [40, 0]], SIDEWALK);

      // A straight line heading east: every sample looks across it, to the north and south.
      const straight = withEndJoins(feature('a', [[-20, 1], [40, 1]], SIDEWALK));
      for (const sample of straight.samples) {
        assert.lengthOf(sample.headings, 1);
        assert.closeTo(Math.abs(Math.sin(sample.headings[0])), 0, 1e-6);   // east or west, in world coordinates
      }
      // Its start is new, and is cut where the sidewalk begins. The cut looks for something to join, even
      // though the sidewalk's first node is straight across. (What the line's own start joins isn't looked
      // for until it's accepted.)
      assert.lengthOf(straight.joinSearches, 1);
      assert.isBelow(meters(Rapid.projWorldToWgs84(straight.joinSearches[0].coord), loc(0, 1)), 0.2);

      // At a sharp turn, the sample at the corner looks across both legs too.
      const bent = withEndJoins(feature('b', [[60, 21], [89, 21], [89, 50]], SIDEWALK));
      assert.isAbove(Math.max(...bent.samples.map(sample => sample.headings.length)), 1);

      // A segment of a few millimeters at the end of a line doesn't say which way it goes.
      const hooked = withEndJoins(feature('h', [[60, 30], [80, 30], [80.005, 30.005]], SIDEWALK));
      assert.lengthOf(hooked.samples.at(-1).headings, 1);
      assert.closeTo(Math.abs(Math.sin(hooked.samples.at(-1).headings[0])), 0, 1e-6);   // east or west, like the line

      // So does a line under a meter long.
      const tiny = withEndJoins(feature('t', [[30, 0.3], [30.5, 0.3]], SIDEWALK));
      assert.isTrue(tiny.samples.every(sample => sample.headings.length === 1));
    });

    it('a line end joins a junction of OSM ways in reach, even where another way is closer', () => {
      // An OSM sidewalk meets a crossing at J = (0, 0). A new sidewalk heads north from (2, 1): the
      // crossing is 1 m from its end, and J 2.2 m. Like an ODOT sidewalk in Albany.
      enable([lineRule()]);
      osmWay(1, [[-20, 0], [0, 0]], SIDEWALK);
      const crossing = new Rapid.OsmWay(context, { id: 'w2', nodes: ['n1-1', 'n2-1'], tags: CROSSING });
      editor.merge([new Rapid.OsmNode(context, { id: 'n2-1', loc: loc(20, 0) }), crossing]);

      const a = feature('a', [[2, 1], [2, 30]], SIDEWALK);
      const join = withEndJoins(a).runs[0].startJoin;
      assert.strictEqual(join?.nodeID, 'n1-1');   // J, not a new node on the crossing
      assert.isBelow(meters(joinLoc(join), loc(0, 0)), 0.01);
    });

    it('a line under a meter long joins the way it stops short of, and leaves the way as it is', () => {
      // The first bit of a sidewalk that branches off one in OSM, like ODOT sidewalk `3272_1` in Albany
      enable([lineRule()]);
      osmWay(1, [[-20, 0], [20, 0]], SIDEWALK);
      const a = feature('a', [[2, 0.4], [2, 1]], SIDEWALK);
      const result = withEndJoins(a);
      assert.strictEqual(result.status, 'unmatched');
      const join = result.runs[0].startJoin;
      assert.strictEqual(join?.wayID, 'w1');
      assert.isUndefined(join?.nodeID);
      assert.isBelow(meters(joinLoc(join), loc(2, 0)), 0.01);   // straight across, onto the way
      assert.isUndefined(result.runs[0].endJoin);               // its other end stays where it is
    });

    it('a line end doesn\'t prefer a node in just one way, which isn\'t a junction', () => {
      enable([lineRule()]);
      osmWay(1, [[-20, 0], [0, 0], [20, 0]], SIDEWALK);   // a vertex at (0, 0), in this way only
      const a = feature('a', [[2, 1], [2, 30]], SIDEWALK);
      const join = withEndJoins(a).runs[0].startJoin;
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
      const join = withEndJoins(a).runs[0].endJoin;
      assert.strictEqual(join?.nodeID, w1.nodes[1]);   // V

      // Without V, the kerb is the place to join.
      const b = feature('b', [[60, -3], [0, -3]], SIDEWALK);   // 2.8 m from K, and more than 3 m from V
      assert.strictEqual(withEndJoins(b).runs[0].endJoin?.nodeID, w1.nodes[2]);   // K
    });

    it('a line end isn\'t bent to the side to reach a vertex, when it ends on the way already', () => {
      // The line ends 10 cm from an OSM sidewalk, which has a vertex 2 m along. That vertex is in
      // reach, and it's an existing node, but joining it would pull the end 2 m sideways.
      enable([lineRule()]);
      osmWay(1, [[-20, 0], [2, 0], [20, 0]], SIDEWALK);
      const a = feature('a', [[0, 30], [0, 0.1]], SIDEWALK);
      const join = withEndJoins(a).runs[0].endJoin;
      assert.isUndefined(join?.nodeID);
      assert.isBelow(meters(joinLoc(join), loc(0, 0)), 0.01);

      // A vertex that's about as near as the way itself is used, not a new node beside it.
      const b = feature('b', [[1.5, 30], [1.5, 0.1]], SIDEWALK);
      assert.strictEqual(withEndJoins(b).runs[0].endJoin?.nodeID, 'n1-1');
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
      const join = withEndJoins(a).runs[0].startJoin;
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
      const result = withEndJoins(a);
      assert.strictEqual(result.status, 'matched');
      assert.deepEqual(result.runs.map(r => r.status), ['matched']);

      // A longer line that leaves the junction's reach and comes back is a loop, and new.
      const loop = feature('l', [[0, 0], [0, -20], [3.6, -20], [3.6, 2.91]], SIDEWALK);
      const run = withEndJoins(loop).runs[0];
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

      const a = withEndJoins(feature('a', [[-0.4, -1.1], [2.2, 1.0]], SIDEWALK));
      assert.strictEqual(a.status, 'matched');
      assert.deepEqual(a.runs.map(r => r.status), ['matched']);
      assert.isTrue(a.samples.every(sample => sample.entityIDs[0] === 'w1'));

      // With one end at its node, the line leaves from there, and is new: it keeps that join only.
      const b = withEndJoins(feature('b', [[0.1, -0.3], [2.2, 1.6]], SIDEWALK));
      assert.deepEqual(b.runs.map(r => r.status), ['unmatched']);
      assert.strictEqual(b.runs[0].startJoin?.nodeID, 'n1-1');
      assert.isUndefined(b.runs[0].endJoin);

      // A longer line between the same two nodes goes somewhere else in between, and is new with both joins.
      const c = withEndJoins(feature('c', [[-0.4, -1.1], [-8, -9], [2.2, 1.0]], SIDEWALK));
      assert.deepEqual(c.runs.map(r => r.status), ['unmatched']);
      assert.strictEqual(c.runs[0].startJoin?.nodeID, 'n1-1');
      assert.strictEqual(c.runs[0].endJoin?.nodeID, 'n1-2');
    });

    describe('where a run is cut', () => {
      // A corner like the one ODOT sidewalk `5995_1` turns in Albany. Positions are from the node
      // where an OSM sidewalk (going west) meets a crossing (going east). The new sidewalk begins
      // just south of that node, runs east for 3 m beside the first meters of the crossing, then
      // turns south. Its first 3 m are already mapped, and the rest is cut there, beside the crossing.
      // Those 3 m are too short to be a run of their own, so close to the line's start: the new run
      // takes them in, and leaves them out of what it adds when it's accepted.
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
        const result = withEndJoins(feature('a', CORNER, SIDEWALK));
        assert.deepEqual(result.runs.map(r => r.status), ['unmatched']);

        // Straight across from the cut is a point on the crossing 1.2 m from the junction: too far to snap.
        const run = result.runs[0];
        const cut = run.coords[run.startCut];
        assert.isBelow(meters(cut, loc(1.45, -2.05)), 0.3, 'cut where the line turns');
        assert.deepEqual(run.range, [0, 1], 'the already-mapped start is part of the run');
        assert.isBelow(meters(run.coords[0], loc(-1.3, -1.2)), 0.01, 'and is drawn and selected with it');
        assert.strictEqual(run.startJoin.nodeID, 'n-junction');
        assert.strictEqual(run.startJoin.wayID, 'w-crossing');

        // The cut looked around for it, and the debug layer draws that, once.
        assert.lengthOf(result.joinSearches, 1);
        assert.isBelow(meters(Rapid.projWorldToWgs84(result.joinSearches[0].coord), cut), 0.3);
      });

      it('accepting that run leaves out the already-mapped start, and goes straight to the junction', () => {
        setupAccept();
        enable([lineRule()]);
        corner();
        const run = conflation.getResult(ds, feature('a', CORNER, SIDEWALK)).runs[0];
        const way = accept(run.datum);
        assert.lengthOf(way.nodes, 2);
        assert.strictEqual(way.first(), 'n-junction');
        assert.isBelow(meters(editor.stable.graph.entity(way.last()).loc, loc(10.6, -64)), 0.01);
      });

      it('a node that the way shares with a street is not a junction to join', () => {
        enable([lineRule()]);
        corner(true);
        const result = withEndJoins(feature('a', CORNER, SIDEWALK));
        assert.deepEqual(result.runs.map(r => r.status), ['unmatched']);
        const run = result.runs[0];
        assert.strictEqual(run.startJoin.wayID, 'w-crossing');
        assert.isUndefined(run.startJoin.nodeID, 'a new node, straight across');
      });

      it('a junction in reach is joined, even one that\'s back along the run', () => {
        // The line runs east beside a sidewalk, then turns off to the north-east. Where it's cut,
        // the sidewalk has a junction 2 m further east: beside the new run, not ahead of it. A new
        // node straight across from the cut would be 2 m from the junction.
        enable([lineRule()]);
        editor.merge([
          new Rapid.OsmNode(context, { id: 'n-a', loc: loc(-50, 0) }),
          new Rapid.OsmNode(context, { id: 'n-b', loc: loc(2, 0) }),
          new Rapid.OsmNode(context, { id: 'n-c', loc: loc(40, 0) }),
          new Rapid.OsmNode(context, { id: 'n-d', loc: loc(2, -30) }),
          new Rapid.OsmWay(context, { id: 'w-sidewalk', nodes: ['n-a', 'n-b', 'n-c'], tags: SIDEWALK }),
          new Rapid.OsmWay(context, { id: 'w-other', nodes: ['n-b', 'n-d'], tags: SIDEWALK })
        ]);
        const result = withEndJoins(feature('a', [[-40, 1.5], [0, 1.5], [20, 36]], SIDEWALK));
        const run = result.runs.find(r => r.status === 'unmatched');
        assert.isBelow(meters(run.coords[0], loc(0, 1.5)), 1, 'cut where the line turns off');
        assert.strictEqual(run.startJoin.nodeID, 'n-b');
      });

      describe('with roads, within a sameDist of 20 m', () => {
        const ROAD = { highway: 'residential' };
        const enableRoads = () => enable([lineRule({ formula: '', sameDist: 20 })]);

        it('a run joins the end of the way, not a new node beside it, and the search is as wide as sameDist', () => {
          // Like Pecan St in Winona, Mississippi: OSM's road ends 15 m after the TIGER road turns off.
          enableRoads();
          const w1 = osmWay(1, [[0, 0], [115, 0]], ROAD);
          const result = withEndJoins(feature('a', [[0, 8], [100, 8], [200, 108]], ROAD));
          assert.deepEqual(result.runs.map(r => r.status), ['matched', 'unmatched']);
          assert.strictEqual(result.runs[1].startJoin.nodeID, w1.last());

          assert.lengthOf(result.joinSearches, 1);
          const cut = Rapid.projWorldToWgs84(result.joinSearches[0].coord);
          assert.isBelow(meters(cut, result.runs[0].coords.at(-1)), 0.01, 'looked for from the cut');
          assert.closeTo(result.joinSearches[0].radius, result.queryRadius, 1e-9);
        });

        it('a cut that looks around and finds nothing says so too, and joins straight across', () => {
          enableRoads();
          osmWay(1, [[0, 0], [300, 0]], ROAD);   // it goes on for 185 m past the cut
          const result = withEndJoins(feature('a', [[0, 8], [100, 8], [200, 108]], ROAD));
          assert.deepEqual(result.runs.map(r => r.status), ['matched', 'unmatched']);
          assert.isDefined(result.runs[1].startJoin);
          assert.isUndefined(result.runs[1].startJoin.nodeID);
          assert.lengthOf(result.joinSearches, 1);
        });

        it('a run reaches to the cut, and what\'s past its join is left out when it\'s accepted', () => {
          // Like Pecan St: the road drifts away from OSM's, and turns off 17 m before that one ends. It has two
          // more points while it's still getting nearer to that end.
          setupAccept();
          enableRoads();
          const w1 = osmWay(1, [[0, 0], [117, 0]], ROAD);
          const points = [[50, -2], [100, 8.6], [102, 10], [104, 11.8], [112, 19], [160, 108]];
          const result = conflation.getResult(ds, feature('a', points, ROAD));
          const [mapped, run] = result.runs;
          assert.deepEqual(result.runs.map(r => r.status), ['matched', 'unmatched']);
          assert.strictEqual(run.startJoin.nodeID, w1.last());

          // No gap between the two, on the map or in what's selected, and the samples on it are new.
          assert.deepEqual(run.coords[0], mapped.coords.at(-1));
          assert.deepEqual(run.datum.geoms.parts[0].orig.coords, run.coords);
          assert.notInclude(result.samples.map(sample => !!sample.absorbed), true);

          // Accepted, it goes from the end of OSM's road straight to the first place that was found to be new,
          // and leaves out the line's points before that.
          const way = accept(run.datum);
          assert.strictEqual(way.first(), w1.last());
          const graph = editor.stable.graph;
          const firstNew = result.samples.find(sample => sample.status === 'unmatched');
          const next = graph.entity(way.nodes[1]).loc;
          assert.isBelow(meters(next, Rapid.projWorldToWgs84(firstNew.coord)), 0.01);
          assert.lengthOf(way.nodes, 3);
          assert.isBelow(meters(graph.entity(way.last()).loc, loc(160, 108)), 0.01);
        });

        it('a bend between the cut and the first new sample is left out, so the way doesn\'t zigzag', () => {
          // Like Devine St in Winona: OSM's road ends at a junction. The TIGER road goes past it, 3 m to the
          // side, and bends just after the cut, away from the junction.
          setupAccept();
          enableRoads();
          const w1 = osmWay(1, [[0, 0], [100, 0]], ROAD);
          const result = conflation.getResult(ds, feature('a', [[0, 3], [101.5, 3], [170, -47]], ROAD));
          const run = result.runs[1];
          assert.deepEqual(result.runs.map(r => r.status), ['matched', 'unmatched']);
          assert.strictEqual(run.startJoin.nodeID, w1.last());
          assert.lengthOf(run.coords, 3, 'the bend is part of the run');

          const way = accept(run.datum);
          const graph = editor.stable.graph;
          const locs = way.nodes.map(nodeID => graph.entity(nodeID).loc);
          const firstNew = result.samples.find(sample => sample.status === 'unmatched');
          assert.lengthOf(locs, 3);
          assert.strictEqual(way.first(), w1.last());
          assert.isBelow(meters(locs[1], Rapid.projWorldToWgs84(firstNew.coord)), 0.01);
          assert.isBelow(meters(locs[2], loc(170, -47)), 0.01);
        });

        it('a run with no bend between the cut and the first new sample gets no extra point', () => {
          setupAccept();
          enableRoads();
          const w1 = osmWay(1, [[0, 0], [100, 0]], ROAD);
          const run = conflation.getResult(ds, feature('a', [[0, 3], [170, 3], [200, 50]], ROAD)).runs[1];
          const way = accept(run.datum);
          assert.strictEqual(way.first(), w1.last());
          assert.lengthOf(way.nodes, 3);
          assert.isBelow(meters(editor.stable.graph.entity(way.nodes[1]).loc, loc(170, 3)), 0.01);
        });

        it('a run doesn\'t join an end of the way that\'s further from the cut than sameDist', () => {
          enableRoads();
          osmWay(1, [[0, 0], [160, 0]], ROAD);
          const run = withEndJoins(feature('a', [[0, 8], [100, 8], [200, 208]], ROAD)).runs[1];
          assert.strictEqual(run.startJoin.wayID, 'w1');
          assert.isUndefined(run.startJoin.nodeID);
        });

        it('the end of a road where a path begins is an end to join', () => {
          enableRoads();
          const w1 = osmWay(1, [[0, 0], [115, 0]], ROAD);
          editor.merge([
            new Rapid.OsmNode(context, { id: 'n-path', loc: loc(115, -50) }),
            new Rapid.OsmWay(context, { id: 'w-path', nodes: [w1.last(), 'n-path'], tags: { highway: 'path' } })
          ]);
          const run = withEndJoins(feature('a', [[0, 8], [100, 8], [200, 108]], ROAD)).runs[1];
          assert.strictEqual(run.startJoin.nodeID, w1.last());
        });

        it('a run doesn\'t join a node that its other end is nearer to', () => {
          // OSM's road comes back around, and ends 13 m from the cut and 12 m from the new piece's far end.
          enableRoads();
          osmWay(1, [[0, 0], [160, 0], [160, 20], [112, 20]], ROAD);
          const runs = withEndJoins(feature('a', [[0, 8], [100, 8], [116, 31]], ROAD)).runs;
          assert.deepEqual(runs.map(r => r.status), ['matched', 'unmatched']);
          assert.strictEqual(runs[1].startJoin.wayID, 'w1');
          assert.isUndefined(runs[1].startJoin.nodeID);
        });

        it('a line that begins beside a way\'s end, off to the side, isn\'t cut where they part, and joins that end', () => {
          // Like Wymawar in Winona: its first meters are within 20 m of the end of OSM's road.
          enableRoads();
          const w1 = osmWay(1, [[-100, 0], [5, 0]], ROAD);
          const a = feature('a', [[0, 15], [150, 60]], ROAD);
          const result = withEndJoins(a);
          assert.deepEqual(result.runs.map(r => [r.status, ...r.range]), [['unmatched', 0, 1]]);
          assert.strictEqual(result.runs[0].startJoin.nodeID, w1.last());
          assert.isBelow(meters(result.runs[0].coords[0], loc(0, 15)), 1, 'it begins where the line does');
        });

        it('a line that isn\'t cut near its end says that its end looked around, not the place it would be cut', () => {
          // The same, beside a road that goes on: straight across from where they part is no node of it.
          enableRoads();
          osmWay(1, [[-100, 0], [200, 0]], ROAD);
          const result = withEndJoins(feature('a', [[0, 15], [150, 60]], ROAD));
          assert.deepEqual(result.runs.map(r => [r.status, ...r.range]), [['unmatched', 0, 1]]);
          assert.lengthOf(result.joinSearches, 1);
          assert.isBelow(meters(Rapid.projWorldToWgs84(result.joinSearches[0].coord), loc(0, 15)), 0.01);
        });
      });
    });

    it('a short line that ends on a way\'s end node, with its other end in reach of that way\'s first segment, joins the node only', () => {
      // Like ODOT sidewalk `7985_1` in Albany (2.7 m): its end is on the end node of a way just accepted,
      // and its start is 2.5 m from that way's first segment. Joined there too, with a new node a meter
      // along, it was accepted as a second way along that meter.
      enable([lineRule()]);
      const w1 = osmWay(1, [[0.4, -2.7], [3.7, -0.7], [30, 15]], SIDEWALK);
      const a = withEndJoins(feature('a', [[0, 0], [0.4, -2.7]], SIDEWALK));
      assert.deepEqual(a.runs.map(r => r.status), ['unmatched']);
      assert.strictEqual(a.runs[0].endJoin?.nodeID, w1.nodes[0]);
      assert.isUndefined(a.runs[0].startJoin);
      assert.isBelow(meters(a.runs[0].coords[0], loc(0, 0)), 0.01);   // and it isn't trimmed to that join either
    });

    it('what goes past the way that an end joins is trimmed off when the line is accepted', () => {
      // A new crossing runs over an OSM sidewalk and stops 1.5 m past it. Its end joins the sidewalk
      // there, so that last 1.5 m isn't added.
      setupAccept();
      enable([lineRule()]);
      osmWay(1, [[-20, 0], [20, 0]], SIDEWALK);

      const x = feature('x', [[0, -20], [0, 1.5]], CROSSING);
      const run = withEndJoins(x).runs[0];
      assert.deepEqual(run.range, [0, 1]);
      assert.strictEqual(run.endJoin?.wayID, 'w1');
      assert.isUndefined(run.trimmedEnd);   // (the run is the whole line until then)

      const way = accept(x);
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
      const run = withEndJoins(a).runs[0];
      assert.strictEqual(run.status, 'unmatched');
      assert.isUndefined(run.startJoin);
      assert.strictEqual(run.endJoin?.nodeID, 'n1-0');

      const way = accept(a);
      assert.lengthOf(way.nodes, 2);
      assert.include(editor.stable.graph.entity('w1').nodes, way.nodes[1]);
      assert.lengthOf(editor.stable.graph.parentWays(editor.stable.graph.entity(way.nodes[0])), 1);
    });

    it('a line of a few centimeters at an existing node is that node', () => {
      // This dataset has segments a few centimeters long where lines meet. Once a way ends there,
      // accepting one would add a second node in the same place.
      enable([lineRule()]);
      osmWay(1, [[0, 0], [30, 0]], SIDEWALK);

      const tiny = withEndJoins(feature('t', [[-0.04, 0], [0, 0]], SIDEWALK));
      assert.strictEqual(tiny.status, 'matched');
      assert.isTrue(tiny.samples.every(sample => sample.entityIDs[0] === 'w1'));

      // A meter or more is a line of its own, which continues the way.
      const longer = withEndJoins(feature('l', [[-1.2, 0], [0, 0]], SIDEWALK));
      assert.strictEqual(longer.status, 'unmatched');
      assert.strictEqual(longer.runs[0].endJoin?.nodeID, 'n1-0');

      // A line on a bridge isn't the node of a way that isn't: its end wouldn't join it, by the rule
      // that the almost junction validator goes by when the line is accepted (`mayJoinEnd`).
      const onBridge = withEndJoins(feature('b', [[-0.04, 0], [0, 0]], { ...SIDEWALK, bridge: 'yes', layer: '1' }));
      assert.strictEqual(onBridge.status, 'unmatched');
      assert.isUndefined(onBridge.runs[0].endJoin);
    });

    it('line ends only join candidate lines that some rule allows', () => {
      enable([lineRule()]);   // candidates must be footways
      osmWay(1, [[0, 0], [100, 0]], RESIDENTIAL);
      const x = feature('x', [[50, 0.5], [50, 19.5]], CROSSING);
      assert.isUndefined(withEndJoins(x).runs[0].startJoin);
    });

    it('line ends only join lines of their own kind, so a sidewalk never joins a stream', () => {
      enable([lineRule({ formula: 'same(tags.highway, candidate.highway)' })]);
      osmWay(1, [[0, 0], [100, 0]], { waterway: 'stream' });
      osmWay(2, [[0, 20], [100, 20]], SIDEWALK);
      const x = feature('x', [[50, 0.5], [50, 19.5]], CROSSING);

      const run = withEndJoins(x).runs[0];
      assert.isUndefined(run.startJoin);
      assert.strictEqual(run.endJoin.wayID, 'w2');
    });

    it('what a line end joins is not up to the rules for being the same thing', () => {
      // "A crossing is never the same as a sidewalk" (`same()` of `footway`) says nothing about
      // what the crossing connects to: the sidewalks at its ends.
      enable([lineRule({ formula: 'same(tags.highway, candidate.highway) && same(tags.footway, candidate.footway)' })]);
      osmWay(1, [[0, 0], [100, 0]], SIDEWALK);
      osmWay(2, [[0, 20], [100, 20]], SIDEWALK);
      const x = feature('x', [[50, 0.5], [50, 19.5]], CROSSING);

      const result = withEndJoins(x);
      assert.strictEqual(result.status, 'unmatched');
      assert.strictEqual(result.runs[0].startJoin.wayID, 'w1');
      assert.strictEqual(result.runs[0].endJoin.wayID, 'w2');
    });

    describe('a way that the line runs along', () => {
      // A sidewalk drawn along a shared path that OSM has as a cycleway. No rule says the sidewalk
      // is the cycleway (another `highway`), and a sidewalk may end at one: both are walked on.
      const CYCLEWAY = { highway: 'cycleway', foot: 'designated' };
      const sameHighway = () => lineRule({ formula: 'same(tags.highway, candidate.highway)' });

      it('is not joined by the ends of the line', () => {
        enable([sameHighway()]);
        osmWay(1, [[-50, 0], [0, 0], [50, 0], [100, 0], [150, 0]], CYCLEWAY);

        // 1.5 m to the side of it, from one of its nodes to the next: both ends are in reach of it
        const result = withEndJoins(feature('a', [[0, 1.5], [50, 1.5]], SIDEWALK));
        assert.strictEqual(result.status, 'unmatched');
        assert.isUndefined(result.runs?.[0]?.startJoin);
        assert.isUndefined(result.runs?.[0]?.endJoin);
      });

      it('is joined by a line that arrives at it', () => {
        enable([sameHighway()]);
        osmWay(1, [[-50, 0], [0, 0], [50, 0], [100, 0], [150, 0]], CYCLEWAY);

        const result = withEndJoins(feature('a', [[25, 0.5], [25, 40]], SIDEWALK));   // at a right angle
        assert.strictEqual(result.runs[0].startJoin.wayID, 'w1');
        const slanted = withEndJoins(feature('b', [[75, 0.5], [105, 30]], SIDEWALK));   // at 45°
        assert.strictEqual(slanted.runs[0].startJoin.wayID, 'w1');
      });

      it('is joined by a line that goes on from where it ends', () => {
        enable([sameHighway()]);
        osmWay(1, [[-50, 0], [0, 0]], CYCLEWAY);

        // Straight on from the cycleway's last node, half a meter after it.
        const result = withEndJoins(feature('a', [[0.5, 0], [40, 0]], SIDEWALK));
        assert.strictEqual(result.runs[0].startJoin.nodeID, 'n1-1');
      });

      it('is not joined either if it is the same kind of thing, further off than sameDist', () => {
        // A sidewalk 2.5 m from a mapped sidewalk, across the verge: new by a rule that asks for
        // 1.5 m, and in reach of the join.
        enable([lineRule({ formula: 'same(tags.highway, candidate.highway)', sameDist: 1.5 })]);
        osmWay(1, [[-50, 0], [0, 0], [50, 0], [100, 0], [150, 0]], SIDEWALK);

        const result = withEndJoins(feature('a', [[0, 2.5], [50, 2.5]], SIDEWALK));
        assert.strictEqual(result.status, 'unmatched');
        assert.isUndefined(result.runs?.[0]?.startJoin);
        assert.isUndefined(result.runs?.[0]?.endJoin);
      });

      it('is not joined by a piece under a meter long that runs along it', () => {
        enable([sameHighway()]);
        osmWay(1, [[-50, 0], [0, 0], [50, 0], [100, 0], [150, 0]], CYCLEWAY);

        const result = withEndJoins(feature('a', [[25, 1], [25.5, 1.1]], SIDEWALK));   // half a meter long, at 11°
        assert.strictEqual(result.status, 'unmatched');
        assert.isUndefined(result.runs?.[0]?.startJoin);
        assert.isUndefined(result.runs?.[0]?.endJoin);
      });
    });

    it('which kind a line is of goes by its tags after the data mapping', () => {
      enable([lineRule()]);
      osmWay(1, [[0, 0], [100, 0]], SIDEWALK);

      const joined = withEndJoins(feature('a', [[50, 0.5], [50, 40]], CROSSING));
      assert.strictEqual(joined.runs[0].startJoin.wayID, 'w1');

      // A line with no `highway` (no data mapping yet, say) is of no kind that joins, and joins nothing.
      const unmapped = withEndJoins(feature('b', [[60, 0.5], [60, 40]], { kind: 'sidewalk' }));
      assert.strictEqual(unmapped.status, 'unmatched');
      assert.isUndefined(unmapped.runs?.[0]?.startJoin);

      // With a data mapping that makes it a footway, it's in one.
      ds.dictionary = new Rapid.RapidDataDictionary(context);
      ds.dictionary.transforms = [{ order: 0, value: '{"highway": "footway"}' }];
      conflation.invalidate();
      const mapped = withEndJoins(feature('c', [[70, 0.5], [70, 40]], { kind: 'sidewalk' }));
      assert.strictEqual(mapped.runs[0].startJoin.wayID, 'w1');
    });

    it('an end reaches 3 m, whatever the rules\' sameDist is', () => {
      enable([lineRule({ sameDist: 1 })]);
      osmWay(1, [[0, 0], [100, 0]], SIDEWALK);

      const a = withEndJoins(feature('a', [[50, 2.5], [50, 40]], SIDEWALK));   // 2.5 m short
      assert.strictEqual(a.runs[0].startJoin.wayID, 'w1');

      const b = withEndJoins(feature('b', [[60, 3.5], [60, 40]], SIDEWALK));   // 3.5 m short
      assert.isUndefined(b.runs?.[0]?.startJoin);
    });

    it('with joinEnds off, a line end joins nothing, and a cut still joins the way that matched', () => {
      enable([lineRule()], false);
      osmWay(1, [[0, 0], [50, 0]], SIDEWALK);
      osmWay(2, [[100, -20], [100, 20]], SIDEWALK);

      // Beside w1 for its first 50 m, then new, to an end 0.5 m short of w2.
      const result = withEndJoins(feature('a', [[0, 1.5], [99.5, 1.5]], SIDEWALK));
      const run = result.runs.find(r => r.status === 'unmatched');
      assert.strictEqual(run.startJoin.wayID, 'w1');
      assert.isUndefined(run.endJoin);
    });

    describe('the kinds of line, with a rule for the same highway and kind', () => {
      // The rule asks for the same kind of thing, so there have to be kinds.
      const PRESETS = {
        'highway/footway':          { tags: { highway: 'footway' }, geometry: ['line'] },
        'highway/footway/sidewalk': { tags: { footway: 'sidewalk' }, addTags: SIDEWALK, geometry: ['line'] },
        'highway/path':             { tags: { highway: 'path' }, geometry: ['line'] }
      };
      const enableSameKind = () => enable([lineRule({ formula: SAME_HIGHWAY_AND_KIND })]);
      // What the two ends of a line from (50, 0.5) to (50, 19.5) join, between a way along y=0 and one along y=20.
      const joinsBetween = (startTags, endTags, sourceTags) => {
        osmWay(1, [[0, 0], [100, 0]], startTags);
        osmWay(2, [[0, 20], [100, 20]], endTags);
        const run = withEndJoins(feature('x', [[50, 0.5], [50, 19.5]], sourceTags)).runs[0];
        return [run.startJoin?.wayID, run.endJoin?.wayID];
      };

      beforeEach(() => withSchema(PRESETS));

      it('only match lines with the same highway value', () => {
        enableSameKind();
        osmWay(1, [[0, 0], [100, 0]], { barrier: 'fence' });
        osmWay(2, [[0, 20], [100, 20]], SIDEWALK);
        osmWay(3, [[0, 40], [100, 40]], { waterway: 'stream' });
        osmWay(4, [[0, 60], [100, 60]], PATH);

        // beside the fence, the stream and the path, a sidewalk is new; beside the sidewalk, it's already mapped
        assert.strictEqual(withEndJoins(feature('a', [[0, 1.5], [100, 1.5]], SIDEWALK)).status, 'unmatched');
        assert.strictEqual(withEndJoins(feature('b', [[0, 21.5], [100, 21.5]], SIDEWALK)).status, 'matched');
        assert.strictEqual(withEndJoins(feature('c', [[0, 41.5], [100, 41.5]], SIDEWALK)).status, 'unmatched');

        // The path is something a sidewalk may join, and the sidewalk runs along it: new, and not joined to it.
        const d = withEndJoins(feature('d', [[0, 61.5], [100, 61.5]], SIDEWALK));
        assert.strictEqual(d.status, 'unmatched');
        assert.isUndefined(d.runs?.[0]?.startJoin);
        assert.isUndefined(d.runs?.[0]?.endJoin);
      });

      it('a crossing joins a sidewalk, and neither a fence nor a stream', () => {
        enableSameKind();
        assert.deepEqual(joinsBetween({ barrier: 'fence' }, SIDEWALK, CROSSING), [undefined, 'w2']);
      });

      it('a sidewalk joins a path and steps, which have another highway value', () => {
        enableSameKind();
        assert.deepEqual(joinsBetween(PATH, { highway: 'steps' }, SIDEWALK), ['w1', 'w2']);
      });

      it('a sidewalk does not join a road that it ends beside', () => {
        enableSameKind();
        assert.deepEqual(joinsBetween(RESIDENTIAL, { highway: 'service' }, SIDEWALK), [undefined, undefined]);
      });

      it('a road joins roads, and not a footway', () => {
        enableSameKind();
        assert.deepEqual(joinsBetween({ highway: 'tertiary' }, SIDEWALK, RESIDENTIAL), ['w1', undefined]);
      });

      it('a line that is neither joins nothing', () => {
        enableSameKind();
        assert.deepEqual(joinsBetween({ waterway: 'stream' }, SIDEWALK, { waterway: 'stream' }), [undefined, undefined]);
      });

      it('nothing joins without a schema to read the lists from', () => {
        context.systems.schema = undefined;
        conflation.invalidate();
        enable([lineRule()]);
        assert.deepEqual(joinsBetween(SIDEWALK, SIDEWALK, CROSSING), [undefined, undefined]);
      });

    });

    it('a join that no longer fits the graph is skipped, and the line is still accepted', () => {
      setupAccept();
      enable([lineRule()]);
      osmWay(1, [[0, 0], [60, 0]], SIDEWALK);
      const a = feature('a', [[0, 1.5], [150, 1.5]], SIDEWALK);
      const newRun = withEndJoins(a).runs[1];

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

    it('a line that isn\'t complete (from vector tiles, some not loaded) is unknown until it is', () => {
      enable([lineRule()]);
      osmWay(1, [[0, 0], [100, 0]], SIDEWALK);
      const partial = feature('a', [[0, 1.5], [100, 1.5]], SIDEWALK).update({ missingTileIDs: ['1,2,14'] });

      const result = conflation.getResult(ds, partial);
      assert.strictEqual(result.status, 'unknown');
      assert.isTrue(result.samples.every(sample => sample.status === 'unknown'));

      const whole = partial.update({ missingTileIDs: undefined });   // (the tile arrived)
      assert.strictEqual(conflation.getResult(ds, whole).status, 'matched');
    });

    it('asks the service that made a feature that isn\'t complete for the rest of it, and again while it waits', () => {
      enable([lineRule()]);
      const loadMissingTiles = mock(() => {});
      context.services.vectortile = { loadMissingTiles: loadMissingTiles };
      const partial = feature('a', [[0, 1.5], [100, 1.5]], SIDEWALK).update({ serviceID: 'vectortile', missingTileIDs: ['1,2,14'] });

      assert.strictEqual(conflation.getResult(ds, partial).status, 'unknown');
      assert.strictEqual(loadMissingTiles.mock.calls.length, 1);
      assert.strictEqual(loadMissingTiles.mock.calls[0][0], partial);

      conflation.getResult(ds, partial);
      assert.strictEqual(loadMissingTiles.mock.calls.length, 1, 'not again right away');

      const whole = partial.update({ missingTileIDs: undefined });
      conflation.getResult(ds, whole);
      assert.strictEqual(loadMissingTiles.mock.calls.length, 1, 'nothing to ask for once it\'s complete');
    });

    it('doesn\'t ask for the rest of a line that couldn\'t be tested anyway (too many OSM tiles missing along it)', () => {
      enable([lineRule()]);
      withOsmService();   // (its tiles are 100 m across, and it asks for 50 at most)
      const loadMissingTiles = mock(() => {});
      context.services.vectortile = { loadMissingTiles: loadMissingTiles };
      const long = feature('a', [[0, 1.5], [6000, 1.5]], SIDEWALK).update({ serviceID: 'vectortile', missingTileIDs: ['1,2,14'] });

      assert.strictEqual(conflation.getResult(ds, long).status, 'unknown');
      assert.strictEqual(loadMissingTiles.mock.calls.length, 0);
    });

    it('doesn\'t wait for the rest of a line that no rule could match and whose ends join nothing', () => {
      // A ferry route, from vector tiles: it's new however much of it there is.
      enable([lineRule({ formula: 'tags.highway != null && candidate.highway == "footway"' })]);
      const loadMissingTiles = mock(() => {});
      context.services.vectortile = { loadMissingTiles: loadMissingTiles };
      const ferry = feature('a', [[0, 1.5], [100, 1.5]], { route: 'ferry' }).update({ serviceID: 'vectortile', missingTileIDs: ['1,2,14'] });

      assert.strictEqual(conflation.getResult(ds, ferry).status, 'unmatched');
      assert.strictEqual(loadMissingTiles.mock.calls.length, 0, 'its tiles aren\'t asked for');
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
      ds.dictionary.transforms = [{ order: 0, value: 'source' }];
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
      const action = Rapid.actionRapidAcceptFeature(run.datum);
      editor.perform(action);
      editor.commit({ stringID: 'accepted' });
      const way = editor.stable.graph.entity(action.getNewID());
      const [first, last] = [way.first(), way.last()].map(nodeID => editor.stable.graph.entity(nodeID).loc);
      assert.isBelow(meters(first, loc(60, 1.5)), 0.01);
      assert.isBelow(meters(last, loc(100, 1.5)), 0.01);
    });

    it('has unknown samples, as far as each would look, so the debug layer shows where the line is untested', () => {
      enable([lineRule()]);
      const a = feature('a', [[0, 1.5], [100, 1.5]], SIDEWALK);
      withOsmService();

      const result = conflation.getResult(ds, a);
      assert.strictEqual(result.status, 'unknown');
      assert.isAbove(result.samples.length, 10);
      assert.isTrue(result.samples.every(sample => sample.status === 'unknown' && !sample.acted));
      assert.isTrue(result.samples.every(sample => sample.headings.length && Math.abs(sample.headings[0]) < 1e-6), 'across the line, which heads east');
      assert.closeTo(result.queryRadius / Rapid.geoMetersToWorld(1, ORIGIN[1]), 3, 1e-6);
    });

    it('leaves out the samples in the stretches the user acted on, while OSM data is not loaded', () => {
      enable([lineRule()]);
      const a = feature('a', [[0, 1.5], [100, 1.5]], SIDEWALK);
      acted.set('test:a', [[0, 0.6]]);
      withOsmService();

      const samples = conflation.getResult(ds, a).samples;
      const x = sample => meters(Rapid.projWorldToWgs84(sample.coord), loc(0, 1.5));
      assert.isTrue(samples.filter(s => x(s) < 59.9).every(s => s.acted));
      assert.isTrue(samples.filter(s => x(s) > 60.1).every(s => !s.acted));
    });

    it('a point is drawn with how far it would look, while OSM data is not loaded', () => {
      enable([{ source: { geometry: 'point' }, candidate: { geometry: 'point' }, sameDist: 10 }]);
      withOsmService();
      const result = conflation.getResult(ds, point('p', [0, 0], {}));
      assert.strictEqual(result.status, 'unknown');
      assert.closeTo(result.queryRadius / Rapid.geoMetersToWorld(1, ORIGIN[1]), 10, 1e-6);
    });

    it('a line that no rule applies to is new, and says so, with how far it would look', () => {
      enable([lineRule({ formula: 'has(tags.highway) && has(candidate.highway)' })]);
      const result = conflation.getResult(ds, feature('a', [[0, 1.5], [100, 1.5]], { name: 'Vista Dr' }));
      assert.strictEqual(result.status, 'unmatched');
      assert.isTrue(result.noRule);
      assert.isAbove(result.samples.length, 10);
      assert.isTrue(result.samples.every(sample => sample.headings.length), 'drawn across the line, not all around');
      assert.closeTo(result.queryRadius / Rapid.geoMetersToWorld(1, ORIGIN[1]), 3, 1e-6);

      assert.isUndefined(conflation.getResult(ds, feature('b', [[0, 1.5], [100, 1.5]], SIDEWALK)).noRule);
    });

    it('so does a point or an area that no rule applies to', () => {
      const formula = 'has(tags.building)';
      enable([
        { source: { geometry: 'point' }, candidate: { geometry: 'point' }, sameDist: 10, formula: formula },
        { source: { geometry: 'area' }, candidate: { geometry: 'area' }, sameDist: 0, formula: formula }
      ]);
      const p = conflation.getResult(ds, point('p', [0, 0], {}));
      assert.strictEqual(p.status, 'unmatched');
      assert.isTrue(p.noRule);
      assert.closeTo(p.queryRadius / Rapid.geoMetersToWorld(1, ORIGIN[1]), 10, 1e-6);

      const a = conflation.getResult(ds, area('a', [[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]], {}));
      assert.strictEqual(a.status, 'unmatched');
      assert.isTrue(a.noRule);
    });

    it('a rule with `same()` can\'t apply to a feature that has no value to be the same', () => {
      enable([lineRule({ formula: 'same(tags["highway"], candidate.highway)' })]);
      const line = [[0, 1.5], [100, 1.5]];
      assert.isTrue(conflation.getResult(ds, feature('a', line, { name: 'Vista Dr' })).noRule);
      assert.isUndefined(conflation.getResult(ds, feature('b', line, SIDEWALK)).noRule);

      // One of two is enough here, so nothing is known before there's a candidate
      enable([lineRule({ formula: 'same(tags.ref, candidate.ref) || same(tags.name, candidate.name)' })]);
      assert.isUndefined(conflation.getResult(ds, feature('c', line, { name: 'Vista Dr' })).noRule);
    });

    it('sourceTester says which parts of a formula a source passes, before there\'s a candidate', () => {
      const test = conflation.sourceTester('has(tags.highway) && source.kind == "road" && same(tags.name, candidate.name) && candidate.foot != "no"');
      const holds = (tags, fields) => {
        const result = test({ tags: tags, fields: fields });
        return [result.applies, ...result.parts.map(part => part.holds)];
      };
      assert.deepEqual(holds({ highway: 'service', name: 'A' }, { kind: 'road' }), [true, true, true, null, null]);
      assert.deepEqual(holds({ name: 'A' }, { kind: 'road' }), [false, false, true, null, null]);
      assert.deepEqual(holds({ highway: 'service' }, {}), [false, true, false, false, null]);
      assert.deepEqual(conflation.sourceTester('')({ tags: {}, fields: {} }), { applies: true, parts: [] });
      assert.isNull(conflation.sourceTester('has('));
    });

    it('previewFeature compares a feature with other rules and tags, and keeps nothing', () => {
      enable([]);
      osmWay(1, [[0, 0], [60, 0]], SIDEWALK);
      const a = feature('a', [[0, 1.5], [120, 1.5]], { kind: 'walk' });
      assert.isUndefined(conflation.getResult(ds, a));

      const result = conflation.previewFeature(a, SIDEWALK, { rules: [lineRule()], joinEnds: true });
      assert.isTrue(result.partial);
      assert.deepEqual(result.runs.map(run => run.status), ['matched', 'unmatched']);
      assert.isUndefined(result.runs[0].datum, 'no pieces are made');
      assert.isTrue(conflation.previewFeature(a, {}, { rules: [lineRule({ formula: 'has(tags.highway)' })], joinEnds: true }).noRule);
      assert.isUndefined(conflation.getResult(ds, a), 'the dataset has no rules still');
    });

    describe('loading the OSM data that a feature needs', () => {
      let loaded;

      function withTileLoading() {
        withOsmService();
        context.canLoadOsmData = () => true;
        loaded = [];
        context.loadTileAtLoc = wgs84 => loaded.push(context.services.osm.getTileAtLoc(wgs84).id);
      }

      it('asks for each tile under a line that is missing, once', () => {
        enable([lineRule()]);
        const a = feature('a', [[10, 50], [290, 50]], SIDEWALK);   // across three tiles
        withTileLoading();
        tileMerged([[100, 0], [199, 99]]);                          // the middle one is here

        assert.strictEqual(conflation.getResult(ds, a).status, 'unknown');
        assert.sameMembers(loaded, ['0,0', '2,0']);
      });

      it('asks for the tiles around a point, as far as it looks', () => {
        enable([{ source: { geometry: 'point' }, candidate: { geometry: 'point' }, sameDist: 10 }]);
        withTileLoading();
        conflation.getResult(ds, point('p', [95, 50], {}));
        assert.sameMembers(loaded, ['0,0', '1,0']);
      });

      it('asks again now and then, while the result is drawn', () => {
        enable([lineRule()]);
        const a = feature('a', [[10, 50], [90, 50]], SIDEWALK);
        withTileLoading();
        conflation.getResult(ds, a);
        conflation.getResult(ds, a);
        assert.deepEqual(loaded, ['0,0'], 'not again right away');

        const realNow = Date.now;
        try {
          Date.now = () => realNow() + 1000;
          conflation.getResult(ds, a);
        } finally {
          Date.now = realNow;
        }
        assert.deepEqual(loaded, ['0,0', '0,0']);
      });

      it('asks for nothing while OSM data does not load for the view, and asks once it does', () => {
        enable([lineRule()]);
        const a = feature('a', [[10, 50], [290, 50]], SIDEWALK);
        withTileLoading();
        context.canLoadOsmData = () => false;   // (zoomed out)
        conflation.getResult(ds, a);
        assert.deepEqual(loaded, []);

        context.canLoadOsmData = () => true;    // (zoomed in, with nothing new merged meanwhile)
        const realNow = Date.now;
        try {
          Date.now = () => realNow() + 1000;
          conflation.getResult(ds, a);
        } finally {
          Date.now = realNow;
        }
        assert.sameMembers(loaded, ['0,0', '1,0', '2,0']);
      });

      it('asks for nothing for a feature that needs more tiles than the OSM service would keep', () => {
        enable([lineRule()]);
        withTileLoading();
        conflation.getResult(ds, feature('a', [[10, 50], [6000, 50]], SIDEWALK));   // 60 tiles
        assert.deepEqual(loaded, []);
      });

      it('asks for nothing once the tiles are merged', () => {
        enable([lineRule()]);
        const a = feature('a', [[10, 50], [90, 50]], SIDEWALK);
        withTileLoading();
        conflation.getResult(ds, a);
        loaded = [];
        return tileMerged([[0, 0], [99, 99]]).then(() => {
          assert.notStrictEqual(conflation.getResult(ds, a).status, 'unknown');
          assert.deepEqual(loaded, []);
        });
      });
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
        (result.samples ?? []).map(b => b.status[0] + (b.absorbed ? 'a' : '') + (b.acted ? 'x' : '') + b.entityIDs.join(',')).join('|'),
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
      const rowOf = (y) => Math.floor(Rapid.projWgs84ToWorld(loc(20, y))[1] / 16);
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

        enable([lineRule({ formula: 'same(tags.highway, candidate.highway)' })]);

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
            const to = [lon + Rapid.geoMetersToLon(between(-6, 6), lat), lat + Rapid.geoMetersToLat(between(-6, 6))];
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
      enable([lineRule({ formula: '' })]);   // no tag conditions yet
      osmWay(1, [[0, 0], [100, 0]], RESIDENTIAL);
      const a = feature('a', [[0, 1.5], [100, 1.5]], SIDEWALK);
      assert.strictEqual(conflation.getResult(ds, a).status, 'matched');   // matches the road

      // Edit the same rule object, the way a user might in the console or settings UI.
      ds.conflation.rules[0].formula = 'candidate.highway == "footway"';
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

    // Saves a lookup table, as `RapidSystem.saveTableAsync` does
    function saveTable(table) {
      const rapid = context.systems.rapid;
      rapid.tables.set(table.id, table);
      rapid.tableRows = new Map([...rapid.tables].map(([id, t]) => [id, t.rows]));
      rapid.emit('tablechange', table.id);
    }

    it('a changed lookup table flushes the datasets whose mappings use it', () => {
      enable([lineRule({ formula: 'tags.highway == "footway" && candidate.highway == "footway"' })]);
      ds.dictionary = new Rapid.RapidDataDictionary(context);
      ds.dictionary.transforms = [{ order: 0, value: 'lookup(tables.types, source.TYPE)' }];
      saveTable(new Rapid.RapidLookupTable('types', [['sw', SIDEWALK]]));
      osmWay(1, [[0, 0], [100, 0]], SIDEWALK);
      const a = feature('a', [[0, 1.5], [100, 1.5]], { TYPE: 'sw' });
      const first = conflation.getResult(ds, a);
      assert.strictEqual(first.status, 'matched');

      context.systems.rapid.emit('tablechange', 'other');
      assert.strictEqual(conflation.getResult(ds, a), first);

      saveTable(new Rapid.RapidLookupTable('types', [['sw', RESIDENTIAL]]));
      assert.strictEqual(conflation.getResult(ds, a).status, 'unmatched', 'it isn\'t a footway any more');
    });

    it('a changed lookup table flushes the datasets whose rules name it', () => {
      saveTable(new Rapid.RapidLookupTable('kinds', [['footway', { ok: 'yes' }]]));
      enable([lineRule({ formula: 'lookup(tables.kinds, candidate.highway).ok == "yes"' })]);
      osmWay(1, [[0, 0], [100, 0]], SIDEWALK);
      const a = feature('a', [[0, 1.5], [100, 1.5]], SIDEWALK);
      assert.strictEqual(conflation.getResult(ds, a).status, 'matched');

      saveTable(new Rapid.RapidLookupTable('kinds', [['footway', { ok: 'no' }]]));
      assert.strictEqual(conflation.getResult(ds, a).status, 'unmatched', 'the rule says no now');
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
      // a feature matches (what `sameKind()` compares).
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


  describe('results that wait', () => {
    it('without a scheduler, resultSoon computes when it\'s asked', () => {
      enable([lineRule()]);
      osmWay(1, [[0, 0], [100, 0]], SIDEWALK);
      const a = feature('a', [[0, 1.5], [100, 1.5]], SIDEWALK);

      const result = conflation.resultSoon(ds, a, 'test');
      assert.strictEqual(result.status, 'matched');
      assert.strictEqual(conflation.getResult(ds, a), result);
      assert.strictEqual(conflation.numWaiting, 0);
    });

    describe('with a scheduler', () => {
      // This scheduler runs a slice when the test says so, and the clock moves on 5 ms each time
      // it's read: so computing a result takes more than a tick may spend on matching at once
      // (4 ms), and more than the least that a slice gets.
      let scheduler, now, changes;

      beforeEach(() => {
        const tasks = [];
        const onTick = [];
        scheduler = {
          schedule: fn => new Promise(resolve => { tasks.push(() => { fn(); resolve(); }); }),
          timeRemaining: () => 0,
          addTickCallback: (id, fn) => onTick.push(fn),
          cancel: () => {},
          debounce: () => {},
          numScheduled: () => tasks.length,
          runSlice: () => tasks.shift()?.(),
          tick: () => onTick.forEach(fn => fn(16))
        };
        let clock = 1000;
        now = spyOn(performance, 'now').mockImplementation(() => (clock += 5));

        context.systems.scheduler = scheduler;
        conflation = context.systems.conflation = new Rapid.ConflationSystem(context);
        changes = 0;
        conflation.on('conflationchange', () => changes++);
        return conflation.initAsync().then(() => conflation.startAsync());
      });

      afterEach(() => {
        now.mockRestore();
      });

      // Three sidewalks, the first of which is in OSM.
      function sidewalks() {
        enable([lineRule()]);
        osmWay(1, [[0, 0], [100, 0]], SIDEWALK);
        return [
          feature('a', [[0, 1.5], [100, 1.5]], SIDEWALK),
          feature('b', [[0, 50], [100, 50]], SIDEWALK),
          feature('c', [[0, 90], [100, 90]], SIDEWALK)
        ];
      }

      it('a tick\'s first result is computed at once, and the rest wait', () => {
        const [a, b, c] = sidewalks();
        assert.strictEqual(conflation.resultSoon(ds, a, 'test').status, 'matched');
        assert.isUndefined(conflation.resultSoon(ds, b, 'test'));
        assert.isUndefined(conflation.resultSoon(ds, c, 'test'));
        assert.strictEqual(conflation.numWaiting, 2);
        assert.isUndefined(conflation.cachedResult(ds, b));
        assert.strictEqual(scheduler.numScheduled(), 1, 'one slice is scheduled');

        scheduler.tick();
        assert.strictEqual(conflation.resultSoon(ds, b, 'test').status, 'unmatched', 'the next tick has its share too');
        assert.strictEqual(conflation.numWaiting, 1);
      });

      it('a slice computes what fits and leaves the rest for another, and conflationchange says when results are there', () => {
        const [a, b, c] = sidewalks();
        conflation.resultSoon(ds, a, 'test');
        conflation.resultSoon(ds, b, 'test');
        conflation.resultSoon(ds, c, 'test');
        changes = 0;

        scheduler.runSlice();
        assert.strictEqual(conflation.cachedResult(ds, b).status, 'unmatched');
        assert.isUndefined(conflation.cachedResult(ds, c), 'in the order they were asked for');
        assert.strictEqual(conflation.numWaiting, 1);
        assert.strictEqual(changes, 1, 'the first results are announced');
        assert.strictEqual(scheduler.numScheduled(), 1, 'another slice is scheduled');

        scheduler.runSlice();
        assert.strictEqual(conflation.cachedResult(ds, c).status, 'unmatched');
        assert.strictEqual(conflation.numWaiting, 0);
        assert.strictEqual(changes, 2, 'and the last');
        assert.strictEqual(scheduler.numScheduled(), 0);

        // Asked again, they're there.
        assert.strictEqual(conflation.resultSoon(ds, b, 'test'), conflation.cachedResult(ds, b));
        assert.strictEqual(conflation.numWaiting, 0);
      });

      it('while more wait, conflationchange says so only every quarter of a second', () => {
        enable([lineRule()]);
        const features = [];
        for (let i = 0; i < 8; i++) {
          features.push(feature(`f${i}`, [[0, 10 * i], [100, 10 * i]], SIDEWALK));
          conflation.resultSoon(ds, features[i], 'test');
        }
        assert.strictEqual(conflation.numWaiting, 7);
        changes = 0;

        // (Each slice computes one result, and reads the clock a few times: 15 to 30 ms.)
        for (let i = 0; i < 6; i++) scheduler.runSlice();
        assert.strictEqual(conflation.numWaiting, 1);
        assert.strictEqual(changes, 1, 'the first slice, and no other yet');

        scheduler.runSlice();
        assert.strictEqual(changes, 2, 'the last slice');
      });

      it('a result that data arriving made stale is returned as it was while the new one waits', () => {
        const [a, b] = sidewalks();
        osmWay(2, [[0, 2000], [100, 2000]], SIDEWALK);
        const before = conflation.resultSoon(ds, b, 'test');
        assert.strictEqual(before.status, 'unmatched');
        scheduler.tick();
        conflation.resultSoon(ds, a, 'test');   // (this tick's matching at once is done)

        osmWay(3, [[0, 50], [100, 50]], SIDEWALK);   // b is in OSM now
        assert.strictEqual(conflation.resultSoon(ds, b, 'test'), before);
        assert.strictEqual(conflation.numWaiting, 1);

        scheduler.runSlice();
        assert.strictEqual(conflation.resultSoon(ds, b, 'test').status, 'matched');
      });

      it('a result that the user\'s edit made stale is computed at once, whatever the tick has done', () => {
        const [a, b] = sidewalks();
        const before = conflation.resultSoon(ds, a, 'test');
        assert.strictEqual(before.status, 'matched');
        assert.isUndefined(conflation.resultSoon(ds, b, 'test'), 'the tick has done its matching at once');

        editor.perform(Rapid.actionChangeTags('w1', PATH));   // no longer a footway
        editor.commit({ stringID: 'beside it' });
        const after = conflation.resultSoon(ds, a, 'test');
        assert.strictEqual(after.status, 'unmatched');
        assert.strictEqual(conflation.numWaiting, 1, 'only b waits');

        editor.undo();
        assert.strictEqual(conflation.resultSoon(ds, a, 'test').status, 'matched');
      });

      it('a line that the user accepted or ignored some of is computed at once', () => {
        const [a, b] = sidewalks();
        conflation.resultSoon(ds, a, 'test');
        scheduler.tick();
        const before = conflation.resultSoon(ds, b, 'test');
        assert.deepEqual(before.runs.map(run => run.range), [[0, 1]]);

        acted.set('test:b', [[0.5, 1]]);
        const after = conflation.resultSoon(ds, b, 'test');
        assert.deepEqual(after.runs.map(run => run.range), [[0, 0.5]]);
        assert.strictEqual(conflation.numWaiting, 0);
      });

      it('forgetWanted forgets what one asker waits for, and leaves the others\'', () => {
        const [a, b, c] = sidewalks();
        conflation.resultSoon(ds, a, 'rapid');
        conflation.resultSoon(ds, b, 'rapid');
        conflation.resultSoon(ds, c, 'debug');
        assert.strictEqual(conflation.numWaiting, 2);

        conflation.forgetWanted('rapid');
        assert.strictEqual(conflation.numWaiting, 1);

        changes = 0;
        scheduler.runSlice();
        assert.isUndefined(conflation.cachedResult(ds, b), 'not computed');
        assert.strictEqual(conflation.cachedResult(ds, c).status, 'unmatched');
        assert.strictEqual(changes, 1);
      });

      it('a slice with nothing left to compute says nothing', () => {
        const [a, b] = sidewalks();
        conflation.resultSoon(ds, a, 'test');
        conflation.resultSoon(ds, b, 'test');
        conflation.forgetWanted('test');
        changes = 0;

        scheduler.runSlice();
        assert.strictEqual(changes, 0);
        assert.strictEqual(scheduler.numScheduled(), 0);

        // What's asked for after that gets a slice of its own.
        conflation.resultSoon(ds, b, 'test');
        assert.strictEqual(scheduler.numScheduled(), 1);
      });

      it('a new version of a feature that waits is computed in place of the old one', () => {
        const [a, b] = sidewalks();
        conflation.resultSoon(ds, a, 'test');
        conflation.resultSoon(ds, b, 'test');
        const b2 = b.update({});
        assert.isUndefined(conflation.resultSoon(ds, b2, 'test'));
        assert.strictEqual(conflation.numWaiting, 1);

        scheduler.runSlice();
        assert.isUndefined(conflation.cachedResult(ds, b));
        assert.strictEqual(conflation.cachedResult(ds, b2).status, 'unmatched');
      });

      it('invalidate forgets what waits, and so does turning conflation off', () => {
        const [a, b, c] = sidewalks();
        conflation.resultSoon(ds, a, 'test');
        conflation.resultSoon(ds, b, 'test');
        conflation.invalidate();
        assert.strictEqual(conflation.numWaiting, 0);

        scheduler.tick();
        conflation.resultSoon(ds, a, 'test');
        conflation.resultSoon(ds, c, 'test');
        assert.strictEqual(conflation.numWaiting, 1);
        ds.conflated = false;
        assert.isUndefined(conflation.resultSoon(ds, c, 'test'));
        scheduler.runSlice();
        scheduler.runSlice();
        ds.conflated = true;
        assert.isUndefined(conflation.cachedResult(ds, c), 'not computed while it was off');
      });

      it('a reset forgets what waits, and a slice scheduled before it does nothing', async () => {
        const [a, b] = sidewalks();
        conflation.resultSoon(ds, a, 'test');
        conflation.resultSoon(ds, b, 'test');
        await conflation.resetAsync();
        assert.strictEqual(conflation.numWaiting, 0);

        scheduler.tick();
        conflation.resultSoon(ds, a, 'test');
        conflation.resultSoon(ds, b, 'test');
        assert.strictEqual(conflation.numWaiting, 1);
        assert.strictEqual(scheduler.numScheduled(), 2, 'the old slice, and one for what\'s asked now');

        scheduler.runSlice();   // the old one
        assert.strictEqual(conflation.numWaiting, 1);
        scheduler.runSlice();
        assert.strictEqual(conflation.cachedResult(ds, b).status, 'unmatched');
      });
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
      assert.isFalse(before.samples.some(sample => sample.acted));

      acted.set('test:a', [[0.5, 1]]);
      conflation.invalidate();

      const after = conflation.getResult(ds, a);
      for (const sample of after.samples) {
        const x = meters(loc(0, 0), Rapid.projWorldToWgs84(sample.coord));
        // (the sample at 50 m is where the run that's left ends, so it stays)
        assert.strictEqual(!!sample.acted, x > 50.01, `sample at ${x.toFixed(1)} m`);
      }
    });

    it('marks every sample of a line acted on in full', () => {
      enable([lineRule()]);
      osmWay(1, [[0, 0], [60, 0]], SIDEWALK);
      const a = feature('a', [[0, 1.5], [150, 1.5]], SIDEWALK);
      acted.set('test:a', [[0, 1]]);

      const samples = conflation.getResult(ds, a).samples;
      assert.isAbove(samples.length, 10);
      assert.isTrue(samples.every(sample => sample.acted));
    });

    it('marks the samples in a sliver left beside a stretch the user acted on', () => {
      enable([lineRule()]);   // sameDist 3, so samples are 3 m apart
      const a = feature('a', [[0, 0], [100, 0]], SIDEWALK);
      acted.set('test:a', [[0, 0.98]]);   // the last 2 m are too short to offer

      const result = conflation.getResult(ds, a);
      assert.lengthOf(result.runs, 0);
      assert.isTrue(result.samples.every(sample => sample.acted));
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


  describe('acting on every run of a line', () => {
    // Random lines beside one or two OSM sidewalks, partly mapped, and a user who acts on whatever
    // runs are left, in random order (already-mapped ones too), accepting some and ignoring the rest,
    // until there are none. Then all of the line has been acted on: nothing of it is left over, too
    // short to offer. (Until Dec 7 2026, about 1 line in 70 here kept a stretch under 3 m at an end:
    // a mapped end that short was a run of its own, and became a sliver once the run beside it was
    // acted on.)
    it('leaves nothing of the line that was never offered', () => {
      let seed = 1;
      const random = () => {   // mulberry32
        seed = (seed + 0x6D2B79F5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
      const between = (min, max) => min + random() * (max - min);

      enable([lineRule()]);
      ds.dictionary = new Rapid.RapidDataDictionary(context);
      ds.dictionary.transforms = [{ order: 0, value: 'source' }];

      const left = [];
      for (let n = 0; n < 300; n++) {
        // One or two OSM sidewalks along a street, each line on a street of its own, 400 m apart
        const y = n * 400;
        const a0 = between(0, 40);
        const a1 = a0 + between(5, 60);
        osmWay(`r${n}a`, [[a0, y], [a1, y]], SIDEWALK);
        if (random() < 0.5) {
          const b0 = a1 + between(0, 30);
          osmWay(`r${n}b`, [[b0, y], [b0 + between(5, 60), y]], SIDEWALK);
        }

        // The line: beside them, a little off to one side, with a few wobbly vertices
        const offset = between(-2.5, 2.5);
        const x0 = between(-10, 50);
        const x1 = x0 + between(10, 150);
        const count = 2 + Math.floor(random() * 4);
        const points = [];
        for (let i = 0; i < count; i++) {
          points.push([x0 + (x1 - x0) * i / (count - 1), y + offset + between(-0.8, 0.8)]);
        }
        const line = feature(`r${n}`, points, SIDEWALK);

        for (let step = 0; step < 20; step++) {
          const runs = conflation.getResult(ds, line)?.runs ?? [];
          if (!runs.length) break;
          const run = runs[Math.floor(random() * runs.length)];
          if (run.status === 'unmatched' && random() < 0.7) {
            editor.perform(Rapid.actionRapidAcceptFeature(run.datum ?? line));
            editor.commit({ stringID: 'accepted' });
          }
          // What `RapidSystem` records: the range in the piece's ID (a new list, as it returns)
          const range = run.datum ? Rapid.parsePieceID(run.datum.dataID).range : [0, 1];
          acted.set(line.dataID, [...(acted.get(line.dataID) ?? []), range]);
        }

        // Merged, as `RapidSystem.actedRanges` does
        const merged = [];
        for (const [start, end] of [...(acted.get(line.dataID) ?? [])].sort((p, q) => p[0] - q[0])) {
          const last = merged.at(-1);
          if (last && start <= last[1]) {
            last[1] = Math.max(last[1], end);
          } else {
            merged.push([start, end]);
          }
        }
        if (!(merged.length === 1 && merged[0][0] <= 0 && merged[0][1] >= 1)) {
          left.push(`${line.dataID}: ${JSON.stringify(merged)}`);
        }
      }
      assert.deepEqual(left, []);
    });
  });

});
