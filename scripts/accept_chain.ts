import { chromium } from '@playwright/test';
import { useTape } from './tape.ts';
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs, styleText } from 'node:util';

//
// Accepts many new lines one after another, as a user does with the Rapid inspector, and reports what
// that did to the lines still waiting and to the ways that were made (see "Measured by accepting lines
// one after another" in `design/conflation-system.md`).
// It attaches to a Chrome started with `bun run start:chrome`, like `bun run cdp`.
//
//   bun run accept-chain                               Use what the tab has loaded, around the middle of the view
//   bun run accept-chain --map 17.5/44.62544/-123.09912   Go there first, and wait for its data (zoom/lat/lon)
//   bun run accept-chain --lines 350                   How many new lines to accept (default 350)
//   bun run accept-chain --order walk                  Only one order: `walk` or `shuffled` (default both)
//   bun run accept-chain --list                        Also list the lines behind each number
//   bun run accept-chain --out chain.json              Also save everything as JSON
//   bun run accept-chain --lines-from chain.json       Accept the lines that a run saved with --out, not the nearest ones
//   bun run accept-chain --fresh                       Reload the tab first
//   bun run accept-chain --tape ../albany.tape.json    Keep the OSM API's answers in a file, and answer from it
//   bun run accept-chain --ends conflation             The conflation joins the ends, not the almost junction validator
//                                                      (`ConflationSystem.endJoinsBy`, for this run only)
//
// Why: each line that's accepted becomes an OSM way, and conflation then matches the lines that are
// left against it. A network is made of lines that begin where another ends, so every accept is a
// chance to eat part of a neighbor, hide it, or join it in the wrong place. One line looks fine on
// its own; the damage only shows a few accepts later. Run this before and after a change to how
// lines are matched or joined, and compare the tables:
//
//   bun run accept-chain --map 17.5/44.62544/-123.09912 --out before.json
//   (change the code, `bun run build:js`, reload the tab)
//   bun run accept-chain --map 17.5/44.62544/-123.09912 --lines-from before.json
//
// `--lines-from` matters: which lines are entirely new depends on the build, and on how much the
// tab has loaded. Without it the second run can accept other lines, in another order, and the two
// tables can't be compared.
//
// The tab needs the datasets turned on, with conflation on for them (the script doesn't set that
// up: it tests the rules the tab has), and no edits of its own: the test's accepts are undone at
// the end, but making them empties the redo stack. Use the dev build (it needs `globalThis.Rapid`).
//
// What it does:
// 1. Takes the lines that are entirely new before anything is accepted (one new run, the whole
//    line), from every dataset with conflation on, nearest the middle of the view first.
// 2. Accepts them in two orders, each from a clean start:
//    - `walk`:     along the network, from each line to one that touches it, as someone working
//                  their way down a street does.
//    - `shuffled`: in a fixed random order, as someone picking lines here and there does.
// 3. When a line's turn comes, looks at what earlier accepts left of it:
//    - whole:    all of it is still offered
//    - eaten:    part of it is offered (the rest now matches a way made earlier)
//    - vanished: none of it is offered. Under 1 m is counted apart: this is where a dataset's
//                segments of a few centimeters go, and that's usually right.
//    Then it accepts what's offered, with its joins, exactly as the inspector does.
// 4. Looks at the ways that were made:
//    - added nothing:  an accept that made no way at all
//    - gone:           a way that an accept made, and a later accept removed
//    - doubled:        a way with two nodes in a row that another way also has in a row: a second
//                      way along the same segment
//    - loops:          a way with a node in it twice, from a line that isn't closed
//    - touching pairs: two lines that touch end to end in the source data, both accepted. Their
//                      ways should share a node there. `near` is connected within 12 m some other
//                      way (often two nodes in the same place), `apart` isn't connected.
//    - no way left:    a line that vanished or added nothing, with accepted lines at both its
//                      ends. `bridged` if those are connected to each other anyway, else a `gap`:
//                      a hole in what the user accepted.
// 5. Validates the edits, and counts the issues by kind: what the Issues pane would list under
//    "My Edits" after those accepts. A join that the validators disagree with shows up here
//    (ways that cross with no node, an end left a step short of a way, nodes too close together).
// 6. Undoes every accept. (They stay in the tab's redo stack until the next edit, or a reload.)
//
// The numbers to watch: `added nothing`, `gone`, `doubled`, `loops`, `apart` and `gap` should be 0. `whole` should
// go up and `eaten` and `vanished` down, but look at `--list` before trusting either direction:
// hiding a line can be right (it's a junction that OSM has as one node), and offering one can be wrong.
// The issues have no right number (a sidewalk that really stops short of a driveway is an "almost
// junction" in any build): compare them between builds, and read `--list` for the ones that a join
// made or should have prevented.
//

type Order = 'walk' | 'shuffled';

const { values } = parseArgs({
  args: process.argv.slice(2),
  options: {
    map:   { type: 'string' },
    lines: { type: 'string', default: '350' },
    order: { type: 'string' },
    list:  { type: 'boolean', default: false },
    out:   { type: 'string' },
    'lines-from': { type: 'string' },
    fresh: { type: 'boolean', default: false },
    tape:  { type: 'string' },
    ends:  { type: 'string' }
  }
});

function fail(message: string): never {
  console.error(styleText('redBright', message));
  process.exit(1);
}

const [zoom, lat, lon] = (values.map ?? '').split('/').map(Number);
if (values.map && ![zoom, lat, lon].every(Number.isFinite)) {
  fail(`Can't read --map ${values.map}: it's zoom/lat/lon, like the url's map parameter.`);
}
if (values.order && values.order !== 'walk' && values.order !== 'shuffled') {
  fail(`Unknown --order ${values.order}: it's walk or shuffled.`);
}
if (values.ends && values.ends !== 'conflation' && values.ends !== 'validator') {
  fail(`Unknown --ends ${values.ends}: it's conflation or validator.`);
}
const orders: Order[] = values.order ? [values.order as Order] : ['walk', 'shuffled'];
const numLines = Math.max(1, parseInt(values.lines, 10) || 350);

// The lines of an earlier run, by name, in the order it took them
let linesFrom: string[] | null = null;
if (values['lines-from']) {
  try {
    linesFrom = JSON.parse(readFileSync(values['lines-from'], 'utf8')).lineNames;
  } catch {
    linesFrom = null;
  }
  if (!Array.isArray(linesFrom) || !linesFrom.length) {
    fail(`Can't read the lines of ${values['lines-from']}: it should be a file that --out saved.`);
  }
}


const cdpURL = process.env.RAPID_CDP_URL || 'http://127.0.0.1:9222';
const browser = await chromium.connectOverCDP(cdpURL).catch(() =>
  fail(`No Chrome at ${cdpURL}. Start one with \`bun run start:chrome\`, or set RAPID_CDP_URL to another device's.`)
);

const pages = browser.contexts().flatMap(c => c.pages());
const page = pages.find(p => p.url().includes('index-dev.html') || p.url().includes('index.html')) ?? pages[0];
if (!page) fail('No open tab found.');

const tape = values.tape ? await useTape(page, values.tape) : null;
if (values.fresh) await page.reload();
await page.waitForFunction(() => (globalThis as any).rapidContext?.systems?.editor?.started, null, { timeout: 120000 });


// Runs in the page. It's sent there as source, so it can't use anything from this file.
async function acceptChain(args: { loc: [number, number] | null, zoom: number, numLines: number, lineNames: string[] | null, orders: Order[], ends: string | null }) {
  const Rapid = (globalThis as any).Rapid;
  const context = (globalThis as any).rapidContext;
  const conflation = context.systems.conflation;
  const editor = context.systems.editor;
  const gfx = context.systems.gfx;
  const map = context.systems.map;
  const network = context.systems.network;
  const rapid = context.systems.rapid;
  const scheduler = context.systems.scheduler;
  const spatial = context.systems.spatial;
  const validator = context.systems.validator;
  const osm = context.services.osm;

  if (!Rapid?.actionRapidAcceptFeature) return { error: 'This needs the dev build (index-dev.html), which has `globalThis.Rapid`.' };
  if (!conflation) return { error: 'This build has no ConflationSystem.' };
  if (editor.index > 0) return { error: 'The tab has edits. Save or undo them first: the test makes edits of its own and undoes them.' };

  const sdk = Rapid.sdk;
  const SNAP = 1e-9;        // two line ends this close (world units) are the same point
  const NEAR_METERS = 12;   // two ways connected within this distance along the network are "near"

  // Go there, and wait until nothing has been loading for a full second (up to two minutes).
  const sleep = (ms: number) => new Promise(resolve => { setTimeout(resolve, ms); });
  const isIdle = () => !network.numInflight && !network.numQueued && !scheduler.numPending && !osm?.getRateLimit() && !gfx.pending;
  if (args.loc) {
    await map.setMapParamsAsync(args.loc, args.zoom, 0, 0);
  }
  const loadStart = performance.now();
  let idleSince: number | null = null;
  while (performance.now() - loadStart < 120000) {
    await sleep(100);
    if (!isIdle()) {
      idleSince = null;
    } else {
      idleSince ??= performance.now();
      if (performance.now() - idleSince > 1000) break;
    }
  }

  // Who joins the ends of a line, for this run (put back at the end: see `ConflationSystem.endJoinsBy`).
  // Which lines are entirely new depends on it, so it's set before they're listed.
  const endJoinsBefore = conflation.endJoinsBy;
  if (args.ends) conflation.endJoinsBy = args.ends;
  const failWith = (error: string) => {
    conflation.endJoinsBy = endJoinsBefore;
    return { error: error };
  };

  interface Line {
    ds: any;               // its dataset
    datum: any;            // its data
    name: string;          // for the lists
    meters: number;
    ends: [number[], number[]];   // world coordinates
    isClosed: boolean;
    metersPerWorld: number;
    fromCenter: number;
    wayIDs: string[];      // the ways made from it, this round
    joins: string;         // what it joined when it was accepted, this round
  }

  // 1. The lines that are entirely new, nearest the middle of the view first.
  const center = sdk.projWgs84ToWorld(context.viewport.centerLoc());
  const datasets = [...rapid.datasets.values()].filter((ds: any) => rapid.enabledDatasetIDs.has(ds.id) && conflation.isEnabled(ds));
  if (!datasets.length) return failWith('No dataset in this tab is turned on with conflation on.');

  let numLoaded = 0;
  const pool: Line[] = [];
  for (const ds of datasets) {
    for (const datum of new Set<any>(spatial.getAllItems(ds.spatialID))) {
      const part = datum.geoms?.parts?.[0];
      if (part?.type !== 'LineString') continue;
      const result = conflation.getResult(ds, datum);
      if (!result?.runs || result.status === 'unknown') continue;
      numLoaded++;

      const run = result.runs[0];
      const isNew = result.runs.length === 1 && run.status === 'unmatched' && run.range[0] === 0 && run.range[1] === 1;
      if (!isNew) continue;

      const coords = part.world.outer;
      const metersPerWorld = 1 / Rapid.geoMetersToWorld(1, part.orig.extent.center()[1]);
      pool.push({
        ds: ds,
        datum: datum,
        name: `${ds.id}:${datum.id}`,
        meters: Rapid.geomLineDistances(coords).at(-1) * metersPerWorld,
        ends: [coords[0], coords.at(-1)],
        isClosed: sdk.vecEqual(coords[0], coords.at(-1), SNAP),
        metersPerWorld: metersPerWorld,
        fromCenter: sdk.vecLength(part.world.extent.center(), center),
        wayIDs: [],
        joins: ''
      });
    }
  }
  pool.sort((a, b) => a.fromCenter - b.fromCenter);

  // The nearest ones, or the ones an earlier run took (those of them that are entirely new here too).
  let lines = pool.slice(0, args.numLines);
  let leftOut: string[] = [];
  if (args.lineNames) {
    const byName = new Map(pool.map(line => [line.name, line]));
    lines = args.lineNames.map(name => byName.get(name)).filter((line): line is Line => !!line);
    leftOut = args.lineNames.filter(name => !byName.has(name));
  }
  if (!lines.length) return failWith('None of those lines is loaded and entirely new in this tab.');
  const touches = (a: Line, b: Line) => a.ends.some(p => b.ends.some(q => sdk.vecEqual(p, q, SNAP)));

  // 2. The two orders.
  const orderOf = (order: Order): Line[] => {
    if (order === 'walk') {   // from each line to one that touches it; where there's none, the nearest line left
      const walk: Line[] = [];
      const left = new Set(lines);
      let frontier: Line[] = [];
      while (left.size) {
        frontier = frontier.filter(line => left.has(line));
        const next = frontier.shift() ?? [...left][0];
        left.delete(next);
        walk.push(next);
        frontier.unshift(...[...left].filter(other => touches(next, other)));
      }
      return walk;
    }

    // shuffled: the same order every time, so two builds can be compared
    let seed = 42;
    const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const shuffled = [...lines];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    return shuffled;
  };

  const describe = (line: Line) => `${line.name} ${line.meters.toFixed(1)} m`;

  const run = async (order: Order) => {
    const sequence = orderOf(order);
    const made = new Map<string, Line>();   // by the ID of a way made this round
    const out = {
      order: order,
      lines: sequence.length,
      whole: 0,
      eaten: [] as string[],
      vanished: [] as string[],        // 1 m and up
      vanishedShort: [] as string[],   // under 1 m
      addedNothing: [] as string[],
      gone: [] as string[],
      doubled: [] as string[],
      loops: [] as string[],
      pairs: 0,
      sameNode: 0,
      near: [] as string[],
      apart: [] as string[],
      bridged: 0,
      gaps: [] as string[],
      issues: {} as Record<string, number>,     // by kind
      issueList: [] as string[]
    };
    for (const line of sequence) {
      line.wayIDs = [];
      line.joins = '';
    }

    let numAccepts = 0;
    try {
      for (const line of sequence) {
        // 3. What's left of it?
        const result = conflation.getResult(line.ds, line.datum);
        const newRuns = (result?.runs ?? []).filter((r: any) => r.status === 'unmatched');
        const offered = newRuns.reduce((sum: number, r: any) => sum + (r.range[1] - r.range[0]), 0);
        const samples = (result?.boxes ?? []).map((b: any) => (b.absorbed ? 'y' : b.status[0])).join('');
        const matchedTo = [...new Set<string>((result?.boxes ?? []).flatMap((b: any) => b.wayIDs ?? []))]
          .map(wayID => made.get(wayID)?.name ?? wayID).join(', ');

        if (offered <= 0) {
          (line.meters < 1 ? out.vanishedShort : out.vanished).push(`${describe(line)}, samples ${samples}, matched ${matchedTo}`);
        } else if (offered < 0.999) {
          out.eaten.push(`${describe(line)}, lost ${((1 - offered) * line.meters).toFixed(1)} m, matched ${matchedTo}`);
        } else {
          out.whole++;
        }

        // ..then accept what's offered, as the inspector does.
        for (const newRun of newRuns) {
          const graph = editor.staging.graph;
          const datum = newRun.datum ?? line.datum;
          const joins = conflation.getJoins(line.ds, datum);
          const joinName = (join: any) => {
            if (!join) return 'nothing';
            const owner = made.get(join.wayID)?.name ?? join.wayID;
            const isJunction = join.nodeID && graph.parentWays(graph.entity(join.nodeID)).length > 1;
            return `${join.nodeID ?? 'a new node'}${isJunction ? ' (junction)' : ''} on ${owner}`;
          };
          line.joins = `start joins ${joinName(joins?.start)}, end joins ${joinName(joins?.end)}`;

          const action = Rapid.actionRapidAcceptFeature(datum, joins);
          editor.perform(action);
          editor.commit({
            type: 'rapid_accept_feature',
            stringID: 'rapid_inspector.option_accept.annotation',
            acceptIDs: [...action.getAcceptedIDs()],
            selectionAfter: [action.getNewID()],
            sources: { data: [line.ds.id] }
          });
          numAccepts++;

          // 4. What did it make?
          const way = editor.staging.graph.hasEntity(action.getNewID());
          if (!way) {
            out.addedNothing.push(`${describe(line)}: ${line.joins}`);
            continue;
          }
          made.set(way.id, line);
          line.wayIDs.push(way.id);
          if (!line.isClosed && new Set(way.nodes).size < way.nodes.length) {
            out.loops.push(`${describe(line)}: ${line.joins}`);
          }
          const after = editor.staging.graph;
          for (let i = 1; i < way.nodes.length; i++) {
            const other = after.parentWays(after.entity(way.nodes[i]))
              .find((w: any) => w.id !== way.id && w.isAdjacent(way.nodes[i - 1], way.nodes[i]));
            if (!other) continue;
            out.doubled.push(`${describe(line)}: ${way.nodes[i - 1]} to ${way.nodes[i]} is in ${made.get(other.id)?.name ?? other.id} too (${line.joins})`);
            break;
          }

          // Did it remove a way that an earlier accept made?
          for (const [wayID, owner] of made) {
            if (editor.staging.graph.hasEntity(wayID)) continue;
            out.gone.push(`${describe(owner)}: its way ${wayID} was removed by accepting ${describe(line)} (${line.joins})`);
            made.delete(wayID);    // (deleting from a Map while iterating over it is safe)
            owner.wayIDs = owner.wayIDs.filter(id => id !== wayID);
          }
        }
      }

      // Lines that touch end to end in the source data: are their ways connected there?
      const graph = editor.staging.graph;
      const worldOf = (nodeID: string) => sdk.projWgs84ToWorld(graph.entity(nodeID).loc);

      const nearestNode = (line: Line, point: number[]): string => {
        let best = '';
        let bestDistance = Infinity;
        for (const wayID of line.wayIDs) {
          for (const nodeID of graph.entity(wayID).nodes) {
            const distance = sdk.vecLength(worldOf(nodeID), point);
            if (distance < bestDistance) {
              bestDistance = distance;
              best = nodeID;
            }
          }
        }
        return best;
      };

      // Whether one node can be reached from another along ways, within `maxMeters`.
      const isConnected = (from: string, to: string, maxMeters: number, metersPerWorld: number): boolean => {
        const reached = new Map<string, number>([[from, 0]]);
        const queue = [from];
        while (queue.length) {
          queue.sort((a, b) => reached.get(a)! - reached.get(b)!);
          const nodeID = queue.shift()!;
          if (nodeID === to) return true;
          for (const way of graph.parentWays(graph.entity(nodeID))) {
            const i = way.nodes.indexOf(nodeID);
            for (const nextID of [way.nodes[i - 1], way.nodes[i + 1]]) {
              if (!nextID) continue;
              const meters = reached.get(nodeID)! + sdk.vecLength(worldOf(nodeID), worldOf(nextID)) * metersPerWorld;
              if (meters <= maxMeters && meters < (reached.get(nextID) ?? Infinity)) {
                reached.set(nextID, meters);
                queue.push(nextID);
              }
            }
          }
        }
        return false;
      };

      const accepted = sequence.filter(line => line.wayIDs.length);
      for (let i = 0; i < accepted.length; i++) {
        for (let j = i + 1; j < accepted.length; j++) {
          const a = accepted[i];
          const b = accepted[j];
          for (const point of a.ends) {
            if (!b.ends.some(q => sdk.vecEqual(point, q, SNAP))) continue;
            out.pairs++;
            const nodeA = nearestNode(a, point);
            const nodeB = nearestNode(b, point);
            const between = `${(sdk.vecLength(worldOf(nodeA), worldOf(nodeB)) * a.metersPerWorld).toFixed(2)} m between ${nodeA} and ${nodeB}`;
            if (nodeA === nodeB) {
              out.sameNode++;
            } else if (isConnected(nodeA, nodeB, NEAR_METERS, a.metersPerWorld)) {
              out.near.push(`${describe(a)} | ${describe(b)}: ${between}\n      ${a.joins}\n      ${b.joins}`);
            } else {
              out.apart.push(`${describe(a)} | ${describe(b)}: ${between}\n      ${a.joins}\n      ${b.joins}`);
            }
          }
        }
      }

      // A line that left no way, with accepted lines at both its ends: are those connected anyway?
      for (const line of sequence) {
        if (line.wayIDs.length) continue;
        const sides = line.ends.map(point => accepted.filter(other => other.ends.some(q => sdk.vecEqual(point, q, SNAP))));
        if (!sides[0].length || !sides[1].length) continue;

        const maxMeters = line.meters * 1.5 + 6;
        const isBridged = sides[0].some(a => sides[1].some(b => {
          if (a === b) return false;
          const nodeA = nearestNode(a, line.ends[0]);
          const nodeB = nearestNode(b, line.ends[1]);
          return nodeA === nodeB || isConnected(nodeA, nodeB, maxMeters, line.metersPerWorld);
        }));
        if (isBridged) {
          out.bridged++;
        } else {
          out.gaps.push(describe(line));
        }
      }

      // 5. What would the Issues pane say about these edits?
      // (Validation runs in idle time, and starts again if the edits went on while it ran: wait
      // until it has nothing left to do, and the count has stopped changing.)
      const editedIssues = () => validator.getIssues({ what: 'edited', where: 'all' });
      let numIssues = -1;
      for (let i = 0; i < 600; i++) {
        await validator.validateAsync();
        await sleep(100);
        const count = editedIssues().length;
        if (!scheduler.numPending && count === numIssues) break;
        numIssues = count;
      }
      const nameOf = (entityID: string) => made.get(entityID)?.name ?? entityID;
      for (const issue of editedIssues()) {
        const kind = issue.subtype ? `${issue.type} (${issue.subtype})` : issue.type;
        out.issues[kind] = (out.issues[kind] ?? 0) + 1;
        const [lon, lat] = issue.loc ?? [];
        const where = Number.isFinite(lat) ? ` @ ${lat.toFixed(5)}/${lon.toFixed(5)}` : '';
        out.issueList.push(`${kind}: ${(issue.entityIds ?? []).map(nameOf).join(', ')}${where}`);
      }
      out.issueList.sort();

    } finally {
      // 6. Put everything back.
      for (let i = 0; i < numAccepts; i++) editor.undo();
    }
    return out;
  };

  const rounds: Awaited<ReturnType<typeof run>>[] = [];
  try {
    for (const order of args.orders) {
      rounds.push(await run(order));
    }
  } finally {
    conflation.endJoinsBy = endJoinsBefore;
  }

  const [lon, lat] = context.viewport.centerLoc();
  return {
    center: [+lat.toFixed(5), +lon.toFixed(5)],
    datasets: datasets.map((ds: any) => ds.id),
    autoConnect: !!rapid.isPoweruserFeatureEnabled?.('autoConnect'),
    ends: args.ends ?? endJoinsBefore,
    loaded: numLoaded,
    entirelyNew: pool.length,
    lineNames: lines.map(line => line.name),
    leftOut: leftOut,
    meters: Math.round(lines.reduce((sum, line) => sum + line.meters, 0)),
    rounds: rounds
  };
}


let result: Awaited<ReturnType<typeof acceptChain>>;
try {
  result = await page.evaluate(acceptChain, {
    loc: values.map ? [lon, lat] as [number, number] : null,
    zoom: zoom,
    numLines: numLines,
    lineNames: linesFrom,
    orders: orders,
    ends: values.ends ?? null
  });
} finally {
  if (tape) {
    tape.save();
    console.log(`Tape ${values.tape}: ${tape.replayed} map requests answered from it, ${tape.recorded} added to it.`);
  }
  // Disconnect, without closing the developer's browser.
  await browser.close().catch(() => {});
}

if (result.error !== undefined) {
  fail(result.error);
} else {
  const rounds = result.rounds;
  console.log(`Around ${result.center.join(', ')}: ${result.loaded} lines loaded (${result.datasets.join(', ')}), ${result.entirelyNew} entirely new.`);
  const which = values['lines-from'] ? `${rounds[0].lines} lines of ${values['lines-from']}` : `nearest ${rounds[0].lines}`;
  console.log(`Accepting the ${which} (${result.meters.toLocaleString('en')} m), one after another:`);
  if (result.autoConnect) {
    console.log(styleText('yellow', 'The poweruser autoconnect is on in this tab: each accept also runs it.'));
  }
  if (result.ends === 'conflation') {
    console.log(styleText('yellow', 'The conflation joins the ends of each line, not the almost junction validator.'));
  }
  if (result.leftOut.length) {
    console.log(styleText('yellow', `${result.leftOut.length} more of that file's lines aren't loaded, or aren't entirely new in this tab, and were left out. See --list.`));
  }
  console.log('');

  const cols: [string, number][] = [
    ['order', 9], ['whole', 6], ['eaten', 6], ['vanished', 9], ['under 1 m', 10], ['added nothing', 14], ['gone', 5], ['doubled', 8], ['loops', 6],
    ['pairs', 6], ['same node', 10], ['near', 5], ['apart', 6], ['bridged', 8], ['gap', 4]
  ];
  const row = (vals: (string | number)[]) =>
    vals.map((v, i) => String(v)[i === 0 ? 'padEnd' : 'padStart'](cols[i][1])).join(' ');
  console.log(styleText('bold', row(cols.map(c => c[0]))));
  for (const r of rounds) {
    console.log(row([
      r.order, r.whole, r.eaten.length, r.vanished.length, r.vanishedShort.length, r.addedNothing.length, r.gone.length, r.doubled.length, r.loops.length,
      r.pairs, r.sameNode, r.near.length, r.apart.length, r.bridged, r.gaps.length
    ]));
  }

  const numBad = rounds.reduce((sum, r) => sum + r.addedNothing.length + r.gone.length + r.doubled.length + r.loops.length + r.apart.length + r.gaps.length, 0);
  if (numBad) {
    console.log(styleText('redBright', '\n`added nothing`, `gone`, `doubled`, `loops`, `apart` and `gap` should all be 0. See --list.'));
  }

  // The issues that the edits leave, by kind
  const kinds = [...new Set(rounds.flatMap(r => Object.keys(r.issues)))].sort();
  console.log(styleText('bold', `\n${'issues after'.padEnd(46)} ${rounds.map(r => r.order.padStart(9)).join(' ')}`));
  for (const kind of kinds) {
    console.log(`${kind.padEnd(46)} ${rounds.map(r => String(r.issues[kind] ?? 0).padStart(9)).join(' ')}`);
  }
  console.log(`${'all'.padEnd(46)} ${rounds.map(r => String(r.issueList.length).padStart(9)).join(' ')}`);

  if (values.list) {
    if (result.leftOut.length) {
      console.log(styleText('bold', '\nleft out'));
      for (const name of result.leftOut) console.log(`    ${name}`);
    }
    for (const r of rounds) {
      console.log(styleText('bold', `\n${r.order}`));
      const lists: [string, string[]][] = [
        ['eaten', r.eaten], ['vanished', r.vanished], ['vanished, under 1 m', r.vanishedShort], ['added nothing', r.addedNothing],
        ['gone', r.gone], ['doubled', r.doubled], ['loops', r.loops], ['near', r.near], ['apart', r.apart], ['gap', r.gaps],
        ['issues', r.issueList]
      ];
      for (const [title, items] of lists) {
        if (!items.length) continue;
        console.log(`  ${title}:`);
        for (const item of items) console.log(`    ${item}`);
      }
    }
  }

  if (values.out) {
    writeFileSync(values.out, JSON.stringify({ date: new Date().toISOString(), ...result }, null, 2));
    console.log(`\nSaved ${values.out}`);
  }
}
