import { beforeAll, describe, it } from 'bun:test';
import { assert } from 'chai';
import * as Rapid from '../../../modules/headless.js';
import rapidConfig from '../../../data/rapid_config.json5';

const context = new Rapid.MockContext();
context.systems.config = new Rapid.ConfigSystem(context);
context.systems.formulas = new Rapid.FormulaSystem(context);
context.systems.schema = new Rapid.SchemaSystem(context);

beforeAll(() => {
  const schema = context.systems.schema;
  return schema.initAsync()
    .then(() => context.systems.config.merge(rapidConfig));
});


describe('createOsmEntity', () => {
  it('returns a subclass of the appropriate type', () => {
    assert.isOk(Rapid.createOsmEntity(context, {type: 'node'}) instanceof Rapid.OsmNode);
    assert.isOk(Rapid.createOsmEntity(context, {type: 'way'}) instanceof Rapid.OsmWay);
    assert.isOk(Rapid.createOsmEntity(context, {type: 'relation'}) instanceof Rapid.OsmRelation);
    assert.isOk(Rapid.createOsmEntity(context, {type: 'changeset'}) instanceof Rapid.OsmChangeset);
    assert.isOk(Rapid.createOsmEntity(context, {id: 'n1'}) instanceof Rapid.OsmNode);
    assert.isOk(Rapid.createOsmEntity(context, {id: 'w1'}) instanceof Rapid.OsmWay);
    assert.isOk(Rapid.createOsmEntity(context, {id: 'r1'}) instanceof Rapid.OsmRelation);
    assert.isOk(Rapid.createOsmEntity(context, {id: 'c1'}) instanceof Rapid.OsmChangeset);
  });

  it('returns a generic OsmEntity as a fallback', () => {
    assert.isOk(Rapid.createOsmEntity(context) instanceof Rapid.OsmEntity);
  });
});


// This is an abstract class that shouldn't be instantiated in normal sitations.
describe('OsmEntity', () => {

  describe('constructor', () => {
    it('constructs an OsmEntity from a context', () => {
      const a = new Rapid.OsmEntity(context);
      assert.instanceOf(a, Rapid.OsmEntity);
      assert.strictEqual(a.context, context);
      assert.instanceOf(a.geoms, Rapid.Geometry);
      assert.isObject(a.props);
    });

    it('generates an empty tags object, if unset', () => {
      const a = new Rapid.OsmEntity(context);
      assert.deepEqual(a.props.tags, {});
    });

    it('constructs an OsmEntity from a context, with props', () => {
      const orig = { id: 'a', tags: { building: 'yes' } };
      const a = new Rapid.OsmEntity(context, orig);
      assert.instanceOf(a, Rapid.OsmEntity);
      assert.strictEqual(a.context, context);
      assert.instanceOf(a.geoms, Rapid.Geometry);
      assert.notStrictEqual(a.props, orig);  // cloned, not ===
      assert.deepInclude(a.props, orig);
    });

    it('copies the props deeply, so that changing what it was given changes nothing', () => {
      const when = new Date(0);
      const orig = { id: 'r1', tags: { type: 'route' }, members: [{ id: 'w1', type: 'way', role: '' }], loc: [1, 2], when: when };
      const a = new Rapid.OsmEntity(context, orig);
      orig.tags.type = 'multipolygon';
      orig.members[0].role = 'outer';
      orig.loc[0] = 9;
      assert.deepEqual(a.props.tags, { type: 'route' });
      assert.deepEqual(a.props.members, [{ id: 'w1', type: 'way', role: '' }]);
      assert.deepEqual(a.props.loc, [1, 2]);
      assert.notStrictEqual(a.props.when, when);    // (not plain data: `structuredClone` copies it)
      assert.strictEqual(a.props.when.getTime(), 0);
    });

    it('keeps the props it was given when it adopts them', () => {
      const orig = { id: 'n1', loc: [1, 2], tags: { amenity: 'cafe' } };
      const a = Rapid.createOsmEntity(context, orig, true);
      assert.strictEqual(a.props, orig);
      assert.notStrictEqual(Rapid.createOsmEntity(context, orig).props, orig);
    });

    it('constructs an OsmEntity from another OsmEntity', () => {
      const a = new Rapid.OsmEntity(context);
      const b = new Rapid.OsmEntity(a);
      assert.instanceOf(b, Rapid.OsmEntity);
      assert.strictEqual(b.context, context);
      assert.instanceOf(b.geoms, Rapid.Geometry);
      assert.strictEqual(b.geoms, a.geoms);  // shared, a Geometry is never changed in place
      assert.notStrictEqual(b.props, a.props);  // cloned, not ===
      assert.isObject(b.props);
    });

    it('constructs an OsmEntity from another OsmEntity, with props', () => {
      const orig = { id: 'a', tags: { building: 'yes' } };
      const a = new Rapid.OsmEntity(context, orig);
      const update = { foo: 'bar' };
      const b = new Rapid.OsmEntity(a, update);
      assert.instanceOf(b, Rapid.OsmEntity);
      assert.strictEqual(b.context, context);
      assert.instanceOf(b.geoms, Rapid.Geometry);
      assert.strictEqual(b.geoms, a.geoms);  // shared, a Geometry is never changed in place
      assert.notStrictEqual(b.props, a.props);  // cloned, not ===
      assert.deepInclude(b.props, orig);
      assert.deepInclude(b.props, update);
    });
  });

  describe('destroy', () => {
    it('destroys and frees the data', () => {
      const a = new Rapid.OsmEntity(context);
      a.destroy();
      assert.isNull(a._memos);
    });
  });

  describe('update', () => {
    it('returns a new OsmEntity', () => {
      const a = new Rapid.OsmEntity(context);
      const b = a.update({});
      assert.instanceOf(b, Rapid.OsmEntity);
      assert.notStrictEqual(a, b);
    });
  });

  describe('asGeoJSON', () => {
    it('returns a GeoJSON Feature with null geometry', () => {
      const a = new Rapid.OsmEntity(context, { id: 'a', tags: { amenity: 'cafe' }});
      const result = a.asGeoJSON();
      const expected = {
        type: 'Feature',
        id: 'a',
        properties: { amenity: 'cafe' },
        geometry: null
      };
      assert.deepEqual(result, expected);
    });
  });

  describe('asJSON', () => {
    it('returns a JSON representation of the OsmEntity', () => {
      const a = new Rapid.OsmEntity(context, { id: 'a', tags: { amenity: 'cafe' }});
      const result = a.asJSON();
      assert.deepEqual(result, a.props);  // it's just the props
    });
  });

  describe('asJXON', () => {
    it('throws when calling OsmEntity.asJXON', () => {
      const a = new Rapid.OsmEntity(context);
      assert.throws(() => a.asJXON(), /do not call/i);
    });
  });

  describe('geometry', () => {
    it('throws when calling OsmEntity.geometry', () => {
      const a = new Rapid.OsmEntity(context);
      assert.throws(() => a.geometry(), /do not call/i);
    });
  });

  describe('updateGeometry', () => {
    it('updates the geometry', () => {
      const a = new Rapid.OsmEntity(context);
      let geoms = a.geoms;
      assert.lengthOf(geoms.parts, 0);
      assert.isNull(geoms.orig);
      assert.isNull(geoms.world);

      // generic OsmEntity has no geometry, so nothing will happen
      a.updateGeometry();

      geoms = a.geoms;
      assert.lengthOf(geoms.parts, 0);
      assert.isNull(geoms.orig);
      assert.isNull(geoms.world);
    });

    it('stores a new Geometry and leaves the old one and its parts untouched', () => {
      const n1 = new Rapid.OsmNode(context, { id: 'n1', loc: [0, 0] });
      const n2 = new Rapid.OsmNode(context, { id: 'n2', loc: [1, 0] });
      const w1 = new Rapid.OsmWay(context, { id: 'w1', nodes: ['n1', 'n2'] });
      const base = new Rapid.Graph(context, [n1, n2, w1]);

      const oldGeoms = base.geometry(w1);
      const oldPart = oldGeoms.parts[0];   // e.g. held by a Pixi feature
      const oldWorld = oldPart.world;

      // Another graph's shape goes in its own record: the base's stays as it was.
      const graph = new Rapid.Graph(base);
      graph.replace(n2.move([5, 5])).commit();
      assert.notStrictEqual(graph.geometry(w1), oldGeoms);
      assert.deepEqual(graph.geometry(w1).parts[0].orig.coords, [[0, 0], [5, 5]]);
      assert.strictEqual(base.geometry(w1), oldGeoms);

      // A base graph rebuilding it stores a new Geometry on the object.
      w1.updateGeometry(base);
      assert.notStrictEqual(w1.baseGeometry, oldGeoms);
      assert.notStrictEqual(w1.baseGeometry.parts[0], oldPart);

      assert.lengthOf(oldGeoms.parts, 1);
      assert.isObject(oldGeoms.world);
      assert.strictEqual(oldPart.world, oldWorld);
      assert.strictEqual(oldPart.type, 'LineString');
      assert.deepEqual(oldPart.orig.coords, [[0, 0], [1, 0]]);
    });
  });

  describe('extent', () => {
    it('doesn\'t return an extent', () => {
      const a = new Rapid.OsmEntity(context);
      assert.isNotOk(a.extent());
    });
  });

  describe('intersects', () => {
    it('doesn\'t intersect anything', () => {
      const a = new Rapid.OsmEntity(context);
      const extent = new Rapid.Extent([-180, -90], [180, 90]);
      assert.isFalse(a.intersects(extent));
    });
  });

  describe('v', () => {
    it('is newer on an updated copy, and the original keeps its own', () => {
      const a = new Rapid.OsmEntity(context);
      const v1 = a.v;
      const b = a.update({ tags: { a: 'b' } });
      assert.isAbove(b.v, v1);
      assert.strictEqual(a.v, v1);
      assert.notStrictEqual(b.key, a.key);
    });
  });

  describe('memoized', () => {
    it('returns what memo has kept, or undefined', () => {
      const a = new Rapid.OsmEntity(context);
      assert.isUndefined(a.memoized(null, 'test'));
      a.memo(null, 'test', () => 5);
      assert.strictEqual(a.memoized(null, 'test'), 5);
      assert.isUndefined(a.memoized(null, 'other'));
      a.clearMemos();
      assert.isUndefined(a.memoized(null, 'test'));
    });
  });

  describe('memo', () => {
    it('memoizes a value', () => {
      const a = new Rapid.OsmEntity(context);
      const obj = {};
      a.memo(null, 'test', () => obj);           // set
      const v = a.memo(null, 'test', () => ({}));  // get
      assert.strictEqual(v, obj);
    });

    it('does not share memos with a copy', () => {
      const a = new Rapid.OsmEntity(context);
      a.memo(null, 'test', () => 1);
      const b = a.update({ tags: { a: 'b' } });
      assert.strictEqual(b.memo(null, 'test', () => 2), 2);
    });

    it('drops memos when the schema generation changes', () => {
      const ctx = new Rapid.MockContext();
      ctx.systems.schema = { generation: 1 };
      const a = new Rapid.OsmEntity(ctx);
      a.memo(null, 'test', () => 1);
      ctx.systems.schema.generation = 2;
      assert.strictEqual(a.memo(null, 'test', () => 2), 2);
    });

    it('computes an answer about the graph directly once a graph changed its topology', () => {
      const n1 = new Rapid.OsmNode(context, { id: 'n1', loc: [0, 0] });
      const n2 = new Rapid.OsmNode(context, { id: 'n2', loc: [1, 0] });
      const base = new Rapid.Graph(context, [n1, n2]);
      assert.strictEqual(n1.geometry(base), 'point');

      const head = new Rapid.Graph(base).replace(new Rapid.OsmWay(context, { id: 'w1', nodes: ['n1', 'n2'] }));
      assert.strictEqual(n1.geometry(head), 'vertex');   // uncommitted writes: computed directly
      head.commit();
      assert.strictEqual(n1.geometry(head), 'vertex');
      assert.strictEqual(n1.geometry(base), 'point');
    });
  });

  describe('tags', () => {
    it('gets tags', () => {
      const a = new Rapid.OsmEntity(context, { id: 'a', tags: { amenity: 'cafe' } });
      assert.deepEqual(a.tags, { amenity: 'cafe' });
    });
  });

  describe('visible', () => {
    it('gets visible', () => {
      const a = new Rapid.OsmEntity(context, { id: 'a', tags: { amenity: 'cafe' }, visible: false });
      assert.isFalse(a.visible);
    });

    it('gets true if no visible', () => {
      const a = new Rapid.OsmEntity(context, { id: 'a', tags: { amenity: 'cafe' } });
      assert.isTrue(a.visible);
    });

    it('sets visible', () => {
      const a = new Rapid.OsmEntity(context, { id: 'a', tags: { amenity: 'cafe' }, visible: true });
      a.visible = false;
      assert.isFalse(a.props.visible);
      assert.isFalse(a.visible);
    });
  });

  describe('version', () => {
    it('gets version', () => {
      const a = new Rapid.OsmEntity(context, { id: 'a', tags: { amenity: 'cafe' }, version: '5' });
      assert.strictEqual(a.props.version, '5');
      assert.strictEqual(a.version, '5');
    });

    it('gets undefined if no version', () => {
      const a = new Rapid.OsmEntity(context, { id: 'a', tags: { amenity: 'cafe' } });
      assert.isUndefined(a.version);
    });

    it('sets version', () => {
      const a = new Rapid.OsmEntity(context, { id: 'a', tags: { amenity: 'cafe' } });
      a.version = '5';
      assert.strictEqual(a.props.version, '5');
      assert.strictEqual(a.version, '5');
    });
  });


  describe('.id', () => {
    it('generates unique IDs', () => {
      const a = new Rapid.OsmNode(context);
      const b = new Rapid.OsmNode(context);
      assert.notEqual(a.id, b.id);
    });

    describe('.fromOSM', () => {
      it('returns a ID string unique across entity types', () => {
        assert.strictEqual(Rapid.OsmEntity.fromOSM('node', '1'), 'n1');
      });
    });

    describe('.toOSM', () => {
      it('reverses fromOSM', () => {
        const id = Rapid.OsmEntity.fromOSM('node', '1');
        assert.strictEqual(Rapid.OsmEntity.toOSM(id), '1');
      });
    });
  });

  describe('.creationOrder', () => {
    it('orders existing relations newest-first', () => {
      const a = new Rapid.OsmEntity(context, { id: 'r1' });
      const b = new Rapid.OsmEntity(context, { id: 'r2' });
      assert.isOk(Rapid.OsmEntity.creationOrder(a, b) > 0);
      assert.isOk(Rapid.OsmEntity.creationOrder(b, a) < 0);
    });

    it('orders new relations newest-first', () => {
      const a = new Rapid.OsmEntity(context, { id: 'r-1' });
      const b = new Rapid.OsmEntity(context, { id: 'r-2' });
      assert.isOk(Rapid.OsmEntity.creationOrder(a, b) > 0);
      assert.isOk(Rapid.OsmEntity.creationOrder(b, a) < 0);
    });
  });

  describe('copy', () => {
    it('returns a new OsmEntity', () => {
      const source = new Rapid.OsmEntity(context, { id: 'a' });
      const result = source.copy(null, {});
      assert.instanceOf(result, Rapid.OsmEntity);
      assert.notStrictEqual(source, result);
    });

    it('adds the new OsmEntity to the memo object', () => {
      const source = new Rapid.OsmEntity(context, { id: 'a' });
      const copies = {};
      const result = source.copy(null, copies);
      assert.hasAllKeys(copies, ['a']);
      assert.strictEqual(copies.a, result);
    });

    it('returns an existing copy in memo object', () => {
      const source = new Rapid.OsmEntity(context, { id: 'a' });
      const copies = {};
      const result1 = source.copy(null, copies);
      const result2 = source.copy(null, copies);
      assert.hasAllKeys(copies, ['a']);
      assert.strictEqual(result1, result2);
    });

    it('resets \'id\', \'user\', \'version\', and \'v\' properties', () => {
      const source = new Rapid.OsmEntity(context, { id: 'a', user: 'user', version: 10, v: 100 });
      const copies = {};
      const result = source.copy(null, copies);
      assert.isUndefined(result.props.id);
      assert.isUndefined(result.props.user);
      assert.isUndefined(result.props.version);
      assert.isUndefined(result.props.v);
    });

    it('copies tags', () => {
      const source = new Rapid.OsmEntity(context, { id: 'a', tags: { foo: 'foo' }});
      const copies = {};
      const result = source.copy(null, copies);
      assert.deepEqual(result.tags, source.tags);
      assert.notStrictEqual(result.tags, source.tags);
    });
  });


  describe('mergeTags', () => {
    it('returns self if unchanged', () => {
      const a = new Rapid.OsmWay(context, { tags: { a: 'a' }});
      const b = a.mergeTags({ a: 'a' });
      assert.strictEqual(a, b);
    });

    it('returns a new OsmEntity if changed', () => {
      const a = new Rapid.OsmWay(context, { tags: { a: 'a' }});
      const b = a.mergeTags({ a: 'b' });
      assert.isOk(b instanceof Rapid.OsmWay);
      assert.notEqual(a, b);
    });

    it('merges tags', () => {
      const a = new Rapid.OsmWay(context, { tags: { a: 'a' }});
      const b = a.mergeTags({ b: 'b' });
      assert.deepEqual(b.tags, { a: 'a', b: 'b' });
    });

    it('combines non-conflicting tags', () => {
      const a = new Rapid.OsmWay(context, { tags: { a: 'a' }});
      const b = a.mergeTags({ a: 'a' });
      assert.deepEqual(b.tags, { a: 'a' });
    });

    it('combines conflicting tags with semicolons', () => {
      const a = new Rapid.OsmWay(context, { tags: { a: 'a' }});
      const b = a.mergeTags({ a: 'b' });
      assert.deepEqual(b.tags, { a: 'a;b' });
    });

    it('combines combined tags', () => {
      const a = new Rapid.OsmWay(context, { tags: { a: 'a;b' }});
      const b = new Rapid.OsmWay(context, { tags: { a: 'b' }});
      assert.deepEqual(a.mergeTags(b.tags).tags, { a: 'a;b' });
      assert.deepEqual(b.mergeTags(a.tags).tags, { a: 'b;a' });
    });

    it('combines combined tags with whitespace', () => {
      const a = new Rapid.OsmWay(context, { tags: { a: 'a;    b' }});
      const b = new Rapid.OsmWay(context, { tags: { a: 'b' }});
      assert.deepEqual(a.mergeTags(b.tags).tags, { a: 'a;b' });
      assert.deepEqual(b.mergeTags(a.tags).tags, { a: 'b;a' });
    });

    it('does NOT combine building tags for new tag: building=yes', () => {
      const a = new Rapid.OsmWay(context, { tags: { building: 'residential' }});
      const b = a.mergeTags({ building: 'yes' });
      assert.deepEqual(b.tags, { building: 'residential' });
    });

    it('does combine building tags if existing tag is building=yes', () => {
      const a = new Rapid.OsmWay(context, { tags: { building: 'yes' }});
      const b = a.mergeTags({ building: 'residential' });
      assert.deepEqual(b.tags, { building: 'residential' });
    });

    it('keeps the existing building tag if the new tag is not building=yes', () => {
      const a = new Rapid.OsmWay(context, { tags: { building: 'residential' }});
      const b = a.mergeTags({ building: 'house' });
      assert.deepEqual(b.tags, { building: 'residential' });
    });
  });


  describe('osmId', () => {
    it('returns an OSM ID as a string', () => {
      assert.strictEqual(new Rapid.OsmWay(context, { id: 'w1234' }).osmId(), '1234');
      assert.strictEqual(new Rapid.OsmNode(context, { id: 'n1234' }).osmId(), '1234');
      assert.strictEqual(new Rapid.OsmRelation(context, { id: 'r1234' }).osmId(), '1234');
      assert.strictEqual(new Rapid.OsmChangeset(context, { id: 'c1234' }).osmId(), '1234');
    });
  });


  describe('levels and layers', () => {
    const node = (tags) => new Rapid.OsmNode(context, { tags: tags });

    it('layerRanges reads the layer tag, else what says above or below the ground', () => {
      assert.deepEqual(node({ layer: '-2', bridge: 'yes' }).layerRanges(), [[-2, -2]]);
      assert.deepEqual(node({ tunnel: 'yes' }).layerRanges(), [[-1, -1]]);
      assert.deepEqual(node({ location: 'underground' }).layerRanges(), [[-1, -1]]);
      assert.deepEqual(node({ bridge: 'yes' }).layerRanges(), [[1, 1]]);
      assert.deepEqual(node({}).layerRanges(), [[0, 0]]);
    });

    it('layerRanges keeps on the ground what layer() only draws below or above it', () => {
      for (const tags of [{ waterway: 'river' }, { covered: 'yes' }, { power: 'line' }, { tunnel: 'building_passage' }, { tunnel: 'no' }, { bridge: 'no' }]) {
        assert.deepEqual(node(tags).layerRanges(), [[0, 0]], JSON.stringify(tags));
      }
    });

    it('levelRanges reads level and repeat_on', () => {
      assert.isNull(node({}).levelRanges());
      assert.isNull(node({ level: 'D' }).levelRanges());
      assert.deepEqual(node({ level: '0;2' }).levelRanges(), [[0, 0], [2, 2]]);
      assert.deepEqual(node({ level: '0', repeat_on: '1-5' }).levelRanges(), [[0, 0], [1, 5]]);
    });

    it('buildingFloors counts the floors of a building from the ground', () => {
      assert.isNull(node({ highway: 'service' }).buildingFloors());
      assert.isNull(node({ building: 'no' }).buildingFloors());
      assert.deepEqual(node({ building: 'yes', 'building:levels': '3' }).buildingFloors(), [0, 2]);
      assert.deepEqual(node({ building: 'yes', 'building:levels': '3', 'building:levels:underground': '2' }).buildingFloors(), [-2, 2]);
      assert.deepEqual(node({ 'building:part': 'yes', 'building:levels': '8', 'building:min_level': '4' }).buildingFloors(), [4, 7]);
      assert.deepEqual(node({ building: 'yes' }).buildingFloors(), [0, Infinity]);
      assert.isNull(node({ building: 'yes', layer: '1' }).buildingFloors());   // a skyway
    });

    it('heightRanges prefers level, then the floors of a building, then layer', () => {
      assert.deepEqual(node({ level: '2', layer: '1' }).heightRanges(), [[2, 2]]);
      assert.deepEqual(node({ layer: '1' }).heightRanges(), [[1, 1]]);
      assert.deepEqual(node({ building: 'yes', 'building:levels': '4' }).heightRanges(), [[0, 3]]);
      assert.deepEqual(node({ building: 'yes', level: '1' }).heightRanges(), [[1, 1]]);
      assert.deepEqual(node({}).heightRanges(), [[0, 0]]);
    });
  });


  describe('dateRange', () => {
    const dates = (tags) => new Rapid.OsmNode(context, { tags: tags }).dateRange();

    it('is open where there is no date, or one that cannot be read', () => {
      assert.isNull(dates({}));
      assert.isNull(dates({ start_date: 'unknown' }));
      assert.deepEqual(dates({ start_date: '1850' }), [18500101, Infinity]);
      assert.deepEqual(dates({ end_date: '1920-05' }), [-Infinity, 19200531]);
      assert.deepEqual(dates({ start_date: '1850', end_date: 'demolished' }), [18500101, Infinity]);
    });

    it('is the longest time that approximate dates can mean', () => {
      assert.deepEqual(dates({ start_date: 'C18', end_date: '1860s' }), [17000101, 18691231]);
      assert.deepEqual(dates({ start_date: 'before 1900', end_date: '1950' }), [-Infinity, 19501231]);
    });

    it('goes by the EDTF tags only without a plain date', () => {
      assert.deepEqual(dates({ 'start_date:edtf': '18XX', end_date: '1950' }), [18000101, 19501231]);
      assert.deepEqual(dates({ start_date: '1850', 'start_date:edtf': '18XX' }), [18500101, Infinity]);
    });
  });


  describe('hasNonGeometryTags', () => {
    it('returns false for an OsmEntity without tags', () => {
      const node = new Rapid.OsmNode(context);
      assert.isFalse(node.hasNonGeometryTags());
    });

    it('returns true for an OsmEntity with tags', () => {
      const node = new Rapid.OsmNode(context, { tags: { foo: 'bar' }});
      assert.isTrue(node.hasNonGeometryTags());
    });

    it('returns false for an OsmEntity with only an area=yes tag', () => {
      const node = new Rapid.OsmNode(context, { tags: { area: 'yes'}});
      assert.isFalse(node.hasNonGeometryTags());
    });
  });


  describe('hasParentRelations', () => {
    it('returns true for an OsmEntity that is a relation member', () => {
      const node = new Rapid.OsmNode(context);
      const relation = new Rapid.OsmRelation(context, {members: [{id: node.id}]});
      const graph = new Rapid.Graph(context, [node, relation]);
      assert.isTrue(node.hasParentRelations(graph));
    });

    it('returns false for an OsmEntity that is not a relation member', () => {
      const node = new Rapid.OsmNode(context);
      const graph = new Rapid.Graph(context, [node]);
      assert.isFalse(node.hasParentRelations(graph));
    });
  });


  describe('hasInterestingTags', () => {
    it('returns false if there are no tags', () => {
      const e = new Rapid.OsmEntity(context);
      assert.isFalse(e.hasInterestingTags());
    });

    it('returns true there are tags other than \'attribution\', \'created_by\', \'source\', \'odbl\' and tiger tags', () => {
      const e = new Rapid.OsmEntity(context, { tags: { foo: 'bar' }});
      assert.isTrue(e.hasInterestingTags());
    });

    it('return false if there are only uninteresting tags', () => {
      const e = new Rapid.OsmEntity(context, { tags: { source: 'Bing' }});
      assert.isFalse(e.hasInterestingTags());
    });

    it('return false if there are only tiger tags', () => {
      const e = new Rapid.OsmEntity(context, { tags: { 'tiger:source': 'blah', 'tiger:foo': 'bar' }});
      assert.isFalse(e.hasInterestingTags());
    });
  });


  describe('isHighwayIntersection', () => {
    it('returns false', () => {
      const e = new Rapid.OsmEntity(context);
      assert.isFalse(e.isHighwayIntersection());
    });
  });

  describe('isDegenerate', () => {
    it('returns true', () => {
      const e = new Rapid.OsmEntity(context);
      assert.isTrue(e.isDegenerate());
    });
  });

});
