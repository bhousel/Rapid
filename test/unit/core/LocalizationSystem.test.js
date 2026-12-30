import { beforeAll, describe, it } from 'bun:test';
import { assert } from 'chai';
import * as Rapid from '../../../modules/headless.js';


describe('LocalizationSystem', () => {
  // Setup context with AssetSystem for most tests
  const context = new Rapid.MockContext();
  context.systems = {
    assets:  new Rapid.AssetSystem(context),
    network: new Rapid.NetworkSystem(context)
  };

  // Setup mock asset data that LocalizationSystem attempts to load during initAsync.
  const assets = context.systems.assets;
  assets._loaded.languages = { languages: { en: { nativeName: 'English' } } };
  assets._loaded.locales = { locales: { en: { rtl: false } } };
  assets._loaded.territory_languages = { territoryLanguages: { us: ['en'] } };
  assets._loaded.l10n_core_en = { en: {} };
  assets._loaded.l10n_tagging_en = { en: {} };
  assets._loaded.l10n_imagery_en = { en: {} };
  assets._loaded.l10n_community_en = { en: {} };


  // Test construction and startup of the system..
  describe('lifecycle', () => {
    describe('constructor', () => {
      it('constructs a LocalizationSystem from a context', () => {
        const l10n = new Rapid.LocalizationSystem(context);
        assert.instanceOf(l10n, Rapid.LocalizationSystem);
        assert.strictEqual(l10n.id, 'l10n');
        assert.strictEqual(l10n.context, context);
        assert.instanceOf(l10n.optionalDependencies, Set);
        assert.isTrue(l10n.autoStart);
      });
    });

    describe('initAsync', () => {
      it('returns a promise to init', () => {
        const l10n = new Rapid.LocalizationSystem(context);
        const prom = l10n.initAsync();
        assert.instanceOf(prom, Promise);
        return prom
          .then(() => assert.isTrue(true));
      });

      it('rejects if a dependency is missing', () => {
        const l10n = new Rapid.LocalizationSystem(context);
        l10n.requiredDependencies.add('missing');
        const prom = l10n.initAsync();
        assert.instanceOf(prom, Promise);
        return prom
          .then(() => assert.fail('Promise was fulfilled but should have been rejected'))
          .catch(err => assert.match(err, /cannot init/i));
      });

      it('inits without an AssetSystem (English-only fallback)', () => {
        // Create a context with no AssetSystem
        const orig = context.systems.assets;
        delete context.systems.assets;

        const l10n = new Rapid.LocalizationSystem(context);
        return l10n.initAsync()
          .then(() => {
            // Should default to English (en-US is the fallback when browser locale is detected)
            assert.match(l10n.localeCode, /^en/);
            assert.strictEqual(l10n.languageCode, 'en');
            assert.strictEqual(l10n.textDirection, 'ltr');
            // Should return missing translation messages (no strings loaded)
            assert.match(l10n.t('test.string'), /Missing.*translation/i);
          })
          .finally(() => context.systems.assets = orig);  // restore
      });
    });

    describe('startAsync', () => {
      it('returns a promise to start', () => {
        const l10n = new Rapid.LocalizationSystem(context);
        const prom = l10n.initAsync().then(() => l10n.startAsync());
        assert.instanceOf(prom, Promise);
        return prom
          .then(() => assert.isTrue(l10n.started));
      });
    });

    describe('resetAsync', () => {
      it('returns a promise to reset', () => {
        const l10n = new Rapid.LocalizationSystem(context);
        const prom = l10n.resetAsync();
        assert.instanceOf(prom, Promise);
        return prom
          .then(() => assert.isTrue(true));
      });
    });

    describe('_loadStringsAsync', () => {
      it('normalizes TX_DOT keys if present in loaded assets', () => {
        // TX_DOT is now normalized to dots at load time — verify via _loadStringsAsync
        const l10n = new Rapid.LocalizationSystem(context);
        assets._loaded.l10n_imagery_en = { en: { imagery: { 'basemap<TX_DOT>at': { name: 'Basemap Legacy' } } } };

        return l10n._loadStringsAsync('en')
          .then(() => {
            const result = l10n._store.peek(['en', 'imagery', 'imagery', 'basemap.at', 'name']);
            assert.strictEqual(result, 'Basemap Legacy');
          })
          .finally(() => {
            assets._loaded.l10n_imagery_en = { en: {} };  // restore
          });
      });
    });
  });


  // Test an already-constructed instance of the system..
  describe('methods', () => {
    let _l10n;

    beforeAll(() => {
      _l10n = new Rapid.LocalizationSystem(context);
      _l10n._currLocaleCode = 'en-US';  // Force 'en-US' for the testing

      // init?
      _l10n._store.replace({
        en: {
          core: {
            inspector: {
              display_name: {
                network_ref_name: '{network} {ref}: {name}',
                ref_name: '{ref}: {name}',
                direction: '{direction}',
                network: '{network}',
                from_to: 'from {from} to {to}',
                from_to_via: 'from {from} to {to} via {via}',
                network_direction: '{network} {direction}',
                network_from_to: '{network} from {from} to {to}',
                network_from_to_via: '{network} from {from} to {to} via {via}',
                ref: '{ref}',
                ref_direction: '{ref} {direction}',
                ref_from_to: '{ref} from {from} to {to}',
                ref_from_to_via: '{ref} from {from} to {to} via {via}',
                network_ref: '{network} {ref}',
                network_ref_direction: '{network} {ref} {direction}',
                network_ref_from_to: '{network} {ref} from {from} to {to}',
                network_ref_from_to_via: '{network} {ref} from {from} to {to} via {via}'
              }
            },
            units: {
              inches: '{quantity} in',
              feet: '{quantity} ft',
              miles: '{quantity} mi',
              square_feet: '{quantity} sq ft',
              square_miles: '{quantity} sq mi',
              acres: '{quantity} ac',
              millimeters: '{quantity} mm',
              centimeters: '{quantity} cm',
              meters: '{quantity} m',
              kilometers: '{quantity} km',
              square_meters: '{quantity} m²',
              square_kilometers: '{quantity} km²',
              hectares: '{quantity} ha',
              area_pair: '{area1} ({area2})',
              arcdegrees: '{quantity}°',
              arcminutes: '{quantity}′',
              arcseconds: '{quantity}″',
              north: 'N',
              south: 'S',
              east: 'E',
              west: 'W',
              coordinate: '{coordinate}{direction}',
              coordinate_pair: '{latitude}, {longitude}',
              year_month_day: 'YYYY-MM-DD'
            }
          }
        }
      });
    });

    describe('t', () => {
      it('decodes percent-encoding in stringIDs', () => {
        _l10n._store.set(['en', 'imagery'], {
          imagery: {
            'basemap.at': {
              name: 'Basemap AT'
            }
          }
        });

        const text = _l10n.t('_imagery.imagery.basemap%2Eat.name');
        assert.strictEqual(text, 'Basemap AT');
      });

      it('decodes legacy <TX_DOT> in stringIDs', () => {
        _l10n._store.set(['en', 'imagery'], {
          imagery: {
            'basemap.at': {
              name: 'Basemap AT'
            }
          }
        });

        const text = _l10n.t('_imagery.imagery.basemap<TX_DOT>at.name');
        assert.strictEqual(text, 'Basemap AT');
      });
    });

    describe('displayName', () => {
      it('returns the name if tagged with a name', () => {
        const tags = { name: 'East Coast Greenway' };
        assert.strictEqual(_l10n.displayName(tags), 'East Coast Greenway');
      });

      it('returns just the name for non-routes', () => {
        const tags = { name: 'Abyssinian Room', ref: '260-115' };
        assert.strictEqual(_l10n.displayName(tags), 'Abyssinian Room');
      });

      it('returns the name and the ref for routes', () => {
        const tags1 = { name: 'Lynfield Express', ref: '25L', route: 'bus' };
        assert.strictEqual(_l10n.displayName(tags1), '25L: Lynfield Express');
        const tags2 = { name: 'Kāpiti Expressway', ref: 'SH1', route: 'road' };
        assert.strictEqual(_l10n.displayName(tags2), 'SH1: Kāpiti Expressway');
      });

      it('returns the name, ref, and network for routes', () => {
        const tags = { name: 'Lynfield Express', ref: '25L', network: 'AT', route: 'bus' };
        assert.strictEqual(_l10n.displayName(tags), 'AT 25L: Lynfield Express');
      });

      it('does not use the network tag if the hideNetwork argument is true', () => {
        const tags1 = { name: 'Lynfield Express', ref: '25L', network: 'AT', route: 'bus' };
        assert.strictEqual(_l10n.displayName(tags1, true), '25L: Lynfield Express');
        const tags2 = { network: 'SORTA', ref: '3X' };
        assert.strictEqual(_l10n.displayName(tags2, true), '3X');
      });

      it('distinguishes unnamed features by ref', () => {
        const tags = { ref: '66' };
        assert.strictEqual(_l10n.displayName(tags), '66');
      });

      it('distinguishes unnamed features by network or cycle_network', () => {
        const tags1 = { network: 'SORTA', ref: '3X' };
        assert.strictEqual(_l10n.displayName(tags1), 'SORTA 3X');
        const tags2 = { network: 'ncn', cycle_network: 'US:US', ref: '76' };
        assert.strictEqual(_l10n.displayName(tags2), 'US:US 76');
      });

      it('distinguishes unnamed routes by direction', () => {
        const tags1 = { network: 'US:US', ref: '66', direction: 'west', route: 'road' };
        assert.strictEqual(_l10n.displayName(tags1), 'US:US 66 west');
        const tags2 = { network: 'Marguerite', ref: 'X', direction: 'anticlockwise', route: 'bus' };
        assert.strictEqual(_l10n.displayName(tags2), 'Marguerite X anticlockwise');
      });

      it('distinguishes unnamed routes by waypoints', () => {
        const tags1 = { network: 'SORTA', ref: '3X', from: 'Downtown', route: 'bus' };
        assert.strictEqual(_l10n.displayName(tags1), 'SORTA 3X');
        const tags2 = { network: 'SORTA', ref: '3X', to: 'Kings Island', route: 'bus' };
        assert.strictEqual(_l10n.displayName(tags2), 'SORTA 3X');
        const tags3 = {network: 'SORTA', ref: '3X', via: 'Montgomery', route: 'bus' };
        assert.strictEqual(_l10n.displayName(tags3), 'SORTA 3X');

        // Green Line: Old Ironsides => Winchester
        const tags4 = { network: 'VTA', ref: 'Green', from: 'Old Ironsides', to: 'Winchester', route: 'bus' };
        assert.strictEqual(_l10n.displayName(tags4), 'VTA Green from Old Ironsides to Winchester');

        // BART Yellow Line: Antioch => Pittsburg/Bay Point => SFO Airport => Millbrae
        const tags5 = { network: 'BART', ref: 'Yellow', from: 'Antioch', to: 'Millbrae', via: 'Pittsburg/Bay Point;San Francisco International Airport', route: 'subway' };
        assert.strictEqual(_l10n.displayName(tags5), 'BART Yellow from Antioch to Millbrae via Pittsburg/Bay Point;San Francisco International Airport');
      });
    });


    describe('displayLength', () => {
      it('gives a short length in centimeters or millimeters, a long one in kilometers', () => {
        assert.strictEqual(_l10n.displayLength(0, false), '0 m');
        assert.strictEqual(_l10n.displayLength(0.004, false), '4 mm');
        assert.strictEqual(_l10n.displayLength(0.0123, false), '1.23 cm');
        assert.strictEqual(_l10n.displayLength(0.5, false), '50 cm');
        assert.strictEqual(_l10n.displayLength(22.94, false), '22.94 m');
        assert.strictEqual(_l10n.displayLength(1234.5, false), '1.23 km');
      });

      it('gives a short length in inches, a long one in miles', () => {
        assert.strictEqual(_l10n.displayLength(0, true), '0 ft');
        assert.strictEqual(_l10n.displayLength(0.1, true), '3.94 in');
        assert.strictEqual(_l10n.displayLength(22.94, true), '75.26 ft');
        assert.strictEqual(_l10n.displayLength(2000, true), '1.24 mi');
      });

      it('shows no more than 2 digits after the decimal point', () => {
        assert.strictEqual(_l10n.displayLength(3.089 / 3.28084, true), '3.09 ft');   // not "3.089 ft", which reads like 3,089
        assert.strictEqual(_l10n.displayLength(456.789, false), '456.8 m');
      });
    });


    describe('displayArea', () => {
      it('shows no more than 2 digits after the decimal point', () => {
        assert.strictEqual(_l10n.displayArea(3.0891, false), '3.09 m²');
        assert.strictEqual(_l10n.displayArea(123.456, false), '123.5 m²');
      });
    });


    describe('displayShortDate', () => {
      it('returns a short date using current locale', () => {
        const s = _l10n.displayShortDate('2025-01-01T02:00:00Z');
        assert.strictEqual(s, 'Jan 1, 2025');
      });

      it('returns empty string for invalid inputs', () => {
        assert.strictEqual('', _l10n.displayShortDate());
        assert.strictEqual('', _l10n.displayShortDate({}));
        assert.strictEqual('', _l10n.displayShortDate([]));
        assert.strictEqual('', _l10n.displayShortDate(null));
        assert.strictEqual('', _l10n.displayShortDate(Infinity));
      });
    });


    describe('dmsMatcher', () => {
      it('parses D M SS format', () => {
        const result = _l10n.dmsMatcher('35 11 10.1 , 136 49 53.8');
        assert.closeTo(result[0],  35.18614, 0.00001);
        assert.closeTo(result[1], 136.83161, 0.00001);
      });
      it('parses D M SS format, with negative value', () => {
        const result = _l10n.dmsMatcher('-35 11 10.1 , -136 49 53.8');
        assert.closeTo(result[0],  -35.18614, 0.00001);
        assert.closeTo(result[1], -136.83161, 0.00001);
      });

      it('parses D MM format', () => {
        const result = _l10n.dmsMatcher('35 11.1683 , 136 49.8966');
        assert.closeTo(result[0],  35.18614, 0.00001);
        assert.closeTo(result[1], 136.83161, 0.00001);
      });
      it('parses D MM format, with negative value', () => {
        const result = _l10n.dmsMatcher('-35 11.1683 , -136 49.8966');
        assert.closeTo(result[0],  -35.18614, 0.00001);
        assert.closeTo(result[1], -136.83161, 0.00001);
      });

      it('handles invalid input', () => {
        const result = _l10n.dmsMatcher('!@#$');
        assert.isNull(result);
      });
    });

    describe('dmsCoordinatePair', () => {
      it('formats coordinate pair', () => {
        const result = _l10n.dmsCoordinatePair([90 + 0.5/3600, 45]);
        assert.strictEqual(result, '45°N, 90°0′1″E');
      });
      it('formats 0°', () => {
        const result = _l10n.dmsCoordinatePair([0, 0]);
        assert.strictEqual(result, '0°, 0°');
      });
      it('formats negative value', () => {
        const result = _l10n.dmsCoordinatePair([-179, -90]);
        assert.strictEqual(result, '90°S, 179°W');
      });
      it('formats 180° lng, should be E or W', () => {
        // The longitude at this line can be given as either east or west.
        const result = _l10n.dmsCoordinatePair([180, 0]);
        assert.oneOf(result, ['0°, 180°W', '0°, 180E°']);
      });
      it('formats value over 90°lat or 180°lng', () => {
        const result = _l10n.dmsCoordinatePair([181, 91]);
        assert.oneOf(result, ['90°N, 179°W']);
      });
    });
  });


  // `locale` and `rtl` override what Rapid picks automatically, and aren't rewritten.
  describe('pluralRule', () => {
    it('gives the plural form of a number in a locale, making the locale\'s rules once', () => {
      const l10n = new Rapid.LocalizationSystem(context);
      const PluralRules = Intl.PluralRules;
      let made = 0;
      Intl.PluralRules = function(locale) { made++; return new PluralRules(locale); };
      try {
        assert.strictEqual(l10n.pluralRule(1, 'en-US'), 'one');
        assert.strictEqual(l10n.pluralRule(2, 'en-US'), 'other');
        assert.strictEqual(l10n.pluralRule(2, 'pl'), 'few');
        assert.strictEqual(l10n.pluralRule(5, 'pl'), 'many');
        assert.strictEqual(made, 2, 'one for each locale');
      } finally {
        Intl.PluralRules = PluralRules;
      }
    });
  });


  describe('`rtl` in the url', () => {
    it('overrides the text direction without rewriting the url, until it goes away', () => {
      const urlParams = new Map([['rtl', ' TRUE ']]);
      const ctx = new Rapid.MockContext();
      ctx.systems = {
        urlhash: {
          getParam: k => urlParams.get(k),
          setParam: () => assert.fail('the url was written')
        }
      };
      const l10n = new Rapid.LocalizationSystem(ctx);
      l10n._currLocaleCode = 'en-US';

      l10n._hashChanged(new Map(urlParams), new Map());
      assert.strictEqual(l10n.textDirection, 'rtl');

      urlParams.delete('rtl');
      l10n._hashChanged(new Map(), new Map([['rtl', ' TRUE ']]));
      assert.strictEqual(l10n.textDirection, 'ltr');
    });
  });

});
