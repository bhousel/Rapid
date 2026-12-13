# Fotoshi presentation

These components preserve the hosted Fotoshi iD interface. The source reference is
`atlascove/fotoshi_osm_id` commit `9798ac391d61290fb6b2ed984a35ea1fed77cd23`
(ISC). They receive localization, SVG rendering and native operation callbacks;
they do not own a second editor, network scheduler or spatial index.

`HostedFotoshiUI.js` composes viewer, filmstrip, attribution, mapping card,
reference actions and tag review. Both suggestion sources use `tag_panel.js`
for the same add/check/swap/copy controls. `UiFotoshiViewer.ts` adapts native
Rapid graph, selection, presets, history and sources. `legend.js` owns the viewer legend.
All mutable state belongs to an instance.

The viewer bridge and core viewer factory are type checked. Components receive
only the host capabilities in `FotoshiUIOptions`; closing goes through Rapid's
`PhotoSystem`. D3 selections use `$` names and enter selections use `$$`.
Translations use one structured `fotoshi` namespace in `data/core.yaml`.
Mounted control labels refresh on render without resetting OCR text or history.
The server gateway lives outside this repository; its stable URL does not depend
on the Fotoshi preview host.

The styles in `css/70_fotoshi.css` are scoped to Fotoshi. Native viewer shell
overrides apply only while Fotoshi owns the viewer and are released when another
provider takes over. Base OSM styles are not changed.

OCR and the original dependency-free opening-hours formatter live in
`modules/fotoshi/`. Simon Poole's
[OpeningHoursParser](https://github.com/simonpoole/OpeningHoursParser), copyright
2015 Simon Poole, MIT, was investigated as a reference. No Java source or binary
is copied, ported or bundled; the formatter is original code under this
repository's license. The hosted implementation used opening_hours.js 3.15.0
(LGPL-3.0-only) as an independent QA validator, not a runtime dependency.
