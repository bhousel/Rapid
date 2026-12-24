# Backlog: Public domain datasets

50 datasets in the public domain (or CC0, PDDL, Germany's "Zero" license) that the catalog doesn't have, to choose
from for `data/rapid_datasets.json5`. Found Dec 22 2026. Each of these loaded in Rapid that day, near one
place: nobody has looked at how good the data is, or written its Transform. To try one, paste its link into
Add Custom Dataset. A license that allows it isn't the same as OSM wanting it: see OSM's
[import guidelines](https://wiki.openstreetmap.org/wiki/Import/Guidelines).

The search was best in the United States, the Netherlands and Germany. It found nothing that qualified in France,
the UK, Spain, Poland, the Nordic countries but Sweden, Australia, New Zealand, the Middle East or mainland Africa.

## United States

The USGS datasets have one license page, which blocks scripts. The Forest Service's say CC0 on the
dataset, but its hub's feed says CC BY 4.0: ask before adding one.

| Dataset | Features | License | ID field | Notes |
|---|---|---|---|---|
| [USGS National Digital Trails](https://carto.nationalmap.gov/arcgis/rest/services/transportation/MapServer/37) | 640,834 | [Public domain](https://www.usgs.gov/faqs/what-are-terms-uselicensing-map-services-and-data-national-map) | `permanentidentifier` | From many agencies. Includes snow and water trails (`trailtype`) |
| [USFS National Forest System Trails](https://apps.fs.usda.gov/arcx/rest/services/EDW/EDW_TrailNFSPublish_01/MapServer/0) | 86,541 | [CC0](https://www.arcgis.com/sharing/rest/content/items/0969eb1cbb2f4a1d861ee58fff587cc2?f=json) | `trail_cn` | Also in the USGS trails. ID repeats |
| [USFS Motor Vehicle Use Map Roads](https://apps.fs.usda.gov/arcx/rest/services/EDW/EDW_MVUM_01/MapServer/1) | 152,436 | [CC0](https://www.arcgis.com/sharing/rest/content/items/5137012764df4f2abbd66e8077d51f38?f=json) | `rte_cn` | Check imagery: some are closed or overgrown. ID repeats |
| [USFS Recreation Sites](https://apps.fs.usda.gov/arcx/rest/services/EDW/EDW_InfraRecreationSites_01/MapServer/0) | 32,181 | [CC0](https://www.arcgis.com/sharing/rest/content/items/276a0a31bb68477da4825e78b04d455e?f=json) | `site_cn` | Type is in `site_subtype` |
| [USGS Fire and EMS Stations](https://carto.nationalmap.gov/arcgis/rest/services/structures/MapServer/51) | 52,001 | [Public domain](https://www.usgs.gov/faqs/what-are-terms-uselicensing-map-services-and-data-national-map) | `permanent_identifier` | Same server: police (53), hospitals (49), post offices (38), cemeteries (37) |
| [USGS Schools](https://carto.nationalmap.gov/arcgis/rest/services/structures/MapServer/58) | 109,905 | [Public domain](https://www.usgs.gov/faqs/what-are-terms-uselicensing-map-services-and-data-national-map) | `permanent_identifier` | Some have closed or moved |
| [Railroad Grade Crossings](https://services.arcgis.com/xOi1kZaI0eWDREZv/arcgis/rest/services/NTAD_Railroad_Grade_Crossings/FeatureServer/0) | 242,073 | [Public domain](https://services.arcgis.com/xOi1kZaI0eWDREZv/arcgis/rest/services/NTAD_Railroad_Grade_Crossings/FeatureServer/0?f=json) | `CrossingID` | Includes bridges, closed and private crossings |
| [Alternative Fueling Stations](https://services.arcgis.com/xOi1kZaI0eWDREZv/arcgis/rest/services/Alternative_Fueling_Stations/FeatureServer/0) | 105,461 | [Public domain](https://services.arcgis.com/xOi1kZaI0eWDREZv/arcgis/rest/services/Alternative_Fueling_Stations/FeatureServer/0?f=json) | `id` | About 92,000 are electric. Many are at the address, not the charger |
| [U.S. Wind Turbine Database (Minnesota copy)](https://enterprise.gisdata.mn.gov/aghost/rest/services/us_mn_state_mngeo/util_uswtdb/FeatureServer/0) | 2,726 | [Public domain](https://www.arcgis.com/sharing/rest/content/items/a334160bc9794ac791c6c14407348738?f=json) | `case_id` | Minnesota only. The national server answered 503 all day: try it again |
| [Cambridge, MA Sidewalk Centerlines](https://services1.arcgis.com/WnzC35krSYGuYov4/arcgis/rest/services/Sidewalk_Centerlines/FeatureServer/0) | 13,412 | [PDDL](https://www.arcgis.com/sharing/rest/content/items/4e6dfca9b6bc4b83baee399e274672f3?f=json) | `OBJECTID` | `TYPE` tells sidewalks from crosswalks and footpaths |
| [Cambridge, MA Bike Racks](https://services1.arcgis.com/WnzC35krSYGuYov4/arcgis/rest/services/Bike_Racks/FeatureServer/0) | 2,893 | [PDDL](https://www.arcgis.com/sharing/rest/content/items/0471709fa478463f9d495e60b7f71054?f=json) | `GlobalID` | Keep `Status` "Existing" |
| [San Francisco Bicycle Parking](https://data.sf.gov/resource/hn4j-6fx5.geojson?$limit=20000) | 6,035 | [PDDL](https://data.sf.gov/api/views/hn4j-6fx5.json) | `objectid` | A GeoJSON file |
| [Kentucky Speed Limits](https://services2.arcgis.com/CcI36Pduqd0OR4W9/arcgis/rest/services/Speed_Limits_Public/FeatureServer/0) | 11,216 | [CC0](https://www.arcgis.com/sharing/rest/content/items/dfcc5b766a784fc1bce06ce207bcb969?f=json) | `ITEM_ID` | For the tag, not the lines. ID repeats |
| [Kentucky Bicycle and Pedestrian Facilities](https://services2.arcgis.com/CcI36Pduqd0OR4W9/arcgis/rest/services/Bike_Pedestrain_Facilities_Public/FeatureServer/0) | 42,030 | [CC0](https://www.arcgis.com/sharing/rest/content/items/88d413c93e9741c4b13e187eab10306e?f=json) | `ITEM_ID` | Lines follow the road, not the sidewalk. ID repeats |
| [Kentucky Recreational Trails](https://services3.arcgis.com/ghsX9CKghMvyYjBU/arcgis/rest/services/Ky_Recreational_Trails/FeatureServer/0) | 894 | [CC0](https://www.arcgis.com/sharing/rest/content/items/92347af3843f4723a58d2326c225643d?f=json) | `OBJECTID` |  |
| [Boston Trees](https://services.arcgis.com/sFnw0xNflSi8J0uh/arcgis/rest/services/BPRD_Trees/FeatureServer/0) | 55,227 | [PDDL](https://data.boston.gov/dataset/bprd-trees) | `id` | The licence page blocks scripts: look at it in a browser |
| [Boston Fire Hydrants](https://gisportal.boston.gov/arcgis/rest/services/PublicSafety/OpenData/MapServer/0) | 13,747 | [PDDL](https://www.arcgis.com/sharing/rest/content/items/1b0717d5b4654882ae36adc4a20fd64b?f=json) | `feature_id` | From 2019 |
| [USGS 3D Hydrography Program Flowlines](https://hydro.nationalmap.gov/arcgis/rest/services/3DHP_all/MapServer/50) | 30,251,533 | [Public domain](https://www.usgs.gov/faqs/what-are-terms-uselicensing-map-services-and-data-national-map) | `id3dhp` | NHD's successor. Most of it is still NHD's data. Server is slow at times |
| [USGS 3D Hydrography Program Waterbodies](https://hydro.nationalmap.gov/arcgis/rest/services/3DHP_all/MapServer/60) | 7,158,943 | [Public domain](https://www.usgs.gov/faqs/what-are-terms-uselicensing-map-services-and-data-national-map) | `id3dhp` | NHD's successor, as above |
| [USGS GNIS Landforms](https://carto.nationalmap.gov/arcgis/rest/services/geonames/MapServer/5) | 243,770 | [Public domain](https://www.usgs.gov/faqs/what-are-terms-uselicensing-map-services-and-data-national-map) | `gaz_id` | Partly imported into OSM years ago. Layer 7 has water names |
| [USGS Airport Runways](https://carto.nationalmap.gov/arcgis/rest/services/transportation/MapServer/28) | 14,964 | [Public domain](https://www.usgs.gov/faqs/what-are-terms-uselicensing-map-services-and-data-national-map) | `globalid` | Areas; OSM maps runways as lines |
| [National Bridge Inventory](https://services.arcgis.com/xOi1kZaI0eWDREZv/arcgis/rest/services/NTAD_National_Bridge_Inventory/FeatureServer/0) | 624,193 | [Public domain](https://services.arcgis.com/xOi1kZaI0eWDREZv/arcgis/rest/services/NTAD_National_Bridge_Inventory/FeatureServer/0?f=json) | `STRUCTURE_NUMBER_008` | Points can be well off the bridge. ID repeats between states |
| [North American Rail Network Lines](https://services.arcgis.com/xOi1kZaI0eWDREZv/arcgis/rest/services/NTAD_North_American_Rail_Network_Lines/FeatureServer/0) | 302,774 | [Public domain](https://services.arcgis.com/xOi1kZaI0eWDREZv/arcgis/rest/services/NTAD_North_American_Rail_Network_Lines/FeatureServer/0?f=json) | `FRAARCID` | For owner and subdivision names; OSM has better lines |
| [Dams](https://services.arcgis.com/xOi1kZaI0eWDREZv/arcgis/rest/services/NTAD_Dams/FeatureServer/0) | 92,675 | [Public domain](https://services.arcgis.com/xOi1kZaI0eWDREZv/arcgis/rest/services/NTAD_Dams/FeatureServer/0?f=json) | `federalId` | Points; OSM maps dams as lines or areas |

## Europe

| Dataset | Features | License | ID field | Notes |
|---|---|---|---|---|
| [NWB road segments (wegvakken)](https://geo.rijkswaterstaat.nl/arcgis/rest/services/GDR/nwb_wegen/MapServer/2) | 1,673,743 | [CC0 1.0](https://nationaalgeoregister.nl/geonetwork/srv/dut/catalog.search#/metadata/60caa9e5-60c5-4072-a575-e11ef5a07mgl) | `wvk_id` | `bst_code` separates roads, cycle paths and footpaths |
| [WEGGEG maximum speeds, daytime](https://geo.rijkswaterstaat.nl/arcgis/rest/services/GDR/weggeg/MapServer/15) | 6,330 | [CC0 1.0](https://nationaalgeoregister.nl/geonetwork/srv/dut/catalog.search#/metadata/af0190ba-c554-4d72-a745-8ded8fb67b51) | `fk_veld4` | National roads only |
| [Waterway navigation marks, floating](https://geo.rijkswaterstaat.nl/arcgis/rest/services/GDR/vaarweg_markeringen/MapServer/1) | 10,039 | [CC0 1.0](https://nationaalgeoregister.nl/geonetwork/srv/dut/catalog.search#/metadata/be1b1514-8d1f-48e1-9624-fee9b784138b) | `benam_cod` | Fixed marks are layer 3 |
| [Zwolle road parts, with sidewalks](https://gisservices.zwolle.nl/arcgis/rest/services/BOR_groen_wegen/FeatureServer/17) | 42,728 | [Public Domain Mark](https://www.arcgis.com/home/item.html?id=32ae63c1f59c4819b3e385d4d1083aa7) | `BEHROBJOMS` | Areas of each part of a street, so a guide for drawing sidewalks |
| [Breda benches](https://services-eu1.arcgis.com/SgHNk1qzR4I13Wum/arcgis/rest/services/Zitbanken/FeatureServer/0) | 2,878 | [CC0](https://www.arcgis.com/home/item.html?id=b22f8e22b28047b0ae1a11b73cbd7adb) | `IDENTIFICATIE` |  |
| [Breda trees](https://services-eu1.arcgis.com/SgHNk1qzR4I13Wum/arcgis/rest/services/Bomen/FeatureServer/0) | 117,512 | [CC0](https://www.arcgis.com/home/item.html?id=2562b6a480ca4b1e97b91c29705fbdeb) | `GlobalID` | With species. Very dense |
| [Weirs in Drents Overijsselse Delta](https://services6.arcgis.com/BZiPrSbS4NknjGsQ/arcgis/rest/services/Stuw_20_03_2018/FeatureServer/0) | 1,773 | [CC0](https://www.arcgis.com/home/item.html?id=cff10cd26f7745b48426cb0e49721256) | `KSTIDENT` | From 2018 |
| [Rostock benches](https://geo.sv.rostock.de/download/opendata/baenke/baenke.json) | 3,319 | [CC0 1.0](https://www.opendata-hro.de/api/3/action/package_show?id=baenke) | `uuid` | A 1 MB GeoJSON file: a quick test |
| [Rostock buildings](https://geo.sv.rostock.de/download/opendata/gebaeude/gebaeude.json) |  | [CC0 1.0](https://www.opendata-hro.de/api/3/action/package_show?id=gebaeude) | `uuid` | A 39 MB file. Leave out `unterirdisch` (underground) |
| [Moers bike stands](https://gisdata.krzn.de/files/opendatagis/Moers/Fahrradstaender_4326.geojson) | 1,585 | [dl-de/zero-2-0](https://data.europa.eu/api/hub/search/datasets/413e7f22-2d77-4c78-9db5-18a072ecc95e) |  | A GeoJSON file. No fields, no ID |
| [Cologne addresses](https://geoportal.stadt-koeln.de/arcgis/rest/services/basiskarten/adressen_gesamt/MapServer/0) | 161,728 | [dl-de/zero-2-0](https://data.europa.eu/api/hub/search/datasets/c2f2e522-00c5-4c0c-9168-d60e716020a3) | `nummer` | `strasse_amtlich` has the full street name |
| [Kreis Lippe addresses](https://services-eu1.arcgis.com/H1pvqvVi8lTTXlkG/arcgis/rest/services/AU_Adressen_Kreis_Lippe_Public/FeatureServer/0) | 103,752 | [dl-de/zero-2-0](https://www.arcgis.com/home/item.html?id=bc9ee29bd0574850976e25803e850714) | `OBJECTID` | From 2022 |
| [Luxembourg addresses (BD-Adresses)](https://download.data.public.lu/resources/adresses-georeferencees-bd-adresses/20261221-033141/addresses.geojson) |  | [CC0](https://data.public.lu/api/1/datasets/adresses-georeferencees-bd-adresses/) | `id_caclr_bat` | An 81 MB file, at a URL that changes with each update |
| [Malmö buildings](https://opendata-api.malmo.se/dataset/7c1d6209-09e1-423e-a093-99c0fc1b9607/resource/8d6a0001-b53e-4bcf-9691-d4eb27905f32/download/byggnader.geojson) |  | [CC0](https://opendata-api.malmo.se/api/3/action/package_show?id=7c1d6209-09e1-423e-a093-99c0fc1b9607) |  | A 44 MB file, no ID. Keep `STATUS` "befintlig" (existing) |
| [Malmö trees](https://opendata-api.malmo.se/dataset/0d9523fd-40da-4e6f-8a90-981f61034ff3/resource/1fc8d406-9bd2-481d-9b80-885cd5e3655c/download/trad.geojson) |  | [CC0](https://opendata-api.malmo.se/api/3/action/package_show?id=0d9523fd-40da-4e6f-8a90-981f61034ff3) | `objnr` | A 55 MB file |
| [Jönköping hiking trails](https://gis.jonkoping.se/arcgis/rest/services/open_data_digg/MapServer/35) | 49 | [CC0](https://www.arcgis.com/home/item.html?id=a4c5f70b6af147f9b2080a9f0dbe20b3) | `GlobalID` | Small |
| [Tirol cycling and mountain bike routes](https://services3.arcgis.com/hG7UfxX49PQ8XkXh/arcgis/rest/services/Radrouten_Tirol/FeatureServer/0) | 1,110 | [CC0](https://www.arcgis.com/home/item.html?id=20902d00da724a5bb211094bc02f33ea) | `OBJECTID` | Whole routes, so better for relations |
| [Pardubice region bus stops](https://services.arcgis.com/S6UQzkU4EoJgYA53/arcgis/rest/services/Autobusové_zastávky_IREDO/FeatureServer/22) | 2,161 | [CC0](https://www.arcgis.com/home/item.html?id=e37ccacd002d4909a0931ff62223d3b8) | `czst` | One point can be both directions |

## Elsewhere

| Dataset | Features | License | ID field | Notes |
|---|---|---|---|---|
| [OurAirports World Airports](https://services2.arcgis.com/jUpNdisbWqRpMo35/arcgis/rest/services/Airports28062017/FeatureServer/0) | 86,242 | [Public domain](https://ourairports.com/data/) | `airports_csv_id` | Esri Deutschland's copy. Crowd-sourced |
| [Haiti Road Network (CNIGS)](https://services8.arcgis.com/tPY1NaqA2ETpJ86A/arcgis/rest/services/Haiti__Network_Road/FeatureServer/0) | 78,148 | [Public domain / CC0 (label on HDX and on the hosted copy)](https://data.humdata.org/dataset/haiti-roads) | `cod_tronc` | Drawn from 2002 imagery, before the earthquake. No road class |
| [County of Brant Building Footprints](https://services1.arcgis.com/ZG34JIhRAfwP1ItJ/arcgis/rest/services/Building_Footprint_OpenData_view/FeatureServer/0) | 23,161 | [CC0](https://www.arcgis.com/home/item.html?id=94f3cb7f46b74b979e56ad8356b33cf2) | `OBJECTID` |  |
| [County of Brant Civic Addresses](https://services1.arcgis.com/ZG34JIhRAfwP1ItJ/arcgis/rest/services/Civic_Addressing_Open_Data_view/FeatureServer/0) | 19,502 | [CC0](https://www.arcgis.com/home/item.html?id=cfcb7930439e42b386410b716869d170) | `GLOBALID` | Street type and direction are separate fields. Leave out the postal codes (Canada Post claims them) |
| [County of Brant Sidewalks](https://services1.arcgis.com/ZG34JIhRAfwP1ItJ/arcgis/rest/services/Sidewalks_view/FeatureServer/0) | 1,154 | [CC0](https://www.arcgis.com/home/item.html?id=266b149e664c4cd0a583bd8a3aebb67e) | `OBJECTID` | With material and width |
| [Brant Trail Network](https://services1.arcgis.com/ZG34JIhRAfwP1ItJ/arcgis/rest/services/Trail_Network_OpenData_view/FeatureServer/0) | 47 | [CC0](https://www.arcgis.com/home/item.html?id=daa3054d94a64d05b2d3b6fdf3f0314b) | `GLOBALID` |  |
| [County of Brant Road Speed Limits](https://services1.arcgis.com/ZG34JIhRAfwP1ItJ/arcgis/rest/services/Road_Speed_Limits/FeatureServer/0) | 2,168 | [CC0](https://www.arcgis.com/home/item.html?id=f5c19d20718e4af29954970687e4add1) | `GlobalID` | With lanes, surface and one-way: for tags |
| [County of Brant Trees](https://services1.arcgis.com/ZG34JIhRAfwP1ItJ/arcgis/rest/services/Trees/FeatureServer/0) | 12,077 | [CC0](https://www.arcgis.com/home/item.html?id=e5c28fb49675490299309d5df4a6c878) | `GLOBALID` | With species |

## Need something first

- **A license we can point to.** Vitória, Brazil (addresses, trees, bus stops) and Brasília (820,048 buildings,
  streets, parking, pitches, trails) load, but their permission is only in emails that
  [AddressForAll](https://www.addressforall.org) keeps. Trails of the
  [Fish and Wildlife Service](https://services.arcgis.com/QVENGdaPbd4LUkLV/arcgis/rest/services/FWS_HQ_Trails_Cycle_3_Public_View/FeatureServer/1)
  and roads of the [BLM](https://gis.blm.gov/arcgis/rest/services/transportation/BLM_Natl_GTLF_Public_Display/MapServer/0)
  load too, but don't say that they're public domain.
- **All the Places** (CC0, 46.7 million shops and branches, PMTiles). Its server allows rapideditor.org but not
  a dev build, and its URL changes with each run ([`latest.json`](https://data.alltheplaces.xyz/runs/latest.json) has it).
- **OGC API Features**, which Rapid can't load. One loader would open the
  [Dutch buildings and addresses](https://api.pdok.nl/kadaster/bag/ogc/v2/collections/pand) and the
  [buildings of North Rhine-Westphalia](https://ogc-api.nrw.de/lika/v1/collections/gebaeude_bauwerk).
- **WFS**, which Rapid can't load: Berlin's 962,545 trees, and the cycle network of Flanders.
- **A GeoJSON URL that has no extension.** Rapid goes by the extension. Belgium's
  [level crossings](https://opendata.infrabel.be/api/explore/v2.1/catalog/datasets/geoow/exports/geojson) (CC0) need only that.
- **CORS.** Their servers don't let a web page read them, so we'd have to host a copy: National Park Service trails,
  Bottrop's traffic signs, and the files on HDX (Nepal's health facilities, water sources in Haiti).
