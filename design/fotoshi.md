# Fotoshi

Fotoshi (https://fotoshi.com) collects photos of places: a shop's front, its sign, its menu, its
opening hours. Rapid shows them as a photo layer, like Mapillary and KartaView, and can read the text
on a photo. It came from [PR #16](https://github.com/bhousel/Rapid/pull/16) (issue #14), which brought
the viewer and mapping tools of Fotoshi's own iD build; this doc says what Rapid kept, and why.

> **Status:** A photo layer (Dec 2026). Places Rapid could add from Fotoshi, and Fotoshi tags,
> are open questions below.

## What it owns

| Part | File | What it does |
|---|---|---|
| The service | `services/FotoshiService.ts` | Loads places and photos, keeps them in `SpatialSystem`, and draws the viewer in the photo viewer |
| The map layer | `pixi/PixiLayerFotoshiPhotos.ts` | A marker for each photo, with its view cone |
| Reading text | `ui/UiFotoshiOcr.ts` | The box the user drags on a photo, and the text Fotoshi reads in it |
| Opening hours | `lib/opening_hours.ts` | Turns opening hours read from a sign into an `opening_hours` value |

It's started when the layer is first turned on (`autoStart` is off), like the other photo services.

## Where the data comes from

Fotoshi runs a gateway for Rapid at `https://editors.fotoshi.com/rapid`. It needs no API key: the key
stays on Fotoshi's server, and the gateway checks the page's origin (which keeps other sites from
using it, though it isn't authentication). It has three parts:

- `overlay/tiles/{z}/{x}/{y}`: the places in a z15 tile, each with one photo (`preview`).
- `overlay/places/{fid}`: one place, with all of its photos (`images`). Asked for when a photo of
  the place is selected, so the viewer can step through the rest.
- `ocr`: `POST { photo_id, box }` reads the text in a box on a photo. It answers 429 when someone
  reads too much.

Fotoshi's tiles come from a database, not a CDN, so Fotoshi asked for at most two in flight. The
service counts its own; it doesn't change `NetworkSystem`'s limits for everyone else.

A place is a `MarkerData` in the `fotoshi-places` cache, and each photo a `MarkerData` in
`fotoshi-images`. A tile's place has one photo, so it never replaces a place that has all of them.
Where the photo was taken and where its place is are two different things: a photo with no camera
location of its own is drawn where its place is, without a view cone (`isApproximate`).

A photo's ID in Rapid is `<place ID>.<photo ID>` (`photoID()`). The gateway can't look up a photo
by its own ID, and a tile has only one photo of each place, so the place is what Rapid needs to
show any other photo from the URL (`photo=fotoshi|<place ID>.<photo ID>`). The PR wrote a
`fotoshi_place` parameter into the URL for this; Rapid writes only `photo=`. Fotoshi's own ID goes
to its links and to `ocr`.

## The viewer

It's built like KartaView's: a `.photo-wrapper` in the photo viewer, with the shared controls and
footer. From top to bottom: the place's name and kind, the photo (drag and zoom it; zooming past
1.5× loads the largest copy), the text read from it, the place's other photos, and the attribution
(who took it, when, its license, and links to it and to report it on fotoshi.com). They're stacked,
so nothing covers the photo. The arrow keys step through the place's photos, and around at the end.

Selecting a photo never changes what's selected on the map, and never enters a mode. A user can
have a building selected and look through the photos of the shop in it.

## Reading text

The user turns it on in the viewer's controls, and drags a box on the photo (or reads the whole
photo). The text shows under the photo, with the box still drawn on it, so the user can check what
was read against what's there. The text can be copied, and "Format Opening Hours" turns opening
hours in it (or in the selected part) into an `opening_hours` value. Text from one photo goes away
when the photo changes.

The formatter is strict on purpose: it converts a schedule only when it understands every part of
it, and never guesses a day or whether a time is AM or PM. Holidays, seasons and other exceptions
make it give up rather than drop them. So it often gives up on real signs (`Segunda/Quinta`, with
a slash, isn't a range it knows), and that's better than a wrong value.

## Decisions

- **No Fotoshi tags.** Rapid doesn't write `fotoshi=*`, `ref:fotoshi=*` or `ref:gers=*`, and has
  no button to. The OSM community is still discussing them
  ([forum RFC](https://community.openstreetmap.org/t/rfc-fotoshi-tags-for-photo-id-and-feature-id/150632)),
  and Rapid writes no tags like these for its other photo services either. Fotoshi's API can find
  photos by OSM ID, so nothing in OSM is needed to show them.
- **No adding places from the viewer.** The PR had a card for places that aren't in OSM ("Add to
  OSM", "Link to existing"), and panels of tags from Fotoshi and Overture. It was a second way of
  adding data, beside Rapid's accept and ignore, and it didn't show the tags before adding them.
  Places to add belong in Rapid's dataset catalog (see the open questions).
- **The map shows photos, not places.** The PR drew Fotoshi's places, restyled the OSM features
  they're linked to, and showed photos only for the place under the pointer. Now every photo is a
  marker, like the other photo layers, and the OSM layer is left alone.
- **Rapid's strings and translations.** The PR's per-language files were merged over Transifex's
  translations at build time. The strings are in `data/core.yaml`, translated like the rest.

## Open questions

- **Fotoshi's places as a dataset.** Places that aren't in OSM could be a dataset in the catalog,
  accepted and ignored like any other (`dataset-flow.md`), with the photos to check them by. Some
  of Fotoshi's places come from Overture, which is a dataset already: attaching photos to those may
  be better than a second copy. (In Angra do Heroísmo, Dec 2026: 98 of 157 places were linked to
  OSM; of the other 59, 21 had an Overture ID.) Mapillary's detected objects and signs belong in
  the catalog too.
- **Tags, once the community settles them.** Then a way to add a photo's ID to the feature it shows,
  for every photo service, not only Fotoshi.
- **Photo kinds.** Fotoshi labels photos (outdoor, menu, entrance…). The PR could filter a place's
  photos by them; the viewer doesn't, yet.
- **Opening hours into the inspector.** The formatted value could go into the selected feature's
  `opening_hours` field, rather than the clipboard.
