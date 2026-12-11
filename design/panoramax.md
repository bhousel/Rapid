# Panoramax

Panoramax (https://panoramax.fr) is a federation of street-level photo servers, run by the OSM
community (OpenStreetMap France), IGN and others. Rapid shows its photos as a photo layer, like
Mapillary, KartaView and Streetside.

> **Status:** A photo layer (Dec 2026): photos and sequences on the map, a viewer for flat and
> 360° photos, stepping along a sequence. The open questions are below.

## What it owns

| Part | File | What it does |
|---|---|---|
| The service | `services/PanoramaxService.ts` | Loads the tiles and the photos, keeps them in `SpatialSystem`, and draws the viewer in the photo viewer |
| The map layer | `pixi/PixiLayerPanoramaxPhotos.ts` | The sequences, and a marker for each photo, with its view cone |
| Pannellum | `util/pannellum.ts` | Loads the 360° viewer once, for Panoramax and Streetside |

It's started when the layer is first turned on (`autoStart` is off), like the other photo services.

## Where the data comes from

Rapid reads the federation's catalog at `https://api.panoramax.xyz` (`apiURL`), which has every
server's photos, and needs no API key. It's a STAC API. Rapid uses three parts of it:

- `api/map/{z}/{x}/{y}.mvt`: vector tiles, up to z15. Every tile has a `sequences` layer; only the
  z15 tiles have a `pictures` layer. The worker parses them (`network:fetchAndParseMVT`).
- `api/pictures/{id}`: one photo as a STAC item, when it's selected: the URLs of its sizes (`sd`,
  `hd`), who took it, its license, and the photos before and after it in its sequence.
- The photo files themselves, on whichever server holds the photo (they send CORS headers, which
  Pannellum needs).

Rapid takes the sequences from z14 tiles, at any zoom from 12, and the photos from z15 tiles from
zoom 15. A z15 tile can be big: one in central Paris is 1.9 MB, with 17,000 photos. The z14 tile
around it, with only sequences, is 140 KB.

A photo from a tile is a `MarkerData` in `panoramax-images`, without its URLs. When it's selected,
its item is looked up, and the photo is replaced by one that has them (`detailsLoaded`). A photo
from the URL doesn't need a tile: its item says where it is.

## The viewer

A flat photo is an image you can drag and zoom, like KartaView's. A 360° photo is in Pannellum,
like Streetside's, and its view cone on the map follows where the user looks. The photo is the
`sd` size, unless the user asks for "High resolution" (the original, which can be bigger than a
weak GPU's largest texture, for a 360° photo). The arrow keys and the buttons step along the
sequence, using the item's `prev` and `next` links, so they can reach photos that aren't loaded.
Selecting a photo never changes what's selected on the map.

## Decisions

- **The federation's catalog, not one server.** It's what the Panoramax website and other editors
  use, and it has every server's photos. `apiURL` can point at one server's API instead, which has
  the same paths.
- **No username filter.** The tiles say which account took a photo, not its name, so the photo
  filters don't offer Panoramax usernames (the date and flat/360° filters work).
- **One Pannellum loader.** Streetside loaded Pannellum itself, and would have waited forever if
  Panoramax added it to the page first. Both use `utilLoadPannellumAsync` now.

## Open questions

- **Dense places.** Where there are many photos (central Paris at zoom 17: 49,000 markers drawn), every
  photo is a marker, and the markers cover the map, as Mapillary's do. Drawing fewer of them when
  they're dense would help the map and weak hardware, for every photo layer.
- **Reporting a photo.** Panoramax takes reports (`POST api/reports`); the viewer only links to the
  photo on panoramax.xyz, where it can be reported.
- **A server of one's own.** A team running its own Panoramax server may want Rapid to read it
  (`apiURL`), or both it and the catalog.
