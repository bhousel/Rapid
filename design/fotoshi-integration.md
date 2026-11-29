# Fotoshi integration preview

This branch targets `bhousel/Rapid`, not the upstream Meta/Rapid or iD projects.
The preview is for review before proposing an upstream pull request.

## Reference: Mapillary's adaptation

| Responsibility | iD | This Rapid fork | Fotoshi decision |
| --- | --- | --- | --- |
| Provider APIs and identifiers | Graph/vector APIs, image/sequence IDs | Same APIs and IDs | Preserve the Fotoshi overlay API, photo OIDs, feature FIDs and deep-link meaning |
| Photo viewer | Mapillary-JS 4.1.2, provider wrapper | Mapillary-JS, provider wrapper | Keep provider functionality; mount it in `UiPhotoViewer` rather than replacing the host viewer |
| Requests | Provider fetch/controller bookkeeping | `NetworkSystem` | Use shared deduplication, cancellation, deadlines and bounded concurrency |
| Caches | Provider maps and RBush | Immutable `MarkerData` / `GeoJSONData` in `SpatialSystem` | Use spatial caches; no module-level mutable data or duplicate spatial index |
| Selection and filters | iD photo state and SVG events | `PhotoSystem`, native behavior events | Use native selection, URL handling, date/username/type filters and provider switching |
| Map rendering | SVG photo/sequence/detection layers | Batched Pixi photo/sequence/detection layers | Use native batches, hit testing, dirty-state handling and selected-photo ordering |
| Editor registration | Shared photo chooser and viewer hooks | Service registry, scene registry, photo system | Small registrations are normal; do not replace core systems or alter OSM base styles |
| Changeset credit | iD changeset machinery | `EditSystem` sources and `UiCommit` | Follow native machinery; do not add unsolicited hashtags |

The similarity is a boundary, not a line-count target. Fotoshi additionally has
place associations and mapping tools; these must remain explicitly accounted
for rather than disappearing because Mapillary has fewer such controls.

## What is shared, and what is adapted

Preserve the provider contract between editors: identifiers, API response
meaning, attribution, photo eligibility, gallery order and tag-suggestion
provenance. Mapping actions must preserve their explicit acceptance and
existing-value safeguards, even when their controls look different.

Adapt the host integration rather than transplanting iD infrastructure:
Rapid owns network scheduling, spatial indexes, photo selection, viewer
visibility, filters, Pixi rendering, edit history and changeset sources.
Fotoshi admits at most two tile reads at a time into that network system because
its tiles use a database-backed origin; it does not lower the shared network
limit or throttle other providers to Mapillary's or Fotoshi's requirements.
Do not bring iD's SVG layer, RBush cache, viewer positioning, or provider
switching overrides along with the port. Mapillary follows this same split.

Mapillary's external viewer library explains why its viewer implementation is
largely preserved. Fotoshi has a custom viewer, so preserve its useful behavior
without treating its iD DOM structure or stylesheet as a compatibility API.
Use Rapid's existing viewer shell and shared controls, with provider-scoped
content. The credential is deployment configuration, not a reason to change
which provider data is available.

Review parity by behavior, not by copied files. In particular, verify that
switching to Bing Streetside or Mapillary transfers viewer ownership, disabling
Fotoshi stops new work, delayed Fotoshi responses cannot reclaim selection,
and OSM attributes still come from Rapid's editable graph. Record any deferred
mapping tool before review; a smaller preview is not full parity.

## Functionality to preserve

- Photo and place identity, public-image eligibility, credit, licence and website/report links.
- Camera longitude/latitude and bearing; approximate place-sourced locations must not invent a bearing.
- Gallery navigation, including wrapping; selected photos above other photos at shared coordinates.
- `fotoshi=<photo_id>` and `ref:fotoshi=<fid>`, legacy-reference recognition, explicit edits and Undo.
- Existing OSM source attributes from the current editor graph, including local edits.
- Independent Fotoshi and Overture suggestions, with provenance and explicit acceptance kept separate.
- OCR, selection, formatting and cancellation behavior when the optional mapping tools are ported.
- An optional integration: disabling it stops its work, and other photo providers remain usable.

## Preview implementation and remaining parity

The first implementation establishes native service/layer/viewer ownership,
photo filters, immutable caching, attribution, gallery navigation and reference
actions. It must be tested before its shape becomes a precedent for more code.

Subject geometry coverage, mapping suggestion review, adding/linking unmapped
features, OCR and queue navigation still need native adapters. Rapid already
has an Overture/conflation workflow; evaluate reuse there rather than copying
an independent competing add/link system. These are parity work, not features
implicitly removed from the integration. Do not label the preview as complete
or open an upstream PR before the agreed inventory is reviewed.

Keep using the overlay API for the full port. The general browser-photo API
is useful for a photo-only provider, but is not a substitute for the place
association and independent-suggestion contract.

## Credential boundary

Use a separately named, read-only project credential for this fork, with
independent request attribution. Keep it in the hosted proxy's encrypted
secret binding, never the browser bundle or repository. Do not reuse the
hosted iD credential. The proxy must validate origins and bounded read paths,
have a deadline and cache, and never become an arbitrary authenticated proxy.

The server's project-credential support and activation must be verified before
the hosted preview is described as live. Credentials are not an authorization
to submit edits: the editor retains its native OSM OAuth and upload controls.

The `pages.dev` proxy URL is preview deployment configuration. Agree on a stable
provider-owned endpoint before proposing an upstream default; do not require
upstream maintainers to deploy this preview's Cloudflare project.

## Preview validation

The focused service, proxy and photo-system tests cover independent capture
coordinates, gallery retention, stale provider selection, bounded proxy reads,
credential isolation and filter redraws. DOM tests cover live OSM headings,
legacy-reference guards and viewer ownership. The browser test uses simulated
provider responses and checks wrapping, shared-coordinate rendering and viewer
interaction without contacting Fotoshi or submitting OSM edits.

The unmodified branch reproduces three full-suite `SchemaSystem` locale failures
(`en` versus `en-US`); its isolated schema tests pass. Keep that baseline issue
separate from provider regression results.
The drawing/undo browser test also fails its preset-search focus assertion on
the unmodified branch with the same Chromium. The other 33 existing browser
cases and the focused Fotoshi browser case pass when reconciled with reruns.
