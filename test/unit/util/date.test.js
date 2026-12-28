import { describe, it } from 'bun:test';
import { assert } from 'chai';
import * as Rapid from '../../../modules/headless.js';


describe('utilDate', () => {
  it('passes dates through unaltered', () => {
    const val = new Date();
    const d = Rapid.utilDate(val);
    assert.strictEqual(val, d);
  });

  it('treats numbers as timestamps', () => {
    const d = Rapid.utilDate(1735696800000);
    assert.instanceOf(d, Date);
    assert.strictEqual(d.toISOString(), '2025-01-01T02:00:00.000Z');
  });

  it('accepts ISO strings without time', () => {
    const d = Rapid.utilDate('2025-01-01');
    assert.instanceOf(d, Date);
    assert.strictEqual(d.toISOString(), '2025-01-01T00:00:00.000Z');
  });

  it('accepts ISO strings with time', () => {
    const d = Rapid.utilDate('2025-01-01T02:00:00');  // Will append Z to treat as UTC
    assert.instanceOf(d, Date);
    assert.strictEqual(d.toISOString(), '2025-01-01T02:00:00.000Z');
  });

  it('accepts ISO strings with timezone Z', () => {
    const d = Rapid.utilDate('2025-01-01T02:00:00Z');  // Won't append a Z if already there
    assert.instanceOf(d, Date);
    assert.strictEqual(d.toISOString(), '2025-01-01T02:00:00.000Z');
  });

  it('accepts ISO strings with timezone', () => {
    const d = Rapid.utilDate('2024-12-31T22:00:00-04:00');  // Won't append a Z if timezone exists
    assert.instanceOf(d, Date);
    assert.strictEqual(d.toISOString(), '2025-01-01T02:00:00.000Z');
  });

  it('accepts non ISO strings', () => {
    const d = Rapid.utilDate('Dec 31, 2024 22:00:00 UTC-4');
    assert.instanceOf(d, Date);
    assert.strictEqual(d.toISOString(), '2025-01-01T02:00:00.000Z');
  });

  it('returns null for invalid inputs', () => {
    assert.isNull(Rapid.utilDate());
    assert.isNull(Rapid.utilDate({}));
    assert.isNull(Rapid.utilDate([]));
    assert.isNull(Rapid.utilDate(''));
    assert.isNull(Rapid.utilDate(null));
    assert.isNull(Rapid.utilDate(Infinity));
  });
});


describe('utilDateString', () => {
  it('returns a short ISO date', () => {
    const s = Rapid.utilDateString('2025-01-01T02:00:00Z');
    assert.strictEqual(s, '2025-01-01');
  });

  it('returns empty string for invalid inputs', () => {
    assert.strictEqual('', Rapid.utilDateString());
    assert.strictEqual('', Rapid.utilDateString({}));
    assert.strictEqual('', Rapid.utilDateString([]));
    assert.strictEqual('', Rapid.utilDateString(''));
    assert.strictEqual('', Rapid.utilDateString(null));
    assert.strictEqual('', Rapid.utilDateString(Infinity));
  });
});


describe('utilDateRange', () => {
  const YEAR = (first, last = first) => [first * 10000 + 101, last * 10000 + 1231];

  it('reads ISO dates of any precision', () => {
    assert.deepEqual(Rapid.utilDateRange('1939-09-01'), [19390901, 19390901]);
    assert.deepEqual(Rapid.utilDateRange('1964-10-1'), [19641001, 19641001]);
    assert.deepEqual(Rapid.utilDateRange('1939-09'), [19390901, 19390931]);
    assert.deepEqual(Rapid.utilDateRange('1939'), YEAR(1939));
    assert.deepEqual(Rapid.utilDateRange('897'), YEAR(897));
    assert.deepEqual(Rapid.utilDateRange('1939-09-01T12:00:00Z'), [19390901, 19390901]);
  });

  it('reads years before 1 CE, and keeps them in order', () => {
    assert.deepEqual(Rapid.utilDateRange('-0479'), YEAR(-479));
    assert.deepEqual(Rapid.utilDateRange('480 BC'), YEAR(-479));
    assert.deepEqual(Rapid.utilDateRange('1 BCE'), YEAR(0));
    assert.deepEqual(Rapid.utilDateRange('50 AD'), YEAR(50));
    const days = ['-4000', '-0044-03-15', '-0044-04', '0001', '1066-10-14', '1939'].map(s => Rapid.utilDateRange(s)[0]);
    assert.deepEqual([...days].sort((a, b) => a - b), days);
  });

  it('reads approximate dates as OSM has them', () => {
    const tests = {
      '~1855': YEAR(1855), '1973?': YEAR(1973), 'c.1973': YEAR(1973), 'circa 1973': YEAR(1973),
      '1860s': YEAR(1860, 1869), '~1940s': YEAR(1940, 1949), 'late 1920s': YEAR(1920, 1929), '1800s': YEAR(1800, 1809),
      'C18': YEAR(1700, 1799), 'mid C14': YEAR(1300, 1399), 'C9': YEAR(800, 899), 'mid C17..late C18': YEAR(1600, 1799),
      '1914..1918': YEAR(1914, 1918), '1943-1944': YEAR(1943, 1944), '1964;1880': YEAR(1880, 1964),
      '2008-08-08..2008-08-24': [20080808, 20080824]
    };
    for (const [text, expected] of Object.entries(tests)) {
      assert.deepEqual(Rapid.utilDateRange(text), expected, text);
    }
  });

  it('reads what is open on one side', () => {
    assert.deepEqual(Rapid.utilDateRange('before 2000'), [-Infinity, 20000101]);
    assert.deepEqual(Rapid.utilDateRange('after 1823'), [18230101, Infinity]);
    assert.deepEqual(Rapid.utilDateRange('/1950'), [-Infinity, 19501231]);
    assert.deepEqual(Rapid.utilDateRange('../1950'), [-Infinity, 19501231]);
    assert.deepEqual(Rapid.utilDateRange('1988/'), [19880101, Infinity]);
    assert.deepEqual(Rapid.utilDateRange('1988/..'), [19880101, Infinity]);
  });

  it('reads the EDTF that is used', () => {
    const tests = {
      '18XX': YEAR(1800, 1899), '199X': YEAR(1990, 1999), '1970~/1999~': YEAR(1970, 1999), '1973/199X': YEAR(1973, 1999),
      '[1968..2016]': YEAR(1968, 2016), '1985-XX': YEAR(1985), '990/1050': YEAR(990, 1050), '2022-05/2022-06': [20220501, 20220631]
    };
    for (const [text, expected] of Object.entries(tests)) {
      assert.deepEqual(Rapid.utilDateRange(text), expected, text);
    }
  });

  it('falls back to the year, if there is only one', () => {
    for (const text of ['July 1971', '27.10.1971', '27/10/1971', '1971/10/27', '1971年10月27日', '~1971-IV', '1971-13']) {
      assert.deepEqual(Rapid.utilDateRange(text), YEAR(1971), text);
    }
  });

  it('gives null for what it cannot read', () => {
    for (const text of [undefined, null, '', ' ', 'unknown', 'yes', '12', '..', '/', '1971 or maybe 1985', '19710412345']) {
      assert.isNull(Rapid.utilDateRange(text), text);
    }
  });
});
