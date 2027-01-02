import { afterAll, afterEach, beforeAll, beforeEach, describe, it, mock, spyOn } from 'bun:test';
import { assert } from 'chai';
import * as Rapid from '../../../modules/headless.js';
import * as sample from './ImagerySystem.sample.js';


describe('ImagerySystem', () => {
  // Setup context..
  const context = new Rapid.MockContext();
  context.systems = {
    config: new Rapid.ConfigSystem(context),
    network: new Rapid.NetworkSystem(context)
  };

  // Mock osm service with empty blocklists (needed for baseLayerSource)
  context.services = {
    osm: {
      imageryBlocklists: []
    }
  };

  function setViewport(loc2, z2) {
    const center = context.viewport.center();
    const world = Rapid.projWgs84ToWorld(loc2);
    const k2 = 2 ** z2;
    const x2 = -((world[0] - Rapid.WORLD_HALF) * k2 / Rapid.WORLD_SCALE) + center[0];
    const y2 = -((world[1] - Rapid.WORLD_HALF) * k2 / Rapid.WORLD_SCALE) + center[1];

    context.viewport.transform.props = { x: x2, y: y2, z: z2 };
  }


  // Test construction and startup of the system..
  describe('lifecycle', () => {
    describe('constructor', () => {
      it('constructs an ImagerySystem from a context', () => {
        const imagery = new Rapid.ImagerySystem(context);
        assert.instanceOf(imagery, Rapid.ImagerySystem);
        assert.strictEqual(imagery.id, 'imagery');
        assert.strictEqual(imagery.context, context);
        assert.instanceOf(imagery.requiredDependencies, Set);
        assert.instanceOf(imagery.optionalDependencies, Set);
        assert.isTrue(imagery.autoStart);
      });
    });

    describe('initAsync', () => {
      it('returns a promise to init', () => {
        const imagery = new Rapid.ImagerySystem(context);
        const prom = imagery.initAsync();
        assert.instanceOf(prom, Promise);
        return prom
          .then(() => assert.isTrue(true));
      });

      it('rejects if a dependency is missing', () => {
        const imagery = new Rapid.ImagerySystem(context);
        imagery.requiredDependencies.add('missing');
        const prom = imagery.initAsync();
        assert.instanceOf(prom, Promise);
        return prom
          .then(() => assert.fail('Promise was fulfilled but should have been rejected'))
          .catch(err => assert.match(err, /cannot init/i));
      });

      it('inits without a ConfigSystem, with only the builtin sources', () => {
        const ctx = new Rapid.MockContext();
        ctx.systems = { network: new Rapid.NetworkSystem(ctx) };
        const imagery = new Rapid.ImagerySystem(ctx);
        return imagery.initAsync()
          .then(() => assert.sameMembers([...imagery.sources.keys()], ['none', 'custom']));
      });

      it('gets the custom template from settings', () => {
        const ctx = new Rapid.MockContext();
        const template = 'https://custom.example.com/{z}/{x}/{y}.png';
        const settings = new Rapid.SettingsSystem(ctx);
        spyOn(settings, 'initAsync').mockImplementation(() => Promise.resolve());
        spyOn(settings, 'get').mockImplementation(path => (path === 'imagery.custom[0].template' ? template : undefined));
        ctx.systems = { network: new Rapid.NetworkSystem(ctx), settings };
        const imagery = new Rapid.ImagerySystem(ctx);
        return imagery.initAsync()
          .then(() => assert.strictEqual(imagery.sources.get('custom').template, template));
      });
    });

    describe('startAsync', () => {
      it('returns a promise to start', () => {
        const imagery = new Rapid.ImagerySystem(context);
        const prom = imagery.initAsync().then(() => imagery.startAsync());
        assert.instanceOf(prom, Promise);
        return prom
          .then(() => assert.isTrue(imagery.started));
      });
    });

    describe('resetAsync', () => {
      it('returns a promise to reset', () => {
        const imagery = new Rapid.ImagerySystem(context);
        const prom = imagery.resetAsync();
        assert.instanceOf(prom, Promise);
        return prom
          .then(() => assert.isTrue(true));
      });
    });
  });


  // Test an already-constructed instance of the system..
  // The tests in here need to run serially, because we rely on being able to
  // merge multiple imagery assets into the ImagerySystem and then match against them.
  describe.serial('methods', () => {
    const spyImageryChange = mock();
    let _imagery;

    beforeAll(() => {
      _imagery = new Rapid.ImagerySystem(context);
      context.systems.imagery = _imagery;
      return _imagery.initAsync()
        .then(() => _imagery.startAsync())
        .then(() => _imagery.on('imagerychange', spyImageryChange));
    });


    describe('properties', () => {
      it('sources', () => {
        assert.instanceOf(_imagery.sources, Map);
        // Should have at least the builtin 'none' and 'custom' sources
        assert.isTrue(_imagery.sources.has('none'));
        assert.isTrue(_imagery.sources.has('custom'));
      });

      it('features', () => {
        assert.instanceOf(_imagery.features, Map);
      });

      it('offset', () => {
        assert.deepEqual(_imagery.offset, [0, 0]);
      });

      it('brightness', () => {
        assert.strictEqual(_imagery.brightness, 1);
      });

      it('contrast', () => {
        assert.strictEqual(_imagery.contrast, 1);
      });

      it('saturation', () => {
        assert.strictEqual(_imagery.saturation, 1);
      });

      it('sharpness', () => {
        assert.strictEqual(_imagery.sharpness, 1);
      });

      it('numGridSplits', () => {
        assert.strictEqual(_imagery.numGridSplits, 0);
      });
    });

    describe('config', () => {
      describe('merge add', () => {
        beforeAll(() => {
          spyImageryChange.mockClear();
          context.systems.config.merge(sample.addImageryData);
        });

        it('adds sources to the sources Map', () => {
          // note that the sources are keyed on lowercased ids.
          assert.isTrue(_imagery.sources.has('nj-2015'));
          assert.isTrue(_imagery.sources.has('nj-2020'));
          assert.isTrue(_imagery.sources.has('ca-imagery'));
          assert.isTrue(_imagery.sources.has('test-overlay'));
          assert.isTrue(_imagery.sources.has('foo-source1'));
          assert.isTrue(_imagery.sources.has('foo-source2'));
          assert.isTrue(_imagery.sources.has('bar-source'));
          assert.isTrue(_imagery.sources.has('bing'));
          assert.isTrue(_imagery.sources.has('esriworldimagerytest'));
        });

        it('creates ImagerySourceBing for type=bing sources', () => {
          const bing = _imagery.sources.get('bing');
          assert.instanceOf(bing, Rapid.ImagerySourceBing);
          assert.strictEqual(bing.props.type, 'bing');
        });

        it('creates ImagerySourceEsri for EsriWorldImagery sources', () => {
          const esri = _imagery.sources.get('esriworldimagerytest');
          assert.instanceOf(esri, Rapid.ImagerySourceEsri);
        });

        it('preserves source properties', () => {
          const nj = _imagery.sources.get('nj-2015');
          assert.strictEqual(nj.props.id, 'nj-2015');
          assert.strictEqual(nj.props.name, 'NJ 2015 Aerial Imagery');
          assert.strictEqual(nj.props.type, 'wms');
          assert.deepEqual(nj.props.zoomExtent, [3, 20]);
        });

        it('stores GeoJSON features for sources with location data', () => {
          assert.isTrue(_imagery.features.has('nj-2015'));
          assert.isTrue(_imagery.features.has('nj-2020'));
          assert.isTrue(_imagery.features.has('ca-imagery'));
        });

        it('emits imagerychange after merging', () => {
          assert.isTrue(spyImageryChange.mock.calls.length > 0);
        });
      });


      describe('merge update', () => {
        beforeAll(() => {
          spyImageryChange.mockClear();
          context.systems.config.merge(sample.updateImageryData);
        });

        it('replaces existing source with updated data', () => {
          const nj = _imagery.sources.get('nj-2015');
          assert.strictEqual(nj.props.name, 'NJ 2015 Aerial Imagery (Updated)');
          assert.deepEqual(nj.props.zoomExtent, [3, 21]);
          assert.isTrue(nj.props.best);
        });

        it('adds new sources in the update', () => {
          assert.isTrue(_imagery.sources.has('new-source'));
        });

        it('emits imagerychange after merging', () => {
          assert.isTrue(spyImageryChange.mock.calls.length > 0);
        });
      });


      describe('merge delete', () => {
        beforeAll(() => {
          spyImageryChange.mockClear();
          context.systems.config.merge(sample.deleteImageryData);
        });

        it('removes sources using wildcard patterns', () => {
          assert.isFalse(_imagery.sources.has('foo-source1'));
          assert.isFalse(_imagery.sources.has('foo-source2'));
        });

        it('removes sources using exact match', () => {
          assert.isFalse(_imagery.sources.has('bar-source'));
        });

        it('does not remove unrelated sources', () => {
          assert.isTrue(_imagery.sources.has('nj-2015'));
          assert.isTrue(_imagery.sources.has('nj-2020'));
          assert.isTrue(_imagery.sources.has('ca-imagery'));
          assert.isTrue(_imagery.sources.has('new-source'));
        });

        it('removes corresponding features when sources are deleted', () => {
          // foo-source1 and foo-source2 didn't have features, but this tests the logic
          assert.isFalse(_imagery.features.has('foo-source1'));
          assert.isFalse(_imagery.features.has('foo-source2'));
        });

        it('emits imagerychange after merging', () => {
          assert.isTrue(spyImageryChange.mock.calls.length > 0);
        });
      });
    });   // config


    describe('source', () => {
      it('gets a source by its sourceID', () => {
        const nj = _imagery.source('nj-2015');
        assert.instanceOf(nj, Rapid.ImagerySource);
        assert.strictEqual(nj.props.id, 'nj-2015');
      });

      it('gets a source by its sourceID (case-insensitive)', () => {
        const nj = _imagery.source('NJ-2015');
        assert.instanceOf(nj, Rapid.ImagerySource);
        assert.strictEqual(nj.props.id, 'nj-2015');
      });

      it('returns undefined if no sourceID found', () => {
        assert.isUndefined(_imagery.source('nonexistent'));
      });

      it('returns undefined for null/undefined input', () => {
        assert.isUndefined(_imagery.source(null));
        assert.isUndefined(_imagery.source(undefined));
      });
    });


    describe('getSourceByID', () => {
      it('gets a source by its sourceID', () => {
        const nj = _imagery.getSourceByID('nj-2015');
        assert.instanceOf(nj, Rapid.ImagerySource);
        assert.strictEqual(nj.props.id, 'nj-2015');
      });

      it('returns undefined for empty string', () => {
        assert.isUndefined(_imagery.getSourceByID(''));
      });

      it('handles EsriWayback prefix with date suffix', () => {
        // EsriWayback_2020-01-01 should resolve to the EsriWayback source
        const wayback = _imagery.getSourceByID('EsriWayback_2020-01-01');
        assert.isDefined(wayback);
        assert.strictEqual(wayback.props.id, 'EsriWayback');
      });

      it('handles EsriWayback without date suffix', () => {
        const wayback = _imagery.getSourceByID('EsriWayback');
        assert.isDefined(wayback);
        assert.strictEqual(wayback.props.id, 'EsriWayback');
      });
    });


    describe('setSourceByID', () => {
      afterEach(() => {
        // Reset to none after each test
        _imagery.setSourceByID('none');
      });

      it('sets the base layer source', () => {
        _imagery.setSourceByID('nj-2015');
        const base = _imagery.baseLayerSource();
        assert.strictEqual(base.props.id, 'nj-2015');
      });

      it('handles EsriWayback with date suffix', () => {
        _imagery.setSourceByID('EsriWayback_2020-01-01');
        const base = _imagery.baseLayerSource();
        assert.strictEqual(base.props.id, 'EsriWayback');
        // The date should be extracted and set on the source
        assert.strictEqual(base.date, '2020-01-01');
      });

      it('handles EsriWayback without date suffix', () => {
        _imagery.setSourceByID('EsriWayback');
        const base = _imagery.baseLayerSource();
        assert.strictEqual(base.props.id, 'EsriWayback');
      });

      it('does nothing for non-existent source', () => {
        _imagery.setSourceByID('nj-2015');
        _imagery.setSourceByID('nonexistent-source');
        // Should still be nj-2015
        const base = _imagery.baseLayerSource();
        assert.strictEqual(base.props.id, 'nj-2015');
      });
    });


    describe('baseLayerSource', () => {
      afterEach(() => {
        _imagery.setSourceByID('none');
      });

      it('gets the current base layer source', () => {
        _imagery.setSourceByID('nj-2020');
        const base = _imagery.baseLayerSource();
        assert.instanceOf(base, Rapid.ImagerySource);
        assert.strictEqual(base.props.id, 'nj-2020');
      });

      it('sets the base layer source when called with an argument', () => {
        const ca = _imagery.source('ca-imagery');
        _imagery.baseLayerSource(ca);
        const base = _imagery.baseLayerSource();
        assert.strictEqual(base.props.id, 'ca-imagery');
      });
    });


    describe('showsLayer', () => {
      afterEach(() => {
        _imagery.setSourceByID('none');
      });

      it('returns true if the source is the current base layer', () => {
        _imagery.setSourceByID('nj-2015');
        const nj = _imagery.source('nj-2015');
        assert.isTrue(_imagery.showsLayer(nj));
      });

      it('returns false if the source is not the current base layer', () => {
        _imagery.setSourceByID('nj-2015');
        const ca = _imagery.source('ca-imagery');
        assert.isFalse(_imagery.showsLayer(ca));
      });

      it('returns false for null/undefined source', () => {
        assert.isFalse(_imagery.showsLayer(null));
        assert.isFalse(_imagery.showsLayer(undefined));
      });
    });


    describe('overlayLayerSources', () => {
      afterEach(() => {
        // Clear all overlays
        _imagery.enableOverlayLayers([]);
      });

      it('returns an array of overlay sources', () => {
        const overlays = _imagery.overlayLayerSources();
        assert.isArray(overlays);
      });
    });


    describe('toggleOverlayLayer', () => {
      afterEach(() => {
        _imagery.enableOverlayLayers([]);
      });

      it('adds an overlay when toggled on', () => {
        const overlay = _imagery.source('test-overlay');
        _imagery.toggleOverlayLayer(overlay);
        const overlays = _imagery.overlayLayerSources();
        assert.isTrue(overlays.some(o => o.props.id === 'test-overlay'));
      });

      it('removes an overlay when toggled off', () => {
        const overlay = _imagery.source('test-overlay');
        _imagery.toggleOverlayLayer(overlay);  // on
        _imagery.toggleOverlayLayer(overlay);  // off
        const overlays = _imagery.overlayLayerSources();
        assert.isFalse(overlays.some(o => o.props.id === 'test-overlay'));
      });
    });


    describe('enableOverlayLayers', () => {
      afterEach(() => {
        _imagery.enableOverlayLayers([]);
      });

      it('enables specified overlays', () => {
        _imagery.enableOverlayLayers(['test-overlay']);
        const overlays = _imagery.overlayLayerSources();
        assert.isTrue(overlays.some(o => o.props.id === 'test-overlay'));
      });

      it('accepts a Set of IDs', () => {
        _imagery.enableOverlayLayers(new Set(['test-overlay']));
        const overlays = _imagery.overlayLayerSources();
        assert.isTrue(overlays.some(o => o.props.id === 'test-overlay'));
      });
    });


    describe('imageryUsed', () => {
      afterEach(() => {
        _imagery.setSourceByID('none');
        _imagery.enableOverlayLayers([]);
      });

      it('returns an array', () => {
        const used = _imagery.imageryUsed();
        assert.isArray(used);
      });

      it('includes the base layer name when set', () => {
        _imagery.setSourceByID('nj-2015');
        const used = _imagery.imageryUsed();
        assert.isTrue(used.some(name => name.includes('NJ 2015')));
      });

      it('includes overlay layer names when overlays are enabled', () => {
        _imagery.setSourceByID('nj-2015');
        const overlay = _imagery.source('test-overlay');
        _imagery.toggleOverlayLayer(overlay);
        const used = _imagery.imageryUsed();
        // Should include both base layer and overlay
        assert.isTrue(used.some(name => name.includes('NJ 2015')));
        assert.isTrue(used.some(name => name.includes('Test Overlay')));
      });

      it('includes multiple overlays', () => {
        _imagery.setSourceByID('nj-2015');
        _imagery.enableOverlayLayers(['test-overlay', 'nj-2020']);
        const used = _imagery.imageryUsed();
        assert.isTrue(used.length >= 2);  // at least base + overlays
      });
    });


    describe('visibleSources', () => {
      let origProps;

      beforeAll(() => {
        origProps = structuredClone(context.viewport.transform.props);
      });

      afterEach(() => {
        _imagery.setSourceByID('none');
        context.services.osm.imageryBlocklists = [];
        context.viewport.transform.props = origProps;
      });

      it('returns empty array when called too soon (no sources)', () => {
        const temp = new Rapid.ImagerySystem(context);
        const visible = temp.visibleSources();
        assert.isArray(visible);
        assert.isEmpty(visible);
      });

      it('returns empty array when called too soon (no whichPolygon)', () => {
        const temp = new Rapid.ImagerySystem(context);
        temp.sources.set('test', _imagery.source('nj-2015'));
        const visible = temp.visibleSources();
        assert.isArray(visible);
        assert.isEmpty(visible);
      });

      it('returns sources visible at current viewport location', () => {
        setViewport([-74.75, 40.25], 10);   // New Jersey

        const visible = _imagery.visibleSources();
        assert.isArray(visible);
        // Should include nj-2015 and nj-2020 which have NJ coverage
        const ids = visible.map(s => s.id);
        assert.isTrue(ids.includes('nj-2015'));
        assert.isTrue(ids.includes('nj-2020'));
      });

      it('always includes current base layer source', () => {
        // Set CA imagery as base layer, but viewport is in NJ
        setViewport([-74.75, 40.25], 10);   // New Jersey
        _imagery.setSourceByID('ca-imagery');

        const visible = _imagery.visibleSources();
        const ids = visible.map(s => s.id);
        // Should include CA even though we're viewing NJ
        assert.isTrue(ids.includes('ca-imagery'));
      });

      it('excludes blocked sources', () => {
        setViewport([0, 0], 10);   // Null Island
        const overlay = _imagery.source('test-overlay');
        const template = overlay.template;
        // Add a blocklist that matches test-overlay's template
        context.services.osm.imageryBlocklists = [new RegExp(template.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))];

        const visible = _imagery.visibleSources();
        const ids = visible.map(s => s.id);
        // test-overlay should be blocked
        assert.isFalse(ids.includes('test-overlay'));
      });

      it('includes sources with worldwide coverage regardless of viewport location', () => {
        setViewport([-74.75, 40.25], 10);   // New Jersey
        const visible = _imagery.visibleSources();
        // Should include sources without geographic restrictions
        // Check for sources that don't have a feature property
        const worldwideSources = visible.filter(s => !s.props.feature);
        assert.isAbove(worldwideSources.length, 0);
      });

      it('excludes local imagery at low zoom levels', () => {
        setViewport([-74.75, 40.25], 5);   // New Jersey, but low zoom
        const visible = _imagery.visibleSources();
        const ids = visible.map(s => s.id);
        // Should exclude local sources at zoom < 6
        assert.isFalse(ids.includes('nj-2015'));
        assert.isFalse(ids.includes('nj-2020'));
      });

      it('checks only the sources that could be shown against the blocklists', () => {
        setViewport([-74.75, 40.25], 10);   // New Jersey
        const tested = new Set();
        const everything = /.*/;
        everything.test = template => { tested.add(template); return false; };
        context.services.osm.imageryBlocklists = [everything];

        const visible = _imagery.visibleSources();
        const base = _imagery.baseLayerSource();
        for (const source of visible) {
          if (source !== base) assert.isTrue(tested.has(source.template), source.id);
        }
        assert.isFalse(tested.has(_imagery.source('ca-imagery').template), 'not one for somewhere else');

        // ..and each of them once, until the blocklists change
        const count = tested.size;
        tested.clear();
        _imagery.visibleSources();
        assert.strictEqual(tested.size, 0);
        assert.isAbove(count, 0);
      });

      it('rechecks blocked sources when blocklists change', () => {
        setViewport([0, 0], 10);   // Null Island

        // Get first visible source
        context.services.osm.imageryBlocklists = [];
        let visible = _imagery.visibleSources();
        assert.isAbove(visible.length, 0);
        const sourceToBlock = visible[0];

        // Add a blocklist matching that source's template
        const escapedTemplate = sourceToBlock.template.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        context.services.osm.imageryBlocklists = [new RegExp(escapedTemplate)];

        // Call visibleSources again to trigger recheck
        visible = _imagery.visibleSources();
        const ids = visible.map(s => s.id);

        // The blocked source should no longer be in the list (unless it's the current base layer)
        if (sourceToBlock.id !== _imagery.baseLayerSource()?.id) {
          assert.isFalse(ids.includes(sourceToBlock.id));
        }
      });
    });


    describe('chooseDefaultSource', () => {
      let origProps;

      beforeAll(() => {
        origProps = structuredClone(context.viewport.transform.props);
      });

      afterEach(() => {
        _imagery.setSourceByID('none');
        delete context.systems.settings;
        context.viewport.transform.props = origProps;
      });

      it(`returns visible source marked as 'best' `, () => {
        setViewport([-74.75, 40.25], 10);   // New Jersey
        // nj-2015 was updated with best:true in updateImageryData
        const chosen = _imagery.chooseDefaultSource();
        assert.instanceOf(chosen, Rapid.ImagerySource);
        assert.strictEqual(chosen.props.id, 'nj-2015');
        assert.isTrue(chosen.props.best);
      });

      it('returns previously used source if visible', () => {
        // Mock settings with previously used source
        context.systems.settings = {
          get: (path) => {
            if (path === 'imagery.lastUsed') return 'ca-imagery';
            return undefined;
          }
        };

        setViewport([-121.5, 37.5], 10);   // CA area
        const chosen = _imagery.chooseDefaultSource();
        assert.instanceOf(chosen, Rapid.ImagerySource);
        assert.strictEqual(chosen.props.id, 'ca-imagery');
      });

      it('ignores previously used source if not visible', () => {
        // Mock settings with previously used source
        context.systems.settings = {
          get: (path) => {
            if (path === 'imagery.lastUsed') return 'ca-imagery';
            return undefined;
          }
        };

        setViewport([0, 0], 10);   // Null Island
        const chosen = _imagery.chooseDefaultSource();
        assert.instanceOf(chosen, Rapid.ImagerySource);
        assert.strictEqual(chosen.props.id, 'Bing');   // 'ca-imagery' not visible, fallback to 'Bing'
      });

      it('ignores previously used "none" source', () => {
        // Mock settings with 'none' as previous
        context.systems.settings = {
          get: (path) => {
            if (path === 'imagery.lastUsed') return 'none';
            return undefined;
          }
        };

        setViewport([0, 0], 10);   // Null Island
        const chosen = _imagery.chooseDefaultSource();
        assert.instanceOf(chosen, Rapid.ImagerySource);
        assert.strictEqual(chosen.props.id, 'Bing');   // ignore 'none', fallback to 'Bing'
      });

      it(`returns previously used source over the 'best' one, if visible`, () => {
        context.systems.settings = {
          get: (path) => {
            if (path === 'imagery.lastUsed') return 'nj-2020';
            return undefined;
          }
        };

        setViewport([-74.75, 40.25], 10);   // New Jersey, where nj-2015 is 'best'
        const chosen = _imagery.chooseDefaultSource();
        assert.strictEqual(chosen.props.id, 'nj-2020');
      });

      it('returns "none" source as last resort', () => {
        // Take out all the sources except 'none'
        const backup = new Map(_imagery.sources);
        for (const key of backup.keys()) {
          if (key !== 'none') _imagery.sources.delete(key);
        }
        setViewport([0, 0], 10);
        const chosen = _imagery.chooseDefaultSource();
        assert.instanceOf(chosen, Rapid.ImagerySource);
        assert.strictEqual(chosen.props.id, 'none');

        // Restore sources
        _imagery.sources = backup;
      });
    });


    // The imagery is saved in settings, and a link's `background`, `overlays` and `offset` override
    // that until the imagery changes.  The imagery is never written to the url.
    describe('url and settings', () => {
      let origProps, saved, urlParams;

      const settle = () => new Promise(resolve => { setTimeout(resolve, 0); });
      function hashChange(curr, prev = new Map()) {
        _imagery._hashChanged(new Map(curr), new Map(prev));
        return settle();
      }
      function firstHashChange(params = {}) {
        for (const [k, v] of Object.entries(params)) urlParams.set(k, v);
        return hashChange(urlParams);
      }
      const overlayIDs = () => _imagery.overlayLayerSources().map(source => source.id);
      const offsetMeters = () => Rapid.geoOffsetToMeters(_imagery.offset).map(n => +n.toFixed(2));

      beforeAll(() => {
        origProps = structuredClone(context.viewport.transform.props);
        context.systems.config.merge({
          assetID: 'url-test-imagery',
          scopes: [{
            scope: 'osm',
            imagery: {
              'nj-overlay': {
                id: 'nj-overlay', name: 'NJ Overlay', type: 'tms', overlay: true,
                template: 'https://example.com/nj-overlay/{zoom}/{x}/{y}.png',
                feature: { type: 'Feature', properties: { id: 'nj-overlay' }, geometry: sample.njPolygon.geometry }
              },
              'ca-overlay': {
                id: 'ca-overlay', name: 'CA Overlay', type: 'tms', overlay: true,
                template: 'https://example.com/ca-overlay/{zoom}/{x}/{y}.png',
                feature: { type: 'Feature', properties: { id: 'ca-overlay' }, geometry: sample.caPolygon.geometry }
              }
            }
          }]
        });
      });

      afterAll(() => {
        context.viewport.transform.props = origProps;
      });

      beforeEach(() => {
        saved = new Map();
        urlParams = new Map();
        context.systems.settings = {
          get: k => saved.get(k),
          set: (k, v) => saved.set(k, v)
        };
        context.systems.urlhash = {
          getParam: k => urlParams.get(k),
          setParam: (k, v) => (v === null || v === undefined ? urlParams.delete(k) : urlParams.set(k, v))
        };
        setViewport([-74.75, 40.25], 10);   // New Jersey, where nj-2015 is 'best'
        _imagery._settled = false;
      });

      afterEach(() => {
        context.inIntro = false;
        _imagery.enableOverlayLayers([]);
        _imagery.setSourceByID('none');
        delete context.systems.settings;
        delete context.systems.urlhash;
      });


      it('shows the saved imagery where it can be seen, without writing it to the url', async () => {
        saved.set('imagery.lastUsed', 'nj-2020');
        saved.set('imagery.overlays', ['test-overlay', 'ca-overlay']);
        await firstHashChange();
        assert.strictEqual(_imagery.baseLayerSource().id, 'nj-2020');   // over the 'best' nj-2015
        assert.sameMembers(overlayIDs(), ['test-overlay']);              // ca-overlay can't be seen here
        assert.strictEqual(urlParams.size, 0);
        assert.deepEqual(saved.get('imagery.overlays'), ['test-overlay', 'ca-overlay']);

        _imagery.setSourceByID('Bing');
        assert.strictEqual(saved.get('imagery.lastUsed'), 'Bing');
        assert.strictEqual(urlParams.size, 0);
      });

      it('shows a link\'s imagery instead, without saving it, and leaves it in the url', async () => {
        saved.set('imagery.lastUsed', 'nj-2020');
        await firstHashChange({ background: 'Bing', overlays: 'test-overlay', offset: '5,10' });
        assert.strictEqual(_imagery.baseLayerSource().id, 'Bing');
        assert.sameMembers(overlayIDs(), ['test-overlay']);
        assert.deepEqual(offsetMeters(), [5, 10]);
        assert.strictEqual(saved.get('imagery.lastUsed'), 'nj-2020');
        assert.isFalse(saved.has('imagery.overlays'));
        assert.deepEqual(Object.fromEntries(urlParams), { background: 'Bing', overlays: 'test-overlay', offset: '5,10' });
      });

      it('drops each of a link\'s params once the imagery no longer matches it, and saves only that change', async () => {
        saved.set('imagery.overlays', ['ca-overlay']);
        await firstHashChange({ background: 'Bing', overlays: 'test-overlay', offset: '5,10' });

        _imagery.toggleOverlayLayer(_imagery.source('nj-overlay'));
        assert.sameMembers(saved.get('imagery.overlays'), ['ca-overlay', 'nj-overlay']);   // not test-overlay
        assert.isFalse(urlParams.has('overlays'));
        assert.isTrue(urlParams.has('background'));
        assert.isTrue(urlParams.has('offset'));

        _imagery.nudge([1, 1]);   // the offset changes
        assert.isFalse(urlParams.has('offset'));
        assert.isTrue(urlParams.has('background'));
        assert.isFalse(saved.has('imagery.lastUsed'));

        _imagery.setSourceByID('nj-2015');
        assert.strictEqual(saved.get('imagery.lastUsed'), 'nj-2015');
        assert.isFalse(urlParams.has('background'));
        assert.sameMembers(overlayIDs(), ['test-overlay', 'nj-overlay']);   // test-overlay stays on
      });

      it('follows imagery the user puts in the url, and leaves it alone when it goes away', async () => {
        await firstHashChange();
        urlParams.set('background', 'ca-imagery');
        await hashChange([['background', 'ca-imagery']]);
        assert.strictEqual(_imagery.baseLayerSource().id, 'ca-imagery');
        assert.isFalse(saved.has('imagery.lastUsed'));

        urlParams.delete('background');
        await hashChange([], [['background', 'ca-imagery']]);
        assert.strictEqual(_imagery.baseLayerSource().id, 'ca-imagery');

        // Changed, then put in the url again
        _imagery.setSourceByID('Bing');
        urlParams.set('background', 'ca-imagery');
        await hashChange([['background', 'ca-imagery']]);
        assert.strictEqual(_imagery.baseLayerSource().id, 'ca-imagery');
      });

      it('doesn\'t apply a value that was dropped while the url was being read', async () => {
        _imagery.setSourceByID('Bing');
        await hashChange([['background', 'ca-imagery']]);   // in the emitted params, but not the url anymore
        assert.strictEqual(_imagery.baseLayerSource().id, 'nj-2015');
      });

      it('shows a custom template from a link, without saving it', async () => {
        const template = 'https://example.com/link/{zoom}/{x}/{y}.png';
        await firstHashChange({ background: `custom:${template}` });
        const base = _imagery.baseLayerSource();
        assert.strictEqual(base.id, 'custom');
        assert.strictEqual(base.template, template);
        assert.isFalse(saved.has('imagery.lastUsed'));

        _imagery.toggleOverlayLayer(_imagery.source('test-overlay'));
        assert.strictEqual(urlParams.get('background'), `custom:${template}`);   // still matches
      });

      it('matches an Esri Wayback date in the url', async () => {
        await firstHashChange({ background: 'EsriWayback_2020-01-01' });
        _imagery.toggleOverlayLayer(_imagery.source('test-overlay'));
        assert.isTrue(urlParams.has('background'));

        // (Without the Wayback service, this sample source's date doesn't change its key, so an overlay change checks it)
        _imagery.setSourceByID('EsriWayback_2021-01-01');
        _imagery.toggleOverlayLayer(_imagery.source('test-overlay'));
        assert.isFalse(urlParams.has('background'));
      });

      it('doesn\'t save the walkthrough\'s imagery', async () => {
        await firstHashChange({ background: 'Bing' });
        context.inIntro = true;
        _imagery.setSourceByID('nj-2020');
        _imagery.toggleOverlayLayer(_imagery.source('test-overlay'));
        assert.strictEqual(saved.size, 0);
        assert.strictEqual(urlParams.get('background'), 'Bing');
      });
    });


    describe('display settings', () => {
      afterEach(() => {
        _imagery.brightness = 1;
        _imagery.contrast = 1;
        _imagery.saturation = 1;
        _imagery.sharpness = 1;
        _imagery.numGridSplits = 0;
      });

      describe('brightness', () => {
        it('gets and sets brightness', () => {
          _imagery.brightness = 0.5;
          assert.strictEqual(_imagery.brightness, 0.5);
        });

        it('accepts any numeric value', () => {
          _imagery.brightness = 2.5;
          assert.strictEqual(_imagery.brightness, 2.5);
        });
      });

      describe('contrast', () => {
        it('gets and sets contrast', () => {
          _imagery.contrast = 0.5;
          assert.strictEqual(_imagery.contrast, 0.5);
        });

        it('accepts any numeric value', () => {
          _imagery.contrast = 2.5;
          assert.strictEqual(_imagery.contrast, 2.5);
        });
      });

      describe('saturation', () => {
        it('gets and sets saturation', () => {
          _imagery.saturation = 0.5;
          assert.strictEqual(_imagery.saturation, 0.5);
        });

        it('accepts any numeric value', () => {
          _imagery.saturation = 2.5;
          assert.strictEqual(_imagery.saturation, 2.5);
        });
      });

      describe('sharpness', () => {
        it('gets and sets sharpness', () => {
          _imagery.sharpness = 0.5;
          assert.strictEqual(_imagery.sharpness, 0.5);
        });

        it('accepts any numeric value', () => {
          _imagery.sharpness = 2.5;
          assert.strictEqual(_imagery.sharpness, 2.5);
        });
      });

      describe('offset', () => {
        afterEach(() => {
          _imagery.setSourceByID('none');
        });

        it('returns [0, 0] when no base layer is set', () => {
          assert.deepEqual(_imagery.offset, [0, 0]);
        });

        it('gets and sets offset when base layer is set', () => {
          _imagery.setSourceByID('nj-2015');
          _imagery.offset = [5, 10];
          assert.deepEqual(_imagery.offset, [5, 10]);
        });

        it('does not emit event when offset is unchanged', () => {
          _imagery.setSourceByID('nj-2015');
          _imagery.offset = [5, 10];
          spyImageryChange.mockClear();
          _imagery.offset = [5, 10];  // same value
          // Should not emit since no change
          assert.strictEqual(spyImageryChange.mock.calls.length, 0);
        });
      });

      describe('nudge', () => {
        let origProps;

        beforeAll(() => {
          origProps = structuredClone(context.viewport.transform.props);
          setViewport([0, 0], 10);
        });

        afterAll(() => {
          context.viewport.transform.props = origProps;
          _imagery.setSourceByID('none');
        });

        it('adjusts offset when base layer is set', () => {
          _imagery.setSourceByID('nj-2015');
          const base = _imagery.baseLayerSource();
          base.offset = [0, 0];  // reset offset
          spyImageryChange.mockClear();

          // nudge by [100, 100] - the zoom comes from viewport.transform.zoom
          _imagery.nudge([100, 100], 10);

          assert.isTrue(spyImageryChange.mock.calls.length > 0);
          const offset = _imagery.offset;
          assert.isAbove(offset[0], 0);
          assert.isAbove(offset[1], 0);
        });

        it('accumulates multiple nudges', () => {
          _imagery.setSourceByID('nj-2015');
          const base = _imagery.baseLayerSource();
          base.offset = [0, 0];  // reset offset

          _imagery.nudge([100, 100], 10);
          const firstOffset = _imagery.offset.slice();

          _imagery.nudge([100, 100], 10);
          const secondOffset = _imagery.offset;

          // Second nudge should add to the first
          assert.isAbove(secondOffset[0], firstOffset[0]);
          assert.isAbove(secondOffset[1], firstOffset[1]);
        });
      });

      describe('numGridSplits', () => {
        it('gets and sets numGridSplits', () => {
          _imagery.numGridSplits = 4;
          assert.strictEqual(_imagery.numGridSplits, 4);
        });
      });
    });


    describe('_localeChanged', () => {
      let sourceSpy;

      beforeAll(() => {
        const source = _imagery.getSourceByID('nj-2015');
        sourceSpy = spyOn(source, 'setLocale');
      });

      afterAll(() => {
        sourceSpy.mockReset();
      });

      it(`defaults to en-US, calls 'setLocale' on ImagerySources`, () => {
        sourceSpy.mockClear();
        _imagery._localeChanged();
        assert.lengthOf(sourceSpy.mock.calls, 1);     // setLocale called once
        assert.deepEqual(sourceSpy.mock.lastCall, ['en-US']);
      });

      it(`accepts a localeCode, calls 'setLocale' on ImagerySources`, () => {
        sourceSpy.mockClear();
        _imagery._localeChanged('de');
        assert.lengthOf(sourceSpy.mock.calls, 1);     // setLocale called once
        assert.deepEqual(sourceSpy.mock.lastCall, ['de']);
      });
    });


    describe('_hashChanged', () => {
      let origProps;

      beforeAll(() => {
        origProps = structuredClone(context.viewport.transform.props);
        setViewport([0, 0], 10);
      });

      afterAll(() => {
        context.viewport.transform.props = origProps;
      });

      beforeEach(() => {
        spyImageryChange.mockClear();
      });

      it('does nothing when its params are unchanged', () => {
        _imagery._settled = true;   // the url has already set up the imagery
        const curr = new Map([['other', 'value']]);
        const prev = new Map([['other', 'value']]);
        _imagery._hashChanged(curr, prev);
        assert.lengthOf(spyImageryChange.mock.calls, 0);  // No imagery change should occur
      });

    });

  });  // methods


  // The config's imagery can change while Rapid runs
  describe('when the config changes', () => {
    const LOCATOR = 'mapbox_locator_overlay';
    const settle = () => new Promise(resolve => { setTimeout(resolve, 0); });
    const tms = props => ({ type: 'tms', template: 'https://example.com/{zoom}/{x}/{y}.png', ...props });
    const input = (assetID, imagery, scope = 'osm') => ({ assetID, scopes: [{ scope, imagery }] });

    let _ctx, _config, _imagery, _saved, _url, spyWarn;

    // Starts an ImagerySystem that has Bing (the default), another source, an overlay and the locator overlay
    beforeEach(async () => {
      spyWarn = spyOn(console, 'warn').mockImplementation(() => {});
      _saved = new Map();
      _url = new Map();
      _ctx = new Rapid.MockContext();
      _config = new Rapid.ConfigSystem(_ctx);
      _imagery = new Rapid.ImagerySystem(_ctx);
      _ctx.services = { osm: { imageryBlocklists: [] } };
      _ctx.systems = {
        config: _config,
        network: new Rapid.NetworkSystem(_ctx),
        imagery: _imagery
      };
      _config.merge(input('base', {
        Bing: { type: 'bing', name: 'Bing' },
        Other: tms({ name: 'Other' }),
        Lines: tms({ name: 'Lines', overlay: true }),
        [LOCATOR]: tms({ name: 'Locator', overlay: true })
      }));
      await _imagery.initAsync();
      _ctx.systems.settings = { get: k => _saved.get(k), set: (k, v) => _saved.set(k, v) };
      _ctx.systems.urlhash = {
        getParam: k => _url.get(k),
        setParam: (k, v) => (v === null || v === undefined ? _url.delete(k) : _url.set(k, v))
      };
    });

    afterEach(() => spyWarn.mockRestore());

    async function start(params = {}) {
      for (const [k, v] of Object.entries(params)) _url.set(k, v);
      _imagery._hashChanged(new Map(_url), new Map());
      await settle();
    }
    const baseID = () => _imagery.baseLayerSource().id;
    const overlayIDs = () => _imagery.overlayLayerSources().map(source => source.id);


    it('keeps the sources that didn\'t change', async () => {
      await start();
      const before = new Map(_imagery.sources);
      _imagery.offset = [3, 4];
      _config.merge(input('city', { City: tms({ name: 'City' }) }));
      for (const [key, source] of before) {
        assert.strictEqual(_imagery.sources.get(key), source, key);
      }
      assert.strictEqual(_imagery.sources.get('city').name, 'City');
      assert.deepEqual(_imagery.offset, [3, 4]);

      _config.remove('city');
      assert.deepEqual([..._imagery.sources], [...before]);
    });

    it('ignores a change to other sections', async () => {
      await start();
      const spy = mock();
      _imagery.on('imagerychange', spy);
      _config.merge({ assetID: 'vars', scopes: [{ scope: 'osm', variables: { foo: 1 } }] });
      assert.lengthOf(spy.mock.calls, 0);
    });

    it('can remove all of the imagery, but not the builtin sources', async () => {
      await start();
      _config.merge(input('no_imagery', { '*': null }));
      assert.sameMembers([..._imagery.sources.keys()], ['none', 'custom']);
      assert.strictEqual(baseID(), 'none');
      assert.isEmpty(overlayIDs());

      _config.remove('no_imagery');
      assert.strictEqual(baseID(), 'Bing');
      assert.deepEqual(overlayIDs(), [LOCATOR]);
      assert.strictEqual(_saved.size, 0);
    });

    it('uses a scope\'s imagery over the same one in the common scope', async () => {
      _config.merge(input('both', { Other: tms({ name: 'Common' }), Extra: tms({ name: 'Extra' }) }, '*'));
      assert.strictEqual(_imagery.source('Other').name, 'Other');
      assert.strictEqual(_imagery.sources.get('other').name, 'Other');
      assert.strictEqual(_imagery.source('Extra').name, 'Extra');
    });

    it('shows the new version of the imagery in use, at the same offset, without saving it', async () => {
      await start({ background: 'Other', overlays: 'Lines', offset: '5,10' });
      const offset = _imagery.offset;
      _config.merge(input('city', { other: tms({ name: 'Newer' }), LINES: tms({ name: 'Newer Lines', overlay: true }) }));
      assert.strictEqual(_imagery.baseLayerSource(), _imagery.source('Other'));
      assert.strictEqual(_imagery.baseLayerSource().name, 'Newer');
      assert.deepEqual(_imagery.offset, offset);
      assert.deepEqual(_imagery.overlayLayerSources().map(source => source.name).sort(), ['Locator', 'Newer Lines']);
      assert.strictEqual(_saved.size, 0);
      assert.deepEqual(Object.fromEntries(_url), { background: 'Other', overlays: 'Lines', offset: '5,10' });
    });

    it('shows the imagery that the url names once it\'s there', async () => {
      await start({ background: 'City', overlays: 'Trails' });
      assert.strictEqual(baseID(), 'Bing');
      _config.merge(input('city', { City: tms(), Trails: tms({ overlay: true }) }));
      assert.strictEqual(baseID(), 'City');
      assert.sameMembers(overlayIDs(), [LOCATOR, 'Trails']);

      _config.remove('city');
      assert.strictEqual(baseID(), 'Bing');
      assert.strictEqual(_url.get('background'), 'City');
      assert.strictEqual(_saved.size, 0);
    });

    it('goes back to the user\'s imagery when it returns', async () => {
      const city = input('city', { City: tms(), Trails: tms({ overlay: true }) });
      _config.merge(city);
      await start();
      _imagery.setSourceByID('City');
      _imagery.toggleOverlayLayer(_imagery.source('Trails'));
      _config.remove('city');
      assert.strictEqual(baseID(), 'Bing');
      assert.deepEqual(overlayIDs(), [LOCATOR]);
      assert.deepEqual(Object.fromEntries(_saved), { 'imagery.lastUsed': 'City', 'imagery.overlays': ['Trails'] });

      _config.merge(city);
      assert.strictEqual(baseID(), 'City');
      assert.sameMembers(overlayIDs(), [LOCATOR, 'Trails']);
    });

    it('leaves the imagery off if the user turned it off', async () => {
      await start();
      _imagery.setSourceByID('none');
      _config.merge(input('city', { City: tms({ best: true }) }));
      assert.strictEqual(baseID(), 'none');
    });

    it('leaves the locator overlay off if it was turned off', async () => {
      await start();
      _imagery.toggleOverlayLayer(_imagery.source(LOCATOR));
      _config.merge(input('city', { City: tms() }));
      assert.isEmpty(overlayIDs());
    });

    it('leaves the walkthrough\'s imagery alone', async () => {
      await start({ background: 'City' });
      _ctx.inIntro = true;
      _imagery.setSourceByID('Other');
      _config.merge(input('city', { City: tms() }));
      assert.strictEqual(baseID(), 'Other');
      assert.isTrue(_imagery._settled);
    });

    it('waits for the url before it chooses imagery', () => {
      _config.merge(input('city', { City: tms({ best: true }) }));
      assert.strictEqual(baseID(), 'none');
    });

    it('finds imagery by its feature, whatever properties that has', async () => {
      const center = [-74.75, 40.25];
      spyOn(_ctx.viewport, 'centerLoc').mockImplementation(() => center);
      _config.merge(input('nj', {
        NJ: tms({ feature: { type: 'Feature', geometry: sample.njPolygon.geometry } }),
        CA: tms({ feature: { type: 'Feature', geometry: sample.caPolygon.geometry } })
      }));
      _ctx.viewport.transform.zoom = 10;
      const ids = _imagery.visibleSources().map(source => source.id);
      assert.include(ids, 'NJ');
      assert.notInclude(ids, 'CA');
      assert.deepEqual([..._imagery.features.keys()], ['nj', 'ca']);

      _config.merge(input('worldwide', { CA: tms() }));
      assert.deepEqual([..._imagery.features.keys()], ['nj']);
    });

    it('skips imagery that it can\'t use, with a warning', async () => {
      const feature = coordinates => ({ type: 'Feature', geometry: { type: 'Polygon', coordinates } });
      const bad = {
        custom: tms(),
        name: tms({ name: 5 }),
        description: tms({ description: {} }),
        template: tms({ template: 5 }),
        list: [tms()],
        encrypted: tms({ encrypted: true, template: 'not hex' }),
        zoomExtent: tms({ zoomExtent: 5 }),
        zooms: tms({ zoomExtent: ['a', 'b'] }),
        feature: tms({ feature: 'everywhere' }),
        geometry: tms({ feature: { type: 'Feature' } }),
        point: tms({ feature: { type: 'Feature', geometry: { type: 'Point', coordinates: [0, 0] } } }),
        coords: tms({ feature: feature(5) }),
        ring: tms({ feature: feature([[[0, 0], null]]) }),
        text: 'text',
        number: 5
      };
      await start();
      _config.merge(input('bad', { ...bad, Good: tms() }));
      assert.sameMembers([..._imagery.sources.keys()], ['none', 'custom', 'bing', 'other', 'lines', LOCATOR, 'good']);
      assert.instanceOf(_imagery.source('custom'), Rapid.ImagerySourceCustom);
      assert.lengthOf(spyWarn.mock.calls, Object.keys(bad).length);
      assert.match(spyWarn.mock.calls[0][0], /skipping imagery "custom"/);

      _config.merge(input('more', { More: tms() }));
      assert.lengthOf(spyWarn.mock.calls, Object.keys(bad).length, 'warns once');
    });
  });

});
