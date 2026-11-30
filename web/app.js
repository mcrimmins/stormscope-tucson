// StormScope Tucson viewer: live runs + case studies
const PRODUCTS = [
  { id: 'arrive', group: 'Outlook · next 3 hours', label: 'When storms arrive', sub: 'First time storm chance reaches 50%', legend: 'arrive', summary: true, obs: 'obs_arrive', obsTag: 'Observed: when storms arrived', conf: 'h3' },
  { id: 'max1', group: 'Outlook · next 3 hours', label: 'Highest chance, next hour', sub: 'Storm chance ≥35 dBZ within 10 km', legend: 'prob', summary: true, obs: 'obs_max1', obsTag: 'Observed storms, next hour', conf: 'h1' },
  { id: 'max3', group: 'Outlook · next 3 hours', label: 'Highest chance, next 3 hours', sub: 'Storm chance ≥35 dBZ within 10 km', legend: 'prob', summary: true, obs: 'obs_max3', obsTag: 'Observed storms, next 3 hours', conf: 'h3' },
  { id: 'storm', group: 'Step by step · every 10 minutes', label: 'Storm chance', sub: '≥35 dBZ within 10 km', legend: 'prob' },
  { id: 'new', label: 'New storm development', sub: 'Storm chance where none within 30 km at start', legend: 'prob' },
  { id: 'rain', label: 'Rain chance', sub: '≥20 dBZ within 10 km', legend: 'prob' },
  { id: 'strong', label: 'Strong storm cores', sub: '≥45 dBZ · first hour only', legend: 'prob', maxLead: 60 },
  { id: 'lightning', label: 'Lightning chance', sub: 'Experimental · not yet verified', legend: 'prob' },
  { id: 'member', label: 'One possible outcome', sub: 'Ensemble member 1 reflectivity', legend: 'refl' },
  { id: 'sat', label: 'Satellite (infrared)', sub: "Forecast cloud tops · the model's first step", legend: 'ir' },
];
// GOES clean-IR colors, warm ground -> cold cloud tops (matches export_web.IR_STOPS)
const IR_COLORS = ['#1A1F24', '#5B636B', '#B9C0C6', '#F4F6F8', '#8FD3FF', '#2E7BBE', '#02FD02', '#FDF802', '#FD0000', '#F800FD'];
const ARRIVE = [['≤30 min', '#F2542D'], ['30–60 min', '#F2A65A'], ['1–2 h', '#E8D36A'], ['2–3 h', '#7FB6D9']];
const legendHTML = (kind) => kind === 'arrive'
  ? `<span>Storms arrive in</span>${ARRIVE.map(([t, c]) => `<span class="chip"><i style="background:${c}"></i>${t}</span>`).join('')}`
  : kind === 'prob'
  ? `<span>10%</span><span class="bar">${PROB_COLORS.map(c => `<i style="background:${c}"></i>`).join('')}</span><span>90%+</span>`
  : kind === 'ir'
  ? `<span>Warm ground</span><span class="bar">${IR_COLORS.map(c => `<i style="background:${c}"></i>`).join('')}</span><span>Cold cloud tops</span>`
  : `<span>15</span><span class="bar">${REFL_COLORS.map(c => `<i style="background:${c}"></i>`).join('')}</span><span>75 dBZ</span>`;
const PROB_COLORS = ['#17344D', '#1F5784', '#2E7BBE', '#5FA9E6', '#A9D6F7', '#F2A65A'];
const REFL_COLORS = ['#04E9E7', '#019FF4', '#0300F4', '#02FD02', '#01C501', '#008E00', '#FDF802', '#E5BC00', '#FD9500', '#FD0000', '#D40000', '#BC0000', '#F800FD', '#9854C6'];
// Confidence by lead time, from the 12-event hindcast verification (FSS vs persistence)
const CONF = [
  { max: 60, key: 'high', label: 'High confidence', opacity: 0.9 },
  { max: 120, key: 'mod', label: 'Moderate confidence', opacity: 0.72 },
  { max: 9999, key: 'low', label: 'Low confidence', opacity: 0.5 },
];
const conf = (L, p) => (p && p.maxLead && L > p.maxLead)
  ? { key: 'low', label: 'Low confidence: strong cores fade after the first hour', opacity: 0.3 }
  : CONF.find(c => L <= c.max);
const MINOR = new Set(['Marana', 'Oro Valley', 'Vail', 'Benson', 'Sells']);

const S = { cases: [], data: null, live: false, product: 'arrive', lead: 0, city: 'Tucson', playing: false, timer: null, compare: true, fitted: false, liveRun: null, nws: null, showWWA: true, showLSR: true, days: {}, day: null, name: null, pendingLead: null, pre: null, showCtx: true, showConf: true, conf: null, confName: null, view: 'split', ov: {} };
const $ = (id) => document.getElementById(id);
const getJSON = async (u) => { const r = await fetch(u, { cache: 'no-store' }); if (!r.ok) throw new Error(u); return r.json(); };

const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services';
const baseStyle = {
  version: 8,
  sources: {
    base: { type: 'raster', tileSize: 256, maxzoom: 16, attribution: 'Basemap © Esri, HERE, Garmin, USGS, NGA, EPA, USDA, NPS',
      tiles: [`${ESRI}/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}`] },
    hillshade: { type: 'raster', tileSize: 256, maxzoom: 16, tiles: [`${ESRI}/Elevation/World_Hillshade_Dark/MapServer/tile/{z}/{y}/{x}`] },
    labels: { type: 'raster', tileSize: 256, maxzoom: 16, tiles: [`${ESRI}/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}`] },
  },
  layers: [
    { id: 'base', type: 'raster', source: 'base' },
    { id: 'hillshade', type: 'raster', source: 'hillshade', paint: { 'raster-opacity': 0.55 } },
  ],
};

function makeMap(el) {
  const m = new maplibregl.Map({ container: el, style: baseStyle, center: [-111.0, 32.4], zoom: 5.6, attributionControl: { compact: true }, dragRotate: false });
  m.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
  // ready once the style is in (map 'load' waits for every basemap tile, which can be slow)
  const done = () => { if (m._ok) return; m._ok = true; (m._q || []).splice(0).forEach(f => f()); };
  m.once('style.load', done); m.once('load', done);
  return m;
}
const whenReady = (m, fn) => m._ok ? fn() : (m._q = m._q || []).push(fn);
const mapL = makeMap('mapL');
const mapR = makeMap('mapR');
let syncing = false;
function sync(a, b) { a.on('move', () => { if (syncing) return; syncing = true; b.jumpTo({ center: a.getCenter(), zoom: a.getZoom() }); syncing = false; }); }
sync(mapL, mapR); sync(mapR, mapL);

function setOverlay(map, url, bounds, opacity = 0.9) {
  const src = map.getSource('ov');
  if (src) { src.updateImage({ url, coordinates: bounds }); }
  else {
    map.addSource('ov', { type: 'image', url, coordinates: bounds });
    map.addLayer({ id: 'ov', type: 'raster', source: 'ov', paint: { 'raster-fade-duration': 0, 'raster-resampling': 'nearest' } });
    map.addLayer({ id: 'labels', type: 'raster', source: 'labels' });
  }
  map.setPaintProperty('ov', 'raster-opacity', opacity);
}

let cityMarkers = [];
function drawCities() {
  cityMarkers.forEach(m => m.remove()); cityMarkers = [];
  for (const [name, ll] of Object.entries(S.data.cities)) {
    const el = document.createElement('button');
    el.className = 'city' + (name === S.city ? ' on' : '');
    el.setAttribute('aria-label', `Show timeline for ${name}`);
    el.innerHTML = MINOR.has(name) ? '<i></i>' : `<i></i>${name}`;
    el.title = name; el.dataset.city = name;
    el.onclick = () => { S.city = name; render(); };
    cityMarkers.push(new maplibregl.Marker({ element: el, anchor: 'left', offset: [-6, 0] }).setLngLat(ll).addTo(mapL));
  }
}

const preload = (urls) => (urls || []).forEach(u => { const i = new Image(); i.src = u; });
const leadWords = (min) => min < 60 ? `${min} min` : `${Math.floor(min / 60)} h${min % 60 ? ' ' + (min % 60) + ' min' : ''}`;
const startMst = () => { const t = new Date(Date.parse(S.data.init_utc + 'Z') - 7 * 3600e3); let h = t.getUTCHours(), m = String(t.getUTCMinutes()).padStart(2, '0'); const ap = h >= 12 ? 'pm' : 'am'; h = h % 12 || 12; return `${h}:${m} ${ap}`; };
const tag = (kind, lines) => `<span class="tagkind ${kind}">${kind === 'fc' ? 'Forecast' : 'Observed'}</span>${lines.map((l, i) => i ? `<span class="tagline">${l}</span>` : `<span class="tagmain">${l}</span>`).join('')}`;
const leadText = (min) => `+${Math.floor(min / 60)}h${String(min % 60).padStart(2, '0')}`;
const obsUrl = (i) => S.live ? S.data.obs_init
  : (prod().obs && S.data.products[prod().obs]) ? S.data.products[prod().obs][i]
  : (S.product === 'sat' && S.data.products.obs_sat && S.data.products.obs_sat[i]) ? S.data.products.obs_sat[i]
  : S.data.products.obs[i];
const prod = () => PRODUCTS.find(x => x.id === S.product) || PRODUCTS[0];
// Timeline = the hour of observations before the start (if exported) + the forecast leads
const inputs = () => (S.data && !S.live && S.data.inputs) || null;
const nIn = () => inputs() ? inputs().leads.length : 0;
const tlIndex = () => S.pre != null ? S.pre : nIn() + S.lead;
const tlMax = () => nIn() + S.data.leads.length - 1;
function setTl(k) { const n = nIn(); if (k < n) { S.pre = k; } else { S.pre = null; S.lead = k - n; } }
function setSlider() { const sl = $('leadSlider'); sl.max = tlMax(); sl.value = tlIndex(); }

function renderPre() {
  const d = S.data, inp = inputs(), L = inp.leads[S.pre];
  $('productTitle').textContent = 'Before the forecast · what the model sees';
  $('validLabel').textContent = L === 0 ? `Observed ${inp.valid_mst[S.pre]} MST · the forecast starts here` : `Observed ${inp.valid_mst[S.pre]} MST · ${-L} min before the forecast starts`;
  $('leadLabel').textContent = `${L === 0 ? 'Start' : L + ' min'} · ${inp.valid_mst[S.pre]}`;
  $('confBadge').textContent = 'Observed input';
  $('confBadge').className = 'badge input';
  const when = inp.valid_mst[S.pre], before = L === 0 ? 'forecast start' : `${-L} min before the start`;
  $('leftTag').innerHTML = `<span class="tagkind obs">Model input</span><span class="tagmain">${when}</span><span class="tagline">${before} · GOES satellite infrared</span>`;
  $('rightTag').innerHTML = `<span class="tagkind obs">Model input</span><span class="tagmain">${when}</span><span class="tagline">${before} · MRMS radar + GLM lightning (yellow)</span>`;
  $('legend').innerHTML = legendHTML('ir');
  const go = () => {
    setOverlay(mapL, inp.sat[S.pre], d.bounds, 0.9); ctxLayer(mapL); confLayer(mapL, null, 0);
    nwsLayers(mapL, true); nwsFilter(mapL);
    if (S.compare && mapR._ok) { setOverlay(mapR, inp.radar[S.pre], d.bounds); ctxLayer(mapR); nwsLayers(mapR, false); nwsFilter(mapR); }
  };
  whenReady(mapL, go);
  if (S.compare && !mapR._ok) whenReady(mapR, go);
  document.querySelectorAll('.prod').forEach(b => b.classList.toggle('on', b.dataset.id === S.product));
  drawPoint(); drawTiming(); drawEventStrip();
  const q = new URLSearchParams({ case: S.name, product: S.product, lead: L });
  history.replaceState(null, '', `${location.pathname}?${q}`);
}

function render() {
  const d = S.data; if (!d) return;
  if (!S.city || !d.points[S.city]) S.city = Object.keys(d.points)[0];
  if (S.pre != null && inputs()) return renderPre();
  S.pre = null;
  const p = PRODUCTS.find(x => x.id === S.product);
  const L = d.leads[S.lead], c = conf(L, p);
  $('productTitle').textContent = p.summary ? `Outlook · ${p.label} · ${p.sub}` : `${p.label} · ${p.sub}`;
  const start = startMst(), valid = d.valid_mst[S.lead];
  const endIx = p.id === 'max1' ? Math.min(5, d.leads.length - 1) : d.leads.length - 1;
  const span = `${start}–${d.valid_mst[endIx]}`;
  $('validLabel').textContent = p.summary
    ? `Forecast made ${start} MST · covers ${span} (${p.id === 'max1' ? 'next hour' : 'next 3 hours'}) · start ${d.init_utc.slice(11)} UTC`
    : `Forecast made ${start} MST · valid ${valid} MST · ${leadWords(L)} ahead · start ${d.init_utc.slice(11)} UTC`;
  $('leadLabel').textContent = `${leadText(L)} · ${d.valid_mst[S.lead]}`;
  $('confBadge').textContent = p.summary ? 'Summary map' : c.label;
  $('confBadge').className = 'badge ' + (p.summary ? 'input' : c.key);
  const ovOn = S.view === 'overlay' && !S.live && d.overlay && d.overlay[S.product];
  if (ovOn) {
    const what = p.summary ? span : valid;
    const obsLbl = (p.obs && d.products[p.obs]) ? p.obsTag.replace(/^Observed:?\s*/, '') : (S.product === 'sat' && d.products.obs_sat) ? 'GOES infrared' : 'MRMS radar';
    $('leftTag').innerHTML = `<span class="tagkind obs">Observed <span class="tagkind fc" style="display:inline">+ forecast contours</span></span><span class="tagmain">${what}</span>` +
      `<span class="tagline">${obsLbl} · contours: ${p.label}, made ${start}${p.summary ? '' : `, <b>${leadWords(L)} ahead</b>`}</span>`;
  } else
  $('leftTag').innerHTML = p.summary
    ? tag('fc', [`${p.label}`, `made ${start} · covers ${span}`])
    : tag('fc', [`valid ${valid}`, `made ${start} · <b>${leadWords(L)} ahead</b> · ${p.label}`]);
  const obsWhat = (p.obs && d.products[p.obs]) ? (t => t.charAt(0).toUpperCase() + t.slice(1))(p.obsTag.replace(/^Observed:?\s*/, ''))
    : (S.product === 'sat' && d.products.obs_sat) ? 'GOES satellite infrared' : 'MRMS radar';
  $('rightTag').innerHTML = S.live ? tag('obs', [`${start} (forecast start)`, 'MRMS radar · future not observed yet'])
    : p.summary ? tag('obs', [span, obsWhat])
    : tag('obs', [valid, `${obsWhat} · same time as the forecast`]);
  $('legend').innerHTML = ovOn ? obsLegend(p) + ovLegend(p) : legendHTML(p.legend) + confLegend(p, L);
  const go = () => {
    if (ovOn) { setOverlay(mapL, obsUrl(S.lead), d.bounds, 0.85); ctxLayer(mapL); confLayer(mapL, null, 0); ovLayer(mapL, p, L); }
    else { setOverlay(mapL, d.products[S.product][S.lead], d.bounds, (S.product === 'sat' || p.summary) ? 0.9 : c.opacity); ctxLayer(mapL); confLayer(mapL, p, L); ovLayer(mapL, null, 0); }
    nwsLayers(mapL, true); nwsFilter(mapL);
    if (S.compare && !ovOn && mapR._ok) { setOverlay(mapR, obsUrl(S.lead), d.bounds); ctxLayer(mapR); nwsLayers(mapR, false); nwsFilter(mapR); }
  };
  whenReady(mapL, go);
  if (S.compare && !ovOn && !mapR._ok) whenReady(mapR, go);
  layoutMaps(ovOn);
  document.querySelectorAll('.prod').forEach(b => b.classList.toggle('on', b.dataset.id === S.product));
  document.querySelectorAll('.city').forEach(b => b.classList.toggle('on', b.dataset.city === S.city));
  drawPoint(); drawTiming(); drawEventStrip();
  const q = new URLSearchParams({ case: S.name, product: S.product, lead: L });
  if (S.view === 'overlay') q.set('view', 'overlay');
  history.replaceState(null, '', `${location.pathname}?${q}`);
}


const EMPTY = { type: 'FeatureCollection', features: [] };
// ---------- overlay view: forecast contours on top of the observations ----------
const OV_COLOR = { sat: '#FF4FD8' };
function ovKey() { return `${S.name}|${S.product}`; }
function ovGet(p, L) {
  const d = S.data, meta = d.overlay && d.overlay[p.id];
  if (!meta) return EMPTY;
  const k = `${S.name}|${p.id}`;
  if (!(k in S.ov)) {
    S.ov[k] = null;
    fetch(meta.src).then(r => r.json()).then(j => { S.ov[k] = j; if (S.view === 'overlay' && ovKey() === k) render(); }).catch(() => { S.ov[k] = {}; });
    return EMPTY;
  }
  const j = S.ov[k]; if (!j) return EMPTY;
  return (p.summary ? j.all : j[String(L)]) || EMPTY;
}
function ovLayer(map, p, L) {
  const data = p ? ovGet(p, L) : EMPTY;
  const lv = p && S.data.overlay && S.data.overlay[p.id] ? S.data.overlay[p.id].levels : [0, 1, 2];
  const color = (p && OV_COLOR[p.id]) || '#FFFFFF';
  if (!map.getSource('ovc')) {
    map.addSource('ovc', { type: 'geojson', data });
    map.addLayer({ id: 'ovc-halo', type: 'line', source: 'ovc', paint: { 'line-color': '#0B1014', 'line-width': 5, 'line-opacity': 0.6 } });
    map.addLayer({ id: 'ovc-low', type: 'line', source: 'ovc', paint: { 'line-width': 1.6, 'line-dasharray': [2, 1.5] } });
    map.addLayer({ id: 'ovc-hi', type: 'line', source: 'ovc', paint: { 'line-width': 2.5 } });
  } else map.getSource('ovc').setData(data);
  map.setFilter('ovc-low', ['==', ['get', 'level'], lv[0]]);
  map.setFilter('ovc-hi', ['!=', ['get', 'level'], lv[0]]);
  map.setPaintProperty('ovc-low', 'line-color', color);
  map.setPaintProperty('ovc-hi', 'line-color', color);
  map.setPaintProperty('ovc-hi', 'line-width', lv.length > 2 ? ['match', ['get', 'level'], lv[2], 4, 2.5] : 3);
  ['ovc-halo', 'ovc-low', 'ovc-hi'].forEach(id => map.moveLayer(id));
}
function ovLevelText(p, v) {
  if (p.id === 'member') return `${v} dBZ`;
  if (p.id === 'sat') return `colder than ${v} K`;
  if (p.id === 'arrive') return v <= 60 ? 'storms by 1 h' : 'storms by 3 h';
  return `${Math.round(v * 100)}%`;
}
function ovLegend(p) {
  const meta = S.data.overlay[p.id], lv = meta.levels, color = OV_COLOR[p.id] || '#FFFFFF';
  const line = (v, i) => `<span class="ovkey"><i style="border-top:${i === 0 ? '2px dashed' : (i === 2 ? '4px solid' : '3px solid')} ${color}"></i>${ovLevelText(p, v)}</span>`;
  return `<span class="ovkeys"><span>Forecast:</span>${lv.map(line).join('')}</span>`;
}
function obsLegend(p) {
  if (p.id === 'arrive') return legendHTML('arrive').replace('Storms arrive in', 'Observed storms arrived in');
  if (p.id === 'max1' || p.id === 'max3') return `<span class="chip"><i style="background:#D9E2E8"></i>Observed storms</span>`;
  if (p.id === 'sat' && S.data.products.obs_sat) return legendHTML('ir');
  return legendHTML('refl');
}
function layoutMaps(ovOn) {
  const single = ovOn || !S.compare;
  $('rightWrap').style.display = single ? 'none' : '';
  if ($('maps').classList.contains('single') !== single) {
    $('maps').classList.toggle('single', single);
    setTimeout(() => { mapL.resize(); mapR.resize(); }, 50);
  }
  document.querySelectorAll('#viewSeg button').forEach(b => b.classList.toggle('on', b.dataset.view === S.view));
}

// ---------- confidence outlines (tiers calibrated on the 2026 fair test) ----------
const TIER_STYLE = { likely: { color: '#FF5A36', width: 3 }, possible: { color: '#F4D35E', width: 2 } };
function confTier(L) { const t = (S.data.conf_tiers || []).find(t => L <= t.upto); return t || (S.data.conf_tiers || []).slice(-1)[0]; }
function confData(p, L) {
  if (!S.conf || S.confName !== S.name || !p) return EMPTY;
  if (p.conf) return S.conf[p.conf] || EMPTY;
  if (['storm', 'new', 'strong', 'rain', 'lightning', 'member', 'sat'].includes(p.id)) return S.conf.leads[String(L)] || EMPTY;
  return EMPTY;
}
function confLayer(map, p, L) {
  const data = S.showConf ? confData(p, L) : EMPTY;
  if (map.getSource('conf')) map.getSource('conf').setData(data);
  else {
    map.addSource('conf', { type: 'geojson', data });
    map.addLayer({ id: 'conf-halo', type: 'line', source: 'conf', paint: { 'line-color': '#0B1014', 'line-width': ['match', ['get', 'tier'], 'likely', 5, 4], 'line-opacity': 0.5 } });
    map.addLayer({ id: 'conf-possible', type: 'line', source: 'conf', filter: ['==', ['get', 'tier'], 'possible'],
      paint: { 'line-color': TIER_STYLE.possible.color, 'line-width': TIER_STYLE.possible.width, 'line-dasharray': [2, 1.5] } });
    map.addLayer({ id: 'conf-likely', type: 'line', source: 'conf', filter: ['==', ['get', 'tier'], 'likely'],
      paint: { 'line-color': TIER_STYLE.likely.color, 'line-width': TIER_STYLE.likely.width } });
  }
  ['conf-halo', 'conf-possible', 'conf-likely'].forEach(id => map.moveLayer(id));
}
function confLegend(p, L) {
  if (!S.showConf || !S.data.conf_tiers || !p) return '';
  const t = p.summary ? null : confTier(L);
  const pct = v => `${Math.round(v * 100)}%`;
  const tip = t ? `At this lead, “likely” = ${t.likely_members} of 6 runs agree (verified ${pct(t.likely_verified)} of the time in the 2025–2026 season tests); “possible” = ${t.possible_members}+ of 6 (${pct(t.possible_verified)}).`
    : 'Outlines enclose every area that was “likely” or “possible” at any time in the period, using lead-dependent thresholds from the 2025–2026 season tests.';
  return `<span class="tierkey" title="${tip}"><i class="likely"></i>Storms likely <i class="possible"></i>Storms possible <b aria-hidden="true">ⓘ</b></span>`;
}
async function loadConf(d) {
  S.conf = null; S.confName = null;
  if (!d.conf) return;
  try { S.conf = await (await fetch(d.conf)).json(); S.confName = d.name; } catch (e) { S.conf = null; }
}

// ---------- the area the model sees (REGION + padding) ----------
function ctxLayer(map) {
  const ring = inputs() && inputs().context;
  const data = ring && ring.length ? { type: 'Feature', geometry: { type: 'LineString', coordinates: ring }, properties: {} } : EMPTY;
  if (map.getSource('ctx')) map.getSource('ctx').setData(data);
  else {
    map.addSource('ctx', { type: 'geojson', data });
    map.addLayer({ id: 'ctx', type: 'line', source: 'ctx', paint: { 'line-color': '#F2A65A', 'line-width': 2, 'line-dasharray': [3, 2], 'line-opacity': 0.9 } });
  }
  map.setLayoutProperty('ctx', 'visibility', S.showCtx ? 'visible' : 'none');
}
function fitContext(on) {
  const ring = inputs() && inputs().context, b = S.data.bounds;
  if (on && ring && ring.length) {
    const xs = ring.map(p => p[0]), ys = ring.map(p => p[1]);
    mapL.fitBounds([[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]], { padding: 20, duration: 800 });
  } else mapL.fitBounds([b[3], b[1]], { padding: 10, duration: 800 });
}

// ---------- NWS warnings & storm reports ----------
const initEpoch = () => Date.parse(S.data.init_utc + 'Z') / 1000;
const validEpoch = (i = S.lead) => initEpoch() + 60 * S.data.leads[i];
const curEpoch = () => S.pre != null && inputs() ? initEpoch() + 60 * inputs().leads[S.pre] : validEpoch();
function mstTime(epoch) {
  const d = new Date((epoch - 7 * 3600) * 1000);
  let h = d.getUTCHours(); const m = String(d.getUTCMinutes()).padStart(2, '0');
  const ap = h >= 12 ? 'pm' : 'am'; h = h % 12 || 12;
  return `${h}:${m} ${ap}`;
}
let popupsBound = false;
function nwsLayers(map, interactive) {
  const wwa = S.nws ? S.nws.warnings : EMPTY, lsr = S.nws ? S.nws.lsrs : EMPTY;
  if (map.getSource('wwa')) { map.getSource('wwa').setData(wwa); map.getSource('lsr').setData(lsr); }
  else {
    map.addSource('wwa', { type: 'geojson', data: wwa });
    map.addSource('lsr', { type: 'geojson', data: lsr });
    map.addLayer({ id: 'wwa-fill', type: 'fill', source: 'wwa', paint: { 'fill-color': ['get', 'color'], 'fill-opacity': 0.1 } });
    map.addLayer({ id: 'wwa-line', type: 'line', source: 'wwa',
      paint: { 'line-color': ['get', 'color'], 'line-width': ['match', ['slice', ['get', 'key'], 3], 'A', 1.2, 2.4] } });
    map.addLayer({ id: 'lsr', type: 'circle', source: 'lsr',
      paint: { 'circle-radius': 6, 'circle-color': ['get', 'color'], 'circle-stroke-color': '#0E1317', 'circle-stroke-width': 1.5 } });
  }
  if (interactive && !popupsBound) {
    popupsBound = true;
    map.on('click', 'lsr', e => {
      const p = e.features[0].properties;
      const mag = p.magnitude && p.magnitude !== 'null' ? ` · ${p.magnitude} ${p.unit && p.unit !== 'null' ? p.unit : ''}` : '';
      new maplibregl.Popup().setLngLat(e.lngLat).setHTML(
        `<strong>${p.typetext}${mag}</strong><br>${mstTime(p.t)} MST · ${p.city || ''}${p.county && p.county !== 'null' ? ', ' + p.county + ' Co.' : ''}<br><span style="color:#9DB0BF">${p.remark && p.remark !== 'null' ? p.remark : ''}</span><br><span style="color:#7F909D">Source: ${p.source || 'n/a'}</span>`).addTo(map);
    });
    map.on('click', 'wwa-fill', e => {
      if (map.queryRenderedFeatures(e.point, { layers: ['lsr'] }).length) return;
      const html = e.features.map(f => { const p = f.properties;
        return `<strong style="color:${p.color}">${p.label}</strong><br>${p.key.endsWith('.A') ? 'Watch' : 'NWS'} ${String(p.wfo).split('/').map(w => ({ TWC: 'Tucson', PSR: 'Phoenix' })[w] || w).join(' & ')} · issued ${mstTime(p.iss)}, until ${mstTime(p.exp)} MST`; }).join('<hr style="border-color:#33414D">');
      new maplibregl.Popup().setLngLat(e.lngLat).setHTML(html).addTo(map);
    });
    ['lsr', 'wwa-fill'].forEach(l => { map.on('mouseenter', l, () => map.getCanvas().style.cursor = 'pointer'); map.on('mouseleave', l, () => map.getCanvas().style.cursor = ''); });
  }
}
function nwsFilter(map) {
  if (!map.getLayer('wwa-fill')) return;
  const t = curEpoch();
  const wf = ['all', ['<=', ['get', 'iss'], t], ['>', ['get', 'exp'], t]];
  map.setFilter('wwa-fill', wf); map.setFilter('wwa-line', wf);
  map.setFilter('lsr', ['all', ['<=', ['get', 't'], t], ['>', ['get', 't'], t - 3 * 3600]]);
  map.setPaintProperty('lsr', 'circle-opacity', ['interpolate', ['linear'], ['-', t, ['get', 't']], 0, 1, 1800, 0.9, 10800, 0.35]);
  map.setPaintProperty('lsr', 'circle-stroke-opacity', ['interpolate', ['linear'], ['-', t, ['get', 't']], 0, 1, 10800, 0.4]);
  ['wwa-fill', 'wwa-line'].forEach(l => map.setLayoutProperty(l, 'visibility', S.showWWA ? 'visible' : 'none'));
  map.setLayoutProperty('lsr', 'visibility', S.showLSR ? 'visible' : 'none');
}
function nwsLegend() {
  if (!S.nws) { $('nwsLegend').innerHTML = '<span class="muted">No NWS data for this run.</span>'; return; }
  const w = new Map(), l = new Map();
  S.nws.warnings.features.forEach(f => w.set(f.properties.label, f.properties.color));
  S.nws.lsrs.features.forEach(f => l.set(f.properties.group, f.properties.color));
  $('nwsLegend').innerHTML = [...w].map(([k, c]) => `<span><i style="border-color:${c};background:${c}22"></i>${k}</span>`).join('') +
    [...l].map(([k, c]) => `<span><b style="background:${c}"></b>${k} report</span>`).join('') || '<span class="muted">None in this period.</span>';
}
function dayRuns() { return S.live || !S.data ? [] : (S.days[S.day] || { runs: [] }).runs; }
function drawEventStrip() {
  const svg = $('eventStrip'), d = S.data, W = Math.max(320, svg.clientWidth || 640);
  svg.setAttribute('viewBox', `0 0 ${W} 76`);
  const f0 = initEpoch(), f1 = validEpoch(d.leads.length - 1);
  const win = S.nws && S.nws.window, runs = dayRuns();
  const rs = runs.map(r => { const a = Date.parse(r.init_utc + 'Z') / 1000; return { name: r.name, a, b: a + (f1 - f0), label: r.start_label }; });
  let t0 = Math.min(inputs() ? f0 - 3600 : f0, ...(win ? [win.day_start] : []), ...rs.map(r => r.a));
  let t1 = Math.max(f1, ...(win ? [win.day_end] : []), ...rs.map(r => r.b));
  const X0 = 64, X1 = W - 14, x = t => X0 + (t - t0) / (t1 - t0) * (X1 - X0);
  let g = `<rect x="${x(f0)}" y="0" width="${x(f1) - x(f0)}" height="58" fill="#5FA9E6" fill-opacity=".09" stroke="#5FA9E6" stroke-opacity=".35"/>`;
  if (inputs()) g += `<rect x="${x(f0 - 3600)}" y="0" width="${x(f0) - x(f0 - 3600)}" height="58" fill="#9DB0BF" fill-opacity=".08" stroke="#9DB0BF" stroke-opacity=".35" stroke-dasharray="3 3"><title>The hour of observations before the start (click to see what the model sees)</title></rect>`;
  g += `<text x="0" y="14" fill="#9DB0BF" font-size="10">Warnings</text><text x="0" y="34" fill="#9DB0BF" font-size="10">Reports</text><text x="0" y="53" fill="#9DB0BF" font-size="10">Runs</text>`;
  g += `<line x1="${X0}" x2="${X1}" y1="10" y2="10" stroke="#25303A"/><line x1="${X0}" x2="${X1}" y1="30" y2="30" stroke="#25303A"/>`;
  for (let t = Math.ceil(t0 / 3600) * 3600; t <= t1; t += 3600) {
    g += `<line x1="${x(t)}" x2="${x(t)}" y1="58" y2="62" stroke="#3A4854"/>`;
    if ((X1 - X0) / ((t1 - t0) / 3600) > 60 || (t / 3600) % 2 === 0) g += `<text x="${x(t)}" y="73" text-anchor="middle" fill="#7F909D" font-size="9.5">${mstTime(t).replace(':00 ', '')}</text>`;
  }
  if (S.nws) {
    S.nws.warnings.features.forEach(f => { const p = f.properties;
      if (p.key.endsWith('.A') || p.exp <= t0 || p.iss > t1) return;
      const a = x(Math.max(p.iss, t0)), b = x(Math.min(p.exp, t1));
      g += `<rect x="${a}" y="4" width="${Math.max(2, b - a)}" height="12" rx="2" fill="${p.color}" fill-opacity=".35" stroke="${p.color}"><title>${p.label} ${mstTime(p.iss)}–${mstTime(p.exp)} MST</title></rect>`; });
    S.nws.lsrs.features.forEach(f => { const p = f.properties;
      if (p.t < t0 || p.t > t1) return;
      g += `<circle cx="${x(p.t)}" cy="30" r="4.5" fill="${p.color}" stroke="#0E1317"><title>${p.typetext} ${mstTime(p.t)} MST ${p.city || ''}</title></circle>`; });
  }
  rs.forEach((r, k) => {
    const on = r.name === S.name;
    g += `<rect data-run="${r.name}" x="${x(r.a)}" y="${44 + (k % 2) * 6}" width="${x(r.b) - x(r.a)}" height="5" rx="2" fill="${on ? '#F2A65A' : '#5FA9E6'}" fill-opacity="${on ? 1 : .55}" style="cursor:pointer"><title>Forecast started ${r.label} MST (click to open)</title></rect>`;
  });
  g += `<line x1="${x(curEpoch())}" x2="${x(curEpoch())}" y1="0" y2="58" stroke="#F2A65A" stroke-width="2"/>`;
  svg.innerHTML = g;
  svg.onclick = e => {
    const run = e.target.getAttribute && e.target.getAttribute('data-run');
    if (run && run !== S.name) return loadCase(run, true);
    const r = svg.getBoundingClientRect(), px = (e.clientX - r.left) * (W / r.width);
    const t = t0 + (px - X0) / (X1 - X0) * (t1 - t0);
    if (inputs() && t >= f0 - 3600 - 300 && t < f0 - 300) {   // the observed hour before the start
      const ls = inputs().leads; let bi = 0; ls.forEach((m, i) => { if (Math.abs(f0 + 60 * m - t) < Math.abs(f0 + 60 * ls[bi] - t)) bi = i; });
      stop(); S.pre = bi; setSlider(); return render();
    }
    if (t < f0 - 300 || t > f1 + 300) {      // outside this run: open the run that covers that time, if any
      const cover = rs.find(q => t >= q.a && t <= q.b);
      if (cover && cover.name !== S.name) loadCase(cover.name, false, t);
      return;
    }
    let best = 0; d.leads.forEach((L, i) => { if (Math.abs(validEpoch(i) - t) < Math.abs(validEpoch(best) - t)) best = i; });
    stop(); S.pre = null; S.lead = best; setSlider(); render();
  };
}
function drawNwsVerify() {
  const v = S.nws && S.nws.verify;
  $('nwsCard').style.display = v && (v.warnings.length || v.reports.length) ? '' : 'none';
  if (!v) return;
  const pct = x => `${Math.round(x * 100)}%`, sm = v.summary;
  const cls = x => x >= 0.5 ? 'likely' : x >= 0.3 ? 'possible' : 'unlikely';
  const outside = r => `<span class="tag unlikely">${r.before ? 'before forecast' : 'after forecast'}</span>`;
  $('nwsSummary').innerHTML = `Storm day: ${sm.warnings_day} warnings/advisories and ${sm.reports_day} storm reports (noon–midnight MST). ` +
    (sm.warnings || sm.reports
      ? `Inside the forecast window: <strong>${sm.warnings_ge50} of ${sm.warnings}</strong> warnings had a ≥50% forecast storm chance in the polygon while in effect; <strong>${sm.reports_ge50} of ${sm.reports}</strong> reports had ≥50% within 10 km (±20 min).`
      : 'None fell inside this forecast window.');
  $('warnTable').innerHTML = v.warnings.length ? `<thead><tr><th>Warning / advisory</th><th>Issued (MST)</th><th>Forecast chance<br><span>at issue time</span></th><th>Forecast chance<br><span>peak while in effect</span></th><th>Forecast signal<br><span>first ≥50% in polygon</span></th></tr></thead><tbody>` +
    v.warnings.map(r => r.in_window
      ? `<tr><td>${r.label} <span class="muted">(${r.wfo})</span></td><td class="mono">${mstTime(Date.parse(r.issued) / 1000)} <span class="muted">+${Math.floor(r.lead_at_issue / 60)}h${String(r.lead_at_issue % 60).padStart(2, '0')}</span></td><td><span class="tag ${cls(r.p_at_issue)}">${pct(r.p_at_issue)}</span></td><td><span class="tag ${cls(r.p_during)}">${pct(r.p_during)}</span></td><td class="mono">${r.first_ge50_lead == null ? '—' : (r.signal_before_issue_min > 0 ? `${r.signal_before_issue_min} min before issue` : r.signal_before_issue_min === 0 ? 'at issue' : `${-r.signal_before_issue_min} min after issue`)}</td></tr>`
      : `<tr class="dim"><td>${r.label} <span class="muted">(${r.wfo})</span></td><td class="mono">${mstTime(Date.parse(r.issued) / 1000)}</td><td colspan="3">${outside(r)}</td></tr>`).join('') + '</tbody>' : '';
  $('lsrTable').innerHTML = v.reports.length ? `<thead><tr><th>Storm report</th><th>Time (MST)</th><th>Place</th><th>Forecast chance<br><span>within 10 km, ±20 min</span></th></tr></thead><tbody>` +
    v.reports.map(r => `<tr class="${r.in_window ? '' : 'dim'}"><td>${r.typetext}</td><td class="mono">${mstTime(Date.parse(r.valid) / 1000)}</td><td>${r.city || ''}</td><td>${r.in_window ? `<span class="tag ${cls(r.p_near)}">${pct(r.p_near)}</span>` : outside(r)}</td></tr>`).join('') + '</tbody>' : '';
}

// ---------- what goes into the model ----------
function drawGallery() {
  const inp = inputs();
  $('galleryCard').style.display = inp && inp.channels && inp.channels.length ? '' : 'none';
  if (!inp) return;
  const sat = { goes16: 'GOES-16', goes19: 'GOES-19' }[inp.satellite] || 'GOES';
  const hist = (inp.model_history_min || []).filter(m => m < 0).map(m => `${-m} min`);
  $('galleryNote').textContent = `Observations at the forecast start (${inp.valid_mst[inp.valid_mst.length - 1]} MST): ${inp.channels.length} ${sat} ABI channels, plus radar and lightning.` +
    (hist.length ? ` The model also gets frames from ${hist.join(' and ')} before the start, so it can see what is growing and moving.` : '') +
    ' In the infrared and water-vapor channels brighter means colder (higher cloud tops); the visible channels show reflected sunlight and go dark at night. The model also gets terrain height, latitude and longitude, and the sun angle.';
  const tile = (src, title, sub) => `<figure class="tile"><img loading="lazy" src="${src}" alt="${title}: ${sub}"><figcaption><b>${title}</b><span>${sub}</span></figcaption></figure>`;
  $('gallery').innerHTML = inp.channels.map(c => tile(c.src, c.band ? `Band ${c.band}` : c.id, c.label)).join('') +
    tile(inp.radar[inp.radar.length - 1], 'Radar + lightning', 'MRMS reflectivity, GLM flashes in yellow');
}

// ---------- charts ----------
function path(vals, x, y) {
  let s = '', pen = false;
  (vals || []).forEach((v, i) => { if (v == null) { pen = false; return; } s += (pen ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(v).toFixed(1) + ' '; pen = true; });
  return s;
}
function confBands(leads, x, yTop, yBot, labels = true) {
  let g = '';
  const idx = (m) => leads.findIndex(L => L > m);
  const edges = [0, idx(60), idx(120), leads.length - 1].map(i => i < 0 ? leads.length - 1 : i);
  const fills = ['rgba(255,255,255,0)', 'rgba(255,255,255,0.035)', 'rgba(255,255,255,0.07)'];
  const names = ['High', 'Moderate', 'Low'];
  for (let k = 0; k < 3; k++) {
    const a = x(edges[k]), b = x(edges[k + 1]);
    if (b <= a) continue;
    g += `<rect x="${a}" y="${yTop}" width="${b - a}" height="${yBot - yTop}" fill="${fills[k]}"/>`;
    if (labels) g += `<text x="${(a + b) / 2}" y="${yTop + 11}" text-anchor="middle" fill="#7F909D" font-size="9.5">${names[k]}</text>`;
  }
  return g;
}

function drawPoint() {
  const d = S.data, pt = d.points[S.city], n = d.leads.length;
  const svg = $('pointChart'), W = Math.max(280, svg.clientWidth || 320);
  svg.setAttribute('viewBox', `0 0 ${W} 180`);
  const X0 = 34, X1 = W - 8, Y0 = 140, H = 124;
  const x = i => X0 + (i / Math.max(1, n - 1)) * (X1 - X0), y = v => Y0 - v * H;
  const storm = pt.storm, light = pt.lightning;
  const peak = Math.max(...storm.map(v => v ?? 0)), pi = storm.indexOf(peak);
  let g = confBands(d.leads, x, y(1), Y0);
  [0, .5, 1].forEach(v => g += `<line x1="${X0}" x2="${X1}" y1="${y(v)}" y2="${y(v)}" stroke="${v ? '#25303A' : '#3A4854'}"/><text x="${X0 - 6}" y="${y(v) + 3}" text-anchor="end" fill="#9DB0BF" font-size="10">${v === 1 ? '100%' : v * 100}</text>`);
  g += `<line x1="${x(S.lead)}" x2="${x(S.lead)}" y1="${y(1)}" y2="${Y0}" stroke="#F2A65A" stroke-opacity=".5" stroke-width="2"/>`;
  g += `<path d="${path(storm, x, y)} L${X1} ${Y0} L${X0} ${Y0} Z" fill="#5FA9E6" fill-opacity=".16"/>`;
  g += `<path d="${path(storm, x, y)}" fill="none" stroke="#5FA9E6" stroke-width="2.5"/>`;
  g += `<path d="${path(light, x, y)}" fill="none" stroke="#F2A65A" stroke-width="2" stroke-dasharray="5 4"/>`;
  (pt.obs_storm || []).forEach((o, i) => { if (o) g += `<circle cx="${x(i)}" cy="${Y0 + 10}" r="3.2" fill="#E6EDF2"/>`; });
  d.leads.forEach((L, i) => { if (L % 60 === 0) g += `<text x="${x(i)}" y="172" text-anchor="middle" fill="#9DB0BF" font-size="10">${d.valid_mst[i].replace(':00', '')}</text>`; });
  svg.innerHTML = g;
  $('pointName').textContent = S.city;
  const obsAny = (pt.obs_storm || []).some(Boolean);
  $('pointSummary').textContent = `Peak storm chance ${Math.round(peak * 100)}% around ${d.valid_mst[pi]}.` +
    (S.live ? '' : obsAny ? ' Storms were observed within 10 km during this period.' : ' No storms were observed within 10 km.');
  $('obsKey').style.display = S.live ? 'none' : '';
}

// timing table: when does each place get storms / lightning?
function timing(pt, d) {
  const t = d.valid_mst, s = pt.storm.map(v => v ?? 0), l = pt.lightning.map(v => v ?? 0);
  const first = s.findIndex(v => v > 0);
  const win = (th) => { const i = s.findIndex(v => v >= th); if (i < 0) return null; let j = s.length - 1; while (s[j] < th) j--; return [i, j]; };
  const likely = win(0.5), possible = win(0.3);
  const peak = Math.max(...s), pi = s.indexOf(peak);
  const lt = l.map((v, i) => v >= 0.3 ? i : -1).filter(i => i >= 0);
  const lEnd = lt.length ? (lt[lt.length - 1] === l.length - 1 ? `after ${t[t.length - 1]}` : t[lt[lt.length - 1] + 1]) : '—';
  const o = (pt.obs_storm || []).findIndex(Boolean);
  return {
    first: first < 0 ? '—' : t[first],
    window: likely ? `Likely ${t[likely[0]]}–${t[likely[1]]}` : possible ? `Possible ${t[possible[0]]}–${t[possible[1]]}` : 'Unlikely',
    cls: likely ? 'likely' : possible ? 'possible' : 'unlikely',
    peak, peakAt: t[pi], lEnd, obs: o < 0 ? 'None' : t[o],
  };
}
function drawTiming() {
  const d = S.data;
  const rows = Object.entries(d.points).map(([c, p]) => [c, timing(p, d)]).sort((a, b) => b[1].peak - a[1].peak);
  $('timingTable').innerHTML = `<thead><tr><th>Place</th><th>First chance<br><span>any member</span></th><th>Storm window<br><span>≥50% likely · ≥30% possible</span></th><th>Peak</th><th>Lightning risk ends<br><span>experimental · below 30%</span></th>${S.live ? '' : '<th>Observed storm<br><span>first within 10 km</span></th>'}</tr></thead><tbody>` +
    rows.map(([c, r]) => `<tr class="${c === S.city ? 'sel' : ''}" data-city="${c}"><td><button class="link">${c}</button></td><td class="mono">${r.first}</td><td><span class="tag ${r.cls}">${r.window}</span></td><td class="mono">${Math.round(r.peak * 100)}% <span class="muted">${r.peak > 0 ? r.peakAt : ''}</span></td><td class="mono">${r.lEnd}</td>${S.live ? '' : `<td class="mono">${r.obs}</td>`}</tr>`).join('') + '</tbody>';
  document.querySelectorAll('#timingTable tr[data-city] button').forEach(b => b.onclick = () => { S.city = b.closest('tr').dataset.city; render(); });
}

function drawSkill() {
  const d = S.data, sc = d.scores;
  $('skillCard').style.display = sc ? '' : 'none';
  if (!sc) return;
  const svg = $('skillChart'), W = Math.max(320, svg.clientWidth || 640), n = d.leads.length;
  svg.setAttribute('viewBox', `0 0 ${W} 200`);
  const X0 = 40, X1 = W - 14, Y0 = 170, H = 158;
  const x = i => X0 + (i / Math.max(1, n - 1)) * (X1 - X0), y = v => Y0 - Math.max(0, v) * H;
  let g = confBands(d.leads, x, y(1), Y0);
  [0, .25, .5, .75, 1].forEach(v => g += `<line x1="${X0}" x2="${X1}" y1="${y(v)}" y2="${y(v)}" stroke="${v ? '#25303A' : '#3A4854'}"/><text x="${X0 - 6}" y="${y(v) + 3}" text-anchor="end" fill="#9DB0BF" font-size="10">${v}</text>`);
  d.leads.forEach((L, i) => { if (L % 30 === 0) g += `<text x="${x(i)}" y="190" text-anchor="middle" fill="#9DB0BF" font-size="10">${leadText(L)}</text>`; });
  [['fss20', '#5FA9E6', ''], ['pers20', '#5FA9E6', '5 4'], ['fss35', '#F2A65A', ''], ['pers35', '#F2A65A', '5 4']].forEach(([k, c, dash]) =>
    g += `<path d="${path(sc[k], x, y)}" fill="none" stroke="${c}" stroke-width="2.2" stroke-dasharray="${dash}"/>`);
  svg.innerHTML = g;
}

// ---------- controls ----------
PRODUCTS.forEach((p, i) => { if (!p.group && i) p.group = PRODUCTS[i - 1].group; });
$('productList').innerHTML = PRODUCTS.map((p, i) => (i === 0 || PRODUCTS[i - 1].group !== p.group ? `<div class="prodgroup">${p.group}</div>` : '') +
  `<button class="prod" data-id="${p.id}">${p.label}<span>${p.sub}</span></button>`).join('');
document.querySelectorAll('.prod').forEach(b => b.onclick = () => {
  S.product = b.dataset.id; preload(S.data.products[S.product]);
  const p = PRODUCTS.find(x => x.id === S.product);
  if (p.maxLead && S.data.leads[S.lead] > p.maxLead) { S.lead = Math.max(0, S.data.leads.indexOf(p.maxLead)); setSlider(); }
  render();
});
$('leadSlider').oninput = e => { stop(); setTl(+e.target.value); render(); };
function stop() { clearInterval(S.timer); S.playing = false; $('playBtn').textContent = '▶'; $('playBtn').setAttribute('aria-label', 'Play loop'); }
$('playBtn').onclick = () => {
  if (S.playing) return stop();
  S.playing = true; $('playBtn').textContent = '❚❚'; $('playBtn').setAttribute('aria-label', 'Pause loop');
  S.timer = setInterval(() => { setTl((tlIndex() + 1) % (tlMax() + 1)); setSlider(); render(); }, 600);
};
$('compareToggle').onchange = e => { S.compare = e.target.checked; render(); };
document.querySelectorAll('#viewSeg button').forEach(b => b.onclick = () => { S.view = b.dataset.view; render(); });
function drawRunPicker() {
  const runs = dayRuns();
  $('runField').style.display = runs.length > 1 ? '' : 'none';
  $('runPicker').innerHTML = runs.map(r => `<button class="runbtn${r.name === S.name ? ' on' : ''}" data-name="${r.name}">${r.start_label}</button>`).join('');
  document.querySelectorAll('.runbtn').forEach(b => b.onclick = () => { if (b.dataset.name !== S.name) loadCase(b.dataset.name, true); });
}
$('copyLink').onclick = async () => {
  try { await navigator.clipboard.writeText(location.href); $('copyLink').textContent = 'Link copied'; }
  catch (e) { prompt('Copy this link:', location.href); }
  setTimeout(() => { $('copyLink').textContent = 'Copy link to this view'; }, 2000);
};
$('caseSelect').onchange = e => {
  const v = e.target.value;
  if (v === '__live') { S.day = null; return loadCase('__live'); }
  S.day = v; loadCase(S.days[v].runs[0].name);
};
$('confToggle').onchange = e => { S.showConf = e.target.checked; render(); };
$('ctxToggle').onchange = e => { S.showCtx = e.target.checked; fitContext(S.showCtx); render(); };
$('howBtn').onclick = () => $('howDialog').showModal();
$('howClose').onclick = () => $('howDialog').close();
$('beforeBtn').onclick = () => { if (!inputs()) return; stop(); S.pre = 0; setSlider(); render(); $('mapL').scrollIntoView({ behavior: 'smooth', block: 'center' }); };
$('wwaToggle').onchange = e => { S.showWWA = e.target.checked; render(); };
$('lsrToggle').onchange = e => { S.showLSR = e.target.checked; render(); };

async function loadCase(name, keepLead = false, atTime = null) {
  stop();
  S.name = name;
  if (name === '__live') {
    const idx = await getJSON('data/live/index.json');
    S.liveRun = idx.runs[0];
    S.data = await getJSON(S.liveRun); S.live = true;
  } else {
    S.data = await getJSON(`data/${name}.json`); S.live = false;
  }
  const d = S.data;
  S.nws = null;
  if (d.nws) { try { S.nws = await getJSON(d.nws); } catch (e) { S.nws = null; } }
  if (mapL.getSource('wwa')) nwsLayers(mapL, true);
  if (mapR.getSource('wwa')) nwsLayers(mapR, false);
  nwsLegend(); drawNwsVerify();
  S.pre = null;
  if (S.pendingLead != null) {
    const i = d.leads.indexOf(S.pendingLead), k = inputs() ? inputs().leads.indexOf(S.pendingLead) : -1;
    if (S.pendingLead <= 0 && k >= 0) { S.pre = k; atTime = null; keepLead = true; }
    else if (i >= 0) { S.lead = i; atTime = null; keepLead = true; }
    S.pendingLead = null;
  }
  else if (atTime) { const t0 = Date.parse(d.init_utc + 'Z') / 1000; let best = 0; d.leads.forEach((L, i) => { if (Math.abs(t0 + 60 * L - atTime) < Math.abs(t0 + 60 * d.leads[best] - atTime)) best = i; }); S.lead = best; }
  else if (!keepLead) S.lead = Math.max(0, d.leads.indexOf(60));
  S.lead = Math.min(S.lead, d.leads.length - 1);
  setSlider();
  PRODUCTS.forEach(p => { const ok = !!(d.products && d.products[p.id]); document.querySelectorAll(`.prod[data-id="${p.id}"]`).forEach(b => b.style.display = ok ? '' : 'none'); });
  document.querySelectorAll('.prodgroup').forEach(g => { let n = g.nextElementSibling, any = false; while (n && n.classList.contains('prod')) { if (n.style.display !== 'none') any = true; n = n.nextElementSibling; } g.style.display = any ? '' : 'none'; });
  if (!d.products[S.product]) S.product = d.products.arrive ? 'arrive' : 'storm';
  $('confField').style.display = d.conf ? '' : 'none';
  await loadConf(d);
  $('ctxField').style.display = inputs() && inputs().context && inputs().context.length ? '' : 'none';
  $('beforeBtn').style.display = inputs() ? '' : 'none';
  drawGallery();
  $('modeTag').textContent = S.live ? 'Live · updated every 30 min' : 'Case-study mode · past event';
  $('caseHead').textContent = S.live ? 'This run' : 'This case';
  const c = S.cases.find(c => c.name === name);
  $('caseNote').textContent = S.live ? 'Latest experimental forecast run.' : ((c && c.day_note) || d.note || '');
  drawRunPicker();
  $('caseMeta').textContent = S.live
    ? `Start ${d.init_utc.replace('T', ' ')} UTC · finished ${d.made_utc.replace('T', ' ')} UTC · ${d.members} members`
    : `Start ${c ? c.init_mst : ''} (${d.init_utc.replace('T', ' ')} UTC) · ${d.members} members`;
  preload([...d.products[S.product], ...(d.products.obs || [])]);
  drawCities(); drawSkill(); render();
  if (!S.fitted) {
    const b = d.bounds, fit = () => mapL.fitBounds([b[3], b[1]], { padding: 10, duration: 0 });
    whenReady(mapL, fit);
    S.fitted = true;
  }
}

// live mode: check for a newer run every 2 minutes
setInterval(async () => {
  if (!S.live) return;
  try { const idx = await getJSON('data/live/index.json'); if (idx.runs[0] !== S.liveRun) loadCase('__live', true); } catch (e) { /* offline */ }
}, 120000);

window.addEventListener('resize', () => { if (S.data) { drawSkill(); drawPoint(); drawEventStrip(); } });

// Featured storm days, shown first in the menu (see About page, "Storm days to start with")
const FEATURED = [
  { day: '2026-07-12', note: 'Valley dust storm, severe storms, flash flooding' },
  { day: '2026-09-16', note: 'Widespread flash flooding, both offices' },
  { day: '2025-08-25', note: 'Dust storms and damaging wind' },
  { day: '2026-08-05', note: 'Severe storms with tornado warnings' },
  { day: '2026-08-19', note: 'Hail, wind and flash flooding' },
  { day: '2025-09-03', note: 'A clear miss: dust and scattered storms' },
];

(async function init() {
  const idx = await getJSON('data/cases.json').catch(() => ({ cases: [] }));
  S.cases = idx.cases;
  S.days = {};
  idx.cases.forEach(c => {
    const k = c.day || c.name;
    (S.days[k] = S.days[k] || { label: c.day_label || c.init_mst, note: c.day_note || c.note, runs: [] }).runs.push(c);
  });
  Object.values(S.days).forEach(d => d.runs.sort((a, b) => a.init_utc.localeCompare(b.init_utc)));
  let hasLive = false;
  try { const li = await getJSON('data/live/index.json'); hasLive = li.runs && li.runs.length > 0; } catch (e) { /* no live runs yet */ }
  const dayKeys = Object.keys(S.days).sort();
  const featKey = f => dayKeys.find(k => k.startsWith(f.day));
  const feat = FEATURED.map(f => ({ ...f, key: featKey(f) })).filter(f => f.key);
  const featSet = new Set(feat.map(f => f.key));
  const opt = (k, note) => `<option value="${k}">${S.days[k].label} — ${(note || S.days[k].note || '').slice(0, 55)}${S.days[k].runs.length > 1 ? ` (${S.days[k].runs.length} runs)` : ''}</option>`;
  $('caseSelect').innerHTML = (hasLive ? ['<option value="__live">Latest live run</option>'] : [])
    .concat(feat.length ? [`<optgroup label="★ Start here">${feat.map(f => opt(f.key, '★ ' + f.note)).join('')}</optgroup>`] : [])
    .concat([`<optgroup label="All storm days">${dayKeys.filter(k => !featSet.has(k)).map(k => opt(k)).join('')}</optgroup>`]).join('');
  const qs = new URLSearchParams(location.search), want = qs.get('case');
  if (qs.get('product') && PRODUCTS.some(p => p.id === qs.get('product'))) S.product = qs.get('product');
  if (qs.get('lead')) S.pendingLead = +qs.get('lead');
  if (qs.get('view') === 'overlay') S.view = 'overlay';
  let startRun = null;
  if (want) { const c = S.cases.find(c => c.name === want); if (c) { S.day = c.day || c.name; startRun = c.name; } }
  if (want === '__live' && hasLive) { $('caseSelect').value = '__live'; return loadCase('__live'); }
  if (!startRun && hasLive) { $('caseSelect').value = '__live'; return loadCase('__live'); }
  if (!startRun) { S.day = (feat[0] && feat[0].key) || dayKeys[0]; if (!S.day) return; startRun = S.days[S.day].runs[0].name; }
  $('caseSelect').value = S.day;
  loadCase(startRun);
})();
