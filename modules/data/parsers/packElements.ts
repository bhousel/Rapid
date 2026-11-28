import type { ParsedData, ParsedElement, ParsedNode, ParsedRelation, ParsedWay } from './types.ts';


/**
 * Parsed OSM elements (nodes, ways and relations) packed into a few arrays and one string, to
 * send from a worker to the main thread.
 *
 * A message from a worker is copied, and the main thread rebuilds every object in it: for a tile of
 * thousands of elements that's a node's props, its `loc` and its `tags` each, and it took a glide
 * on a Surface Pro 4 215 to 250 ms. Packed, the message is a few typed arrays (transferred, not
 * copied) and one string, and the main thread makes the objects itself, several times faster.
 *
 * Every string (ids, keys, values, users, timestamps) is in `strings` once, and the arrays refer to
 * it by number. Each element's `tags`, other props, way nodes and relation members are runs in the
 * arrays for them, which end where the `…Ends` arrays say.
 */
export interface PackedElements {
  /** Every string, one after the other */
  strings: string;
  /** Where each string in `strings` ends (it starts where the one before it ends) */
  stringEnds: Uint32Array;
  /** Each element's type: 0 node, 1 way, 2 relation */
  types: Uint8Array;
  /** Each element's id (a string's number) */
  ids: Uint32Array;
  /** Each node's location, `[lon, lat]`, in the order of the nodes */
  locs: Float64Array;
  /** Where each element's tags end in `tags` (in pairs) */
  tagEnds: Uint32Array;
  /** Tags, as pairs of a key's and a value's string numbers */
  tags: Uint32Array;
  /** Where each element's other props end in `propKeys` */
  propEnds: Uint32Array;
  /** The other props' keys (string numbers) */
  propKeys: Uint32Array;
  /** What each of their values is: 0 a string, 1 a number, 2 `true`, 3 `false`, 4 a `Date` (a timestamp) */
  propKinds: Uint8Array;
  /** Their values: a string's number, the number, or the date's time */
  propValues: Float64Array;
  /** Where each way's nodes end in `nodes`, in the order of the ways */
  nodeEnds: Uint32Array;
  /** Ways' nodes (string numbers of their ids) */
  nodes: Uint32Array;
  /** Where each relation's members end in `members` (in threes), in the order of the relations */
  memberEnds: Uint32Array;
  /** Relations' members, as threes of string numbers: id, type, role */
  members: Uint32Array;
}

/** The props of an element that aren't "other props" */
const OWN_KEYS = new Set<string>(['type', 'id', 'tags', 'loc', 'nodes', 'members']);
const TYPES = ['node', 'way', 'relation'];


/**
 * Packs the OSM elements among parsed data (see `PackedElements`).
 * @param data - What a parser found
 * @return The elements packed, and the rest of the data as it was; or `null` if some element
 *   has a prop that isn't a string, a number, a boolean or a date, or a node has no location (the data
 *   is sent as it is then)
 */
export function packElements(data: ParsedData[]): { packed: PackedElements, rest: ParsedData[] } | null {
  const strings: string[] = [];
  const stringIDs = new Map<string, number>();
  const str = (s: string): number => {
    let i = stringIDs.get(s);
    if (i === undefined) {
      i = strings.length;
      strings.push(s);
      stringIDs.set(s, i);
    }
    return i;
  };

  const rest: ParsedData[] = [];
  const types: number[] = [];
  const ids: number[] = [];
  const locs: number[] = [];
  const tagEnds: number[] = [];
  const tags: number[] = [];
  const propEnds: number[] = [];
  const propKeys: number[] = [];
  const propKinds: number[] = [];
  const propValues: number[] = [];
  const nodeEnds: number[] = [];
  const nodes: number[] = [];
  const memberEnds: number[] = [];
  const members: number[] = [];

  for (const d of data) {
    const type = TYPES.indexOf(d.type);
    if (type === -1) {
      rest.push(d);
      continue;
    }
    const element = d as ParsedElement;
    types.push(type);
    ids.push(str(element.id));

    for (const [k, v] of Object.entries(element.tags ?? {})) {
      if (typeof v !== 'string') return null;
      tags.push(str(k), str(v));
    }
    tagEnds.push(tags.length >> 1);

    for (const [k, v] of Object.entries(element)) {
      if (OWN_KEYS.has(k) || v === undefined) continue;
      propKeys.push(str(k));
      if (typeof v === 'string') {
        propKinds.push(0);
        propValues.push(str(v));
      } else if (typeof v === 'number') {
        propKinds.push(1);
        propValues.push(v);
      } else if (typeof v === 'boolean') {
        propKinds.push(v ? 2 : 3);
        propValues.push(0);
      } else if (v instanceof Date) {
        propKinds.push(4);
        propValues.push(v.getTime());
      } else {
        return null;
      }
    }
    propEnds.push(propKeys.length);

    if (type === 0) {
      const loc = (element as ParsedNode).loc;
      if (typeof loc?.[0] !== 'number' || typeof loc[1] !== 'number') return null;
      locs.push(loc[0], loc[1]);
    } else if (type === 1) {
      for (const nodeID of (element as ParsedWay).nodes) {
        nodes.push(str(nodeID));
      }
      nodeEnds.push(nodes.length);
    } else {
      for (const member of (element as ParsedRelation).members) {
        members.push(str(member.id), str(member.type), str(member.role));
      }
      memberEnds.push(members.length / 3);
    }
  }

  const stringEnds = new Uint32Array(strings.length);
  let end = 0;
  for (let i = 0; i < strings.length; i++) {
    end += strings[i].length;
    stringEnds[i] = end;
  }

  const packed: PackedElements = {
    strings: strings.join(''),
    stringEnds: stringEnds,
    types: Uint8Array.from(types),
    ids: Uint32Array.from(ids),
    locs: Float64Array.from(locs),
    tagEnds: Uint32Array.from(tagEnds),
    tags: Uint32Array.from(tags),
    propEnds: Uint32Array.from(propEnds),
    propKeys: Uint32Array.from(propKeys),
    propKinds: Uint8Array.from(propKinds),
    propValues: Float64Array.from(propValues),
    nodeEnds: Uint32Array.from(nodeEnds),
    nodes: Uint32Array.from(nodes),
    memberEnds: Uint32Array.from(memberEnds),
    members: Uint32Array.from(members)
  };
  return { packed: packed, rest: rest };
}


/**
 * The buffers of packed elements, to transfer them to another thread instead of copying them.
 * @param packed - The packed elements
 * @return Their arrays' buffers
 */
export function packedBuffers(packed: PackedElements): ArrayBuffer[] {
  const buffers: ArrayBuffer[] = [];
  for (const value of Object.values(packed)) {
    if (ArrayBuffer.isView(value)) buffers.push(value.buffer as ArrayBuffer);
  }
  return buffers;
}


/**
 * Makes the parsed elements again from packed ones (see `PackedElements`): the same props a
 * parser makes, in fresh objects.
 * @param packed - The packed elements
 * @param skip - Elements to leave out, by id (e.g. those the caller has already)
 * @return The elements
 */
export function unpackElements(packed: PackedElements, skip?: (id: string) => boolean): ParsedElement[] {
  const { stringEnds, types, ids, locs, tagEnds, tags, propEnds, propKeys, propKinds, propValues,
    nodeEnds, nodes, memberEnds, members } = packed;
  const all = packed.strings;
  const strings = new Array<string>(stringEnds.length);
  let start = 0;
  for (let i = 0; i < stringEnds.length; i++) {
    strings[i] = all.slice(start, stringEnds[i]);
    start = stringEnds[i];
  }

  const result: ParsedElement[] = [];
  let tag = 0, prop = 0, node = 0, way = 0, nodeRef = 0, relation = 0, member = 0;
  for (let i = 0; i < types.length; i++) {
    const type = types[i];
    const id = strings[ids[i]];
    const tagEnd = tagEnds[i];
    const propEnd = propEnds[i];
    const nodeEnd = (type === 1) ? nodeEnds[way++] : 0;
    const memberEnd = (type === 2) ? memberEnds[relation++] : 0;

    if (skip?.(id)) {    // (move past its parts all the same)
      tag = tagEnd;
      prop = propEnd;
      if (type === 0) node++;
      else if (type === 1) nodeRef = nodeEnd;
      else member = memberEnd;
      continue;
    }

    const elementTags: Record<string, string> = {};
    for (; tag < tagEnd; tag++) {
      elementTags[strings[tags[tag * 2]]] = strings[tags[tag * 2 + 1]];
    }

    const props: Record<string, unknown> = { type: TYPES[type], id: id, tags: elementTags };
    for (; prop < propEnd; prop++) {
      const kind = propKinds[prop];
      const value = propValues[prop];
      props[strings[propKeys[prop]]] = (kind === 0) ? strings[value] : (kind === 1) ? value : (kind === 4) ? new Date(value) : (kind === 2);
    }

    if (type === 0) {
      props.loc = [locs[node * 2], locs[node * 2 + 1]];
      node++;
    } else if (type === 1) {
      const wayNodes = new Array<string>(nodeEnd - nodeRef);
      for (let n = 0; nodeRef < nodeEnd; nodeRef++, n++) {
        wayNodes[n] = strings[nodes[nodeRef]];
      }
      props.nodes = wayNodes;
    } else {
      const relationMembers = new Array<{ id: string, type: string, role: string }>(memberEnd - member);
      for (let n = 0; member < memberEnd; member++, n++) {
        relationMembers[n] = { id: strings[members[member * 3]], type: strings[members[member * 3 + 1]], role: strings[members[member * 3 + 2]] };
      }
      props.members = relationMembers;
    }
    result.push(props as unknown as ParsedElement);
  }
  return result;
}
