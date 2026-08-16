# ⛽ Fuel Prices Card

A beautiful Lovelace card for the Home Assistant
[NSW Fuel Station](https://www.home-assistant.io/integrations/nsw_fuel_station/)
integration — local fuel prices, cheapest-first, with colour-coded pricing and
7-day trend sparklines.

![preview](preview.png)

## Features

- **Zero configuration** — auto-discovers every sensor carrying the
  `NSW Government FuelCheck` attribution attribute. Add Diesel/ULP/E10/etc.
  sensors later and they appear automatically.
- **Fuel-type tabs** — P95, P98, ULP, E10, Diesel, LPG, EV (auto-grouped).
- **Cheapest-first sorting** — the best price always on top, with a 🏆
  "Cheapest" badge.
- **Colour-coded pricing** — each price is tinted green → amber → red by its
  position in the group, with a **price-ladder bar** showing how it compares.
- **7-day trend sparklines** — pulled from the HA history WebSocket API
  (degrades gracefully — shows "no trend data" if history is unavailable).
- **Map view** — toggle between the price list and a Leaflet map with
  colour-coded station markers; click a marker for price, address and a
  one-click *Stop tracking* action. Needs station coordinates, which the
  [enhanced NSW Fuel Station integration](https://github.com/bobloblawlobslawbomb/ha-nsw-fuel-station)
  exposes — without them the card stays in list view automatically.
- **GUI editor** — configure the card visually in the card picker, no YAML
  required.
- **Theme-aware** — uses HA CSS variables, so it matches any theme, light or
  dark.
- **No dependencies** — no card-mod, no LitElement. One file.

## Install

### Recommended: HACS

1. HACS → **⋮ (three dots)** → **Custom repositories**
2. Repository: `https://github.com/<your-user>/ha-fuel-prices-card`
3. Category: **Frontend**
4. Click **Add**, then **Download** the card that appears.
5. Refresh your browser (Ctrl/Cmd+Shift+R).

HACS registers the frontend resource automatically and will notify you of
updates.

### Manual

1. Copy `fuel-prices-card.js` to `config/www/fuel-prices-card.js`.
2. Settings → **Dashboards** → ⋮ → **Resources** → **Add resource**:
   URL `/local/fuel-prices-card.js`, type **JavaScript Module**.
3. Add the card to any dashboard.

## Usage

Add the card to a dashboard:

```yaml
type: custom:fuel-prices-card
title: Fuel Prices · Armidale   # optional header
```

Or add it via the GUI picker and use the visual editor.

### Options

All options are optional:

```yaml
type: custom:fuel-prices-card
title: Fuel Prices               # header text (default: "Fuel Prices")
entities:                        # explicit sensor list (default: auto-discover)
  - sensor.ampol_foodary_armidale_p95
  - sensor.beardy_street_servo_diesel
fuel_types: [P95, Diesel]        # only show these tabs (default: all)
display_unit: '$'                # '$' → $2.11/L  |  'c' → 211¢ (default: '$')
show_sparkline: true             # 7-day trend mini-charts (default: true)
sparkline_days: 7                # history window for sparklines
compact: false                   # tighter rows
show_map: false                  # hide the map/list toggle (default: shown when coordinates exist)
```

## How it works

- **Discovery**: the NSW Fuel Station integration sets an `attribution`
  attribute (`Data provided by NSW Government FuelCheck`) on every sensor it
  creates — the card scans `hass.states` for that marker, so it never needs a
  sensor list. You can override with `entities:`.
- **Fuel type** is derived from the entity id suffix
  (`_p95`, `_p98`, `_ulp`, `_e10`, `_diesel`, `_lpg`, `_ev`), falling back to
  the friendly name.
- **Sparklines** use `history/history_during_period` over the WebSocket API,
  downsampled to ≤120 points, refreshed at most every 5 minutes.
- **Colours** interpolate green → red over the price range of the active fuel
  type, so the "best" price is always green and the worst always red,
  regardless of absolute price levels.

## Troubleshooting

| Symptom | Fix |
|---|---|
| Card shows "Custom element doesn't exist" | Resource not registered — check the install steps, and hard-refresh the browser (Ctrl/Cmd+Shift+R) |
| "No fuel sensors found" | The integration's sensors must be loaded; check they exist in Settings → Devices → NSW Fuel Station. Or set `entities:` explicitly |
| No sparklines ("no trend data") | HA history is unavailable (e.g. `recorder:` disabled for those entities) — the card falls back gracefully |
| Wrong prices | Sensors report in ¢/L; the card converts to $/L. Use `display_unit: 'c'` to show cents |

## License

MIT. Data shown is © NSW Government via FuelCheck.
