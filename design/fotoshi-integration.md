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
place associations and mapping tools. Their hosted iD appearance and behavior
are the product reference; Mapillary is the reference for host integration methods.

## What is shared, and what is adapted

Preserve the provider contract between editors: identifiers, API response
meaning, attribution, photo eligibility, gallery order and tag-suggestion
provenance. Mapping actions must preserve their explicit acceptance and
existing-value safeguards, and the hosted viewer's controls and layout.

Adapt the host integration rather than transplanting iD infrastructure:
Rapid owns network scheduling, spatial indexes, photo selection, viewer
visibility, filters, Pixi rendering, edit history and changeset sources.
Fotoshi admits at most two tile reads at a time into that network system because
its tiles use a database-backed origin; it does not lower the shared network
limit or throttle other providers to Mapillary's or Fotoshi's requirements.
Do not bring iD's SVG layer, RBush cache, or provider
switching overrides along with the port. Mapillary follows this same split.

The custom Fotoshi viewer reuses its hosted components and scoped styles inside
Rapid's viewer shell. `UiFotoshiViewer` injects native graph, history, selection,
localization and edit callbacks. Presentation stays recognizable across editors;
no iD infrastructure is carried across to achieve that. The credential is
deployment configuration, not a reason to remove tools.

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
- OCR, selection, formatting, Undo, copy and cancellation behavior.
- An optional integration: disabling it stops its work, and other photo providers remain usable.

## Preview implementation and review boundaries

The preview includes the compact/expanded hosted viewer, attribution, filmstrip,
reference buttons with conflict guards, shared Fotoshi/Overture review controls,
OCR and opening-hours formatting, add/link actions, duplicate warnings, queue
navigation and legend. Geometry coverage uses native Pixi features and native
partial area fills. Existing/new visibility is exposed through photo sublayers.

Provider-owned UI components live in `modules/ui/fotoshi/`; data rules and OCR
live in `modules/fotoshi/`. The service handles fetching and associations; the
native viewer adapter translates explicit actions into undoable editor edits.
The OSM layer's own colors and labels remain native. Coverage is a separate
provider layer, rather than changes to OSM base styling. The hosted preview
provides the complete workflow for integration review.

Keep using the overlay API for the full port. The general browser-photo API
is useful for a photo-only provider, but is not a substitute for the place
association and independent-suggestion contract.

## Credential boundary

Use a separately named project credential for bounded overlay reads and OCR, with
independent request attribution. Keep it in the hosted proxy's encrypted
secret binding, never the browser bundle or repository. Do not reuse the
hosted iD credential. The proxy must validate origins and bounded read paths,
have deadlines and bounded inputs, and never become an arbitrary authenticated proxy.
OCR retains the API's public-image checks, quotas and kill switch.

Rapid uses the stable Fotoshi-owned gateway at
`https://editors.fotoshi.com/rapid/overlay` and `/rapid/ocr`. Its existing
`RapidOverlayApiToken` is held as an encrypted server-side binding; browser
requests never receive it. Gateway source, deployment and tests belong to the
Fotoshi API repository (`edge/editor-gateway/`), outside this editor contribution.
The API attributes requests to `rapid-bhousel`, separately from hosted iD.
Read paths, methods and query parameters are bounded, OCR inputs are limited,
and upstream calls have deadlines. OCR quota identities are daily HMACs of the
Cloudflare client IP/network, rather than exposing raw IPs upstream.

The proxy is intentionally public. Origin checks prevent arbitrary browser
origins from using it, but are not authentication: a scripted client can supply
an Origin header. Edge rate limiting of public overlay reads is an additional
operational control enforced by the gateway; storing
the key in a browser bundle or requiring contributor login is not a substitute.

The server's project-credential support and activation must be verified before
the hosted preview is described as live. Credentials are not an authorization
to submit edits: the editor retains its native OSM OAuth and upload controls.

Upstream maintainers do not need Cloudflare infrastructure, API credentials or
the preview deployment. The gateway bounds responses and inputs, applies separate
read/OCR limits and preserves backend OCR quotas. Origin checks are an abuse
control rather than authentication of public data reads.

## Preview validation

The focused service and photo-system tests cover independent capture
coordinates, gallery retention, stale provider selection, bounded proxy reads,
credential isolation and filter redraws. DOM tests cover live OSM headings,
legacy-reference guards and viewer ownership. The browser test uses simulated
provider responses and checks wrapping, shared-coordinate rendering and viewer
interaction without contacting Fotoshi or submitting OSM edits. Separate gateway
tests cover credential isolation, origin/path/method checks, response limits,
quota hashing and edge rate limits. Lifecycle regressions cover Escape, delayed
OSM loads following newer selections, drawing-default restoration and locale
changes without destroying OCR text or undo history.

The unmodified branch reproduces three full-suite `SchemaSystem` locale failures
(`en` versus `en-US`); its isolated schema tests pass. Keep that baseline issue
separate from provider regression results.
The drawing/undo browser test also fails its preset-search focus assertion on
the unmodified branch with the same Chromium. The other 33 existing browser
cases and the focused Fotoshi browser case pass when reconciled with reruns.
