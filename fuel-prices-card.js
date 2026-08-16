/* ============================================================================
 * fuel-prices-card — a beautiful Lovelace card for the Home Assistant
 * "NSW Fuel Station" integration (https://www.home-assistant.io/integrations/nsw_fuel_station/)
 *
 * Features:
 *   • Auto-discovers every sensor carrying the "NSW Government FuelCheck"
 *     attribution attribute — zero configuration required.
 *   • Groups sensors by fuel type (P95, P98, ULP, E10, Diesel, LPG, EV) with
 *     pill-tab switching.
 *   • Sorts cheapest-first, colour-codes each price by its position in the
 *     group (green → amber → red), and draws a "price ladder" bar.
 *   • Optional 7-day trend sparklines pulled from the Home Assistant history
 *     WebSocket API (degrades gracefully when unavailable).
 *   • Theme-aware: uses HA CSS variables, so it matches any HA theme, light
 *     or dark.
 *
 * Install:
 *   1. Copy this file to  <config>/www/fuel-prices-card.js
 *   2. Settings → Dashboards → ⋮ (top right) → Resources → Add resource
 *      URL: /local/fuel-prices-card.js   Type: JavaScript Module
 *   3. Add a card with  type: custom:fuel-prices-card
 *
 * Config (all optional):
 *   title: "Fuel Prices"          # header text (default: none/auto)
 *   entities: [sensor.xxx]        # explicit sensor list (default: auto-discover)
 *   fuel_types: [P95, Diesel]     # only show these fuel types (default: all)
 *   display_unit: '$'             # '$' = $2.11/L  |  'c' = 211¢  (default '$')
 *   show_sparkline: true          # 7-day trend mini-chart (default true)
 *   sparkline_days: 7             # history window for sparklines
 *   compact: false                # tighter rows
 *
 * License: MIT — free to use, modify and share.
 * ========================================================================== */

const FuelPricesCardVersion = '2.0.0';

/* ---------------------------------------------------------------------------
 * Constants
 * ------------------------------------------------------------------------ */

const FUEL_SUFFIXES = ['p95', 'p98', 'ulp', 'e10', 'diesel', 'lpg', 'ev'];
const FUEL_LABELS = {
  p95: 'P95',
  p98: 'P98',
  ulp: 'ULP',
  e10: 'E10',
  diesel: 'Diesel',
  lpg: 'LPG',
  ev: 'EV',
};
const FUEL_ORDER = ['P95', 'P98', 'ULP', 'E10', 'Diesel', 'LPG', 'EV'];

/* Brand detection: keyword → colour + icon. Falls back to the theme accent. */
const BRANDS = [
  { keys: ['ampol', 'caltex'], color: '#E2231A', icon: 'mdi:gas-station' },
  { keys: ['shell'], color: '#FFB800', icon: 'mdi:gas-station' },
  { keys: ['bp'], color: '#009639', icon: 'mdi:gas-station' },
  { keys: ['7-eleven', '7 eleven', 'seven eleven'], color: '#EA0029', icon: 'mdi:gas-station' },
  { keys: ['coles express', 'reddy'], color: '#E4002B', icon: 'mdi:gas-station' },
  { keys: ['woolworths', 'metro'], color: '#00875E', icon: 'mdi:gas-station' },
  { keys: ['liberty'], color: '#0057B8', icon: 'mdi:gas-station' },
  { keys: ['united'], color: '#003A70', icon: 'mdi:gas-station' },
  { keys: ['speedway'], color: '#0A6E3C', icon: 'mdi:gas-station' },
  { keys: ['puma'], color: '#D71920', icon: 'mdi:gas-station' },
  { keys: ['costco'], color: '#005DAA', icon: 'mdi:gas-station' },
  { keys: ['eg '], color: '#00843D', icon: 'mdi:gas-station' },
  { keys: ['gull'], color: '#D21F26', icon: 'mdi:gas-station' },
  { keys: ['on the run', 'otr'], color: '#F26522', icon: 'mdi:gas-station' },
  { keys: ['beardy', 'servo', 'fuel', 'petrol'], color: null, icon: 'mdi:gas-station' },
];

/* ---------------------------------------------------------------------------
 * Helpers
 * ------------------------------------------------------------------------ */

function brandFor(stationName) {
  const name = (stationName || '').toLowerCase();
  for (const brand of BRANDS) {
    if (brand.keys.some((k) => name.includes(k))) return brand;
  }
  return { color: null, icon: 'mdi:gas-station' };
}

function fuelTypeFor(entityId) {
  const m = entityId.match(/_([a-z0-9]+)$/);
  const suffix = m ? m[1].toLowerCase() : '';
  if (FUEL_SUFFIXES.includes(suffix)) return suffix.toUpperCase();
  return null; // caller decides fallback
}

function cleanName(friendlyName, fuelLabel) {
  let n = friendlyName || '';
  n = n.replace(new RegExp('\\s+' + fuelLabel + '$', 'i'), '');
  n = n.replace(/\s+/g, ' ').trim();
  return n || friendlyName || 'Fuel station';
}

/* Green → amber → red interpolation over a 0..1 range, HSL-based. */
function tierColor(t) {
  const hue = 150 - t * 150; // 150° green → 0° red
  return `hsl(${hue}, 72%, 42%)`;
}

function gradientCSS(minColor, maxColor) {
  return `linear-gradient(90deg, ${minColor} 0%, ${maxColor} 100%)`;
}

function fmtPrice(cents, unit) {
  if (cents === null || isNaN(cents)) return '—';
  if (unit === 'c') return `${Math.round(cents)}¢`;
  return `$${(cents / 100).toFixed(2)}`;
}

function fmtTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

/* ---------------------------------------------------------------------------
 * The card
 * ------------------------------------------------------------------------ */

class FuelPricesCard extends HTMLElement {
  constructor() {
    super();
    this._config = {};
    this._hass = null;
    this._history = null;
    this._historyAt = 0;
    this._activeFuel = null;
    this._prevPrices = {};
    this._mode = null; // 'list' | 'map'
    this._userMode = null; // explicit toggle choice (overrides default_mode)
    this._map = null;
    this._markers = new Map();
    this._mapTiles = null;
    this._leafletPromise = null;
    this._mapFallback = false;
    this._fittedIds = null;
    this._root = this.attachShadow({ mode: 'open' });
    // Persistent skeleton: the map container lives OUTSIDE the re-rendered
    // content so Leaflet isn't destroyed on every state update.
    this._root.innerHTML = `
      <style>${this._css()}</style>
      <div class="card"></div>
      <div class="map-root" hidden></div>
    `;
    this._cardEl = this._root.querySelector('.card');
    this._mapEl = this._root.querySelector('.map-root');
  }

  /* ---------- Lovelace lifecycle ---------- */

  setConfig(config) {
    if (!config || typeof config !== 'object') {
      throw new Error('fuel-prices-card: config must be an object.');
    }
    if (config.entities !== undefined && !Array.isArray(config.entities)) {
      throw new Error('fuel-prices-card: "entities" must be an array of entity ids.');
    }
    this._config = {
      title: config.title || '',
      entities: config.entities || null, // null → auto-discover
      fuel_types: Array.isArray(config.fuel_types) ? config.fuel_types : null,
      display_unit: config.display_unit === 'c' ? 'c' : '$',
      show_sparkline: config.show_sparkline !== false,
      sparkline_days: Number(config.sparkline_days) || 7,
      compact: !!config.compact,
      show_map: config.show_map !== false,
      default_mode: ['list', 'map'].includes(config.default_mode) ? config.default_mode : 'auto',
    };
    this._activeFuel = null;
    this._render();
  }

  set hass(hass) {
    this._hass = hass;
    this._render();
    if (this._config.show_sparkline) this._refreshHistory();
  }

  getCardSize() {
    const n = this._collect().length;
    return Math.max(3, Math.ceil((n || 4) / 3) + 1);
  }

  /* ---------- Data ---------- */

  _collect() {
    const cfg = this._config;
    const states = (this._hass && this._hass.states) || {};
    const items = [];
    const seen = new Set();

    const push = (eid, s) => {
      if (seen.has(eid) || !s) return;
      seen.add(eid);
      const attrs = s.attributes || {};
      let fuelLabel = fuelTypeFor(eid);
      if (fuelLabel) {
        fuelLabel = FUEL_LABELS[fuelLabel.toLowerCase()] || fuelLabel;
      } else {
        // Fall back to parsing the friendly name, e.g. "… Premium 95".
        const fm = (attrs.friendly_name || '').match(/(P95|P98|ULP|E10|Diesel|LPG|EV)/i);
        fuelLabel = fm ? fm[1].toUpperCase() : 'Fuel';
      }
      const brand = brandFor(attrs.station_name || attrs.friendly_name);
      const price = parseFloat(s.state);
      const available = s.state !== 'unavailable' && s.state !== 'unknown' && !isNaN(price);
      items.push({
        id: eid,
        name: cleanName(attrs.friendly_name, fuelLabel),
        stationName: attrs.station_name || cleanName(attrs.friendly_name, fuelLabel),
        stationId: attrs.station_id ?? null,
        fuelType: fuelLabel,
        price: available ? price : null,
        available,
        brand,
        latitude: attrs.latitude !== undefined ? Number(attrs.latitude) : null,
        longitude: attrs.longitude !== undefined ? Number(attrs.longitude) : null,
        address: attrs.address || null,
        lastUpdated: s.last_updated || null,
        spark: (this._history && this._history[eid]) || null,
      });
    };

    if (cfg.entities && cfg.entities.length) {
      cfg.entities.forEach((eid) => push(eid, states[eid]));
    } else {
      for (const [eid, s] of Object.entries(states)) {
        const attrs = (s && s.attributes) || {};
        const attribution = attrs.attribution || '';
        if (attribution.includes('NSW Government FuelCheck') || attribution.includes('NSW FuelCheck')) {
          push(eid, s);
        }
      }
    }

    return items;
  }

  _fuelTypes(items) {
    const present = [...new Set(items.map((i) => i.fuelType))];
    const wanted = this._config.fuel_types;
    const ordered = FUEL_ORDER.filter((f) => present.includes(f));
    const others = present.filter((f) => !FUEL_ORDER.includes(f)).sort();
    let list = ordered.concat(others);
    if (wanted && wanted.length) list = list.filter((f) => wanted.includes(f));
    if (!this._activeFuel || !list.includes(this._activeFuel)) this._activeFuel = list[0] || null;
    return list;
  }

  async _refreshHistory(force) {
    const cfg = this._config;
    if (!cfg.show_sparkline || !this._hass || !this._hass.callWS) return;
    if (!force && Date.now() - this._historyAt < 5 * 60e3) return;

    const ids = this._collect()
      .filter((i) => i.available)
      .map((i) => i.id);
    if (!ids.length) return;

    const start = new Date(Date.now() - (cfg.sparkline_days || 7) * 864e5).toISOString();
    try {
      const res = await this._hass.callWS({
        type: 'history/history_during_period',
        entity_ids: ids,
        start_time: start,
        no_attributes: true,
      });
      const hist = {};
      // HA 2025+: response is an object keyed by entity_id with compressed
      // points {s: state, a: attrs, lu: last_updated_epoch}. Older HA:
      // array of series, each [{entity_id, state, last_changed}, ...].
      const entries = Array.isArray(res)
        ? res.map((series, idx) => [series[0]?.entity_id || ids[idx], series])
        : Object.entries(res || {});
      for (const [eid, series] of entries) {
        if (!eid || !Array.isArray(series) || !series.length) continue;
        const pts = [];
        for (const st of series) {
          const raw = st.state !== undefined ? st.state : st.s;
          const v = parseFloat(raw);
          if (!isNaN(v)) pts.push(v);
        }
        if (pts.length >= 2) hist[eid] = this._downsample(pts, 120);
      }
      this._history = hist;
    } catch (err) {
      // History is a nice-to-have — never let it break the card.
      this._history = this._history || {};
    }
    this._historyAt = Date.now();
    this._render();
  }

  _downsample(pts, max) {
    if (pts.length <= max) return pts;
    const out = [];
    for (let i = 0; i < max; i++) {
      out.push(pts[Math.floor((i * (pts.length - 1)) / (max - 1))]);
    }
    return out;
  }

  /* ---------- Rendering ---------- */

  _render() {
    const items = this._collect();
    const fuels = this._fuelTypes(items);
    const active = this._activeFuel;
    const rows = items
      .filter((i) => i.fuelType === active)
      .sort((a, b) => {
        if (a.available !== b.available) return a.available ? -1 : 1;
        if (a.price !== b.price) return a.price - b.price;
        return a.name.localeCompare(b.name);
      });

    const prices = rows.filter((r) => r.available).map((r) => r.price);
    const min = prices.length ? Math.min(...prices) : null;
    const max = prices.length ? Math.max(...prices) : null;
    const range = min !== null && max !== null ? max - min : 0;
    const avg = prices.length ? prices.reduce((s, p) => s + p, 0) / prices.length : null;

    const mode = this._resolveMode(items);
    this._mode = mode;

    this._cardEl.className = 'card' + (this._config.compact ? ' compact' : '');
    this._cardEl.innerHTML = `
      ${this._header(items, mode)}
      ${this._tabs(fuels)}
      ${mode === 'map' ? '' : this._summary(rows, min, max, avg)}
      ${mode === 'map' ? '' : this._rows(rows, min, range)}
      ${this._footer(items)}
    `;
    this._mapEl.hidden = mode !== 'map';

    this._cardEl.querySelector('.tabs')?.addEventListener('click', (ev) => {
      const chip = ev.target.closest('[data-fuel]');
      if (!chip) return;
      this._activeFuel = chip.dataset.fuel;
      this._render();
      if (this._mode === 'map') this._trySyncMarkers();
    });

    this._cardEl.querySelector('.mode-toggle')?.addEventListener('click', (ev) => {
      const btn = ev.target.closest('[data-mode]');
      if (!btn) return;
      this._userMode = btn.dataset.mode;
      this._render();
      if (this._mode === 'map') this._ensureMap();
    });

    if (mode === 'map') this._ensureMap();
  }

  _resolveMode(items) {
    if (this._userMode === 'list') return 'list';
    if (!this._config.show_map || this._mapFallback) return 'list';
    const hasCoords = items.some((i) => i.latitude !== null && i.longitude !== null);
    if (!hasCoords) return 'list';
    if (this._userMode === 'map') return 'map';
    if (this._config.default_mode === 'list') return 'list';
    return 'map'; // 'auto' → map when coordinates are available
  }

  _header(items, mode) {
    const title = this._config.title || 'Fuel Prices';
    const newest = items
      .filter((i) => i.lastUpdated)
      .map((i) => i.lastUpdated)
      .sort()
      .pop();
    const hasCoords =
      this._config.show_map && items.some((i) => i.latitude !== null && i.longitude !== null);
    return `
      <div class="header">
        <div class="header-icon"><ha-icon icon="mdi:fuel"></ha-icon></div>
        <div class="header-text">
          <div class="title">${this._esc(title)}</div>
          ${newest ? `<div class="updated">updated ${this._esc(fmtTime(newest))}</div>` : ''}
        </div>
        ${hasCoords ? `
          <div class="mode-toggle">
            <button class="mode-btn ${mode === 'list' ? 'active' : ''}" data-mode="list" title="List view">
              <ha-icon icon="mdi:format-list-bulleted"></ha-icon>
            </button>
            <button class="mode-btn ${mode === 'map' ? 'active' : ''}" data-mode="map" title="Map view">
              <ha-icon icon="mdi:map-marker-radius"></ha-icon>
            </button>
          </div>` : ''}
        ${items.length ? `<div class="count">${items.length} stations</div>` : ''}
      </div>
    `;
  }

  _tabs(fuels) {
    const active = this._activeFuel;
    const items = this._collect();
    return `
      <div class="tabs" role="tablist">
        ${fuels
          .map(
            (f) => `
          <button class="chip ${f === active ? 'active' : ''}" data-fuel="${this._esc(f)}" role="tab">
            ${this._esc(f)}
            <span class="chip-count">${items.filter((i) => i.fuelType === f).length}</span>
          </button>`
          )
          .join('')}
      </div>
    `;
  }

  _summary(rows, min, max, avg) {
    if (!rows.length) return '';
    const range = min !== null && max !== null ? max - min : 0;
    const cheapest = rows.find((r) => r.available && r.price === min);
    return `
      <div class="summary">
        ${cheapest ? `
          <div class="stat">
            <ha-icon icon="mdi:trophy-outline"></ha-icon>
            <span><b>${this._esc(cheapest.name)}</b> ${this._esc(fmtPrice(cheapest.price, this._config.display_unit))}</span>
          </div>` : ''}
        ${avg !== null ? `
          <div class="stat muted">
            <ha-icon icon="mdi:chart-line"></ha-icon>
            <span>avg ${this._esc(fmtPrice(avg, this._config.display_unit))}</span>
          </div>` : ''}
        ${min !== null && max !== null && range > 0 ? `
          <div class="stat muted">
            <ha-icon icon="mdi:swap-vertical"></ha-icon>
            <span>spread ${this._esc((range / 100).toFixed(2))}/L</span>
          </div>` : ''}
      </div>
    `;
  }

  _rows(rows, min, range) {
    if (!rows.length) return this._empty();
    const unit = this._config.display_unit;
    const rowCount = rows.length;
    return `
      <div class="rows">
        ${rows
          .map((r, idx) => {
            const t = r.available && range > 0 ? (r.price - min) / range : 0;
            const color = r.available ? tierColor(t) : 'var(--secondary-text-color, #999)';
            const cheapest = r.available && r.price === min;
            const showTrophy = idx === 0 && cheapest;
            const pct = r.available && range > 0 ? Math.round(t * 100) : 0;
            const delta = r.available && r.price !== min ? r.price - min : 0;
            return `
            <div class="row ${r.available ? '' : 'unavailable'}" style="--tier:${color}">
              <div class="rank ${showTrophy ? 'rank-best' : ''}">
                ${showTrophy ? '<ha-icon icon="mdi:trophy"></ha-icon>' : idx + 1}
              </div>
              <div class="info">
                <div class="name">
                  <ha-icon class="brand-icon" icon="${r.brand.icon}" ${r.brand.color ? `style="color:${r.brand.color}"` : ''}></ha-icon>
                  <span class="station">${this._esc(r.name)}</span>
                  ${showTrophy ? '<span class="badge">Cheapest</span>' : ''}
                  ${delta > 0 ? `<span class="delta">+${this._esc((delta / 100).toFixed(2))}</span>` : ''}
                </div>
                <div class="ladder" aria-hidden="true">
                  <div class="ladder-track">
                    <div class="ladder-fill" style="width:${pct}%;${range > 0 ? `background:${gradientCSS(tierColor(0), tierColor(1))}` : ''}"></div>
                  </div>
                </div>
                ${this._spark(r, color)}
              </div>
              <div class="price-col">
                <div class="price" style="color:${color}">${this._esc(fmtPrice(r.price, unit))}</div>
                <div class="unit">per litre</div>
              </div>
            </div>
            ${idx < rowCount - 1 ? '<div class="divider"></div>' : ''}
          `;
          })
          .join('')}
      </div>
    `;
  }

  _spark(r, color) {
    if (!this._config.show_sparkline) return '';
    const pts = r.spark;
    if (!pts || pts.length < 2) {
      return `<div class="spark-empty">no trend data</div>`;
    }
    const w = 120;
    const h = 28;
    const pad = 2;
    const min = Math.min(...pts);
    const max = Math.max(...pts);
    const span = max - min || 1;
    const coords = pts.map((v, i) => [
      pad + (i * (w - 2 * pad)) / (pts.length - 1),
      h - pad - ((v - min) / span) * (h - 2 * pad),
    ]);
    const line = coords.map((c, i) => `${i ? 'L' : 'M'}${c[0].toFixed(1)},${c[1].toFixed(1)}`).join(' ');
    const area = `${line}L${coords[coords.length - 1][0].toFixed(1)},${h}L${coords[0][0].toFixed(1)},${h}Z`;
    const id = 'spark-' + r.id.replace(/[^a-zA-Z0-9]/g, '');
    return `
      <div class="spark">
        <svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" aria-hidden="true">
          <defs>
            <linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="${color}" stop-opacity="0.35"/>
              <stop offset="100%" stop-color="${color}" stop-opacity="0.02"/>
            </linearGradient>
          </defs>
          <path d="${area}" fill="url(#${id})"/>
          <path d="${line}" fill="none" stroke="${color}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
        <span class="spark-label">${this._config.sparkline_days}d</span>
      </div>
    `;
  }

  _empty() {
    return `
      <div class="empty">
        <ha-icon icon="mdi:gas-station-outline"></ha-icon>
        <div class="empty-title">No fuel sensors found</div>
        <div class="empty-text">
          Add the <a href="https://www.home-assistant.io/integrations/nsw_fuel_station/" target="_blank" rel="noopener">NSW Fuel Station</a>
          integration, or set <code>entities:</code> in the card config.
        </div>
      </div>
    `;
  }

  _footer(items) {
    const updated = items
      .filter((i) => i.lastUpdated)
      .map((i) => i.lastUpdated)
      .sort()
      .pop();
    return `
      <div class="footer">
        <ha-icon icon="mdi:shield-check-outline"></ha-icon>
        <span>NSW Government FuelCheck${updated ? ` · updated ${this._esc(fmtTime(updated))}` : ''}</span>
      </div>
    `;
  }

  /* ---------- Map view (Leaflet) ---------- */

  disconnectedCallback() {
    if (this._map) {
      this._map.remove();
      this._map = null;
      this._markers.clear();
    }
  }

  _loadLeaflet() {
    if (window.L && window.L.map) return Promise.resolve();
    if (this._leafletPromise) return this._leafletPromise;
    this._leafletPromise = new Promise((resolve, reject) => {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
      this._root.appendChild(link);
      const script = document.createElement('script');
      script.src = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
      script.onload = () => (window.L && window.L.map ? resolve() : reject(new Error('leaflet init failed')));
      script.onerror = () => reject(new Error('leaflet CDN unreachable'));
      (document.head || document.documentElement).appendChild(script);
    });
    return this._leafletPromise;
  }

  _trySyncMarkers() {
    try {
      this._syncMarkers();
    } catch (err) {
      // Leaflet can corrupt its renderer state (classic after the container
      // has been hidden/reshown) and then every addLayer throws. Rebuild the
      // map — the fresh-init path is reliable.
      console.debug('[fuel-prices-card] map sync failed, rebuilding map', err);
      this._rebuildMap();
    }
  }

  _rebuildMap() {
    if (this._map) {
      this._map.remove();
      this._map = null;
    }
    this._markers.clear();
    this._fittedIds = null;
    this._ensureMap();
  }

  _ensureMap() {
    if (this._map) {
      setTimeout(() => this._map.invalidateSize(), 30);
      this._trySyncMarkers();
      return;
    }
    this._loadLeaflet()
      .then(() => {
        if (this._map || !this._mapEl || this._mapEl.hidden) return;
        const L = window.L;
        this._map = L.map(this._mapEl, { zoomControl: true });
        const dark = !!(this._hass && this._hass.themes && this._hass.themes.darkMode);
        const style = dark ? 'dark_all' : 'light_all';
        this._mapTiles = L.tileLayer(
          `https://{s}.basemaps.cartocdn.com/${style}/{z}/{x}/{y}{r}.png`,
          {
            attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> &copy; <a href="https://carto.com/attributions">CARTO</a>',
            maxZoom: 19,
            subdomains: 'abcd',
          }
        ).addTo(this._map);
        this._syncMarkers();
        setTimeout(() => this._map && this._map.invalidateSize(), 60);
      })
      .catch(() => {
        // Leaflet CDN unreachable → fall back to the list view.
        this._mapFallback = true;
        if (this._mode === 'map') {
          this._mode = 'list';
          this._render();
        }
      });
  }

  _syncMarkers() {
    if (!this._map) return;
    const L = window.L;
    const items = this._collect().filter(
      (i) => i.fuelType === this._activeFuel && i.latitude !== null && i.longitude !== null
    );
    const prices = items.filter((i) => i.available).map((i) => i.price);
    const min = prices.length ? Math.min(...prices) : null;
    const max = prices.length ? Math.max(...prices) : null;
    const range = min !== null && max !== null ? max - min : 0;

    const seen = new Set();
    for (const item of items) {
      seen.add(item.id);
      const t = item.available && range > 0 ? (item.price - min) / range : 0;
      const color = item.available ? tierColor(t) : 'var(--secondary-text-color, #9aa0a6)';
      const opts = {
        radius: 9,
        fillColor: color,
        color: '#ffffff',
        weight: 2,
        opacity: 1,
        fillOpacity: 0.95,
      };
      let marker = this._markers.get(item.id);
      if (!marker) {
        marker = L.circleMarker([item.latitude, item.longitude], opts);
        marker.bindPopup('', { closeButton: true, className: 'fpc-popup' });
        marker.on('popupopen', () => {
          if (marker._fpcItem) {
            this._fillPopup(marker, marker._fpcItem);
            this._bindPopupButtons();
          }
        });
        marker.addTo(this._map);
        this._markers.set(item.id, marker);
      } else {
        marker.setLatLng([item.latitude, item.longitude]);
        marker.setStyle(opts);
      }
      marker._fpcItem = item;
      if (marker.isPopupOpen()) this._fillPopup(marker, item);
    }

    for (const [id, marker] of this._markers) {
      if (!seen.has(id)) {
        this._map.removeLayer(marker);
        this._markers.delete(id);
      }
    }

    // Fit bounds only when the marker set changes (avoid zoom jumps on
    // every price update).
    const ids = [...this._markers.keys()].sort().join('|');
    if (ids && ids !== this._fittedIds) {
      const group = L.featureGroup([...this._markers.values()]);
      this._map.fitBounds(group.getBounds().pad(0.25));
      this._fittedIds = ids;
    }
  }

  _fillPopup(marker, item) {
    const unit = this._config.display_unit;
    const price = fmtPrice(item.price, unit);
    const address = item.address ? `<div class="fpc-pop-addr">${this._esc(item.address)}</div>` : '';
    const stationId = item.stationId !== null ? item.stationId : '';
    marker.setPopupContent(`
      <div class="fpc-pop">
        <div class="fpc-pop-name">${this._esc(item.name)}</div>
        <div class="fpc-pop-price" style="color:${marker.options.fillColor}">${this._esc(price)}<span class="fpc-pop-unit">/L</span></div>
        ${address}
        <button class="fpc-pop-remove" data-station="${stationId}">Stop tracking</button>
      </div>
    `);
  }

  _bindPopupButtons() {
    this._root.querySelectorAll('.fpc-pop-remove').forEach((btn) => {
      btn.onclick = () => {
        const stationId = Number(btn.dataset.station);
        if (!stationId || !this._hass || !this._hass.callService) return;
        const remaining = [
          ...new Set(
            this._collect()
              .map((i) => i.stationId)
              .filter((id) => id !== null && id !== stationId)
          ),
        ];
        this._hass.callService('nsw_fuel_station', 'set_tracked_stations', {
          station_ids: remaining,
        });
      };
    });
  }

  _esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  /* ---------- Styles ---------- */

  _css() {
    return `
      :host {
        display: block;
        --fpc-bg: var(--ha-card-background, var(--card-background-color, #ffffff));
        --fpc-text: var(--primary-text-color, #1f2933);
        --fpc-muted: var(--secondary-text-color, #7b8794);
        --fpc-divider: var(--divider-color, rgba(0,0,0,.08));
        --fpc-accent: var(--accent-color, var(--primary-color, #03a9f4));
        --fpc-radius: var(--ha-card-border-radius, 14px);
        --fpc-shadow: var(--ha-card-box-shadow, 0 2px 6px rgba(0,0,0,.08));
      }
      .card {
        font-family: var(--primary-font-family, -apple-system, 'Segoe UI', Roboto, sans-serif);
        background: var(--fpc-bg);
        color: var(--fpc-text);
        border-radius: var(--fpc-radius);
        box-shadow: var(--fpc-shadow);
        padding: 14px 16px 10px;
        box-sizing: border-box;
      }
      .card.compact { padding: 10px 12px 8px; }
      .card.compact .row { padding: 6px 0; }
      ha-icon { --mdc-icon-size: 18px; }

      /* header */
      .header { display: flex; align-items: center; gap: 10px; margin-bottom: 10px; }
      .header-icon {
        width: 34px; height: 34px; border-radius: 9px;
        background: rgba(3, 169, 244, .16);
        background: color-mix(in srgb, var(--fpc-accent) 16%, transparent);
        color: var(--fpc-accent);
        display: flex; align-items: center; justify-content: center;
        flex-shrink: 0;
      }
      .header-icon ha-icon { --mdc-icon-size: 20px; }
      .header-text { flex: 1; min-width: 0; }
      .title {
        font-size: 17px; font-weight: 600; letter-spacing: .2px;
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      }
      .updated { font-size: 11px; color: var(--fpc-muted); margin-top: 1px; }
      .count {
        font-size: 11px; font-weight: 600; color: var(--fpc-muted);
        background: rgba(31, 41, 51, .08);
        background: color-mix(in srgb, var(--fpc-text) 8%, transparent);
        padding: 3px 9px; border-radius: 999px; white-space: nowrap;
      }

      /* view toggle (list / map) */
      .mode-toggle {
        display: inline-flex; gap: 2px; flex-shrink: 0;
        background: rgba(31, 41, 51, .08);
        background: color-mix(in srgb, var(--fpc-text) 8%, transparent);
        padding: 3px; border-radius: 9px;
      }
      .mode-btn {
        appearance: none; border: none; background: transparent;
        color: var(--fpc-muted); width: 26px; height: 26px;
        border-radius: 7px; cursor: pointer;
        display: flex; align-items: center; justify-content: center;
        transition: all .15s ease;
      }
      .mode-btn ha-icon { --mdc-icon-size: 16px; }
      .mode-btn:hover { color: var(--fpc-accent); }
      .mode-btn.active {
        background: var(--fpc-bg); color: var(--fpc-accent);
        box-shadow: 0 1px 3px rgba(0,0,0,.18);
      }

      /* map */
      .map-root {
        height: 420px; border-radius: 12px; overflow: hidden;
        border: 1px solid var(--fpc-divider);
        position: relative; z-index: 0; margin-top: 2px;
      }
      .card.compact + .map-root { height: 360px; }
      .map-root .leaflet-popup-content-wrapper,
      .map-root .leaflet-popup-tip {
        background: var(--fpc-bg);
        color: var(--fpc-text);
        box-shadow: 0 2px 12px rgba(0,0,0,.28);
        border-radius: 10px;
      }
      .map-root .leaflet-popup-content {
        margin: 10px 12px;
        font-family: var(--primary-font-family, -apple-system, 'Segoe UI', Roboto, sans-serif);
      }
      .map-root a.leaflet-popup-close-button { color: var(--fpc-muted); }
      .fpc-pop-name { font-weight: 600; font-size: 13px; }
      .fpc-pop-price { font-size: 17px; font-weight: 800; margin: 2px 0; font-variant-numeric: tabular-nums; }
      .fpc-pop-unit { font-size: 10px; font-weight: 600; color: var(--fpc-muted); margin-left: 2px; }
      .fpc-pop-addr { font-size: 11px; color: var(--fpc-muted); margin-bottom: 7px; }
      .fpc-pop-remove {
        appearance: none; border: none; cursor: pointer;
        font: inherit; font-size: 11px; font-weight: 700;
        color: #dc2626; background: rgba(220, 38, 38, .1);
        padding: 5px 10px; border-radius: 7px; width: 100%;
      }
      .fpc-pop-remove:hover { background: rgba(220, 38, 38, .18); }

      /* tabs */
      .tabs { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 10px; }
      .chip {
        appearance: none; border: 1px solid var(--fpc-divider);
        background: transparent; color: var(--fpc-muted);
        font: inherit; font-size: 12px; font-weight: 600;
        padding: 4px 10px; border-radius: 999px; cursor: pointer;
        display: inline-flex; align-items: center; gap: 6px;
        transition: all .15s ease;
      }
      .chip:hover { border-color: var(--fpc-accent); color: var(--fpc-accent); }
      .chip.active {
        background: var(--fpc-accent); border-color: var(--fpc-accent);
        color: #fff;
      }
      .chip-count {
        font-size: 10px; font-weight: 700;
        background: rgba(127, 127, 127, .16);
        background: color-mix(in srgb, currentColor 16%, transparent);
        padding: 1px 6px; border-radius: 999px;
      }

      /* summary strip */
      .summary {
        display: flex; flex-wrap: wrap; gap: 6px 16px; align-items: center;
        font-size: 12px; color: var(--fpc-muted);
        padding: 8px 10px; margin-bottom: 8px;
        background: rgba(31, 41, 51, .04);
        background: color-mix(in srgb, var(--fpc-text) 4%, transparent);
        border-radius: 10px;
      }
      .stat { display: inline-flex; align-items: center; gap: 5px; }
      .stat ha-icon { --mdc-icon-size: 15px; color: var(--fpc-accent); }
      .stat b { color: var(--fpc-text); font-weight: 600; }
      .stat.muted ha-icon { color: var(--fpc-muted); }

      /* rows */
      .row {
        display: grid;
        grid-template-columns: 26px 1fr auto;
        gap: 10px; align-items: center;
        padding: 9px 4px;
      }
      .row.unavailable { opacity: .55; }
      .rank {
        width: 24px; height: 24px; border-radius: 7px;
        display: flex; align-items: center; justify-content: center;
        font-size: 11.5px; font-weight: 700;
        background: rgba(31, 41, 51, .07);
        background: color-mix(in srgb, var(--fpc-text) 7%, transparent);
        color: var(--fpc-muted);
      }
      .rank-best {
        background: rgba(34, 197, 94, .18);
        background: color-mix(in srgb, #22c55e 18%, transparent);
        color: #16a34a;
      }
      .rank-best ha-icon { --mdc-icon-size: 14px; }

      .info { min-width: 0; }
      .name {
        display: flex; align-items: center; gap: 7px;
        font-size: 13.5px; font-weight: 500;
        white-space: nowrap; overflow: hidden;
      }
      .brand-icon { --mdc-icon-size: 15px; flex-shrink: 0; }
      .station { overflow: hidden; text-overflow: ellipsis; }
      .badge {
        flex-shrink: 0;
        font-size: 9.5px; font-weight: 800; letter-spacing: .4px; text-transform: uppercase;
        color: #16a34a;
        background: rgba(34, 197, 94, .16);
        background: color-mix(in srgb, #22c55e 16%, transparent);
        padding: 2px 7px; border-radius: 999px;
      }
      .delta {
        flex-shrink: 0; font-size: 11.5px; font-weight: 600;
        color: var(--tier); margin-left: auto;
      }

      .ladder { margin-top: 6px; }
      .ladder-track {
        height: 4px; border-radius: 999px; overflow: hidden;
        background: rgba(31, 41, 51, .09);
        background: color-mix(in srgb, var(--fpc-text) 9%, transparent);
      }
      .ladder-fill { height: 100%; border-radius: 999px; transition: width .5s ease; }

      .spark { display: flex; align-items: center; gap: 8px; margin-top: 5px; }
      .spark svg { display: block; opacity: .85; }
      .spark-label { font-size: 10px; color: var(--fpc-muted); }
      .spark-empty { font-size: 10px; color: var(--fpc-muted); margin-top: 4px; }

      .price-col { text-align: right; }
      .price {
        font-size: 17px; font-weight: 800; font-variant-numeric: tabular-nums;
        letter-spacing: -.2px; transition: color .5s ease;
      }
      .unit { font-size: 9.5px; color: var(--fpc-muted); margin-top: 1px; }

      .divider { height: 1px; background: var(--fpc-divider); margin: 0 4px; }

      /* empty state */
      .empty { text-align: center; padding: 26px 12px; }
      .empty ha-icon { --mdc-icon-size: 40px; color: var(--fpc-muted); opacity: .5; }
      .empty-title { font-size: 14px; font-weight: 600; margin-top: 8px; }
      .empty-text { font-size: 12px; color: var(--fpc-muted); margin-top: 4px; line-height: 1.5; }
      .empty-text a { color: var(--fpc-accent); text-decoration: none; }
      .empty-text code {
        font-family: var(--code-font-family, monospace);
        background: rgba(31, 41, 51, .08);
        background: color-mix(in srgb, var(--fpc-text) 8%, transparent);
        padding: 1px 5px; border-radius: 4px;
      }

      /* footer */
      .footer {
        display: flex; align-items: center; gap: 6px;
        font-size: 10.5px; color: var(--fpc-muted);
        margin-top: 10px; padding-top: 8px;
        border-top: 1px solid var(--fpc-divider);
      }
      .footer ha-icon { --mdc-icon-size: 12px; }
    `;
  }
}

/* ---------------------------------------------------------------------------
 * Config editor — shown in the Lovelace card picker when adding/editing the
 * card, so no YAML is needed. Follows the HA custom-card editor protocol:
 * getConfigElement() → element, setConfig(), 'config-changed' events.
 * ------------------------------------------------------------------------ */

class FuelPricesCardEditor extends HTMLElement {
  setConfig(config) {
    this._config = config || {};
    this._render();
  }

  set hass(hass) {
    this._hass = hass;
  }

  _fire() {
    this.dispatchEvent(new CustomEvent('config-changed', { detail: { config: this._config } }));
  }

  _render() {
    const c = this._config || {};
    const fuel = (c.fuel_types || []).join(', ');
    this.innerHTML = `
      <style>
        .fpc-editor {
          display: flex; flex-direction: column; gap: 14px;
          font-family: var(--primary-font-family, -apple-system, 'Segoe UI', Roboto, sans-serif);
          color: var(--primary-text-color, #1f2933);
        }
        .fpc-editor label {
          display: flex; flex-direction: column; gap: 5px;
          font-size: 12px; font-weight: 600;
          color: var(--secondary-text-color, #6b7684);
        }
        .fpc-editor label.row {
          flex-direction: row; align-items: center; gap: 8px;
          font-size: 13px; color: var(--primary-text-color, #1f2933);
        }
        .fpc-editor input[type="text"], .fpc-editor select {
          font: inherit; font-size: 13px; color: var(--primary-text-color, #1f2933);
          background: var(--input-fill-color, rgba(0,0,0,.05));
          border: 1px solid var(--divider-color, rgba(0,0,0,.15));
          border-radius: 8px; padding: 8px 10px; outline: none;
        }
        .fpc-editor input[type="text"]:focus, .fpc-editor select:focus {
          border-color: var(--primary-color, #03a9f4);
        }
        .fpc-editor .hint { font-size: 11px; font-weight: 400; color: var(--secondary-text-color, #6b7684); }
      </style>
      <div class="fpc-editor">
        <label>Title
          <input type="text" id="fpc-title" value="${this._esc(c.title || '')}" placeholder="Fuel Prices">
        </label>
        <label>Display unit
          <select id="fpc-unit">
            <option value="$" ${c.display_unit !== 'c' ? 'selected' : ''}>Dollars per litre ($2.11)</option>
            <option value="c" ${c.display_unit === 'c' ? 'selected' : ''}>Cents (211¢)</option>
          </select>
        </label>
        <label class="row"><input type="checkbox" id="fpc-spark" ${c.show_sparkline !== false ? 'checked' : ''}> Show 7-day price sparklines</label>
        <label class="row"><input type="checkbox" id="fpc-map" ${c.show_map !== false ? 'checked' : ''}> Show map view (needs coordinates from the enhanced integration)</label>
        <label class="row"><input type="checkbox" id="fpc-compact" ${c.compact ? 'checked' : ''}> Compact rows</label>
        <label>Only show these fuel types
          <input type="text" id="fpc-fuels" value="${this._esc(fuel)}" placeholder="P95, Diesel, ULP… (blank = all)">
          <span class="hint">Comma-separated, e.g. P95, Diesel. Leave blank to show every fuel type you have sensors for.</span>
        </label>
      </div>`;

    const $ = (id) => this.querySelector('#' + id);
    const upd = (patch) => {
      this._config = { ...this._config, ...patch };
      this._fire();
    };
    $('fpc-title').addEventListener('input', (e) => upd({ title: e.target.value }));
    $('fpc-unit').addEventListener('change', (e) => upd({ display_unit: e.target.value }));
    $('fpc-spark').addEventListener('change', (e) => upd({ show_sparkline: e.target.checked }));
    $('fpc-map').addEventListener('change', (e) => upd({ show_map: e.target.checked }));
    $('fpc-compact').addEventListener('change', (e) => upd({ compact: e.target.checked }));
    $('fpc-fuels').addEventListener('change', (e) => {
      upd({
        fuel_types: e.target.value
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      });
    });
  }

  _esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
}

if (!customElements.get('fuel-prices-card-editor')) {
  customElements.define('fuel-prices-card-editor', FuelPricesCardEditor);
}

/* Lovelace editor integration */
FuelPricesCard.getConfigElement = () => document.createElement('fuel-prices-card-editor');
FuelPricesCard.getStubConfig = () => ({ show_sparkline: true, display_unit: '$' });

if (!customElements.get('fuel-prices-card')) {
  customElements.define('fuel-prices-card', FuelPricesCard);
}

/* Register with HA's card picker so the card appears under "Add card" —
 * custom cards only show up in the picker if they self-register here. */
window.customCards = window.customCards || [];
if (!window.customCards.some((c) => c.type === 'fuel-prices-card')) {
  window.customCards.push({
    type: 'fuel-prices-card',
    name: 'Fuel Prices Card',
    description: 'Local NSW fuel prices — cheapest-first, colour-coded, with trend sparklines.',
    preview: true,
  });
}

/* Expose for debugging / HACS metadata */
window.FuelPricesCardVersion = FuelPricesCardVersion;
