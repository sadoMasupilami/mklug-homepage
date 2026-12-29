# Michael Klug — Homepage

A hand-built, dependency-free static homepage for Michael Klug: Senior Platform Architect at
FULLSTACKS, Kubestronaut, guest lecturer at FH Joanneum and co-founder of Cloud Native Carinthia.

The design takes the claim literally: *the secure path, the easy path* is a marked trail. The hero
is a 3D relief of the region around Villach, and the red line on it is a computed least-cost route
up the Dobratsch. The rest of the page stays on that map: the focus areas are its legend, the career
is the elevation profile of the route, the talks are a signpost, the certifications are stamps in a
trail pass, and the contact section is a red-white-red trail blaze.

The site is bilingual (English at `/`, German at `/de/`) and has a light and a dark theme.

## Preview locally

From this directory, run:

```bash
python3 -m http.server 4173
```

Then open `http://localhost:4173` (English) or `http://localhost:4173/de/` (German). Opening the
files directly does not work, because the map and the icons are fetched.

## Project structure

- `index.html` — English page content, metadata and structured data
- `de/index.html` — German version with the same markup, section IDs and structured data
- `impressum.html` — legal disclosure, privacy note and map credits (German)
- `404.html` — GitHub Pages "not found" page
- `styles.css` — design tokens (light and dark palette), layout, components, no-JavaScript and
  print styles
- `script.js` — theme toggle, navigation, career profile, stamps, copy button and the terminal;
  strings switch between English and German based on `<html lang>`
- `terrain.js` — WebGL2 renderer for the relief: terrain, contour lines, water, route
- `stage.js` — connects the relief with the page: camera per section, labels, theme
- `assets/terrain.bin` — elevation grid, distance to water and the route (gzip, format in `terrain.js`)
- `assets/map.svg` — contour tiles for the focus section, the lake and the icons
- `assets/relief-*.webp` — still images of the relief, shown while loading and without WebGL2.
  Re-render them when the hero camera or the relief changes, and update `POSTERS` in `stage.js`
- `assets/fonts/` — self-hosted subsets of Sofia Sans, Sofia Sans Semi Condensed, Source Serif 4 and
  Geist Mono (SIL OFL 1.1)
- `assets/` — portrait, favicon, touch icon and social sharing cards (English and German)
- `robots.txt` and `sitemap.xml` — crawler and indexing metadata

## The map

Elevations and water come from the Copernicus DEM GLO-30, resampled to 640 × 527 cells of about 72 m.
Heights are drawn 1.55 times exaggerated. Gaps in the rivers of the source data, the longest
of them 1.5 km on the Gail, are bridged along the valley floor.

| | Distance | Steepest 200 m |
| --- | --- | --- |
| Straight line Villach to Dobratsch | 13.4 km | 56 % |
| Computed route | 16.7 km | 20 % |

The route is a shortest path (Dijkstra) on a 36 m grid with a cost that grows with the slope and
rises sharply above 12 %. It ignores roads, trails and property, so it is not a hiking
recommendation.

The credit line in the footer and in the Impressum is required by the Copernicus licence.

## Editing content

Both language versions are plain HTML. When you change content, update `index.html` and
`de/index.html` together, and keep the talk list in `script.js` (the terminal's `talks` command) in
step with the Talks section. Bump `dateModified` in the structured data and `lastmod` in
`sitemap.xml` when the content changes.

In the career section, `data-span` marks the part of the elevation profile that belongs to a job: 0
is January 2014, 600 is the end of 2026, one year is about 46.

## Privacy

Fonts and every other asset are served from this repository. The site sets no cookies, loads
no third-party scripts or fonts, and has no analytics. The only browser storage used is
`localStorage` for the chosen color theme.

## Deployment

The project has no build step and is published through GitHub Pages. `404.html` uses absolute
`/mklug-homepage/` paths, so update them if the site moves to a custom domain.

The current legal disclosure is written for a personal employee portfolio. Reassess it before
adding commercial services, analytics, forms, tracking, or a different operating entity.
