# Lessons: OSM data model

Entities, graphs, areas and validators.

- **An untagged way in a multipolygon is really the relation** — Multipolygon outer and inner ways usually carry no tags; the tags (e.g. `building=retail`) sit on the relation. Such a way is closed, but `way.geometry(graph)` returns `'line'` because `isArea()` finds no area-suggesting tag. Anything that asks "is this an area?" or "what is this?" about a way must check parent multipolygons, or it will treat building outlines as lines. A building can even be several closed outers in one relation. Several places handle this separately today (see `backlog/architecture.md`, `OsmWay.asFeature`).
- **Code can depend on data changed in place without saying so.** `UiOsmoseDetails` read an issue's details from the datum bound to its elements, which only had them because the loader changed that same object. When making data immutable, look for readers of the old object (d3-bound datums, `this.datum`), not only writers.
- **A graph's own copy that equals the base's by value has no shape of its own.** `commit()` compares by value, so it sees no change and stores no geometry; `graph.geometry()` reads the base object's shape for it.
- **`isArea()` needs the schema** — `tagSuggestingArea()` reads area keys from `SchemaSystem`, and the exceptions from two formulas (`FormulaSystem`). In unit tests without a schema, `building=yes` alone doesn't make a closed way an area; add `area=yes` to the fixture.
- **Apply validator autofixes one at a time** — An issue's `autoArgs` action was built from the graph as it was when the validator ran (edges, end nodes). Once one fix changes the graph, the other issues from that run may name nodes that were merged away or edges that were split, and a stale edge makes `actionAddMidpoint` add a node to no way. Apply one fix, look the entity up again, and validate again: `actionAutofix`, which autoconnect and Autofix All share. Find the issues again by kind and entities, not by ID: a fix that splits a segment changes the IDs of the other crossings on it. Test fixtures for merges need `version` on existing nodes: `actionConnect` keeps the node with a version, otherwise the last one.
- **Merging nodes keeps the one with a version** — `actionConnect` (behind `actionMergeNodes` and
  the validators' fixes) keeps the first node that has a `version`, and if none has one, the last.
  Test fixtures usually have no versions, so a merge of a new node into an existing one can keep
  the new node's ID, and a test that expects the existing node's ID fails. Give the fixtures a
  version, or tell the node by its place (the conflation tests' `withEndJoins` does).
