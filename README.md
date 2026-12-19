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

Tap **Evade** (bottom right) and pick one of two options:

**Escape far away**
- Picks a point about **50 km away** and routes there on real roads. If you're moving, it heads the way you're going (and up to 70° either side); if you're stopped, it tries all round the compass. If 50 km runs into the sea, it tries 25 km.
- **Can't double back:** the router is told to avoid the roads in a half-circle behind you (Valhalla `exclude_polygons`).
- **Checked before you get it:** every candidate is scored. A route is refused if it drives back over its own road, heads back toward the start by more than about 1.5 km once you're on your way, or is a big detour. You never get a back-and-forth route; you'd see "No clean way out from here yet" instead.
- **No tolls, ferries or dirt roads.** Private, gated and destination-only roads are avoided.
- **New way** picks a clearly different direction. Going off route rebuilds from where you are, still away from where you first pressed. Near the end, it carries on automatically.

**Nearest police station**
- Looks up police stations within 40 km, routes to the four nearest and takes the one that's quickest to reach.

Both use normal voice directions and speed-limit warnings. ✕ ends the route. In danger? Call 000.

**No live traffic:** the free map and routing services have no live traffic data, so routes can't steer around jams. Times use typical road speeds.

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

## Recording
When you press **Escape far away** or **Nearest police station**, Codriver starts recording one dashcam-style video: the rear camera full screen, the front camera in the corner, sound, and an overlay with your speed, the speed limit, the time, the road, your GPS position and a small map of the route. Tap the red **REC** pill (or end the route) to stop. The video and a GPS log (CSV) save to the phone's Downloads. Nothing is uploaded anywhere. If the app is closed mid-recording, it offers **Save last recording** next time it opens. Turn it off in settings (Record when Evade starts). Some phones can only run one camera at a time; then it records the rear camera only. Keep the app on screen while recording.
