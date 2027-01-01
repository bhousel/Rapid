import { describe, expect, it } from 'bun:test';
import * as util from '../../../modules/util/index.ts';


describe('utilObjectOmit', () => {
  it('omits keys', () => {
    const t = { a: 1, b: 2 };
    expect(util.utilObjectOmit(t, [])).toEqual({ a: 1, b: 2 });
    expect(util.utilObjectOmit(t, ['a'])).toEqual({ b: 2 });
    expect(util.utilObjectOmit(t, ['a', 'b'])).toEqual({});
  });
});


describe('utilObjectClone', () => {
  it('copies plain data as structuredClone does, and shares nothing with it', () => {
    const data = {
      id: 'amenity/bank', tags: { amenity: 'bank' }, geometry: ['point', 'area'], matchScore: 1,
      none: null, missing: undefined, nested: [{ a: [1, 2, { b: 'c' }] }], empty: {}, list: []
    };
    const copy = util.utilObjectClone(data);
    expect(copy).toEqual(structuredClone(data));
    expect(Object.keys(copy)).toEqual(Object.keys(data));
    expect(copy).not.toBe(data);
    expect(copy.tags).not.toBe(data.tags);
    expect(copy.geometry).not.toBe(data.geometry);
    expect(copy.nested[0].a[2]).not.toBe(data.nested[0].a[2]);
  });

  it('returns what is not an object as it is', () => {
    for (const value of [null, undefined, 0, NaN, '', 'text', true]) {
      expect(util.utilObjectClone(value)).toBe(value);
    }
  });

  it('leaves what is not plain data to structuredClone', () => {
    const date = new Date(0);
    const copy = util.utilObjectClone({ when: date, where: new Map([['a', 1]]) });
    expect(copy.when).toEqual(date);
    expect(copy.when).not.toBe(date);
    expect(copy.where.get('a')).toBe(1);
    expect(() => util.utilObjectClone({ fn: () => 1 })).toThrow();
  });
});
