import { describe, it } from 'bun:test';
import { assert } from 'chai';
import * as Rapid from '../../../modules/headless.js';


describe('PropMatcher', () => {

  describe('constructor', () => {
    it('requires a key', () => {
      assert.throws(() => new Rapid.PropMatcher({}), /key is required/);
    });

    it('creates a matcher with just a key', () => {
      const m = new Rapid.PropMatcher({ key: 'highway' });
      assert.strictEqual(m.key, 'highway');
      assert.strictEqual(m.op, 'exists');  // default when no value
      assert.isUndefined(m.value);
    });

    it('creates a matcher with key and value', () => {
      const m = new Rapid.PropMatcher({ key: 'highway', value: 'motorway' });
      assert.strictEqual(m.key, 'highway');
      assert.strictEqual(m.op, '=');  // default when value provided
      assert.strictEqual(m.value, 'motorway');
    });

    it('respects explicit operator', () => {
      const m = new Rapid.PropMatcher({ key: 'highway', op: '!=', value: 'motorway' });
      assert.strictEqual(m.op, '!=');
    });

    it('throws on invalid regex', () => {
      assert.throws(
        () => new Rapid.PropMatcher({ key: 'test', op: '~', value: '[invalid' }),
        /invalid regex/
      );
    });
  });


  describe('exists operator', () => {
    it('matches when key exists with any value', () => {
      const m = new Rapid.PropMatcher({ key: 'highway' });
      assert.isTrue(m.matches({ highway: 'motorway' }));
      assert.isTrue(m.matches({ highway: 'residential' }));
      assert.isTrue(m.matches({ highway: 'yes' }));
    });

    it('does not match when key is missing', () => {
      const m = new Rapid.PropMatcher({ key: 'highway' });
      assert.isFalse(m.matches({ building: 'yes' }));
      assert.isFalse(m.matches({}));
    });

    it('does not match null or undefined values', () => {
      const m = new Rapid.PropMatcher({ key: 'highway' });
      assert.isFalse(m.matches({ highway: null }));
      assert.isFalse(m.matches({ highway: undefined }));
    });

    it('does not match value "no" by default', () => {
      const m = new Rapid.PropMatcher({ key: 'indoor' });
      assert.isFalse(m.matches({ indoor: 'no' }));
    });

    it('matches value "no" when allowNo is true', () => {
      const m = new Rapid.PropMatcher({ key: 'indoor', allowNo: true });
      assert.isTrue(m.matches({ indoor: 'no' }));
    });

    it('does not match "no" with key-pattern (keyOp ~)', () => {
      const m = new Rapid.PropMatcher({ key: '^build', keyOp: '~' });
      assert.isTrue(m.matches({ building: 'yes' }));
      assert.isFalse(m.matches({ building: 'no' }));
    });

    it('matches "no" with key-pattern when allowNo is true', () => {
      const m = new Rapid.PropMatcher({ key: '^build', keyOp: '~', allowNo: true });
      assert.isTrue(m.matches({ building: 'no' }));
    });

    it('does not match "no" with key-list (keyOp in)', () => {
      const m = new Rapid.PropMatcher({ key: ['indoor', 'building'] });
      assert.isTrue(m.matches({ indoor: 'room' }));
      assert.isFalse(m.matches({ indoor: 'no' }));
      assert.isFalse(m.matches({ building: 'no' }));
    });

    it('matches "no" with key-list when allowNo is true', () => {
      const m = new Rapid.PropMatcher({ key: ['indoor', 'building'], allowNo: true });
      assert.isTrue(m.matches({ indoor: 'no' }));
    });
  });


  describe('!exists operator', () => {
    it('matches when key does not exist', () => {
      const m = new Rapid.PropMatcher({ key: 'tunnel', op: '!exists' });
      assert.isTrue(m.matches({ highway: 'motorway' }));
      assert.isTrue(m.matches({}));
    });

    it('matches when key is null or undefined', () => {
      const m = new Rapid.PropMatcher({ key: 'tunnel', op: '!exists' });
      assert.isTrue(m.matches({ tunnel: null }));
      assert.isTrue(m.matches({ tunnel: undefined }));
    });

    it('does not match when key exists', () => {
      const m = new Rapid.PropMatcher({ key: 'tunnel', op: '!exists' });
      assert.isFalse(m.matches({ tunnel: 'yes' }));
      assert.isFalse(m.matches({ tunnel: 'building_passage' }));
    });

    it('does not treat "no" as absent (!exists is unaffected by allowNo)', () => {
      const m = new Rapid.PropMatcher({ key: 'tunnel', op: '!exists' });
      assert.isFalse(m.matches({ tunnel: 'no' }));
    });
  });


  describe('= operator', () => {
    it('matches exact string value', () => {
      const m = new Rapid.PropMatcher({ key: 'highway', value: 'motorway' });
      assert.isTrue(m.matches({ highway: 'motorway' }));
      assert.isFalse(m.matches({ highway: 'motorway_link' }));
      assert.isFalse(m.matches({ highway: 'trunk' }));
    });

    it('matches wildcard * for any truthy value', () => {
      const m = new Rapid.PropMatcher({ key: 'building', value: '*' });
      assert.isTrue(m.matches({ building: 'yes' }));
      assert.isTrue(m.matches({ building: 'residential' }));
      assert.isFalse(m.matches({ building: '' }));
      assert.isFalse(m.matches({ building: null }));
      assert.isFalse(m.matches({}));
    });

    it('wildcard * does not match "no" by default', () => {
      const m = new Rapid.PropMatcher({ key: 'building', value: '*' });
      assert.isFalse(m.matches({ building: 'no' }));
    });

    it('wildcard * matches "no" when allowNo is true', () => {
      const m = new Rapid.PropMatcher({ key: 'building', value: '*', allowNo: true });
      assert.isTrue(m.matches({ building: 'no' }));
    });

    it('handles numeric comparisons with type coercion', () => {
      const m = new Rapid.PropMatcher({ key: 'lanes', value: 2 });
      assert.isTrue(m.matches({ lanes: 2 }));
      assert.isTrue(m.matches({ lanes: '2' }));  // OSM tags are strings
      assert.isFalse(m.matches({ lanes: 3 }));
    });
  });


  describe('!= operator', () => {
    it('matches when value is different', () => {
      const m = new Rapid.PropMatcher({ key: 'highway', op: '!=', value: 'motorway' });
      assert.isTrue(m.matches({ highway: 'trunk' }));
      assert.isTrue(m.matches({ highway: 'residential' }));
      assert.isFalse(m.matches({ highway: 'motorway' }));
    });
  });


  describe('~ operator (regex)', () => {
    it('matches regex pattern with string', () => {
      const m = new Rapid.PropMatcher({ key: 'highway', op: '~', value: '^(trunk|primary)$' });
      assert.isTrue(m.matches({ highway: 'trunk' }));
      assert.isTrue(m.matches({ highway: 'primary' }));
      assert.isFalse(m.matches({ highway: 'trunk_link' }));
      assert.isFalse(m.matches({ highway: 'motorway' }));
    });

    it('matches regex pattern with RegExp object', () => {
      const m = new Rapid.PropMatcher({ key: 'highway', op: '~', value: /^motorway/ });
      assert.isTrue(m.matches({ highway: 'motorway' }));
      assert.isTrue(m.matches({ highway: 'motorway_link' }));
      assert.isFalse(m.matches({ highway: 'trunk' }));
    });

    it('is case-insensitive by default for string patterns', () => {
      const m = new Rapid.PropMatcher({ key: 'name', op: '~', value: 'main street' });
      assert.isTrue(m.matches({ name: 'Main Street' }));
      assert.isTrue(m.matches({ name: 'MAIN STREET' }));
    });
  });


  describe('!~ operator (regex negation)', () => {
    it('matches when regex does not match', () => {
      const m = new Rapid.PropMatcher({ key: 'highway', op: '!~', value: '^(trunk|primary)$' });
      assert.isFalse(m.matches({ highway: 'trunk' }));
      assert.isFalse(m.matches({ highway: 'primary' }));
      assert.isTrue(m.matches({ highway: 'motorway' }));
      assert.isTrue(m.matches({ highway: 'residential' }));
    });
  });


  describe('in operator', () => {
    it('matches when value is in array', () => {
      const m = new Rapid.PropMatcher({
        key: 'surface',
        op: 'in',
        value: ['asphalt', 'concrete', 'paved']
      });
      assert.isTrue(m.matches({ surface: 'asphalt' }));
      assert.isTrue(m.matches({ surface: 'concrete' }));
      assert.isTrue(m.matches({ surface: 'paved' }));
      assert.isFalse(m.matches({ surface: 'gravel' }));
      assert.isFalse(m.matches({ surface: 'dirt' }));
    });
  });


  describe('!in operator', () => {
    it('matches when value is not in array', () => {
      const m = new Rapid.PropMatcher({
        key: 'surface',
        op: '!in',
        value: ['asphalt', 'concrete', 'paved']
      });
      assert.isFalse(m.matches({ surface: 'asphalt' }));
      assert.isTrue(m.matches({ surface: 'gravel' }));
      assert.isTrue(m.matches({ surface: 'dirt' }));
    });
  });


  describe('numeric comparison operators', () => {
    it('> matches when value is greater', () => {
      const m = new Rapid.PropMatcher({ key: 'lanes', op: '>', value: 2 });
      assert.isTrue(m.matches({ lanes: 3 }));
      assert.isTrue(m.matches({ lanes: '4' }));  // string coercion
      assert.isFalse(m.matches({ lanes: 2 }));
      assert.isFalse(m.matches({ lanes: 1 }));
    });

    it('>= matches when value is greater or equal', () => {
      const m = new Rapid.PropMatcher({ key: 'lanes', op: '>=', value: 2 });
      assert.isTrue(m.matches({ lanes: 3 }));
      assert.isTrue(m.matches({ lanes: 2 }));
      assert.isFalse(m.matches({ lanes: 1 }));
    });

    it('< matches when value is less', () => {
      const m = new Rapid.PropMatcher({ key: 'maxspeed', op: '<', value: 50 });
      assert.isTrue(m.matches({ maxspeed: 30 }));
      assert.isFalse(m.matches({ maxspeed: 50 }));
      assert.isFalse(m.matches({ maxspeed: 70 }));
    });

    it('<= matches when value is less or equal', () => {
      const m = new Rapid.PropMatcher({ key: 'maxspeed', op: '<=', value: 50 });
      assert.isTrue(m.matches({ maxspeed: 30 }));
      assert.isTrue(m.matches({ maxspeed: 50 }));
      assert.isFalse(m.matches({ maxspeed: 70 }));
    });

    it('returns false for non-numeric actual values', () => {
      const m = new Rapid.PropMatcher({ key: 'lanes', op: '>', value: 2 });
      assert.isFalse(m.matches({ lanes: 'many' }));
      assert.isFalse(m.matches({ lanes: null }));
    });
  });


  describe('edge cases', () => {
    it('handles null object', () => {
      const m = new Rapid.PropMatcher({ key: 'highway' });
      assert.isFalse(m.matches(null));
    });

    it('handles undefined object', () => {
      const m = new Rapid.PropMatcher({ key: 'highway' });
      assert.isFalse(m.matches(undefined));
    });

    it('handles !exists with null object', () => {
      const m = new Rapid.PropMatcher({ key: 'highway', op: '!exists' });
      assert.isTrue(m.matches(null));
    });
  });


  describe('static methods', () => {
    describe('from', () => {
      it('creates from props object', () => {
        const m = Rapid.PropMatcher.from({ key: 'highway', value: 'motorway' });
        assert.instanceOf(m, Rapid.PropMatcher);
        assert.isTrue(m.matches({ highway: 'motorway' }));
      });

      it('creates from simple string "key=value"', () => {
        const m = Rapid.PropMatcher.from('highway=motorway');
        assert.strictEqual(m.key, 'highway');
        assert.strictEqual(m.value, 'motorway');
        assert.isTrue(m.matches({ highway: 'motorway' }));
      });

      it('creates from simple string "key" (existence)', () => {
        const m = Rapid.PropMatcher.from('highway');
        assert.strictEqual(m.key, 'highway');
        assert.strictEqual(m.op, 'exists');
        assert.isTrue(m.matches({ highway: 'anything' }));
      });
    });

    describe('matchAll', () => {
      it('returns true when all matchers match', () => {
        const matchers = [
          new Rapid.PropMatcher({ key: 'highway', value: 'residential' }),
          new Rapid.PropMatcher({ key: 'surface', value: 'asphalt' })
        ];
        assert.isTrue(Rapid.PropMatcher.matchAll(matchers, {
          highway: 'residential',
          surface: 'asphalt',
          name: 'Main St'
        }));
      });

      it('returns false when any matcher fails', () => {
        const matchers = [
          new Rapid.PropMatcher({ key: 'highway', value: 'residential' }),
          new Rapid.PropMatcher({ key: 'surface', value: 'asphalt' })
        ];
        assert.isFalse(Rapid.PropMatcher.matchAll(matchers, {
          highway: 'residential',
          surface: 'gravel'
        }));
      });

      it('returns true for empty matchers array', () => {
        assert.isTrue(Rapid.PropMatcher.matchAll([], { highway: 'motorway' }));
      });
    });

    describe('matchAny', () => {
      it('returns true when any matcher matches', () => {
        const matchers = [
          new Rapid.PropMatcher({ key: 'highway', value: 'motorway' }),
          new Rapid.PropMatcher({ key: 'highway', value: 'trunk' })
        ];
        assert.isTrue(Rapid.PropMatcher.matchAny(matchers, { highway: 'trunk' }));
      });

      it('returns false when no matcher matches', () => {
        const matchers = [
          new Rapid.PropMatcher({ key: 'highway', value: 'motorway' }),
          new Rapid.PropMatcher({ key: 'highway', value: 'trunk' })
        ];
        assert.isFalse(Rapid.PropMatcher.matchAny(matchers, { highway: 'residential' }));
      });

      it('returns false for empty matchers array', () => {
        assert.isFalse(Rapid.PropMatcher.matchAny([], { highway: 'motorway' }));
      });
    });
  });


  describe('serialization', () => {
    it('toJSON returns props object', () => {
      const m = new Rapid.PropMatcher({ key: 'highway', value: 'motorway' });
      const json = m.toJSON();
      assert.deepEqual(json, { key: 'highway', value: 'motorway' });
    });

    it('toJSON omits default operator', () => {
      const m1 = new Rapid.PropMatcher({ key: 'highway', value: 'motorway' });
      assert.notProperty(m1.toJSON(), 'op');

      const m2 = new Rapid.PropMatcher({ key: 'highway' });
      assert.notProperty(m2.toJSON(), 'op');
    });

    it('toJSON includes explicit operator', () => {
      const m = new Rapid.PropMatcher({ key: 'lanes', op: '>', value: 2 });
      assert.strictEqual(m.toJSON().op, '>');
    });

    it('toJSON converts RegExp to string', () => {
      const m = new Rapid.PropMatcher({ key: 'highway', op: '~', value: /^motor/ });
      const json = m.toJSON();
      assert.strictEqual(json.value, '^motor');
    });

    it('toString returns readable format', () => {
      const m1 = new Rapid.PropMatcher({ key: 'highway', value: 'motorway' });
      assert.include(m1.toString(), 'highway');
      assert.include(m1.toString(), 'motorway');

      const m2 = new Rapid.PropMatcher({ key: 'building' });
      assert.strictEqual(m2.toString(), '[building]');

      const m3 = new Rapid.PropMatcher({ key: 'tunnel', op: '!exists' });
      assert.strictEqual(m3.toString(), '[!tunnel]');
    });

    it('toJSON includes keyOp when not default', () => {
      const m = new Rapid.PropMatcher({ key: '^tiger:', keyOp: '~' });
      const json = m.toJSON();
      assert.strictEqual(json.keyOp, '~');
      assert.strictEqual(json.key, '^tiger:');
    });

    it('toJSON omits keyOp when it is the default', () => {
      const m = new Rapid.PropMatcher({ key: 'highway', value: 'motorway' });
      assert.notProperty(m.toJSON(), 'keyOp');
    });

    it('toString wraps key in slashes for key patterns', () => {
      const m = new Rapid.PropMatcher({ key: '^tiger:', keyOp: '~' });
      assert.strictEqual(m.toString(), '[/^tiger:/]');
    });
  });


  describe('keyOp (key-pattern matching)', () => {
    describe('keyOp ~ with op exists', () => {
      it('matches when any key matches the key pattern', () => {
        const m = new Rapid.PropMatcher({ key: '^tiger:', keyOp: '~' });
        assert.isTrue(m.matches({ 'tiger:source': 'census' }));
        assert.isTrue(m.matches({ 'tiger:upload_uuid': '123' }));
        assert.isTrue(m.matches({ 'tiger:tlid': '456', highway: 'motorway' }));
      });

      it('does not match when no key matches the pattern', () => {
        const m = new Rapid.PropMatcher({ key: '^tiger:', keyOp: '~' });
        assert.isFalse(m.matches({ highway: 'motorway' }));
        assert.isFalse(m.matches({ source: 'tiger' }));
        assert.isFalse(m.matches({}));
      });

      it('matches patterns with alternation', () => {
        const m = new Rapid.PropMatcher({ key: '^KSJ2:(curve_id|lat|long)$', keyOp: '~' });
        assert.isTrue(m.matches({ 'KSJ2:lat': '35.6' }));
        assert.isTrue(m.matches({ 'KSJ2:long': '139.7' }));
        assert.isTrue(m.matches({ 'KSJ2:curve_id': '42' }));
        assert.isFalse(m.matches({ 'KSJ2:filename': 'test.xml' }));
        assert.isFalse(m.matches({ 'KSJ2:ADS': 'yes' }));
      });

      it('matches patterns with optional groups', () => {
        const m = new Rapid.PropMatcher({ key: '^source(_ref)?(:|$)', keyOp: '~' });
        assert.isTrue(m.matches({ 'source': 'bing' }));
        assert.isTrue(m.matches({ 'source:name': 'official' }));
        assert.isTrue(m.matches({ 'source_ref': 'abc' }));
        assert.isTrue(m.matches({ 'source_ref:date': '2020' }));
        assert.isFalse(m.matches({ 'sourcery': 'magic' }));
      });

      it('handles null/undefined objects', () => {
        const m = new Rapid.PropMatcher({ key: '^tiger:', keyOp: '~' });
        assert.isFalse(m.matches(null));
        assert.isFalse(m.matches(undefined));
      });
    });

    describe('keyOp ~ with op !exists', () => {
      it('returns true when no key matches the pattern', () => {
        const m = new Rapid.PropMatcher({ key: '^tiger:', keyOp: '~', op: '!exists' });
        assert.isTrue(m.matches({ highway: 'motorway' }));
        assert.isTrue(m.matches({}));
      });

      it('returns false when a key matches the pattern', () => {
        const m = new Rapid.PropMatcher({ key: '^tiger:', keyOp: '~', op: '!exists' });
        assert.isFalse(m.matches({ 'tiger:source': 'census' }));
      });
    });

    describe('keyOp ~ with value operators', () => {
      it('matches key pattern with exact value', () => {
        const m = new Rapid.PropMatcher({ key: '^addr:', keyOp: '~', value: 'yes' });
        assert.isTrue(m.matches({ 'addr:interpolation': 'yes' }));
        assert.isFalse(m.matches({ 'addr:interpolation': 'no' }));
        assert.isFalse(m.matches({ highway: 'yes' }));
      });

      it('matches key pattern with value regex', () => {
        const m = new Rapid.PropMatcher({ key: '^name:', keyOp: '~', op: '~', value: '^St' });
        assert.isTrue(m.matches({ 'name:en': 'St James' }));
        assert.isFalse(m.matches({ 'name:en': 'Main Street' }));
        assert.isFalse(m.matches({ name: 'St James' }));  // 'name' doesn't match ^name:
      });

      it('matches key pattern with wildcard value', () => {
        const m = new Rapid.PropMatcher({ key: '^tiger:', keyOp: '~', value: '*' });
        assert.isTrue(m.matches({ 'tiger:source': 'census' }));
        assert.isFalse(m.matches({ 'tiger:source': '' }));
        assert.isFalse(m.matches({ highway: 'motorway' }));
      });
    });

    describe('constructor validation', () => {
      it('throws on invalid key regex pattern', () => {
        assert.throws(
          () => new Rapid.PropMatcher({ key: '[invalid', keyOp: '~' }),
          /invalid key regex/
        );
      });

      it('defaults keyOp to exact match', () => {
        const m = new Rapid.PropMatcher({ key: 'highway' });
        assert.strictEqual(m.keyOp, '=');
      });
    });
  });


  describe('RegExp key (inferred keyOp ~)', () => {
    it('infers keyOp ~ from RegExp key', () => {
      const m = new Rapid.PropMatcher({ key: /^tiger:/ });
      assert.strictEqual(m.keyOp, '~');
      assert.strictEqual(m.key, '^tiger:');  // normalized to source string
    });

    it('matches when any key matches the RegExp pattern', () => {
      const m = new Rapid.PropMatcher({ key: /^tiger:/ });
      assert.isTrue(m.matches({ 'tiger:source': 'census' }));
      assert.isTrue(m.matches({ 'tiger:tlid': '456' }));
      assert.isFalse(m.matches({ highway: 'motorway' }));
    });

    it('works with op !exists', () => {
      const m = new Rapid.PropMatcher({ key: /^tiger:/, op: '!exists' });
      assert.isTrue(m.matches({ highway: 'motorway' }));
      assert.isFalse(m.matches({ 'tiger:source': 'bing' }));
    });

    it('works with value matching', () => {
      const m = new Rapid.PropMatcher({ key: /^addr:/, value: 'yes' });
      assert.isTrue(m.matches({ 'addr:interpolation': 'yes' }));
      assert.isFalse(m.matches({ 'addr:interpolation': 'no' }));
    });

    it('preserves RegExp flags', () => {
      const m = new Rapid.PropMatcher({ key: /^TIGER:/i });
      assert.isTrue(m.matches({ 'tiger:source': 'census' }));
      assert.isTrue(m.matches({ 'TIGER:source': 'census' }));
    });

    it('toJSON converts RegExp key to source string with keyOp', () => {
      const m = new Rapid.PropMatcher({ key: /^tiger:/ });
      const json = m.toJSON();
      assert.strictEqual(json.key, '^tiger:');
      assert.strictEqual(json.keyOp, '~');
    });

    it('toString wraps key in slashes', () => {
      const m = new Rapid.PropMatcher({ key: /^tiger:/ });
      assert.strictEqual(m.toString(), '[/^tiger:/]');
    });
  });


  describe('string[] key (inferred keyOp in)', () => {
    it('infers keyOp in from string[] key', () => {
      const m = new Rapid.PropMatcher({ key: ['lat', 'lon', 'latitude', 'longitude'] });
      assert.strictEqual(m.keyOp, 'in');
      assert.deepEqual(m.key, ['lat', 'lon', 'latitude', 'longitude']);
    });

    it('matches when any listed key exists', () => {
      const m = new Rapid.PropMatcher({ key: ['lat', 'lon', 'latitude', 'longitude'] });
      assert.isTrue(m.matches({ lat: '35.6' }));
      assert.isTrue(m.matches({ longitude: '139.7' }));
      assert.isTrue(m.matches({ lat: '35.6', lon: '139.7' }));
      assert.isFalse(m.matches({ highway: 'motorway' }));
      assert.isFalse(m.matches({}));
    });

    it('does not match null/undefined values', () => {
      const m = new Rapid.PropMatcher({ key: ['lat', 'lon'] });
      assert.isFalse(m.matches({ lat: null }));
      assert.isFalse(m.matches({ lat: undefined }));
    });

    it('works with op !exists', () => {
      const m = new Rapid.PropMatcher({ key: ['lat', 'lon'], op: '!exists' });
      assert.isTrue(m.matches({ highway: 'motorway' }));
      assert.isTrue(m.matches({}));
      assert.isFalse(m.matches({ lat: '35.6' }));
      assert.isFalse(m.matches({ lon: '139.7' }));
    });

    it('works with value matching', () => {
      const m = new Rapid.PropMatcher({ key: ['source', 'source_ref'], value: 'bing' });
      assert.isTrue(m.matches({ source: 'bing' }));
      assert.isTrue(m.matches({ source_ref: 'bing' }));
      assert.isFalse(m.matches({ source: 'mapbox' }));
      assert.isFalse(m.matches({ highway: 'bing' }));
    });

    it('works with wildcard value', () => {
      const m = new Rapid.PropMatcher({ key: ['source', 'source_ref'], value: '*' });
      assert.isTrue(m.matches({ source: 'bing' }));
      assert.isTrue(m.matches({ source_ref: 'abc' }));
      assert.isFalse(m.matches({ source: '' }));
      assert.isFalse(m.matches({ highway: 'motorway' }));
    });

    it('works with regex value', () => {
      const m = new Rapid.PropMatcher({ key: ['name', 'name:en'], op: '~', value: '^St' });
      assert.isTrue(m.matches({ name: 'St James' }));
      assert.isTrue(m.matches({ 'name:en': 'St Andrew' }));
      assert.isFalse(m.matches({ name: 'Main Road' }));
    });

    it('throws on empty array', () => {
      assert.throws(() => new Rapid.PropMatcher({ key: [] }), /key is required/);
    });

    it('handles null/undefined objects', () => {
      const m = new Rapid.PropMatcher({ key: ['lat', 'lon'] });
      assert.isFalse(m.matches(null));
      assert.isFalse(m.matches(undefined));
    });

    it('handles !exists with null/undefined objects', () => {
      const m = new Rapid.PropMatcher({ key: ['lat', 'lon'], op: '!exists' });
      assert.isTrue(m.matches(null));
      assert.isTrue(m.matches(undefined));
    });

    it('toJSON includes array key without keyOp (default inferred)', () => {
      const m = new Rapid.PropMatcher({ key: ['lat', 'lon'] });
      const json = m.toJSON();
      assert.deepEqual(json.key, ['lat', 'lon']);
      assert.notProperty(json, 'keyOp');  // 'in' is the default for arrays
    });

    it('toJSON includes keyOp when overridden for array key', () => {
      // Unusual but valid: array key with explicit keyOp
      const m = new Rapid.PropMatcher({ key: ['lat', 'lon'], keyOp: 'in' });
      const json = m.toJSON();
      assert.notProperty(json, 'keyOp');  // still the default, so omitted
    });

    it('toString wraps keys in parens', () => {
      const m = new Rapid.PropMatcher({ key: ['lat', 'lon'] });
      assert.strictEqual(m.toString(), '[(lat, lon)]');
    });

    it('toString shows value ops with array keys', () => {
      const m = new Rapid.PropMatcher({ key: ['source', 'source_ref'], value: 'bing' });
      assert.strictEqual(m.toString(), '[(source, source_ref)=bing]');
    });
  });


  describe('allowNo', () => {
    it('toJSON omits allowNo when false (default)', () => {
      const m = new Rapid.PropMatcher({ key: 'building' });
      const json = m.toJSON();
      assert.notProperty(json, 'allowNo');
    });

    it('toJSON includes allowNo when true', () => {
      const m = new Rapid.PropMatcher({ key: 'building', allowNo: true });
      const json = m.toJSON();
      assert.strictEqual(json.allowNo, true);
    });

    it('does not affect = operator (exact match)', () => {
      // Exact match for value "no" should still work regardless of allowNo
      const m = new Rapid.PropMatcher({ key: 'building', value: 'no' });
      assert.isTrue(m.matches({ building: 'no' }));
    });

    it('does not affect in operator', () => {
      // The "in" op checks against a specific set — "no" must be in the set to match
      const m = new Rapid.PropMatcher({ key: 'building', op: 'in', value: ['yes', 'no'] });
      assert.isTrue(m.matches({ building: 'no' }));
      const m2 = new Rapid.PropMatcher({ key: 'building', op: 'in', value: ['yes', 'residential'] });
      assert.isFalse(m2.matches({ building: 'no' }));
    });
  });


  describe('conditions as text', () => {
    const toText = Rapid.PropMatcher.conditionsToText;
    const fromText = Rapid.PropMatcher.conditionsFromText;

    // Each pair: the conditions, and the text they're written as.
    const PAIRS = [
      [[], ''],
      [[{ key: 'highway' }], 'highway'],
      [[{ key: 'tunnel', op: '!exists' }], '!tunnel'],
      [[{ key: 'highway', value: 'footway' }], 'highway=footway'],
      [[{ key: 'building', value: '*' }], 'building=*'],
      [[{ key: 'foot', op: '!=', value: 'no' }], 'foot!=no'],
      [[{ key: 'highway', op: 'in', value: ['footway', 'path', 'steps'] }], 'highway=footway,path,steps'],
      [[{ key: 'access', op: '!in', value: ['private', 'no'] }], 'access!=private,no'],
      [[{ key: 'highway', op: 'in', value: 'var(path_highway_values)' }], 'highway=var(path_highway_values)'],
      [[{ key: 'highway', op: 'in', value: 'var(major_highway_values, minor_highway_values)' }], 'highway=var(major_highway_values, minor_highway_values)'],
      [[{ key: 'highway', op: '!in', value: 'var(path_highway_values)' }], 'highway!=var(path_highway_values)'],
      [[{ key: 'name', op: '~', value: '^(Main|High) St' }], 'name~^(Main|High) St'],
      [[{ key: 'ref', op: '!~', value: '^[A-Z]{2}' }], 'ref!~^[A-Z]{2}'],
      [[{ key: 'width', op: '>=', value: 1.5 }], 'width>=1.5'],
      [[{ key: 'lanes', op: '<', value: 3 }], 'lanes<3'],
      [[{ key: 'crossing:markings', value: 'zebra' }], 'crossing:markings=zebra'],
      [
        [{ key: 'highway', value: 'cycleway' }, { key: 'foot', op: 'in', value: ['designated', 'yes'] }, { key: 'tunnel', op: '!exists' }],
        'highway=cycleway & foot=designated,yes & !tunnel'
      ]
    ];

    it('writes conditions as text, and reads the same conditions back', () => {
      for (const [conditions, text] of PAIRS) {
        assert.strictEqual(toText(conditions), text);
        assert.deepEqual(fromText(text), conditions, text);
      }
    });

    it('writes what the short form can\'t say as JSON, and reads it back', () => {
      const awkward = [
        { key: ['lat', 'lon'] },                                   // several keys
        { key: '^tiger:', keyOp: '~' },                            // a key pattern
        { key: 'building', allowNo: true },
        { key: 'name', value: 'Fish & Chips, Inc.' },              // `&` and `,` mean something in the short form
        { key: 'highway', op: 'in', value: ['footway'] },          // a list of one (written short, it would come back as `=`)
        { key: 'layer', value: 1 },                                // a number that must be equal
        { key: 'note', op: '~', value: 'a & b' }
      ];
      for (const condition of awkward) {
        const text = toText([condition]);
        assert.strictEqual(text[0], '{', text);
        assert.deepEqual(fromText(text), [condition], text);
      }

      // mixed with the short form
      const mixed = [{ key: 'highway', value: 'footway' }, { key: 'name', value: 'Fish & Chips {1}' }, { key: 'foot' }];
      assert.strictEqual(toText(mixed), 'highway=footway & {"key":"name","value":"Fish & Chips {1}"} & foot');
      assert.deepEqual(fromText(toText(mixed)), mixed);
    });

    it('writes a pattern given as a RegExp', () => {
      assert.strictEqual(toText([{ key: 'name', op: '~', value: /^Main/ }]), 'name~^Main');
    });

    it('reads text as a person would type it, with spaces anywhere', () => {
      assert.deepEqual(fromText('  highway = footway , path&foot != no  '), [
        { key: 'highway', op: 'in', value: ['footway', 'path'] },
        { key: 'foot', op: '!=', value: 'no' }
      ]);
      assert.deepEqual(fromText('highway = var( path_highway_values )'), [{ key: 'highway', op: 'in', value: 'var( path_highway_values )' }]);
      assert.deepEqual(fromText('   '), []);
    });

    it('the conditions it reads work as matchers', () => {
      const matchers = fromText('highway=cycleway,path & foot=designated,yes & !tunnel').map(props => Rapid.PropMatcher.from(props));
      assert.isTrue(Rapid.PropMatcher.matchAll(matchers, { highway: 'cycleway', foot: 'designated' }));
      assert.isFalse(Rapid.PropMatcher.matchAll(matchers, { highway: 'cycleway' }));
      assert.isFalse(Rapid.PropMatcher.matchAll(matchers, { highway: 'path', foot: 'yes', tunnel: 'yes' }));
    });

    it('throws for text that isn\'t a list of conditions', () => {
      const bad = [
        'highway=',               // no value
        '=footway',               // no key
        'highway=footway,',       // an empty value in a list
        'highway=footway &',      // nothing after the `&`
        '& highway',              // nothing before it
        'highway foot',           // two conditions with nothing between them
        'width>wide',             // not a number
        'name~(',                 // not a pattern
        '{"value":"x"}',          // JSON with no key
        '{"key":"highway"',       // JSON that doesn't end
        '{"key":"a"} {"key":"b"}'
      ];
      for (const text of bad) {
        assert.throws(() => fromText(text), /PropMatcher|JSON/, undefined, text);
      }
    });
  });

});


describe('PropMatcher.conditionsToCEL', () => {
  // The schema's lists, as conflation gives them to its conditions
  const LISTS = new Map([['path_highway_values', ['footway', 'path', 'steps']], ['minor_values', ['service']]]);
  const VARIABLES = new Map([...LISTS].map(([id, value]) => [id, new Rapid.Variable(new Rapid.MockContext(), { id: id, value: value })]));
  const environment = Rapid.Expression.environment({ lists: Object.fromEntries(LISTS) });

  // Whether the conditions hold for the tags, as CEL says (an error is `false`, as conflation takes it)
  function celHolds(conditions, tags) {
    const text = Rapid.PropMatcher.conditionsToCEL(conditions);
    if (!text) return true;
    const expr = new Rapid.Expression(text, { environment: environment, maps: ['tags'] });
    assert.isNull(expr.error, text);
    try {
      return expr.evaluate({ tags: tags }) === true;
    } catch {
      return false;
    }
  }

  // Whether they hold, as PropMatcher says
  function matcherHolds(conditions, tags) {
    const matchers = conditions.map(props => Rapid.PropMatcher.from(props));
    for (const matcher of matchers) matcher.resolveVariables(VARIABLES);
    return Rapid.PropMatcher.matchAll(matchers, tags);
  }

  it('writes conditions in CEL', () => {
    const cel = conditions => Rapid.PropMatcher.conditionsToCEL(conditions);
    assert.strictEqual(cel([]), '');
    assert.strictEqual(cel([{ key: 'building' }]), 'tags.building != null && tags.building != "no"');
    assert.strictEqual(cel([{ key: 'highway', op: 'in', value: ['footway', 'path'] }, { key: 'foot', op: '!=', value: 'no' }, { key: 'tunnel', op: '!exists' }]),
      'tags.highway in ["footway", "path"] && tags.foot != "no" && tags.tunnel == null');
    assert.strictEqual(cel([{ key: 'highway', op: 'in', value: 'var(path_highway_values)' }]), 'tags.highway in lists.path_highway_values');
    assert.strictEqual(cel([{ key: 'addr:street', value: 'Main St' }]), 'tags["addr:street"] == "Main St"');
    assert.strictEqual(cel([{ key: 'name', op: '~', value: '^Main' }]), 'tags.name != null && tags.name.lowerAscii().matches("^main")');
    assert.strictEqual(cel([{ key: 'width', op: '>', value: 2 }]), 'tags.width != null && double(tags.width) > 2');
    assert.strictEqual(cel([{ key: '^tiger:', keyOp: '~' }, { key: 'a' }]), 'tags.exists(k, k.matches("^tiger:") && tags[k] != "no") && tags.a != null && tags.a != "no"');
    assert.strictEqual(cel([{ key: 'c', op: '!~', value: 'y' }, { key: 'd' }]), '(tags.c == null || !tags.c.lowerAscii().matches("y")) && tags.d != null && tags.d != "no"');
  });

  it('says what PropMatcher says, for every kind of condition, on many tags', () => {
    const KEYS = ['highway', 'foot', 'addr:street', 'width', 'type'];
    const VALUES = ['footway', 'path', 'no', 'yes', '', 'Main St', '2', '3.5', 'abc', 'FOOTWAY'];
    const CONDITIONS = [
      { key: 'highway' }, { key: 'highway', allowNo: true }, { key: 'highway', op: '!exists' },
      { key: 'highway', value: 'footway' }, { key: 'highway', op: '!=', value: 'footway' },
      { key: 'foot', value: '*' }, { key: 'foot', op: '!=', value: '*' }, { key: 'foot', value: '*', allowNo: true },
      { key: 'highway', op: 'in', value: ['footway', 'path'] }, { key: 'highway', op: '!in', value: ['footway', 'path'] },
      { key: 'highway', op: 'in', value: 'var(path_highway_values)' }, { key: 'highway', op: '!in', value: 'var(path_highway_values, minor_values)' },
      { key: 'highway', op: '~', value: '^foot' }, { key: 'highway', op: '!~', value: 'way$' }, { key: 'width', op: '~', value: '^\\d$' },
      { key: 'width', op: '>', value: 2 }, { key: 'width', op: '<=', value: 2 }, { key: 'width', op: '>=', value: 3.5 },
      { key: 'addr:street', value: 'Main St' }, { key: 'type', op: '!=', value: 'no' },
      { key: ['highway', 'foot'] }, { key: ['highway', 'foot'], op: '!exists' }, { key: ['highway', 'foot'], op: '!=', value: 'yes' },
      { key: ['highway', 'width'], op: '>', value: 2 },
      { key: '^addr:', keyOp: '~' }, { key: '^addr:', keyOp: '~', op: '!exists' }, { key: '^(highway|foot)$', keyOp: '~', value: 'no' }
    ];

    // A small random number generator, so the tags are the same every time
    let seed = 7;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const pick = list => list[Math.floor(random() * list.length)];

    let checked = 0;
    for (let i = 0; i < 400; i++) {
      const tags = {};
      for (const key of KEYS) {
        if (random() < 0.6) tags[key] = pick(VALUES);
      }
      for (const condition of CONDITIONS) {
        assert.strictEqual(celHolds([condition], tags), matcherHolds([condition], tags), `${JSON.stringify(condition)} on ${JSON.stringify(tags)}`);
        checked++;
      }
      const two = [pick(CONDITIONS), pick(CONDITIONS)];
      assert.strictEqual(celHolds(two, tags), matcherHolds(two, tags), `${JSON.stringify(two)} on ${JSON.stringify(tags)}`);
    }
    assert.isAbove(checked, 10000);
  });
});
