import { describe, it } from 'bun:test';
import { assert } from 'chai';
import * as Rapid from '../../../../modules/headless.js';
import { packElements, packedBuffers, unpackElements } from '../../../../modules/data/parsers/packElements.ts';
import * as jsonSample from './OsmJSONParser.sample.js';
import * as xmlSample from './OsmXMLParser.sample.js';


// A worker packs the elements it parsed, and the main thread makes them again: they have to come
// out as the parser made them.
describe('packElements', () => {
  const jsonParser = new Rapid.OsmJSONParser();
  const xmlParser = new Rapid.OsmXMLParser();
  const isElement = d => ['node', 'way', 'relation'].includes(d.type);

  const cases = {
    'JSON': () => jsonParser.parse(jsonSample.mapJSON),
    'JSON, with visible and deleted elements': () => jsonParser.parse({
      elements: [jsonSample.n1visible, jsonSample.w1visible, jsonSample.r1visible, jsonSample.n1deleted, jsonSample.w1deleted, jsonSample.r1deleted]
    }),
    'XML': () => xmlParser.parse(xmlSample.mapXML),
    'XML, with visible elements': () => xmlParser.parse(xmlSample.mapXMLvisible)
  };

  for (const [name, parse] of Object.entries(cases)) {
    it(`makes the elements again as the parser made them (${name})`, () => {
      const parsed = parse().data;
      const packing = packElements(parsed);
      assert.isNotNull(packing);
      assert.deepEqual(packing.rest, parsed.filter(d => !isElement(d)));
      assert.deepEqual(unpackElements(packing.packed), parsed.filter(isElement));
    });
  }

  it('leaves out the elements the caller says to skip', () => {
    const parsed = jsonParser.parse(jsonSample.mapJSON).data;
    const { packed } = packElements(parsed);
    const unpacked = unpackElements(packed, id => id === 'n1' || id === 'w1');
    assert.deepEqual(unpacked, parsed.filter(isElement).filter(d => d.id !== 'n1' && d.id !== 'w1'));
  });

  it('packs nothing when an element has a prop it can\'t pack', () => {
    const element = { type: 'node', id: 'n1', visible: true, tags: {}, loc: [0, 0], extra: { nested: true } };
    assert.isNull(packElements([element]));
  });

  it('names the buffers to transfer', () => {
    const { packed } = packElements(jsonParser.parse(jsonSample.mapJSON).data);
    const buffers = packedBuffers(packed);
    assert.include(buffers, packed.locs.buffer);
    assert.include(buffers, packed.stringEnds.buffer);
    assert.isTrue(buffers.every(buffer => buffer instanceof ArrayBuffer));
  });
});
