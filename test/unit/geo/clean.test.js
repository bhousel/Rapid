import { describe, it } from 'bun:test';
import { assert } from 'chai';
import * as Rapid from '../../../modules/headless.js';


// A place `x` meters east and `y` meters north of an arbitrary origin, as `[lon, lat]`.
const ORIGIN = [10, 40];
function loc(x, y) {
  return [
    ORIGIN[0] + Rapid.sdk.geoMetersToLon(x, ORIGIN[1]),
    ORIGIN[1] + Rapid.sdk.geoMetersToLat(y)
  ];
}

const SETTINGS = { mergeMeters: 0.1, minLineMeters: 0, minAreaMeters: 0 };


describe('cleanSettings', () => {
  it('fills in what\'s left out, and ignores what isn\'t a number of 0 or more', () => {
    assert.deepEqual(Rapid.cleanSettings(), { mergeMeters: 0.1, minLineMeters: 0.2, minAreaMeters: 0.04, leaveOut: [] });
    assert.deepEqual(Rapid.cleanSettings({ mergeMeters: 0, minLineMeters: -1, minAreaMeters: '5' }), { mergeMeters: 0, minLineMeters: 0.2, minAreaMeters: 0.04, leaveOut: [] });
    assert.deepEqual(Rapid.cleanSettings({ minLineMeters: 2 }), { mergeMeters: 0.1, minLineMeters: 2, minAreaMeters: 0.04, leaveOut: [] });
  });

  it('keeps the conditions that leave features out, trimmed, without empty ones', () => {
    assert.deepEqual(Rapid.cleanSettings({ leaveOut: [' a == "b" ', '', 3, 'c'] }).leaveOut, ['a == "b"', 'c']);
    assert.deepEqual(Rapid.cleanSettings({ leaveOut: 'a' }).leaveOut, []);
  });

  it('cleanSettingsEqual compares the settings and the conditions', () => {
    const a = Rapid.cleanSettings({ leaveOut: ['x'] });
    assert.isTrue(Rapid.cleanSettingsEqual(a, Rapid.cleanSettings({ leaveOut: ['x'] })));
    assert.isFalse(Rapid.cleanSettingsEqual(a, Rapid.cleanSettings({ leaveOut: ['y'] })));
    assert.isFalse(Rapid.cleanSettingsEqual(a, Rapid.cleanSettings({ leaveOut: ['x'], mergeMeters: 0 })));
  });
});


describe('cleanLeavesOut', () => {
  it('leaves out a feature for which any condition is true', () => {
    const conditions = Rapid.cleanConditions(['double(confidence) < 0.7', 'operating_status == "permanently_closed"', 'height >']);
    assert.lengthOf(conditions, 2, 'one that can\'t be parsed leaves nothing out');
    assert.isTrue(Rapid.cleanLeavesOut(conditions, { confidence: '0.5', operating_status: 'open' }));
    assert.isTrue(Rapid.cleanLeavesOut(conditions, { confidence: 0.9, operating_status: 'permanently_closed' }));
    assert.isFalse(Rapid.cleanLeavesOut(conditions, { confidence: 0.9, operating_status: 'open' }));
    assert.isFalse(Rapid.cleanLeavesOut(conditions, {}), 'a condition that fails doesn\'t leave it out');
    assert.isFalse(Rapid.cleanLeavesOut([], { confidence: 0 }));
  });
});


describe('geoMergeLinePoints', () => {
  it('merges a point that\'s too close to the one before it', () => {
    const coords = [loc(0, 0), loc(10, 0), loc(10.05, 0), loc(20, 0)];
    assert.deepEqual(Rapid.geoMergeLinePoints(coords, 0.1), [loc(0, 0), loc(10, 0), loc(20, 0)]);
  });

  it('keeps the line\'s ends where they are: the point before the last end goes instead', () => {
    // A sidewalk that heads southwest and ends in an 8 mm segment due east (Albany, 17173_1)
    const coords = [loc(0, 0), loc(-2, -2), loc(-1.992, -2)];
    assert.deepEqual(Rapid.geoMergeLinePoints(coords, 0.1), [loc(0, 0), loc(-1.992, -2)]);

    const start = [loc(0, 0), loc(0.05, 0), loc(10, 0)];
    assert.deepEqual(Rapid.geoMergeLinePoints(start, 0.1), [loc(0, 0), loc(10, 0)]);
  });

  it('keeps both ends of a line shorter than the distance', () => {
    const stub = [loc(0, 0), loc(0.02, 0), loc(0.04, 0)];
    assert.deepEqual(Rapid.geoMergeLinePoints(stub, 0.1), [loc(0, 0), loc(0.04, 0)]);
  });

  it('gives back the same array when nothing is merged, or the distance is 0', () => {
    const coords = [loc(0, 0), loc(10, 0), loc(10.05, 0), loc(20, 0)];
    assert.strictEqual(Rapid.geoMergeLinePoints(coords, 0), coords);
    const spaced = [loc(0, 0), loc(10, 0), loc(20, 0)];
    assert.strictEqual(Rapid.geoMergeLinePoints(spaced, 0.1), spaced);
  });
});


describe('geoMergeRingPoints', () => {
  it('merges the points of a ring, and keeps it closed', () => {
    const ring = [loc(0, 0), loc(10, 0), loc(10, 0.05), loc(10, 10), loc(0, 10), loc(0, 0)];
    assert.deepEqual(Rapid.geoMergeRingPoints(ring, 0.1), [loc(0, 0), loc(10, 0), loc(10, 10), loc(0, 10), loc(0, 0)]);
  });

  it('keeps a ring as it is if it would have fewer than 3 corners', () => {
    const tiny = [loc(0, 0), loc(0.05, 0), loc(0.05, 0.05), loc(0, 0.05), loc(0, 0)];
    assert.strictEqual(Rapid.geoMergeRingPoints(tiny, 0.1), tiny);
  });
});


describe('geoLineMeters, geoPolygonMeters', () => {
  it('measures a line\'s length and a polygon\'s area, less its holes', () => {
    assert.closeTo(Rapid.geoLineMeters([loc(0, 0), loc(30, 0), loc(30, 40)]), 70, 0.01);
    const outer = [loc(0, 0), loc(10, 0), loc(10, 10), loc(0, 10), loc(0, 0)];
    const hole = [loc(2, 2), loc(2, 4), loc(4, 4), loc(4, 2), loc(2, 2)];
    assert.closeTo(Rapid.geoPolygonMeters([outer]), 100, 0.01);
    assert.closeTo(Rapid.geoPolygonMeters([outer, hole]), 96, 0.01);
  });
});


describe('geoCleanFeature', () => {
  const lineFeature = (coords) => ({ type: 'Feature', properties: { a: 1 }, geometry: { type: 'LineString', coordinates: coords } });
  const areaFeature = (size) => ({
    type: 'Feature',
    properties: {},
    geometry: { type: 'Polygon', coordinates: [[loc(0, 0), loc(size, 0), loc(size, size), loc(0, size), loc(0, 0)]] }
  });

  it('gives back a cleaned copy, or the feature itself if nothing changed', () => {
    const feature = lineFeature([loc(0, 0), loc(10, 0), loc(10.05, 0), loc(20, 0)]);
    const cleaned = Rapid.geoCleanFeature(feature, SETTINGS);
    assert.notStrictEqual(cleaned, feature);
    assert.lengthOf(cleaned.geometry.coordinates, 3);
    assert.lengthOf(feature.geometry.coordinates, 4);   // not modified
    assert.deepEqual(cleaned.properties, { a: 1 });

    const clean = lineFeature([loc(0, 0), loc(20, 0)]);
    assert.strictEqual(Rapid.geoCleanFeature(clean, SETTINGS), clean);
  });

  it('leaves out lines and areas that are too small, only when asked to', () => {
    const short = lineFeature([loc(0, 0), loc(0.5, 0)]);
    assert.strictEqual(Rapid.geoCleanFeature(short, SETTINGS), short);
    assert.isNull(Rapid.geoCleanFeature(short, { ...SETTINGS, minLineMeters: 1 }));
    assert.isNotNull(Rapid.geoCleanFeature(lineFeature([loc(0, 0), loc(2, 0)]), { ...SETTINGS, minLineMeters: 1 }));

    assert.isNull(Rapid.geoCleanFeature(areaFeature(2), { ...SETTINGS, minAreaMeters: 5 }));
    assert.isNotNull(Rapid.geoCleanFeature(areaFeature(3), { ...SETTINGS, minAreaMeters: 5 }));
  });

  it('leaves points alone', () => {
    const point = { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: loc(0, 0) } };
    assert.strictEqual(Rapid.geoCleanFeature(point, { mergeMeters: 1, minLineMeters: 1, minAreaMeters: 1 }), point);
  });
});
