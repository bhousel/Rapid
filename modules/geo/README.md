# Geo

Geometry utilities for working with coordinates, shapes, and spatial calculations.

## Overview

This module holds Rapid's geometry and geography math: vectors, angles, distances, intersections, extents, projections, the viewport and its tiles, and the functions for line layout, matching and shape analysis built on them.

Much of it was the separate `@rapid-sdk/math` package from 2019 to 2026 (split out of iD, and moved back here in December 2026). `git log --follow` on a file shows its history from there.

This code is hot: it runs in the render and edit loops. Write it to do no more work than needed (no extra allocations, copies or guards in loops), and measure a change to a hot loop. Workers import these files too, so import the file you need rather than `index.ts`, and don't import the rest of Rapid from here (types are fine). `clean.ts` is the exception: it needs `lib/Expression.ts`.


## Key Files

| File | Description |
|------|-------------|
| `types.ts` | Shared types: `Vec2`, `Vec3`, `Quad`, `BBox`, `Tile`, `TransformProps` and others |
| `constants.ts` | `TAU`, `DEG2RAD`, `WORLD_SIZE`, `WORLD_ZOOM` and others |
| `number.ts` | Clamping and wrapping numbers |
| `vector.ts` | `vec*`: vector math in the plane, including the closest point on a path (`vecProject`) |
| `geo.ts` | `geo*`: distances and offsets on the earth, in meters |
| `proj.ts` | `proj*`: conversions between WGS84, world and screen coordinates |
| `geom.ts` | `geom*`: intersections, polygon tests and surrounding rectangles; line layout, samples along a line, and self-intersection tests |
| `Extent.ts` | A bounding box, immutable |
| `Transform.ts` | Translation, zoom and rotation |
| `Viewport.ts` | The visible map: a `Transform` and the dimensions, with conversions to and from the screen |
| `Tiler.ts` | Which tiles cover a viewport |
| `ortho.ts` | Orthogonalization utilities (squaring corners) |
| `overlap.ts` | How much two areas overlap, and how far apart their edges are (for matching a dataset's buildings against OSM's, by [Clipper2](https://github.com/countertype/clipper2-ts)) |
| `clean.ts` | Cleaning a dataset's features as they're loaded (the Clean step of [`design/dataset-flow.md`](../../design/dataset-flow.md)): merging points that are too close together, leaving out lines and areas that are too small |
| `band.ts` | The band along the inside of an area's edge, which a partial fill fills: the area minus its middle (offsetting by [Clipper2](https://github.com/countertype/clipper2-ts)) |
| `stroke.ts` | What a line builder makes from a line: the triangles that draw it (built once for any width), its outline at a distance, and whether a point is within a distance of it (see "The line builder" in [`design/graphics-system.md`](../../design/graphics-system.md)) |
| `index.ts` | Barrel export file |

## Common Functions

The `geom.ts` file includes:
- `geomLineDistances`, `geomPositionAlong`, `geomSamplesAlong`, `geomHeadingAlong` - Find the position at a distance along a line, positions evenly spaced along all of it, and the line's heading there, measured over a window (used by conflation)
- `geoMetersToWorld` - Convert a distance in meters to world units at a given latitude (used for conflation buffer radii)
- `geomLineSegments` - Break a line into evenly-spaced positions that share a heading (used to place oneway arrows and sided markers)
- `geoHasSelfIntersections` - Test whether a way being dragged or drawn intersects itself

The `stroke.ts` file includes:
- `geomStrokeMesh` - Build a line's triangles, with caps and joins. Each vertex is a point on the line and a direction away from it, so the mesh doesn't depend on the line's width
- `geomStrokePositions`, `geomStrokeUVs` - Work out the vertices' positions and texture coordinates for a width, into an array that can be reused
- `geomStrokeOutline` - The rings at a distance from a line: one around an open line, one outside and one inside a closed one (halos, and the path of a label inside an area). It doesn't clean up where an outline crosses itself
- `geomStrokeContains` - Whether a point is within a distance of a line (hit testing)

The `band.ts` file includes:
- `geomAreaBand` - The part of an area within a distance of its edge, as polygons with holes, or `null` if that's the whole area (it has no middle that far from its edge)

The `overlap.ts` file includes:
- `geomAreaOverlap` - The areas of two areas (polygons with holes, read even-odd) and of their intersection
- `geomEdgeDistance` - The shortest distance between the edges of two areas

The `ortho.ts` file includes utilities for:
- Detecting corner angles
- Scoring how far a shape is from orthogonal
- Determining whether a shape can be squared
