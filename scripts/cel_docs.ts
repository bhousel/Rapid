import { Environment } from '@marcbachmann/cel-js';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { $ } from 'bun';
import { styleText } from 'node:util';


// This script gathers the documentation of CEL's functions, macros and operators from
// cel.dev's API reference, in each language that cel.dev translates it into, and writes it to
//  ./data/cel/<locale>.json
//
// It keeps only what the version of cel-js (the CEL library in Rapid) installed can do, so the docs
// match the CEL that Rapid ships. Run it after upgrading `@marcbachmann/cel-js`: `bun run cel-docs`.
// The docs are licensed CC BY 4.0, so wherever Rapid shows them, it credits cel.dev and links to it.
//
// cel.dev has no API: this reads the page's HTML. Every row of its tables is a function (or a
// macro, or an operator): its name, then a description, `Signatures:` and `Examples:`. The code
// (`<code translate="no">`) is the same in every language, so each translated row is matched to
// the English row with the same code; if cel.dev changes its page, this fails here, and not in Rapid.

const SOURCE = 'https://cel.dev/reference/api-reference';
const LICENSE = 'CC BY 4.0, https://creativecommons.org/licenses/by/4.0/';

// cel.dev's language codes that are Rapid's under another name (the others are the same)
const LOCALES: Record<string, string> = {
  'es-419': 'es',
  'zh-Hans': 'zh-CN',
  'zh-Hant': 'zh-TW'
};

// The sections of the page that hold functions; everything after them is about the runtimes
const LAST_SECTION = '5_advanced_features';


/** A function's documentation, as it's written to the file (inline Markdown: `code`, **bold**, [links](url)) */
interface CelDoc {
  /** The section of the page it's in (its heading's id), see `_groups` */
  group: string;
  /** Its heading in the table: `list.map(var, transform)`, or the name of an operator */
  title: string;
  description: string;
  /** One per line */
  signatures: string;
  /** One per line */
  examples: string;
}

/** A row of a table, as it's read from the page */
interface Row {
  id: string;
  group: string;
  title: string;
  /** The row's code, in order: the same in every language */
  code: string;
  description: string;
  /** The parts after the description, each with a bold label (`Signatures:`), in order */
  parts: Array<{ label: string, lines: string[] }>;
}

/** A page, read */
interface Page {
  rows: Row[];
  /** The headings of the sections, by id */
  groups: Record<string, string>;
  /** When cel.dev last changed it, YYYY-MM-DD */
  updated: string | null;
}


// happy-dom gives this script a `DOMParser` (it replaces `fetch` with a browser's, so keep Bun's)
const bunFetch = globalThis.fetch;
GlobalRegistrator.register({ settings: { handleDisabledFileLoadingAsSuccess: true } });
await buildCelDocs();
await GlobalRegistrator.unregister();


/**
 * Reads the English page and its translations, and writes a file for each language.
 */
async function buildCelDocs(): Promise<void> {
  const START = '🏗   ' + styleText('yellow', 'Gathering CEL docs from cel.dev…');
  const END = '👍  ' + styleText('green', 'CEL docs gathered');

  console.log('');
  console.log(START);
  console.time(END);

  const supported = celjsFunctions();

  const enHtml = await fetchText(SOURCE);
  const en = readPage(enHtml, 'en');
  const translations = findTranslations(enHtml);

  // Keep the rows that cel-js can do
  const enRows = en.rows.filter(row => row.group === '2_core_operators' || isSupported(row, supported));
  const kept = new Set(enRows.map(row => row.id));

  // Read every language before writing any, so a page that fails leaves the files as they were
  const meta = {
    source: SOURCE,
    license: LICENSE,
    updated: en.updated,
    celjs: (await Bun.file('./node_modules/@marcbachmann/cel-js/package.json').json()).version,
    locales: ['en', ...[...translations.keys()].map(lang => LOCALES[lang] ?? lang)].sort()   // the files there are
  };
  const files = new Map<string, object>();
  files.set('en', fileFor('en', meta, docsFor(enRows, enRows), en.groups));

  for (const [lang, url] of translations) {
    const locale = LOCALES[lang] ?? lang;
    const page = readPage(await fetchText(url), locale);

    const byCode = new Map<string, Row>(page.rows.map(row => [row.code, row]));
    const rows = enRows.map(enRow => {
      const row = byCode.get(enRow.code);
      if (row && row.parts.length === enRow.parts.length) {
        return { ...row, id: enRow.id };
      }
      console.warn(styleText('yellow', `  ${locale}: no translation of ${enRow.title}, using English`));
      return enRow;
    });

    files.set(locale, fileFor(locale, null, docsFor(rows, enRows), page.groups));
  }

  await $`rm -rf ./data/cel`;
  await $`mkdir -p ./data/cel`;
  for (const [locale, file] of files) {
    await Bun.write(`./data/cel/${locale}.json`, JSON.stringify(file, null, 2) + '\n');
  }

  // What cel-js can do that cel.dev doesn't say (but not optional values, which formulas don't use)
  const undocumented = [...supported]
    .filter(([id, signatures]) => !kept.has(id) && !/^optional/i.test(signatures[0]))
    .map(([, signatures]) => signatures[0]);
  if (undocumented.length) {
    console.log(styleText('yellow', `  cel.dev doesn't describe: ${undocumented.join(', ')}`));
  }
  console.log(`  ${kept.size} functions and operators, in ${translations.size + 1} languages`);
  console.timeEnd(END);
}


/**
 * Returns the functions and macros that cel-js can do.
 * @return Their signatures, by name: `size`, `map`, and `cel.bind` for one in a namespace
 */
function celjsFunctions(): Map<string, string[]> {
  const definitions = new Environment().getDefinitions();
  const functions = new Map<string, string[]>();
  for (const fn of definitions.functions) {
    const namespace = fn.receiverType?.match(/^(\w+)Namespace$/)?.[1];
    const name = namespace ? `${namespace.toLowerCase()}.${fn.name}` : fn.name;
    functions.set(name, [...(functions.get(name) ?? []), fn.signature]);
  }
  return functions;
}


/**
 * Returns `true` if cel-js can do a row's function, as cel.dev writes it: it has a function of
 * that name that takes as many arguments as one of the row's signatures. (cel.dev has rows of the
 * same name that cel-js can't do: `list.all(i, v, pred)`, besides `list.all(var, predicate)`.)
 * @param  row - The row
 * @param  supported - What cel-js can do (see `celjsFunctions`)
 * @return `true` if it can
 */
function isSupported(row: Row, supported: Map<string, string[]>): boolean {
  const signatures = supported.get(row.id);
  if (!signatures) return false;

  const name = row.id.split('.').at(-1)!;
  const theirs = signatures.map(signature => argumentCounts(signature, name)).filter(Boolean) as Array<[number, number]>;
  const ours = (row.parts.find(part => part.label === 'Signatures:')?.lines ?? [])
    .map(line => argumentCounts(line, name))
    .filter(Boolean) as Array<[number, number]>;
  if (!ours.length) return true;   // (nothing to compare)

  return ours.some(([min, max]) => theirs.some(([tmin, tmax]) => min <= tmax && tmin <= max));
}


/**
 * Returns how many arguments a signature takes: `string.split(separator[, limit])` takes 1 or 2.
 * @param  signature - The signature
 * @param  name - The function's name, as it's called in the signature
 * @return The least and the most, or `null` if the signature doesn't call it
 */
function argumentCounts(signature: string, name: string): [number, number] | null {
  const m = signature.match(new RegExp(`(?:^|[^\\w])${name}\\(([^)]*)\\)`));
  if (!m) return null;
  const count = (args: string) => args.trim() ? args.split(',').length : 0;
  return [count(m[1].replace(/\[.*?\]/g, '').replace(/,\s*$/, '')), count(m[1].replace(/[[\]]/g, ''))];
}


/**
 * Returns the documentation of each function, merging the rows that are the same function
 * (`list.map(var, transform)` and `list.map(var, filter, transform)`).
 * @param  rows - The rows, in one language
 * @param  enRows - The same rows, in English (for their labels)
 * @return The docs, by function
 */
function docsFor(rows: Row[], enRows: Row[]): Record<string, CelDoc> {
  const docs: Record<string, CelDoc> = {};
  rows.forEach((row, i) => {
    const signatures = linesLabeled(row, enRows[i], 'Signatures:');
    const examples = linesLabeled(row, enRows[i], 'Examples:');
    const doc = docs[row.id];
    if (doc) {
      doc.description += ' ' + row.description;
      doc.signatures = [doc.signatures, signatures].filter(Boolean).join('\n');
      doc.examples = [doc.examples, examples].filter(Boolean).join('\n');
    } else {
      docs[row.id] = { group: row.group, title: row.title, description: row.description, signatures: signatures, examples: examples };
    }
  });
  return docs;
}


/**
 * Returns the lines of a row's part, by the part's label in English.
 * @param  row - The row
 * @param  enRow - The same row, in English
 * @param  label - The English label: `Signatures:`
 * @return Its lines, one per line, or '' if it has none
 */
function linesLabeled(row: Row, enRow: Row, label: string): string {
  const i = enRow.parts.findIndex(part => part.label === label);
  return (i === -1) ? '' : row.parts[i].lines.join('\n');
}


/**
 * Returns a language's file, `{ "<locale>": { … } }`, as Rapid's other strings are.
 * @param locale - Rapid's code for the language
 * @param meta - Where the docs are from (in the English file only), or `null`
 * @param docs - The docs, by function
 * @param groups - The headings of the sections, by id
 * @return The file's content
 */
function fileFor(locale: string, meta: object | null, docs: Record<string, CelDoc>, groups: Record<string, string>): object {
  const used = new Set(Object.values(docs).map(doc => doc.group));
  const strings = {
    _groups: Object.fromEntries(Object.entries(groups).filter(([id]) => used.has(id))),
    ...docs
  };
  return meta ? { _meta: meta, [locale]: strings } : { [locale]: strings };
}


/**
 * Returns the translations of the page, from its `<link rel="alternate">`s.
 * @param  html - The English page
 * @return Their URLs, by cel.dev's code for the language
 */
function findTranslations(html: string): Map<string, string> {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const translations = new Map<string, string>();
  for (const link of doc.querySelectorAll('link[rel="alternate"][hreflang]')) {
    const lang = link.getAttribute('hreflang')!;
    const href = link.getAttribute('href');
    if (href && lang !== 'en' && lang !== 'x-default') {
      translations.set(lang, href);
    }
  }
  if (!translations.size) {
    throw new Error(`Found no translations of ${SOURCE}`);
  }
  return translations;
}


/**
 * Reads the tables of a page, in any language.
 * @param  html - The page
 * @param  locale - Its language (a row that can't be read is an error in English, and is skipped in a translation)
 * @return Its rows, and the headings of its sections
 * @throws Error if the page doesn't look as this script expects
 */
function readPage(html: string, locale: string): Page {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const rows: Row[] = [];
  const groups: Record<string, string> = {};

  let group = '';
  for (const el of doc.querySelectorAll('h2[id], h3[id], table')) {
    if (el.tagName !== 'TABLE') {
      if (el.id === LAST_SECTION) break;
      group = el.id;
      groups[group] = el.textContent!.trim();
      continue;
    }
    if (!group) continue;

    for (const tr of el.querySelectorAll('tbody > tr')) {
      const cells = tr.querySelectorAll('td');
      if (cells.length < 2) continue;
      try {
        rows.push(readRow(group, cells[0], cells[1]));
      } catch (err) {
        if (locale === 'en') throw err;
        console.warn(styleText('yellow', `  ${locale}: skipping a row that can't be read: ${(err as Error).message}`));
      }
    }
  }

  if (!rows.length || !groups['1_core_macros'] || !groups['2_core_operators']) {
    throw new Error(`${SOURCE} doesn't look as expected (found ${rows.length} rows)`);
  }

  const updated = doc.body.textContent!.match(/(\d{4}-\d{2}-\d{2}) UTC/)?.[1] ?? null;
  return { rows, groups, updated };
}


/**
 * Reads a row of a table: a function, a macro or an operator.
 * @param  group - The section it's in
 * @param  titleCell - Its first cell: its name
 * @param  bodyCell - Its second: its description, `Signatures:` and `Examples:`
 * @return The row
 * @throws Error if the row doesn't look as this script expects
 */
function readRow(group: string, titleCell: Element, bodyCell: Element): Row {
  const title = toMarkdown(titleCell).trim();
  const code = [...titleCell.querySelectorAll('code'), ...bodyCell.querySelectorAll('code')]
    .map(el => el.textContent)
    .join('\u0000');

  // Its id: the function's name (`size`, `map`, `cel.bind`), or the operator's, from its English
  // title (`operator.arithmetic`). A translated row takes the id of the English row that it matches.
  let id;
  if (group === '2_core_operators') {
    id = 'operator.' + title.split(/\W/)[0].toLowerCase();
  } else {
    id = (titleCell.querySelector('code')?.textContent ?? '')
      .replace(/^list\./, '')     // `list.map(var, transform)`: a macro on a list
      .replace(/\(.*$/, '');      // `has(container.field)`
  }

  // The description, then each part: a bold label, and its lines
  const chunks = toMarkdown(bodyCell).split(/\n\n+/);
  const description: string[] = [];
  const parts: Row['parts'] = [];
  for (const chunk of chunks) {
    const m = chunk.match(/^\*\*(.+?)\*\*\n?([\s\S]*)$/);
    if (m) {
      // (in some languages the label's colon is after the bold: `**签名**：`)
      const lines = m[2].split('\n').map(s => s.trim()).filter(s => s && !/^[\p{P}\s]*$/u.test(s));
      parts.push({ label: m[1].trim(), lines: lines });
    } else if (parts.length) {
      throw new Error(`Unexpected text after the ${parts.at(-1)!.label} of ${title}: ${chunk}`);
    } else {
      description.push(chunk.trim());
    }
  }

  // A translation's markup is sometimes broken: text lost, a bold label that swallows the description
  const text = description.join('\n\n');
  if (/[\uFFFD\uE000-\uF8FF]/.test(title + text + JSON.stringify(parts)) || text.startsWith('**') || !parts.length) {
    throw new Error(`${title} is garbled`);
  }

  return { id, group, title, code, description: text, parts };
}


/**
 * Returns an element's content as inline Markdown: `code`, **bold**, [links](url), and a line break for `<br>`.
 * @param  el - The element
 * @return Its Markdown
 */
function toMarkdown(el: Node): string {
  let md = '';
  for (const node of el.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) {
      md += node.textContent!.replace(/\s+/g, ' ');
      continue;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) continue;

    const child = node as Element;
    switch (child.tagName) {
      case 'BR':
        md += '\n';
        break;
      case 'CODE':
        md += '`' + child.textContent + '`';
        break;
      case 'STRONG':
      case 'B':
        md += '**' + toMarkdown(child) + '**';
        break;
      case 'A': {
        const href = child.getAttribute('href');
        md += href ? `[${toMarkdown(child)}](${new URL(href, SOURCE).href})` : toMarkdown(child);
        break;
      }
      default:
        md += toMarkdown(child);
    }
  }
  return md.replace(/ *\n */g, '\n');
}


/**
 * Fetches a page.
 * @param  url - Its URL
 * @return Its HTML
 * @throws Error if it can't be fetched
 */
async function fetchText(url: string): Promise<string> {
  const response = await bunFetch(url);
  if (!response.ok) {
    throw new Error(`Couldn't fetch ${url}: ${response.status} ${response.statusText}`);
  }
  return response.text();
}
