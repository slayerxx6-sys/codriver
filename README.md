# Codriver

A navigation web app you install on your phone's home screen. It gives turn-by-turn directions on a tilted 3D night map, and you can pick the **fastest** or the **shortest** route. It also shows your live speed and the speed limit. The design is deliberately minimal: a search bar and a settings button when you're not driving, and one instruction card plus one trip bar when you are.

## Put it on your phone

The app is live at **https://slayerxx6-sys.github.io/codriver/** (GitHub Pages, deployed from the `main` branch).

1. Open that link on your phone: Safari on iPhone, Chrome on Android.
2. Add it to your home screen:
   - iPhone: tap Share, then **Add to Home Screen**.
   - Android: tap ⋮, then **Install app**.
3. Open it from the new icon, tap **Start**, and allow location access.

**First-time setup (once):** in the repo, go to **Settings → Pages**, set **Source** to **Deploy from a branch**, and pick `main` and `/ (root)`.

## Fastest vs shortest

When you pick a destination, the app works out both routes and shows them side by side, with time, distance, arrival time, and how much quicker or shorter each one is. The other route is drawn in grey on the map. Tap one to choose it.

- **Shortest distance** takes whatever streets make the trip the fewest kilometres, back streets included, even if that's slower.
- **Avoid motorways / tolls / ferries** can be switched on right there or in Settings.
- The **Fastest / Shortest** button on the trip bar flips between Fastest and Shortest. If you're already driving, it reroutes you straight away. The app remembers your choice for next time.

Routing comes from Valhalla, the free FOSSGIS server also used by openstreetmap.org. If that server is down, the app falls back to OSRM. OSRM can't do the avoid options, and its "shortest" is just the shortest of the alternatives it offers.

## Evade

The **Evade** button (bottom right) builds a route that keeps taking you further away from where you pressed it.

- **Always away.** Turn points sit on a widening fan ahead of you, each one further from the start than the last, weaving left and right.
- **Can't double back.** The router is told to avoid every road in a half-circle behind you (Valhalla `exclude_polygons`). If the roads don't allow that, the blocked area shrinks before it's dropped. Turn points are "through" points, so there are no U-turns at them.
- **No dead ends.** Turn points only snap to proper through roads (tertiary to primary), never cul-de-sacs, service lanes, ramps or motorways. Private roads, gates and destination-only roads are avoided.
- **Checked before you get it.** Each press builds several candidate routes and scores them. A route is rejected if it drives back over road it already used (out-and-back), ever heads back toward the start by more than about 150 m, passes back near the start, contains a U-turn, gains less than 1.5 km, is a long detour, or the router had to snap a turn point to a road far away. In areas with sparse roads, it falls back from five weaving turn points to three, then to one far point, so the router just uses the real roads. A route that goes back and forth is never handed over; you'd get "No clean way out from here yet" instead.
- **Never just stops.** About 350 m before the end, the next leg is built automatically from where you are, still heading away from the original start. **New way** and going off route do the same.
- Voice directions and speed-limit warnings work as normal. **End** (the ✕ button) stops it.
- With no internet it can't build a route.

## Try it without driving

Pick a destination, choose a route, then tap **Simulate this drive**. The app drives the route for you, so you can check the directions, voice and speed warnings at home.

## Features

- Turn-by-turn spoken directions (Settings → Voice directions, with a choice of voice)
- Automatic rerouting when you leave the route, keeping your fastest or shortest choice
- Speed limit from OpenStreetMap, with a warning when you're over (tolerance 0, +3 or +5)
- Search, plus nearby Fuel, Coffee, Food, Toilets and Parking. Typing is locked above 10 km/h.
- Fuel type in Settings. On EV, "Fuel" finds chargers.

## Good to know

- There's no live traffic. Times are based on typical road speeds.
- The free services (Valhalla, OSRM, Nominatim, Overpass, CARTO maps) are fine for personal use, not for heavy traffic.
- Speed limits from OpenStreetMap can be missing or out of date. Road signs always win.

## Files

- `index.html`: layout and styles
- `core.js`: route maths, evade turn planning, instruction text, route-engine conversion, speed-limit parsing (no DOM; has tests)
- `app.js`: map, GPS, routing options, evade, navigation, voice and settings
- `sw.js`, `manifest.webmanifest`, `icons/`: what makes it installable and lets it open offline
