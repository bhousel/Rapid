# Transform: the log

How the Transform stage and its formulas got to where they are, in December 2026: what real data
needed, what was proposed, how the expression language was chosen, and what was built in which order,
with the measurements. How it works now is in [`transform.md`](transform.md), with the words used
there ("Words").

This file is a record, and isn't kept up to date. What it says about the code was true on the date
it gives, and "today" means the day it was written. Formulas changed since: until Dec 12 a field was a
name by itself (`SURFACE`, now `source.SURFACE`), until Dec 21 a table and a list were named without
their maps (`lookup("road_types", …)`, now `lookup(tables.road_types, …)`), and until Dec 28 a row's
`formula` was called `value`. A match rule's formula was called a "condition", or its `when`. The sections were
moved here from the design doc on Dec 28 2026, so "above" and "below" in them can mean its sections.

**Add to it** when you measure or try something: a dated section at the end, with what you did,
the numbers, and what they say. Then change `transform.md` to say what's true now.

| Section | What it is |
|---|---|
| 1 | What it did before (until Dec 10) |
| 2 | What real data needs (Dec 10) |
| 3 | The proposal, and its steps (Dec 10) |
| 4 | Choosing the expression language (Dec 10) |
| 5 | Built, step by step (Dec 10 to 28) |

## 1. What it did before (until Dec 10)

Until Dec 10, a data mapping was a list of rows (`RapidDataTransform`), applied in order to a feature's properties
(`applyTransforms`), each one of:

| Function | Row | Example |
|---|---|---|
| `ignore` | a source field | `OBJECTID` (information only) |
| `copy` | a source field (or `*`), a target key (or `*`) | `SURFACE` → `surface`; `*` → `*` copies everything |
| `constant` | a target key, a value | `highway` = `footway` |

(A mapping in this form is still read: see [Built so far](#5-built-step-by-step-dec-10-to-28).) Copy trimmed the value
and dropped empty ones (`''`, `null`, `undefined`). The MapWithAI datasets copied
everything, Esri's were made from the layer's fields (`copy` for editable ones, to their alias), and
a custom dataset started with `* → *`.

The mapping is applied where tags are needed, and nothing is stored: by conflation (a rule's source
conditions, `sameKeys`, the source's preset), by the Rapid inspector (the tags it shows), and by
`actionRapidAcceptFeature` (the tags the new feature gets). All 15,868 features of an agency's
sidewalks take 24 ms to transform.

That's enough for data that's already a table of OSM-shaped columns. It isn't for most data.

## 2. What real data needs (Dec 10)

From the data in hand: Overture's buildings, roads and places in downtown Seattle (Dec 10, about
20,000 to 25,000 features each, from Overture's z14 tiles), and agency sidewalk data.

1. **Renaming a field.** `SURFACE` → `surface`. Today's `copy`.
2. **A table of values.** An agency's `SURF_TYPE` of `1` means `surface=concrete`. Overture's
   places have a `basic_category` (233 different values in downtown Seattle: `restaurant` 1,340,
   `professional_service` 1,116, `financial_service` 986, …) that becomes one or more OSM tags
   (`amenity=restaurant`; `office=lawyer`; a value with no OSM equivalent becomes nothing). A
   value can become several tags, and a table can be big: it wants to be data of its own, shared
   by datasets, not typed into a row. There is prior art for Overture's categories
   (github.com/cbeddow/overture2osm, older than Overture's current categories).
3. **Values inside values.** Vector tiles hold only flat values, so Overture keeps everything
   structured as JSON text in one property:
   - `names` = `{"primary":"Pike St"}` → `name=Pike St`
   - `addresses` = `[{"freeform":"503 S Royal Brougham Way","locality":"Seattle","postcode":"98134-1521",…}]`
   - `phones` = `["+18004574492"]` → `phone=+1-800-457-4492`, several joined with `;`
   - `taxonomy` = `{"primary":"…","hierarchy":["travel_and_transportation",…]}`
   - `brand` (7,246 of 20,502 places) with a Wikidata ID → `brand:wikidata`

   A field has to be able to name a path into its value: `names.primary`, `addresses[0].postcode`.
4. **Arithmetic and formatting.** Overture's building `height` is `5.489569187164307` (meters; in
   one building, from Microsoft's model): `height=5.5` reads better. An agency's widths are in feet. Phone numbers want a format.
5. **Splitting and joining text.** `freeform` = `503 S Royal Brougham Way` →
   `addr:housenumber=503`, `addr:street=South Royal Brougham Way` (number and street split, the
   street's abbreviations spelled out, as OSM wants).
6. **Conditions across fields.** Overture's roads say what a segment is in two fields:
   `class=footway` and `subclass=sidewalk` → `highway=footway` + `footway=sidewalk`;
   `class=footway` and `subclass=crosswalk` → `highway=footway` + `footway=crossing`. A tag that
   depends on more than one field, or on a field only when another has some value.
7. **Values for a stretch of a line.** 7,184 of 24,578 Overture road segments have values that hold
   only along part of the segment, given as fractions of its length (`between`):
   `subclass_rules` = `[{"value":"sidewalk","between":[0,0.105]},{"value":"crosswalk","between":[0.105,0.929]},{"value":"sidewalk","between":[0.929,1]}]`.
   One segment is a sidewalk, then a crossing, then a sidewalk: three OSM ways, or one way split
   twice. That changes the feature's geometry, not only its tags.
8. **Where it came from.** Overture's `sources` says which dataset gave the feature its shape:
   80% of the buildings and 99% of the road segments in downtown Seattle came from OSM, with the
   way and version (`record_id` = `w898255730@3`). (So in Seattle, only about 20% of the buildings
   and 1% of the road segments could be new to OSM.) Rapid still matches them against live OSM
   by their shape, and doesn't trust that ID (see "Already in OSM" below).
9. **Leaving some out.** 5,257 of the 20,502 places have a `confidence` below 0.7, and 1,033 are
   `operating_status=permanently_closed`. An agency dataset may have features marked retired or
   proposed. These shouldn't be offered at all, which is a filter, not a tag.
10. **What kind of thing it is.** Conflation asks which preset a feature's tags match (`samePreset`),
    and Overture's places come with a category of their own (`basic_category`). See "Where a schema
    of the dataset's own fits" in `dataset-flow.md`.

11. **One field, several tags.** From a user's data: `road_type` = `3` means a sidewalk, paved:
    `highway=footway` + `footway=sidewalk` + `surface=paved` (OSM's tags for what the data calls a
    sidewalk). One value of one field decides several tags at once, and every value has its own set.
    Needs 2 and 6 are the same shape: a table whose rows give groups of tags, and conditions whose
    branches do.

Today's mapping does 1, and the rest only for data whose columns are already OSM tags.

## 3. The proposal, and its steps (Dec 10)

The table stays, and its rows still apply in order (a later row can override what an earlier one
set). What changes is what a row can say: each row reads some source fields, computes, and gives
some target tags.

### 1. A row is source fields → f(x) → target tags

Every row has an expression, its **f(x)**. The expression gives either one value, for a row with
one target key, or a group of tags, for a row with no target key (need 11). (Since Dec 11 it always
gives a map of tags: see "Built so far".) The Transform step
shows each row as the fields it reads, its f(x), and the tags it gives, with what they come to for
the sample feature, so the table reads like a very small visual program:

```
  Source fields          f(x)                                         Target tags
  ─────────────────────  ───────────────────────────────────────────  ──────────────────────────────
  SURFACE                SURFACE                                      surface
                         "footway"                                    highway
  road_type              lookup("road_types", road_type)              highway, footway, surface  (a group)
  class, subclass        class == "footway" && subclass == "sidewalk"  highway, footway           (a group)
                           ? {"highway": "footway", "footway": "sidewalk"}
                           : {}
  width_ft               string(round(double(width_ft) * 0.3048, 1))  width
```

Today's functions are the simplest expressions, so the table looks the same for data that needs
nothing more:

| Today | As a row |
|---|---|
| `copy`: `SURFACE` → `surface` | `SURFACE` → `surface` |
| `constant`: `highway` = `footway` | `"footway"` → `highway` |
| `ignore`: `OBJECTID` | (no row; the field list shows the fields that no row reads) |
| `copy`: `*` → `*` | (a row of its own kind: copy every field that no other row reads) |

A row whose f(x) is only a field or a constant shows as today's dropdowns. The **f(x)** button
opens its expression, the way a spreadsheet cell shows its formula. A row's source fields are the
fields its expression names (CEL can list them), so they don't have to be entered separately. A
value that's empty, or an expression that fails (a field the feature doesn't have), gives no tag.

Checked with `cel-js` 8.0.0 (Dec 10): an expression can give a group of tags as a map
(`road_type == "3" ? {"highway": "footway", "footway": "sidewalk", "surface": "paved"} : {}`), and a
Rapid function can too (`lookup("road_types", road_type)` gave the same group from a table).

### 2. Fields name paths

A field is a path into the feature's properties: `names.primary`, `addresses[0].postcode`,
`sources[*].dataset`. A property that holds JSON text (Overture's) is read as JSON when a path goes
into it, once per feature. The field list on the Transform screen shows the paths it finds in the
loaded features, with example values, and how many features have each (Overture needs them most,
since its fields are nested and no one knows them by heart).

### 3. Tables of values are data

A lookup table maps a value to one or more tags:

```json5
{
  id: 'overture-category',
  rows: {
    restaurant:          { amenity: 'restaurant' },
    attorney_or_law_firm: { office: 'lawyer' },
    bakery:              { shop: 'bakery' },
    public_transit_facility_or_service: {}     // no OSM equivalent: nothing
  }
}
```

A row uses a table by its ID: `lookup("overture-category", basic_category)`. A table gives a group
of tags, so one row can set `highway`, `footway` and `surface` together (needs 6 and 11).

**Who owns a table** (Bryan, Dec 10: the user defines them, and a table may be used by more than
one dataset). Proposed: tables are things of their own, beside datasets:
- `RapidSystem` owns them, as it owns the catalog of datasets, and a user's tables are kept in
  `DatabaseSystem`, as a user's datasets are.
- A dataset's mapping names the tables it uses. A table that only one dataset uses is still a table
  of its own (simpler than two kinds), and the Transform step can make one from the values a field
  has in the loaded data (the distinct values, each with an empty group to fill in).
- Rapid's own tables (Overture's categories) come from asset files, as Rapid's own datasets do, so a
  user can copy one and change it.
- Exporting a dataset's definition takes the tables it uses along.

### 4. The expression language

See [Choosing the expression language](#4-choosing-the-expression-language-dec-10) below. What it has to be:

- **Safe to run when someone else wrote it.** Mappings are kept in the catalog, exported and
  imported (rapid-system's next step), and could be published. An expression must not be able to
  reach the network, the page, or the user's data, and must finish.
- **Pure.** The same feature gives the same tags. Conflation and the inspector apply the mapping
  whenever they need tags, and keep nothing.
- **Fast enough for every feature.** It runs for each feature at Match (hundreds of thousands, for a
  county's buildings), so it's compiled once and evaluated many times.
- **Readable by someone who has used a spreadsheet**, since the person setting up a dataset knows
  the data, not necessarily a programming language.
- **Serializable as text or JSON**, to keep with the dataset's definition.

### 5. Beyond tags: what a feature-level rule can do

Needs 7, 9 and 10 aren't one tag each. Leaving out and cutting are about which features there
are, and go in Clean, which gets CEL rows of its own (see "Clean gets CEL rows too", below). Need 8
isn't a rule at all:

- **Leave out** (need 9): a condition, like
  `double(confidence) < 0.7 || operating_status == "permanently_closed"`.
  A left-out feature isn't drawn or offered (the Filter step's switch is about what's shown, not
  what's offered). It's a row of the Clean step (Bryan, Dec 10). Conflation's rules have
  conditions already (`PropMatcher`, on the transformed tags), and they become CEL too (Bryan,
  Dec 10: "anything we can do to simplify"): `highway=var(path_highway_values) & foot!=no` would be
  `highway in path_highway_values && foot != "no"`, with the rulesets' lists of values given to CEL
  as constants (`registerConstant`). (Since Dec 21 they're in the map `lists`:
  `lists.path_highway_values`, see step 3.)
- **Already in OSM** (need 8): decided against using the OSM ID that Overture gives (Bryan,
  Dec 10). Conflation keeps matching every feature against live OSM by its shape, as it does for any
  dataset, because:
  - Overture lags OSM: the way it copied may have been changed, split, merged or deleted since.
  - OSM IDs aren't stable: mappers move a way somewhere else, or delete a thing and draw it again.
  The `sources` field can still be shown in the inspector, but it doesn't decide what's mapped.
- **Split by stretch** (need 7). One Overture segment, 100 m long, says in `subclass_rules` that
  its first 10 m are a sidewalk, the next 82 m a crossing, and the last 7 m a sidewalk again. In
  OSM that's three ways, with different tags. A row can't give a feature three sets of tags: the
  feature has to be cut into three pieces first (this is linear referencing), and then each piece is
  mapped as usual, seeing the
  value for its own stretch (`subclass` = `crosswalk` for the middle one).
  Cutting changes the feature's shape and makes new features, each with its own data ID
  (`<GERS ID>@0.105-0.929`, as conflation names the pieces of a line, see "Words" in
  `conflation-system.md`). Transform never changes shapes, and changing it doesn't load the data
  again. Clean does both. So cutting by stretch is done with Clean (decided, Bryan, Dec 10), and
  set up in the Clean step: which fields hold stretches, and which of them to cut at.
  A feature from vector tiles can only be cut once it's assembled and complete: `between` is a
  fraction of the whole segment's length, and a tile holds only part of it. So it's cut on the main
  thread after assembly (or in a worker later, with assembly), not in the worker that prepares each
  tile's features.
- **Kind** (need 10): not a rule. The tags always say what a feature is (Bryan, Dec 10): its
  preset is the one its tags match, as for any OSM feature. A source's own category, like
  Overture's `basic_category`, becomes good tags through a table.

#### Clean gets CEL rows too

(Bryan, Dec 10: "maybe we should just put CEL rows on the Clean step too?") Each step then has rows
in the same language, and a clear job:
- **Clean decides which features there are, and their shapes:** leave out when, cut by stretch at.
  Its rows see the source fields, as Transform's do, and also `length` (meters, for a line) and
  `area` (square meters), so a user can write a rule about size too.
- **Transform gives each of those features its tags.** It never adds, removes or reshapes one.
- **Match's conditions** see the tags that Transform gave.

Leaving out in Clean also costs less: a left-out feature never becomes data, so it isn't indexed,
drawn or conflated. Of Overture's 20,502 places in downtown Seattle, 5,257 have a low confidence
and 1,033 are closed (some are both).

What it changes in Clean:
- **Changing a row loads the data again,** as Clean's settings do now. That's slower to try than
  Transform. The Clean step can show what a row would do to the features loaded now, before OK.
- **Clean isn't locked for a service's data any more.** Today only data that Rapid loads itself is
  cleaned. Overture needs leaving out and cutting, so a vector tile source applies Clean too:
  leaving out in the worker, as each tile's features are prepared (every piece of a feature has its
  properties), and cutting after assembly (above). `EsriService` does it where it makes its features
  (Dec 23).
- **The three settings stay numbers** (`mergeMeters`, `minLineMeters`, `minAreaMeters`). They're
  the common case, and easier to set as numbers than as `length < 0.2`.
- **Data IDs don't change** when a feature is left out. Cutting makes new ones, as above.

### 6. Seeing what it does

The Transform step shows the result as it's set up: a sample of loaded features with their source
values and the tags they'd get, how many features get each tag, and the ones where an expression
failed or gave a value OSM wouldn't take (longer than 255 characters, a key the schema doesn't
know). The preset each sample matches says whether the tags make sense together.

### 7. Overture first

Overture's three datasets would be the first to get mappings of this kind, shipped with Rapid (as
assets, like the catalog's other datasets), which also makes them worked examples:

- **Buildings:** `building` from `subtype`/`class` (a table), `height` rounded, `building:levels`
  from `num_floors`, `roof:shape` from `roof_shape`, `name` from `names.primary`.
- **Roads:** `highway` (and `footway`, `service`, …) from `class` and `subclass` (a table of
  pairs), `name`, `surface` from `road_surface` (by stretch), `maxspeed` from `speed_limits`.
  Split by stretch: `subclass_rules`, `road_surface`.
- **Places:** tags from `basic_category` (a table, the big one), `name`, `addr:*` from
  `addresses` (split), `phone`, `website`, `brand:wikidata`. Left out: low `confidence`,
  `operating_status` not `open`.

The inspector for Overture's features becomes the Rapid inspector (step 5 of
[`vector-tiles.md`](vector-tiles.md)), which shows the mapped tags and has accept and ignore.

### What a changed mapping does to what was accepted

(Bryan, Dec 10: maybe like a changed ID field, where it's simplest to forget what was accepted and
start over.) It's less of a problem than the ID field, because a mapping doesn't name features:
- What the user accepted or ignored is remembered by data ID, which comes from the ID field, not
  from the mapping. A changed mapping doesn't change any data ID, so those records still point at
  the right features.
- A feature that was accepted is an OSM edit now, with the tags it got then. A changed mapping
  doesn't change it (and shouldn't: the user may have edited it since).
- What changes is everything that's worked out again: the tags the rest of the features would get,
  so what matches, and what the inspector shows. That already happens, since nothing is stored.

So a changed mapping can leave the accepted features alone. What does change data IDs is cutting
by stretch, which is why it's proposed for Clean, with the data loaded again, as for the ID field.
A changed "leave out" rule hides or shows features, but doesn't rename them.

The Transform step does say when there are some (Bryan, Dec 10): a warning across its top,
"⚠️ You've already accepted 3 features from this dataset", so the user knows that those keep the
tags they got. The count is what `RapidSystem.acceptIDs` holds for the dataset: the accepted
features in the edits not yet saved. (Once they're uploaded, they're OSM's, and conflation sees
them as already mapped.)

### The steps

1. ✅ **CEL, and rows as source fields → f(x) → target tags** (Dec 10). A row gives one value or a
   group of tags. JSON text in a property is read as JSON, so `names.primary` works. The field
   list shows the fields and paths of the loaded features, with example values. The old rows are
   read as expressions (`RapidDataDictionary.fromJSON` reads the old form).
2. ✅ **Lookup tables** (Dec 10), owned by `RapidSystem` and kept in `DatabaseSystem`, used by
   rows. With steps 1 and 2, the Overture building and road mappings can be written, and the user's
   `road_type` table.
3. ✅ **Conflation's conditions in CEL** (Dec 10).
4. ✅ **CEL rows in Clean** (Dec 11): leave out, and Clean for vector tile sources.
5. ✅ **Cutting by stretch** (Dec 11), in Clean.
6. ✅ **The Overture places mapping** (Dec 11, the category table), and accept for Overture
   (vector-tiles step 5).

### Decisions

- **CEL is the expression language**, for the mapping and for conflation's conditions (Bryan,
  Dec 10). `PropMatcher` is shared with the rulesets and the style selectors, so CEL conditions
  there could serve them too; for now, conflation's rules are the ones that move.
- **The user defines lookup tables, and a table may be shared by datasets** (Bryan, Dec 10).
- **Leaving features out is a CEL row of the Clean step**, which gets rows too (Bryan, Dec 10).
- **Already in OSM is decided by conflation, against live OSM**, not by the OSM ID a source gives
  (Bryan, Dec 10): sources lag OSM, and OSM IDs aren't stable.
- **Cutting by stretch is done in Clean** (Bryan, Dec 10).
- **A changed mapping leaves accepted features alone**, and the Transform step warns that there are
  some (Bryan, Dec 10).

- **The tags always say what kind of thing a feature is**; the mapping doesn't say it separately
  (Bryan, Dec 10).

## 4. Choosing the expression language (Dec 10)

Looked at on Dec 10 2026: ways to run code that someone else wrote, ready-made expression
languages, and how other tools map GIS attributes to OSM tags. Timings are for one three-way lookup,
evaluated 100,000 times in Bun on an M-series Mac (plain JavaScript: 4 ms); sizes are minified and
gzipped.

### Running JavaScript safely is possible, and heavy

| Way | What it is | Cost | Safe? |
|---|---|---|---|
| A Web Worker | a thread of its own | none | **No:** a worker has `fetch` and Rapid's IndexedDB. It does give a timeout (`terminate()`). |
| An iframe with `sandbox="allow-scripts"` and a CSP of `default-src 'none'` | an opaque origin, no network | a message for each batch | Yes, enforced by the browser |
| SES / Hardened JS (`Compartment`) | only the globals it's given | 29 kB | Only in a worker: `lockdown()` freezes the realm (Pixi's too), and nothing bounds the time. Needs `unsafe-eval`. |
| ShadowRealm | a TC39 proposal | | At Stage 2.7, shipped nowhere, and can't stop an endless loop |
| QuickJS compiled to wasm (`quickjs-emscripten`) | a JavaScript interpreter of its own, with memory and time limits | 232 kB; 356 ms (one call a feature), 190 ms (batched) | Yes. It's what Figma moved its plugins to in 2019, after an escape from the sandbox that shared their page's VM. Needs `wasm-unsafe-eval`. |

So a JavaScript f(x) is doable: QuickJS, in a worker, with a time limit. But it's a big dependency,
and a mapping that anyone might share shouldn't need a whole programming language to be safe.
**Leave JavaScript for later**, as an escape hatch if a ready-made language falls short.

### Ready-made expression languages

| Language | Looks like | Speed | Size | Safety | Notes |
|---|---|---|---|---|---|
| **MapLibre style expressions** (`@maplibre/maplibre-gl-style-spec`) | `["match", ["get","SURF"], "1", "concrete", "unknown"]` | 7 ms | 22 kB | Pure, no globals, JSON | Has `match`, `case`, `coalesce`, `concat`, `downcase`, `number-format`, `in`, `split`/`join`, `slice`, `at`, nested `get`. No regex, no trim, no JSON parsing, no searching an array. A fixed set of operators: can't add Rapid's own. Only a dependency of a dependency today. |
| **CEL** (Common Expression Language, `@marcbachmann/cel-js`) | `class == "footway" && subclass == "sidewalk" ? "sidewalk" : ""` | 8 ms | 25 kB | Always finishes (no loops, only bounded `map`/`filter`/`exists`), only sees what it's given | Typed, with maps and lists (`names.primary`). The host adds functions (`json()`, `lookup()`). A specification with implementations in Go, Java, C++ and Rust (Kubernetes, Envoy and Firebase rules use it). `matches()` uses JavaScript's RegExp, so a bad pattern could be slow. |
| **JSONata** | `$eval(names).primary` | 296 ms, async | 30 kB | No globals; recursion means it may not finish | The best at nested JSON and searching arrays (`between` stretches), known from ETL tools. 40 times slower than CEL, and needs a time limit. |
| Jexl | `SURF|lower == "paved"` | 56 ms, async | 6 kB | Safe | Readable, but unmaintained since 2020 (a fork exists) |
| FEEL (`feelin`) | `if SURF = "1" then "concrete" else null` | 1,867 ms | 60 kB | Safe | The most readable for non-programmers; slow |
| expr-eval, filtrex | | | | **No** | expr-eval had a code execution bug in 2025 (CVE-2025-12735); filtrex compiles to `new Function` |
| Excel formulas (HyperFormula, formula.js) | `IF(SURF="1","concrete","")` | | | | HyperFormula's license is no longer open (reported Nov 2026); formula.js is only the functions, and Excel's formulas are about cells, not fields |
| ArcGIS Arcade, QGIS expressions | | | | | No open evaluator for the web |

### Other tools that map attributes to OSM tags

They're all code or flat tables: ogr2osm and osm_conflate take Python, JOSM's OpenData plugin Java,
MapRoulette's cooperative challenges compute the tags beforehand, and Esri's publishers rename their
fields to OSM's before publishing. The Overture category crosswalks (overture2osm, overturetoosm,
the OSM wiki's "Overture categories" page) are tables from category to tags, keyed on Overture's old
`categories`, which Overture replaced with `taxonomy` and `basic_category` in September 2026.
Overture publishes no mapping to OSM of its own. So nothing exists to adopt as a format; a table
for the categories is the part to reuse.

### Proposed: CEL, with Rapid's functions

**Decided** (Bryan, Dec 10), for the mapping and for conflation's conditions. CEL fits what the
expressions have to be:
- It's safe by its design, not by a sandbox: it can't loop, and sees only the feature's values and
  the functions Rapid gives it. Nothing needs `unsafe-eval` or wasm.
- It's as fast as plain JavaScript once compiled (8 ms for 100,000), and small.
- A row's expression is one line of text, which reads like a spreadsheet formula with `? :`
  instead of `IF`: `round(height, 1)`, `lookup("overture-category", basic_category)`,
  `names.primary`, `phones.join(";")`.
- Rapid adds the functions that OSM data needs, and the user doesn't have to write them:
  `lookup(table, value)`, `json(text)`, `replace(text, pattern, with)`, `title(text)`,
  `round(number, places)`, `feet_to_meters(n)`, `phone(text)`, `address_parts(text)`, and, for
  stretches, `longest(list)` (the value that covers most of the line). (CEL has `join`,
  `lowerAscii`, `in`, `filter` and `map` already; it has no `replace` of its own.)
- It's a specification with other implementations, so a mapping could also run outside Rapid (a
  command-line tool that prepares data, a server that checks it).

Against it: it's C-like, not Excel-like (`&&`, `==`), and `@marcbachmann/cel-js` has one main
maintainer. MapLibre's expressions are the safer dependency, and familiar to anyone who has written
a map style, but JSON arrays are hard to type into a box, and Rapid couldn't add `lookup()` or
`address_parts()`. JSONata is better at Overture's nested arrays, and slower and unbounded.

**Regular expressions** are where CEL isn't safe by itself (a pattern can take exponential time on
some inputs). Either Rapid's own `replace()` checks or limits patterns, or the transform runs in a
worker that can be stopped. (Transforming in the worker as features are prepared, and keeping the
tags, would also take it off the main thread; but a changed mapping would then load the data
again, as Clean does.)

What a mapping could look like, for Overture's buildings. A field the feature doesn't have makes
its expression fail, and a failed expression leaves the tag out (the Transform step counts the
failures, see "Seeing what it does"). `round()` and `lookup()` are Rapid's; the rest is CEL:

```json5
{
  transforms: [
    { value: 'lookup("overture-building", subtype + "/" + class)' },   // a group: building, and maybe building:use
    { value: '{"height": string(round(double(height), 1))}' },
    { value: '{"building:levels": num_floors}' },
    { value: '{"roof:shape": roof_shape}' },
    { value: '{"name": names.primary}' }
  ]
}
```

and, in its Clean settings:

```json5
{
  leaveOut: ['is_underground == "true"']
}
```

## 5. Built, step by step (Dec 10 to 28)

**Step 1** (Dec 10): rows are expressions in CEL, and the Transform step shows what they give.

A row is `{ order, formula }`: `formula` is its f(x), which gives a map of tags, whose keys
name them: `{"surface": source.SURFACE}`, `{"highway": "footway", "footway": "sidewalk"}`. The
formula `source` copies every source field, as it is. (Some examples further on are from before
step 7, when a field was a name by itself: `SURFACE` is now `source.SURFACE`. And `formula` was
called `value` until Dec 28.)

Until Dec 11 a row could instead have a `target`, the one tag that its f(x)'s value went in. That
made two kinds of rows, and a Target Tag field that was hard to explain, so every row now
gives a map. (A row with a `target` was read as a map of that one tag until Dec 12, when the
upgrades of Dec 10–12 formulas were dropped.) A rule that gives one tag is a little longer to write, but the
seeds write it, and a rule's tags can still be known without running it: `Expression.keys` reads the
quoted keys of the maps it can give, and `RapidDataDictionary.keysOf` adds the keys of the tables
whose tags it gives. Two things to know when writing a map:
- **A key needs quotes.** CEL reads `{name: …}` as a map keyed by the value of a name `name`, which
  stands for nothing, so it's an error that says to quote it (`Expression.unquotedKeys`).
- **A map gives all its tags or none.** If one of its values fails (`names.primary` where `names`
  has no `primary`), the row gives the feature no tags at all, so tags that come from unrelated
  fields are better in rows of their own.
- **A tag given `null` or `""` is taken away**, if an earlier row gave it (Dec 11): after a
  row that copies every field, `{"COST": null}` leaves out the field `COST`. Rows apply in order, so this makes
  "a later row overrides an earlier one" cover taking a tag away too. Except where the feature
  doesn't have a field the row reads: then the row only gives the tags it has values for, so
  `{"name": source.alt_name}` after a row that gave `name` keeps that `name` on features without
  `alt_name` (`RapidTransformResult.removes`). The Transform step moves a row up or down with the
  arrows beside its ✕, since its place in the order now says more.
`Expression` (`modules/lib/Expression.ts`) parses an expression once and evaluates it for each
feature; `RapidDataDictionary` keeps its rows' expressions parsed, and applies them.

- **Each kind of formula has an environment, not a class of its own** (`ExpressionEnvironment`): the
  maps and plain values it can read, the schema's lists, the lookup tables, and its functions
  (`sameKind()`, `pastFuture()`). What's different about a kind of formula goes there.
- **`Expression` answers a yes or no question itself**: `holds()` where features are checked, and
  `test()` for the Formula Editor, which shows why it fails and which of its parts hold. Only
  `true` is a yes. A filter and a match rule check their parts separately, to be fast; that's in
  the code that runs them (`FilterFormula`, `MatchFormula`).
- **A field is a key of `source`** (`source.SURFACE`), or, if its name can't be a key in a path, in
  brackets (`source["addr:street"]`, and CEL's reserved words: `source["in"]`). Until Dec 12 a field
  was a variable by itself, and all of them were `fields` (see step 7).
- **JSON text is read as JSON**, when a value starts with `{` or `[` and parses, once for each
  feature, so `source.names.primary` works on Overture's features.
- **Values are given as the source has them.** A GeoJSON file's numbers are numbers, but every value
  of a vector tile feature is a string (`prepareVTFeatures` makes them strings, to hash them), so an
  expression that needs a number says so: `double(height)`. (The worker could keep the source's types
  later.)
- **A map's values become tag values:** a number its digits, a boolean `yes` or `no`, a list its
  values joined by `;`. Empty or `null` gives no tag (and takes away an earlier row's, as above),
  and a value a tag can't have (a map) gives no tag. An expression that
  gives something other than a map is an error. A field or key the feature doesn't have gives no
  tags, which the Transform step shows as "no tag: this feature has no `footway`", not as an error.
- **Rapid adds `round()`** so far. CEL has the rest that step 1 needs (`? :`, `in`, `size`,
  `join`, `lowerAscii`, `filter`, `map`, `double()`, `string()`).
- **A mapping of Rapid 3.0.0-pre.5 is read as rows of today:** `copy` becomes a map of the field's value
  (`{"surface": source.SURFACE}`), `* → *` a row that copies every field (`source`), `constant` a map
  of a string, and `ignore` no row. The `isID` row's field is kept as the
  mapping's `idField` (as Esri's layer's `objectIdField` is), for a dataset without an ID field of
  its own. The rows are saved in the new form.
- **Copying every field copies all of them** (since Dec 12). From Dec 10 to 12 a `copyAll` row
  copied only the fields that no other row read, so a row `{"highway": TYPE}` also kept `TYPE` off.
  That made the copy row work unlike any other, and surprised Bryan, who hadn't known it. A later
  row takes a copied field away instead: `{"TYPE": null}`.

The Transform step (reworked Dec 11 from Bryan's wireframe, still a prototype) is three columns,
left to right as the data goes:
- **Source Fields** (`UiRapidSourceFields`): the fields of the loaded features as a tree, like a browser's developer tools, which
  opens into the ones that hold JSON. Each shows its value in one loaded feature (buttons in the
  heading step through them), how many of the first 1,000 have it ("Has Value"), how many different
  values they have ("Distinct Values", which helps in making a lookup table), and the rules that
  read it. Its rows have no buttons: they took too much room (removed Dec 13, and their code
  Dec 18). The links under the rules and under the lookup tables add a rule or a table. This takes the place
  of "detect", which made an `ignore` row for each field. (Until Dec 22, a dataset with no rules was
  also offered a rule for each field. Writing one in the f(x) editor got easy enough without it.)
- **Transform Rules**: a line on how the rules work (each card of rules says this at its top,
  inside the card, Dec 21), then each rule's order, the fields it reads, an f(x) button, and the
  tags it gives ("Generated Tags"). The lookup tables' rows share the rules' row style
  (`transform-row`). The f(x)
  opens in the Formula Editor (`UiTransformFormulaEditor`), on top of the screen: the same
  tree of source fields on the left, without its counts (a click puts one in the rule, and the
  ones it reads are marked; its buttons step through the features with the screen's), and on the
  right the rule, and the tags it gives the feature shown. (Until Dec 14 the editor also had a
  "Test Source", the values of the fields the rule reads, which could be changed; the tree shows
  those values now, and they can't be. It also said how many of the loaded features the rule gives
  a tag to, which the screen under it says.)

  Every formula is written in the same editor, `AbstractUiFormulaEditor`: the Transform step's rules
  (`UiTransformFormulaEditor`), the Clean step's exclude rules (`UiExcludeFormulaEditor`), and the
  Match step's rules (`UiMatchFormulaEditor`), all in `modules/ui/formula/`. So is a filter of the user's own, from the Filters pane
  (`UiFilterFormulaEditor`, Dec 27, `design/filter-system.md` section 7). It has the heading, an f(x) like the rules' buttons with "Formula
  Editor" and which formula it is, then two parts, one over the other (since Dec 15): on top, 60%
  of the room, Environment on the left, and on the right the formula and what it gives (Environment
  and Test Result are each in a card); under them, 40%, Formula Help, in blue, since it isn't
  something to fill in and it comes from somewhere else. Its scrollbars and the handle are blue too.
  The modal is as tall as the window, less 30px above and below, and each pane scrolls on its own.
  A handle between the parts drags (or, focused, moves with the arrow keys) to give one more of
  the room, from 20% to 80%; a double click puts it back at 60%. Where it is stays for every formula
  editor, in the setting `ui.formulaEditor.split` (kept in this browser: it depends on the screen).
  Environment (called Source Data until Dec 21) lists the names a formula can use, each as an object of a browser's developer tools
  shows it: `source: {…}` opens to show what it holds, and a click on a name puts it in the formula.
  Transform and Clean have `source` (the tree of source fields, open); Match has `source` (closed),
  `tags` and `candidate` (boxes of tags, open). Which names are open stays for the next formula. A
  subclass says what the names are and what each holds, how a formula is read, what it gives them,
  and which step it's for.

  **At the bottom of Test Result, how many of the features the formula hits** (Dec 18, Bryan's
  idea; it brings back the count that Dec 14 took out, for every formula): "Returns true for 115 of
  1,000 features" for an exclude rule, "Gives tags to …" for a transform rule, and for a Match rule
  "Holds for … with this candidate" (each feature with its own fields and tags, and the candidate's
  tags on the left). It says how many it fails for too. It's tried on every loaded feature, not
  only the first 1,000 that Environment steps through: the Montgomery County trails are in order of
  their ID, and the first trail that isn't "Existing" is the 1,666th, so a count of the first 1,000
  said 0 where the Exclude Rules table said 86 of 1,939. A subclass gives a counter, which tries the formula on one
  feature at a time (`_counter`), and the editor counts once the formula hasn't changed for 150 ms,
  a slice of a tick at a time, with the last count faded until the new one is there. Measured in
  the trails of Montgomery County: 0.2 to 1.2 ms for 1,000 features, 3 ms for a Match rule the first
  time (each feature's tags are worked out once). What costs is `sameKind()`: a preset lookup takes
  0.5 ms for a place, so 1,000 places take half a second the first time. Each source's kind is kept
  for later counts (`ConflationSystem.ruleTester`), and the slices keep typing from waiting for it.

  Formula Help (`UiFormulaHelp`, since Dec 14) lists topics, what the step's formulas can use,
  by group (a filter counts as a step here, `filter`), and what the chosen one does, with its signatures and examples; "Insert into formula"
  (or a double click) puts it in the formula at the cursor. It starts on the step's Formula topic.
  `data/formula_help.json5` says what's listed, in which order, and in which steps (`lookup()` only
  in Transform, `same()` only in Match). What Rapid adds to CEL is listed with CEL's functions of
  its kind (`lookup()` in Lists and Maps, `round()` in Math), marked with a "*" (`extension: true`),
  so more can be added without a group of their own. CEL's
  functions, macros and operators are described as cel.dev describes them, in the user's language
  when cel.dev has it (21 languages, Google's translations): `bun run cel-docs` (`scripts/cel_docs.ts`)
  reads cel.dev's API reference into `data/cel/<locale>.json`, keeping only what the installed
  cel-js can do, so it's run again when cel-js is upgraded. cel.dev has no API, so the script
  reads the page's tables, and uses a translated row only if its code is the same as the English
  one (some translations are stale or garbled). What Rapid adds (`source`, `lookup()`, `same()`,
  each step's formula) is in core.yaml, under `rapid_dataset_settings.formula.functions`. The docs
  are CC BY 4.0, so the panel credits cel.dev, with the CEL logo, and links to it. This took the
  place of the help that was under the editor.

  Tags are written as JSON writes a map's entries, one to a line, `"highway": "footway",` (since
  Dec 15; before that, `key=value`) in Tag Preview and Test Result. It's what a formula writes, so
  what's shown is what a rule gives. The boxes where tags are typed (a lookup table's, and the
  Match editor's) hold a whole JSON map, braces and all (since Dec 21), so a value of a lookup
  table plainly gives a group of tags: `{ "surface": "asphalt" }` on one line for one tag, and each
  tag on a line of its own between the braces for more. The boxes read the commas and the braces
  whether they're there or not, and still read a line typed `key=value`, writing it as a map when
  the box is left (`textToTags`, `tagsToText`).

  The formula is shown in colors as it's written (`Expression.tokens`, a lexer that works on any
  text, not only an expression that parses): the textarea's text is clear, over a `<pre>` with the
  same text in colors, the colors of Source Fields and Tag Preview (keys pink, text green, numbers
  blue; `uiHighlight`, with the `highlight-wrap` CSS). The boxes of tags (a lookup table's, and the
  Match editor's `tags` and `candidate`) are in the same colors (`tagsTokens`), and so are
  Formula Help's examples that are all code (since Dec 15). Test Result shows a rule's tags as Tag Preview does, and a tag given no value as "width
  skipped", in grey italics, since it isn't a tag.

  In Rapid, `has(source.Width)` is true only when the value is there and isn't `null` (since Dec 14).
  In CEL it's true when the map has the key, and an expression gets `null` for every key it reads
  that a feature doesn't have, so it was always true. cel-js won't let `has()` be registered again,
  so `Expression` changes its macro in place after parsing (a cel-js upgrade that changes the macro
  fails `Expression`'s tests). A function can't take `null`, and one that fails fails the whole rule,
  so a field that some features don't have is guarded:
  `{"width": has(source.Width) ? dyn(round(double(source.Width))) : null}`. (`dyn()` because cel-js
  checks that both sides of `? :` have the same type; `double()` reads a number written as text.)
- **Tag Preview**: the tags that the rules give that feature, and any rule that fails for it.
With the pointer over a field, a rule or a tag, the others it's connected to are marked. Each card is
only as tall as it needs. Under the rules, in a card of their own, are the lookup tables (the ones the
rules use, and the user's own), each opened in an editor
of its own (`UiRapidLookupTableEditor`), which also keeps the changes to tables until OK. With no data
loaded, "Load some data" loads a file's data, a sample of an Esri dataset, or another service's tiles
near the map (moving the map close enough to load them).

Measured on 15,868 ODOT sidewalks in Chrome (M4): two rows take 25 ms for all of them (81 ms the
first time, which makes each feature's variables), a group row 16 ms, and copying everything 12 to
17 ms, against 11 ms before. `@marcbachmann/cel-js` adds 84 kB minified (24 kB gzipped).

Not done yet: field names offered as the f(x) is typed, and a limit on `matches()`, whose regular
expressions JavaScript runs without RE2's guarantee (see "Regular expressions", below).

**Step 2** (Dec 10): lookup tables. A `RapidLookupTable` (`modules/lib/RapidLookupTable.ts`) gives a
group of tags for each value: `{ id: 'road_types', rows: { 3: { highway: 'footway', footway:
'sidewalk', surface: 'paved' } } }`. A row uses one with `lookup(tables.road_types, source.road_type)`
(until Dec 21, `lookup("road_types", …)`, see "Tables are in a map of their own" below), which
gives the tags for the feature's value (none for a value the table doesn't have), or
`{"surface": lookup(...)["surface"]}` for one of them.

- **A value is found by its text:** a field that holds the number `3` finds the row `"3"`, and the
  value is trimmed. A list or a map isn't a value.
- **`RapidSystem` owns the tables** (`tables`), beside the datasets, and keeps the user's in the
  `DatabaseSystem` `tables` store (schema v4). `saveTableAsync` and `deleteTableAsync` emit
  `tablechange`, and conflation matches every dataset whose mapping uses that table again.
- **A mapping names the tables it uses** by its expressions: `Expression.tables` lists each table
  it names by a constant name (`tables.road_types`, `tables["road-types"]`), and
  `Expression.lookups` each `lookup()` in one, with the expression it looks up (`road_type`).
  `RapidDataDictionary.tablesUsed()` gathers them, so nothing else has to be kept.
- **The Dataset Settings screen gives its own copy of the mapping the tables it's changing first**
  (`tableOverrides`), so the results show the tables as they are on the screen, before OK saves
  them.
- **A table can't be renamed or deleted from the screen yet.** One that no mapping uses is just kept.

In the Transform step, "Add a lookup table for" under the list of tables, with a field picked from
its list, makes a table of that
field's values (the most common first, at most 200, from all the loaded features), named after the
field, and adds the row `lookup(tables.road_type, source.road_type)`. Under the rows, each table that the rows
use is shown: its values, the tags each gives (a JSON map, `{ "key": "value" }`, Dec 21), and how
many of the loaded features have each value. A link under the table adds the values that the
features have and the table doesn't (links, not buttons, as under the other tables, Dec 20). A line that isn't a tag is outlined in red, kept as typed, and OK waits until it's fixed.
If another dataset uses the table too, the step says so: a change to it changes that dataset too.
A table that the rows name and that doesn't exist yet says so, and adding a value makes it.

Since then: Rapid's own tables in asset files, and a default for the values a table doesn't have
(both in step 6), and deleting one of the user's tables, from the list.

**Renaming a saved table** (Dec 18). A table of the user's can be renamed in its editor, not only
one that's new. The rules that use it are renamed with it (`Expression.renameTables`): this
dataset's as the name is typed, and on OK the rules of the user's other datasets that use it
(`RapidSystem.renameTableAsync`, which saves the table under its new ID and deletes the old one). A
dataset that a service or an asset file provides keeps its own mapping, and Rapid's own tables keep
their names, since those mappings look up in them. A name that can't be one (a space, or a name
another table has) stays as typed, with why. **A table that another dataset uses can't be deleted**
from the list: its button is dimmed, and its title names the datasets.

**The list of tables looks like the list of rules** (Dec 18, Bryan's design). Its columns are Name,
Edit, Values and Used By, and a delete button at the end of the row. Edit holds a magenta button
with a table icon, like a rule's f(x), which opens the table: far from the button that deletes it,
so one isn't clicked for the other. Under it, "Add a new lookup table" (an empty one) and "Add a
lookup table for" a field picked from a list, which takes the place of the button that the fields
had. The list has the fields of values (in a group of fields too, but not a list's items), except
the ones that a rule looks up in a table already.

Not done yet: taking the tables along when a dataset is exported (export isn't built yet), copying
a table, and filling one from a spreadsheet.

**Step 3** (Dec 10): conflation's conditions are CEL. A side of a rule has a `when`, like
`highway in path_highway_values && foot != "no"`, in place of its `PropMatcher` conditions (`props`).
See "A side's condition is CEL" in `conflation-system.md`.

- **An expression is about fields or about tags.** Until step 7 that was `Expression`'s `map`: a
  condition's variables were tags, and all of them were `tags`. Now it's the maps it reads (`maps`).
  Tags aren't read as JSON.
- **A field or tag the feature doesn't have is `null`**, in both: `tunnel == null`, `foot != "no"`.
  (In step 1 it was an error.) The Transform step still says "this feature has no `footway`" where a
  row gives nothing because of one.
- **The schema's lists are in a map of their own, `lists`** (since Dec 21; before that they were
  constants of their names, `path_highway_values`, in conflation's environment only), in every
  formula: `candidate.highway in lists.path_highway_values`. `SchemaSystem.lists` gives the `osm`
  scope's variables that are lists, one object until the schema changes, and `Expression.environment`
  registers it as the constant `lists` (empty without a schema). The name says where a list comes
  from, and Environment shows `lists` beside `source`, `tags` and `candidate`, with each list's
  values, so they can be found (they're the same for every feature). Formula Help describes `lists`
  as a whole, not each list. `lists` isn't one of the maps that a part of a rule reads
  (`conjuncts()`), so `candidate.highway in lists.path_highway_values` is still checked once for
  each candidate. Where it's parsed: conflation's environment, the data mapping's (made again when
  the lists change), and `RapidSystem.environment` for the Clean step's rules, which the tile
  worker gets with them (`VTPrepareOptions.lists`). A list written by itself is an error that says
  to write `lists.path_highway_values`. More hooks into the schema may come later (a
  `matchPreset()`, Bryan, Dec 21).
- **Tables are in a map of their own, `tables`, too** (Dec 21, Bryan: "expose everything in the
  environment to the user", so someone curious can learn what's possible by trying it):
  `lookup(tables.road_types, source.road_type)`. Before, `lookup()` took the table's name as text,
  and only the data mapping had it. Now:
  - **`lookup()` is the same in every environment** (CEL's own, in `Expression`): it takes the
    table, a map, and finds the value by its text (`RapidLookupTable.keyOf`), so it's a function
    of what it's given and nothing else. Indexing the map (`tables.road_types[source.road_type]`)
    would fail for a value the table doesn't have, and the number `3` wouldn't find `"3"`.
  - **Every step's formulas read them**: Transform, Clean and Match. Environment shows `tables`
    beside `lists`, each table opening to its tags for each value; a click on a table puts
    `tables.road_types` in the formula. Formula Help has `tables`, and `lookup()` in every step.
  - **`tables` is given to each evaluation, not built into the environment**
    (`ExpressionEnvironmentOptions.tables`, a function that `Expression.evaluate` calls when the expression
    reads `tables`), so a table that changes needs nothing parsed again. Its value is
    `RapidSystem.tableRows`: each table's `rows` (a `Map`, which cel-js reads as a map), by ID, the
    same object until the tables change. The data mapping puts the screen's copies in place of
    the saved ones (`RapidDataDictionary._tableRows`). A table that a formula names and that isn't
    there is an error, "There is no table "nope"" (not a missing field).
  - **Where it's parsed**: the data mapping's environment, conflation's (a changed table matches
    again the datasets whose rules name it), and `RapidSystem.environment`, the schema's lists and
    the saved tables, for the Clean step's rules. The tile worker gets the tables that a source's
    conditions name with them (`VTPrepareOptions.tables`), as JSON. The Clean step reads the saved
    tables, not the ones being changed in the Transform step of the same screen; and data cleaned as
    it loaded isn't cleaned again when a table its rules name changes.
  - **Rapid's own tables have names a path can hold**: `overture_building_class`, not
    `overture-building-class`, so `tables.overture_building_class` needs no brackets.
  - A table's name in quotes, `lookup("road_types", …)` (the old way, and an easy mistake), is an
    error that says to write `lookup(tables.road_types, …)`.
- **Conditions of before are read as CEL** (`PropMatcher.conditionsToCEL`), checked against
  `PropMatcher` itself on 400 random sets of tags for 27 kinds of condition. Two things differ in
  form, not in what they say: a regular expression ignored case, so it's compared in lower case
  (`name.lowerAscii().matches("^main")`), and `building` (present, not `no`) is
  `building != null && building != "no"`.
- **`PropMatcher` stays** for the rulesets and the style selectors, which may move later.

Since Dec 14, `has(tags.building)` says "present" (there, and not `null`), so the condition can be
`has(tags.building) && tags.building != "no"`. `has()` takes a path only, as in CEL: a key that
can't be in a path is still `tags["addr:street"] != null`, and `has(tags["addr:street"])` fails
when it's evaluated, not when it's parsed (not fixed). The rules that are ready to use and the conditions made
from old rules (`PropMatcher.toCEL`) still say `!= null`, which works for every key.

**Step 4** (Dec 11): CEL rows in Clean, to leave features out (`CleanSettings.leaveOut`). See "Clean"
in [`dataset-flow.md`](dataset-flow.md).

- A row is a condition on the source fields; a feature that any row is true for is left out as it
  loads (`cleanLeavesOut`), after it gets its data ID. A condition that fails for a feature (a
  field of the wrong type) doesn't leave it out.
- A vector tile service's datasets (Overture's) get the Clean step for this, and only this: the
  worker leaves the features out as it prepares each tile, and a changed condition starts the source
  over. Their numbers (merging, sizes) stay locked, since tiles cut the shapes up.
- Each row shows how many of the features loaded now it would leave out.
- The rows are a table like the Transform step's rules: each condition is written in the Formula
  Editor, opened from its f(x), with the source fields beside it and a test that says whether the
  feature shown is left out (`UiExcludeFormulaEditor`).
- **Called "Exclude Rules" on the screen** (Dec 18): see "The screen" under "Clean" in
  [`dataset-flow.md`](dataset-flow.md). The test says whether each of its parts holds, as the
  Match step's editor does.

Not done yet: `length` and `area` in a condition (the numbers cover the common case).

**Step 5** (Dec 11): cutting lines by stretch, in Clean (`CleanSettings.cutByStretch`, `cleanCutByStretch`).
A field holds values for stretches of a line if it's a list of `{ value, between: [start, end] }`
with a `between` in it. With the setting on, a line is cut where any of their stretches starts or
ends, and each piece keeps, in each of those fields, the values for its stretch (the ones without `between`, and those whose
stretch holds the piece's middle), without `between`, as JSON text: `subclass_rules[0].value` in
a row is the piece's own. The other fields are the line's.

- **A piece is named by its stretch**, `<id>@0.105-0.929`, as conflation names the pieces of a line
  (four decimals). The whole line, uncut, keeps its own ID.
- **Cuts closer than half a meter together are one**, and none is that close to an end: no piece is
  shorter than half a meter.
- **Where along the line** is by length on the sphere, and a cut between two points is put on the
  straight segment between them.
- **A file's lines are cut as they load**, after the feature gets its key, and before the rest of
  Clean (merging, sizes), so the fractions are of the line as the source gave it.
- **A vector tile source cuts a line once it's complete** (`VectorTileService._assemble`): the
  fractions are of the whole segment, and a tile holds part of it. Until then it's one feature,
  incomplete, which conflation waits on anyway. A tile that makes it complete without a piece of it
  assembles it again, to cut it (`_finishWaiting`). A changed setting starts the source over.
- **The setting is a switch, for every such field** (Dec 18; until then it named the fields, and
  the Clean step offered the ones the loaded data had). Overture is the only source known to need
  it. While it's off, the Clean step says which fields of the loaded data have stretches
  (`cleanStretchFields`).
- **Overture's `sources` isn't cut at:** it holds stretches, but of where the data came from, not
  values. For TomTom Roads in downtown Seattle (map zoom 16, Dec 18), 41,113 segments: the five
  fields that were named cut 8,360 of them into 55,418 pieces, and every field but `sources` cuts
  8,600 into 55,789. With `sources`, 10,115 would be cut.

For TomTom Roads in downtown Seattle (map zoom 16.6), `subclass_rules` cuts 2,792 of 13,976 segments
into 7,272 pieces, and loading the view again takes about a second.

Not done yet: a row's own `between` (a field whose stretch is a fraction of the piece's), and cutting
a line in several parts (a Multi* feature, which is rare).

**Step 6** (Dec 11): Overture's mappings, and accept for Overture.

- **Each Overture dataset has a data mapping** (`MAPPINGS` in `OvertureService`, given by
  `getDataDictionaryAsync`), and Clean settings of its own: places leave out
  `double(confidence) < 0.7` and `operating_status == "permanently_closed"`, and roads are cut at
  `subclass_rules`, `road_surface`, `road_flags`, `level_rules` and `width_rules`.
- **Rapid's own tables come from the `rapid_datasets` asset** (a `tables` block beside `datasets`):
  `overture_building_class`, `overture_building_subtype`, `overture_road_class` (by
  `subtype/class`), `overture_road_subclass` and `overture_place_category`. A user's table of the same
  ID takes the place of Rapid's, for every mapping that uses it, and deleting it brings Rapid's back
  (`RapidSystem.isUserTable`).
- **`lookup(table, value, otherwise)`** gives `otherwise` for a value the table doesn't have:
  `lookup(tables.overture_building_class, source.class, lookup(tables.overture_building_subtype, source.subtype, {"building": "yes"}))`.
  A value that the table has with no tags (`{}`) gives no tags; it isn't missing.
- **The category table is a first pass** (Dec 11, by Claude, to be reviewed): the 244
  `basic_category` values in three Seattle neighborhoods, 199 of them with tags. The broad ones
  (`professional_service`, `health_care`, `building`) have none, since no one tag is right for them.
- **What a road piece gives:** `highway` (or `railway`, or `route=ferry`) from its class, `footway`,
  `service` or `cycleway` from its subclass (the last of its `subclass_rules`, which is its own once
  it's cut), `highway=*_link` for a link, and `surface`, `layer`, `width`, `bridge`, `tunnel`,
  `covered`, `indoor`, `maxspeed` (one without conditions) and `name`.
- **A place's address is only its postcode and city.** The street address is free text with
  abbreviations (`325 9th Ave`), which OSM spells out, so it's left for later.
- **The Rapid inspector shows `source` and `tags`** (Dec 22), as the formula editor's Environment does
  and with the same code (`uiRenderNames`, `UiRapidSourceFields`): the feature's fields that have a
  value, and the tags it gets when it's accepted. `tags` starts open, or `source` if the dataset has no
  Transform, and what the user opens or closes stays so for the next feature. Before, it showed only
  the tags, or the source fields as if they were tags, with a blank for each field that was `null`.
- **Overture's features show in the Rapid inspector**, with accept and ignore, and
  `UiOvertureInspector` is gone. Accept is disabled while a feature isn't complete, and pressing it
  asks for the rest of the feature and says to try again in a moment.

Applied to downtown Seattle (map zoom 16.6), every feature gets tags: 14,919 places (after leaving
out) in 270 ms, 26,805 buildings in 460 ms, 19,161 road pieces in 850 ms. 3,484 places get an
`amenity`, 3,437 an `office`, 1,687 a `shop`. Accepting a building gave `building=apartments`,
`height=17.2`, `building:levels=4`, `name=The Pacific Apartments`, and a piece of a sidewalk
`highway=footway`, `footway=sidewalk`, `surface=paved`.

**Matched against OSM by default** (Dec 18, Bryan): Overture's three datasets have `conflated: true`,
with the rules for what each has (`matchRulesFor`), so what's mapped already isn't offered. A dataset whose settings the user
saved before keeps what was saved. What it finds, and what it costs, in downtown Seattle is under
"What completing features costs" in [`vector-tiles.md`](vector-tiles.md): most buildings and
nearly all roads are mapped already, few places match, and with all three on the matching takes
long enough in one frame to freeze the page.

Not done yet: access and oneway (Overture's `access_restrictions`, with conditions), street
addresses, and review of the category table.

**Step 7** (Dec 12): one way to read values, in every step. Bryan asked for the source fields in a map,
so a formula reads `source.Name`, and the copy rule could be plain CEL. A formula reads **named maps**,
and nothing else by itself (`ExpressionMap`):
- **`source`**: the feature's source fields, as its data has them (Clean, Transform, and every step after).
- **`tags`**: its tags, after the Transform step (the steps after it).
- **`candidate`**: the tags of the feature on the map that Match compares it with, its match
  candidate (called `target` until later on Dec 12: the word also means a data mapping's tags).

So a Match rule is `same(tags.highway, candidate.highway) && sameKind(tags, candidate)`, and it can
read the source fields as well, which the help used to say it couldn't: `same(source.ROAD_NAME, candidate.name)`.
- **A name by itself is an error** that says how to write it (`Unknown name SURFACE: write
  source.SURFACE`), where it used to be a field. It took the place of the editors' warnings about a
  name by itself and a key without quotes.
- **The copy rule is a rule like the others**, the formula `source`. Its button puts it first. A
  formula that reads `source` as a whole (`Expression.wholeMaps`) reads every field, which Source
  Fields shows.
- **Formulas saved from Dec 10 to 12 aren't read as they were.** They named fields by themselves,
  and Match's `when` had `source` for the tags. The CEL formulas were a day or two old and only
  Bryan had saved any, so there's no code to upgrade them: his were fixed by hand. What pre.5 saved
  (`copy`/`constant` rows, `props`, `sameKeys`, `samePreset`) is still read. (Since Dec 29, only the
  `copy`/`constant` rows are: nobody needed the old rules.)
- **A Match rule's formula is saved as `formula`** (`ConflationRule.formula`), not `when`, whose
  `source` meant the tags.
- **Words:** the UI calls a rule's code its **formula**, as spreadsheets do (the f(x) button is
  Excel's), where it said "Rule Definition".

A key of a map that a formula reads by name, and that the feature doesn't have, is `null` (on a
copy of the values, shared by the formulas that read only by name). A formula that reads a map as
a whole gets the values as they are, so `"x" in source` is false when there's no `x`. If it also
reads keys by name, their nulls aren't among the map's keys for `exists()` or `size()` (since Dec 26),
but `"x" in source` does find an `x` that the formula names: `has(source.x)` is the way to ask.
