
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  MapContainer,
  TileLayer,
  ZoomControl,
  Marker,
  Polyline,
  Polygon,
  Pane,
  Tooltip,
  Popup,
  useMap,
  useMapEvents,
} from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import airports from './data/kr/airports.json';
import frequencies from './data/kr/frequencies.json';
import vors from './data/kr/vors.json';
import fixes from './data/kr/fixes.json';
import airways from './data/kr/airways.json';
import sectorData from './data/kr/sectors.json';
import mdlData from './data/kr/mdl.geojson.json';
import { refineNorthernSectorGroups } from './utils/sectorNorthBoundary';
import './App.css';

const initialLayers = [
  { id: 'airports', label: '공항', detail: 'Airports', symbol: '✈' },
  { id: 'airspaces', label: '관제 섹터', detail: 'ATC Sectors', symbol: '⬡' },
  { id: 'routes', label: 'IFR 항로', detail: 'ATS Routes', symbol: '⌁' },
  { id: 'waypoints', label: 'FIX / 웨이포인트', detail: 'Waypoints', symbol: '⊙' },
  { id: 'navaids', label: '항행 시설', detail: 'Navaids', symbol: '⬡' },
];

// Sector geometries are unverified historical AIP drafts; not for operational use.
const navigationIcon = (type, size) => L.divIcon({
  className: 'aerofreq-nav-marker',
  html: `<span class="nav-marker nav-marker--${type}" style="width:${size}px;height:${size}px;${type.startsWith('fix') ? `font-size:${Math.round(size * 0.88)}px;` : ''}">${type === 'vor' ? '<svg class="vor-hex-svg" viewBox="0 0 64 64" aria-hidden="true"><polygon points="32,5 55,18 55,45 32,58 9,45 9,18" fill="none" stroke="currentColor" stroke-width="3"/><circle cx="32" cy="32" r="5" fill="currentColor"/></svg>' : (type === 'fix-compulsory' ? '▲' : '△')}</span>`,
  iconSize: [size, size],
  iconAnchor: [size / 2, size / 2],
  popupAnchor: [0, -size / 2],
});
const validNavigationPoints = (points) => points.filter((point) =>
  point.id && point.latitude !== '' && point.longitude !== '' &&
  point.latitude != null && point.longitude != null &&
  Number.isFinite(Number(point.latitude)) && Number.isFinite(Number(point.longitude)) &&
  Math.abs(Number(point.latitude)) <= 90 && Math.abs(Number(point.longitude)) <= 180
);

const airportIcon = L.divIcon({
  className: '',
  html: `
    <div style="
      width: 29px;
      height: 29px;
      border-radius: 50% 50% 50% 0;
      background: #58a6ff;
      border: 2px solid #ffffff;
      box-shadow: 0 2px 12px #0009;
      transform: rotate(-45deg);
      display: flex;
      align-items: center;
      justify-content: center;
    ">
      <span style="
        color: #071625;
        font-size: 16px;
        transform: rotate(45deg);
      ">✈</span>
    </div>
  `,
  iconSize: [29, 29],
  iconAnchor: [14, 29],
  popupAnchor: [0, -28],
});

function ResponsivePopupZoom({ onZoomChange }) {
  const map = useMapEvents({ zoomend: () => onZoomChange(map.getZoom()) });
  useEffect(() => { onZoomChange(map.getZoom()); }, [map, onZoomChange]);
  return null;
}

// Clicking empty map space or closing an airway popup clears its highlight.
function MapSelectionController({ onClear }) {
  const map = useMapEvents({ click: (event) => {
    // A sector polygon owns its click, including when the Leaflet map also receives it.
    if (event.originalEvent?._aerofreqSectorClick) return;
    map.closePopup();
    onClear();
  }});
  return null;
}

// Use the clicked location for a sector popup; never block the markers or routes above it.
function SectorPolygons({ groups, selectedRef, onSelect, onClear }) {
  const map = useMap();
  // Track the actually OPEN sector popup; Leaflet keeps references to closed popups.
  const activePopupRef = useRef(null);
  useEffect(() => () => { activePopupRef.current = null; }, []);
  const handleClick = (event, group) => {
    // Leaflet can deliver the polygon and map click through separate handlers.
    // The map click must never undo the sector toggle or selection.
    if (event.originalEvent) event.originalEvent._aerofreqSectorClick = true;
    L.DomEvent.stopPropagation(event.originalEvent);
    const current = selectedRef.current;
    const active = activePopupRef.current;
    const sameOpenSector = active?.id === group.id && map.hasLayer(active.popup);
    // When another map object is selected, clicking the airspace dismisses it only.
    if (current && current.type !== 'sector') {
      activePopupRef.current = null;
      map.closePopup();
      onClear();
      return;
    }
    // Toggle against the real open popup (not Leaflet's stale map._popup).
    // The selection ref is a fallback for a popup that was removed externally.
    if (sameOpenSector || (current?.type === 'sector' && current.id === group.id)) {
      activePopupRef.current = null;
      map.closePopup();
      onClear();
      return;
    }
    // Switch to another sector without allowing the old popup's remove handler
    // to clear the newly selected group.
    activePopupRef.current = null;
    map.closePopup();
    onSelect(group.id);
    const container = document.createElement('div');
    container.className = 'sector-popup-card';

    const eyebrow = document.createElement('div');
    eyebrow.className = 'airport-popup-eyebrow';
    eyebrow.textContent = 'ATC SECTOR INFORMATION';
    container.appendChild(eyebrow);
    const heading = document.createElement('div');
    heading.className = 'airport-popup-name';
    heading.textContent = `${group.name_ko} · ${group.name}`;
    container.appendChild(heading);

    const sortedSubsectors = [...group.subsectors].sort((a, b) => {
      const score = (sub) => /\bhigh\b/i.test(sub.name) ? 0 : /\blow\b/i.test(sub.name) ? 2 : 1;
      return score(a) - score(b);
    });
    for (const sub of sortedSubsectors) {
      const section = document.createElement('div');
      section.className = 'sector-popup-section';
      const subname = document.createElement('strong');
      subname.className = 'sector-popup-subname';
      subname.textContent = sub.name;
      section.appendChild(subname);
      const alt = document.createElement('div');
      alt.className = 'sector-popup-altitude';
      alt.textContent = `${sub.lower_limit} – ${sub.upper_limit}`;
      section.appendChild(alt);
      const freqLabel = document.createElement('div');
      freqLabel.className = 'sector-popup-freq-label';
      freqLabel.textContent = 'PRIMARY FREQUENCY';
      section.appendChild(freqLabel);
      const freqList = document.createElement('div');
      freqList.className = 'sector-popup-frequencies';
      for (const freq of sub.primary_frequencies_mhz) {
        const chip = document.createElement('span');
        chip.className = 'sector-popup-freq';
        const number = document.createElement('strong');
        number.textContent = freq;
        const unit = document.createElement('small');
        unit.textContent = 'MHz';
        chip.append(number, unit);
        freqList.appendChild(chip);
      }
      section.appendChild(freqList);
      if (sub.vertical_note) {
        const note = document.createElement('small');
        note.className = 'sector-popup-alt-note';
        note.textContent = sub.vertical_note;
        section.appendChild(note);
      }
      container.appendChild(section);
    }
    const warning = document.createElement('div');
    warning.className = 'sector-popup-warning';
    warning.textContent = '실제 항공 운항 및 관제 목적으로 사용하지 마십시오';
    container.appendChild(warning);
    const popup = L.popup({ maxWidth: 275, minWidth: 0, closeOnClick: false, className: 'aerofreq-airport-popup sector-leaflet-popup' })
      .setLatLng(event.latlng).setContent(container);
    activePopupRef.current = { id: group.id, popup };
    popup.on('remove', () => {
      // Only react when the exact popup that was open gets closed (X, Escape,
      // another popup, or clicking elsewhere). An old popup must not clear
      // a newer selection.
      if (activePopupRef.current?.popup !== popup) return;
      activePopupRef.current = null;
      if (selectedRef.current?.type === 'sector' && selectedRef.current.id === group.id) onClear();
    });
    map.openPopup(popup);
  };
  return <Pane name="aerofreq-sector-pane" style={{ zIndex: 250 }}>
    {groups.flatMap((group) => group.polygons_latlon.map((points, i) => (
      <Polygon key={`${group.id}-${i}`} positions={points}
        pathOptions={{ color: group.color, weight: 2, opacity: 0.85, fillColor: group.color, fillOpacity: 0.15, bubblingMouseEvents: false }}
        eventHandlers={{ click: (event) => handleClick(event, group) }} />
    )))}
  </Pane>;
}

// Labels are spaced in screen pixels, not degrees, so they adapt to map zoom.
// Arrowheads are shown only where a published one-way direction is verified.
const ONE_WAY_SECTIONS = {
  Y697: { start: 'AGAVO', end: 'SEL', direction: 'reverse' },
  G597: { start: 'AGAVO', end: 'SEL', direction: 'reverse' },
};

function AirwayLabels({ routes, zoom }) {
  const map = useMap();
  const labels = useMemo(() => {
    if (zoom < 8) return [];
    const output = [];
    const spacing = zoom >= 12 ? 230 : zoom >= 10 ? 290 : 370;
    for (const route of routes) {
      const projected = route.points.map((point) => map.project([point.latitude, point.longitude], zoom));
      const segments = [];
      let total = 0;
      for (let i = 1; i < projected.length; i++) {
        const length = projected[i - 1].distanceTo(projected[i]);
        if (length < 0.1) continue;
        segments.push({ index: i - 1, start: total, length });
        total += length;
      }
      if (!segments.length || total < 80) continue;
      // Place labels at intervals, avoiding endpoints and excessive clutter.
      const count = Math.min(12, Math.max(1, Math.floor(total / spacing)));
      for (let n = 0; n < count; n++) {
        const target = total * (n + 0.5) / count;
        const seg = segments.find((item) => target <= item.start + item.length) || segments[segments.length - 1];
        const ratio = (target - seg.start) / seg.length;
        const a = projected[seg.index], b = projected[seg.index + 1];
        const pixel = L.point(a.x + (b.x - a.x) * ratio, a.y + (b.y - a.y) * ratio);
        const position = map.unproject(pixel, zoom);
        let angle = Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI;
        const oneWay = ONE_WAY_SECTIONS[route.id];
        const sectionEnd = route.points.findIndex((point) => point.id === oneWay?.end);
        const showArrow = oneWay && sectionEnd > 0 && seg.index < sectionEnd;
        if (showArrow && oneWay.direction === 'reverse') angle += 180;
        // Keep the label upright while preserving arrow direction.
        const flip = angle > 90 || angle < -90;
        const uprightAngle = flip ? angle + 180 : angle;
        const arrowSide = showArrow ? (flip ? 'left' : 'right') : null;
        const label = `<div class="airway-route-label ${route.type === 'rnav' ? 'airway-route-label--rnav' : 'airway-route-label--conventional'}" style="transform:translate(-50%,-50%) rotate(${uprightAngle}deg);font-size:${Math.min(13, 10 + Math.max(0, zoom - 8) * .65)}px"><span>${arrowSide === 'left' ? '◀ ' : ''}${route.id}${arrowSide === 'right' ? ' ▶' : ''}</span></div>`;
        output.push({ key: `${route.id}-${n}`, position, icon: L.divIcon({ className: 'airway-route-label-container', html: label, iconSize: [0, 0] }) });
      }
    }
    return output;
  }, [map, routes, zoom]);
  return <>{labels.map((item) => <Marker key={item.key} position={item.position} icon={item.icon} interactive={false} keyboard={false} zIndexOffset={-1000} />)}</>;
}

function MoveToAirport({ airport }) {
  const map = useMap();

  useEffect(() => {
    if (airport) {
      map.flyTo(
        [Number(airport.latitude), Number(airport.longitude)],
        10,
        { duration: 0.8 }
      );
    }
  }, [airport, map]);

  return null;
}


// 관제 업무 코드 표기 차이를 통일합니다. 미등록 코드는 그대로 그룹으로 표시합니다.
const SERVICE_ALIASES = {
  TOWER: 'TWR', GROUND: 'GND', DELIVERY: 'DEL',
  APPROACH: 'APP', DEPARTURE: 'DEP',
  CLEARANCE: 'DEL', 'CLEARANCE DELIVERY': 'DEL',
};
const SERVICE_NAMES = {
  TWR: 'Tower', GND: 'Ground', DEL: 'Delivery',
  APP: 'Approach', DEP: 'Departure', ATIS: 'ATIS',
  APRON: 'Apron', ACC: 'Area Control', FSS: 'Flight Service',
  AFIS: 'Aerodrome Flight Information', OTHER: 'Other',
};
const SERVICE_ORDER = ['DEL', 'GND', 'APRON', 'TWR', 'DEP', 'APP', 'ACC', 'ATIS', 'FSS', 'AFIS', 'OTHER'];

function serviceCode(frequency) {
  const raw = String(frequency.service_code || 'OTHER').trim().toUpperCase();
  return SERVICE_ALIASES[raw] || raw || 'OTHER';
}

function FrequencyCard({ frequency }) {
  const value = Number(frequency.frequency_mhz);
  return (
    <div className="frequency-item">
      <div className="frequency-item-top">
        <span className="frequency-service">{serviceCode(frequency)}</span>
        <span className="frequency-value">
          {Number.isFinite(value) && value > 0 ? value.toFixed(3) : '—'}
          <small> MHz</small>
        </span>
      </div>
      <div className="frequency-callsign">
        {frequency.call_sign || '호출부호 미등록'}
      </div>
      {frequency.hours_of_operation && (
        <div className="frequency-meta">
          운영시간: {frequency.hours_of_operation}
        </div>
      )}
      {frequency.remarks && (
        <div className="frequency-remarks">{frequency.remarks}</div>
      )}
    </div>
  );
}

function App() {
  const [search, setSearch] = useState('');
  const [activeLayers, setActiveLayers] = useState(
    initialLayers.map((layer) => layer.id)
  );
  const [selectedIcao, setSelectedIcao] = useState(null);
  const validVors = useMemo(() => validNavigationPoints(vors), []);
  const validFixes = useMemo(() => validNavigationPoints(fixes), []);
  const [selectedAirway, setSelectedAirway] = useState(null);
  const validAirways = useMemo(() => airways.filter((route) => route.points.length >= 2), []);
  const [showAllFrequencies, setShowAllFrequencies] = useState(false);
  const [frequencyView, setFrequencyView] = useState('group');
  const [expandedServices, setExpandedServices] = useState([]);
  const [selectedSector, setSelectedSector] = useState(null);
  // The MDL geometry is bundled locally at build time. No browser network call.
  // Until a validated GeoJSON is imported, retain the existing sector edges.
  const sectorGroups = useMemo(() => {
    try {
      return refineNorthernSectorGroups(sectorData.groups, mdlData);
    } catch {
      return sectorData.groups;
    }
  }, []);
  const selectedMapItemRef = useRef(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [mobileDetailsOpen, setMobileDetailsOpen] = useState(false);
  const [desktopDetailsOpen, setDesktopDetailsOpen] = useState(false);
  const [dragOffset, setDragOffset] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [sheetClosing, setSheetClosing] = useState(false);
  const [mapZoom, setMapZoom] = useState(7);
  // Both markers shrink when zooming out; neither exceeds its previous maximum.
  const vorIcon = useMemo(() => {
    const size = Math.round(Math.max(12, Math.min(28, 28 - Math.max(0, 9 - mapZoom) * 2)));
    return navigationIcon('vor', size);
  }, [mapZoom]);
  const fixIcons = useMemo(() => {
    const size = Math.round(Math.max(10, Math.min(25, 25 - Math.max(0, 9 - mapZoom) * 2)));
    return { compulsory: navigationIcon('fix-compulsory', size), on_request: navigationIcon('fix-on-request', size) };
  }, [mapZoom]);
  const detailsScrollRef = useRef(null);
  const dragRef = useRef(null);
  const dragOffsetRef = useRef(0);
  const sheetCloseTimerRef = useRef(null);

  useEffect(() => () => { if (sheetCloseTimerRef.current) clearTimeout(sheetCloseTimerRef.current); }, []);

  useEffect(() => {
    if (!mobileDetailsOpen) return;
    const original = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = original; };
  }, [mobileDetailsOpen]);

  const validAirports = useMemo(
    () =>
      airports.filter(
        (airport) =>
          airport.icao &&
          Number.isFinite(Number(airport.latitude)) &&
          Number.isFinite(Number(airport.longitude)) &&
          airport.latitude !== null &&
          airport.longitude !== null &&
          airport.latitude !== '' &&
          airport.longitude !== ''
      ),
    []
  );

  const selectedAirport =
    validAirports.find((airport) => airport.icao === selectedIcao) || null;

  const selectedFrequencies = useMemo(() => {
    if (!selectedIcao) return [];

    return frequencies.filter(
    (frequency) => frequency.icao === selectedIcao
    );
  }, [selectedIcao]);

  // 엑셀에서 기본 표시(Y)로 지정한 주파수를 먼저 보여 줍니다.
  const defaultFrequencies = selectedFrequencies.filter(
    (frequency) =>
      frequency.default_display === true ||
      String(frequency.default_display).toUpperCase() === 'Y'
  );

  // 지정이 없다면 첫 번째 기록을 임시로 표시합니다 (실제 주사용 의미 아님).
  const visibleFrequencies = showAllFrequencies
    ? selectedFrequencies
    : defaultFrequencies.length > 0
      ? defaultFrequencies
      : selectedFrequencies.slice(0, 1);

  const hasHiddenFrequencies =
    selectedFrequencies.length > visibleFrequencies.length;

  const frequencyGroups = useMemo(() => {
    const grouped = new Map();
    selectedFrequencies.forEach((frequency) => {
      const code = serviceCode(frequency);
      if (!grouped.has(code)) grouped.set(code, []);
      grouped.get(code).push(frequency);
    });
    return [...grouped.entries()]
      .sort(([a], [b]) => {
        const aOrder = SERVICE_ORDER.indexOf(a);
        const bOrder = SERVICE_ORDER.indexOf(b);
        return (aOrder < 0 ? 999 : aOrder) - (bOrder < 0 ? 999 : bOrder)
          || a.localeCompare(b);
      })
      .map(([code, items]) => ({ code, items }));
  }, [selectedFrequencies]);

  const filteredAirports = useMemo(() => {
    const query = search.trim().toLowerCase();

    if (!query) return validAirports;

    return validAirports.filter((airport) =>
      [
        airport.icao,
        airport.iata,
        airport.name_ko,
        airport.name_en,
      ].some((value) =>
        String(value || '').toLowerCase().includes(query)
      )
    );
  }, [search, validAirports]);

  const clearMapSelection = () => {
    selectedMapItemRef.current = null;
    setSelectedAirway(null);
    setSelectedSector(null);
    setSelectedIcao(null);
    setDesktopDetailsOpen(false);
    setMobileDetailsOpen(false);
  };
  const selectMapItem = (type, id) => {
    selectedMapItemRef.current = { type, id };
    setSelectedSector(null);
    if (type !== 'route') setSelectedAirway(null);
  };

  const toggleLayer = (id) => {
    setActiveLayers((current) =>
      current.includes(id)
        ? current.filter((item) => item !== id)
        : [...current, id]
    );
  };

  const selectAirport = (airport, openMobile = true) => {
    selectMapItem('airport', airport.icao);
    setSelectedIcao(airport.icao);
    setShowAllFrequencies(false);
    setExpandedServices([]);
    setSidebarOpen(false);
    setDesktopDetailsOpen(true);
    setMobileDetailsOpen(openMobile);
    if (sheetCloseTimerRef.current) clearTimeout(sheetCloseTimerRef.current);
    setSheetClosing(false);
    setDragOffset(0);
    dragOffsetRef.current = 0;
    if (detailsScrollRef.current) detailsScrollRef.current.scrollTop = 0;
  };

  const closeDetails = () => {
    if (sheetCloseTimerRef.current) clearTimeout(sheetCloseTimerRef.current);
    setSheetClosing(false);
    setMobileDetailsOpen(false);
    setDesktopDetailsOpen(false);
    selectedMapItemRef.current = null;
    setSelectedIcao(null);
    setShowAllFrequencies(false);
    setExpandedServices([]);
    setDragOffset(0);
    dragOffsetRef.current = 0;
  };

  const onDragStart = (event) => {
    if (!window.matchMedia('(max-width: 768px)').matches) return;
    if (event.touches.length !== 1) return;
    dragRef.current = { startY: event.touches[0].clientY, startTime: Date.now() };
    setDragging(true);
  };

  const onDragMove = (event) => {
    if (!dragRef.current || !event.touches[0]) return;
    const offset = Math.max(0, event.touches[0].clientY - dragRef.current.startY);
    dragOffsetRef.current = offset;
    setDragOffset(offset);
    if (event.cancelable) event.preventDefault();
  };

  const onDragEnd = () => {
    if (!dragRef.current) return;
    const elapsed = Math.max(1, Date.now() - dragRef.current.startTime);
    const offset = dragOffsetRef.current;
    dragRef.current = null;
    setDragging(false);
    // 손을 놓았을 때 임계점을 넘었다면 화면 아래까지 슬라이드 후 닫습니다.
    if (offset >= 125 || (offset > 55 && offset / elapsed > 0.6)) {
      setSheetClosing(true);
      setDragOffset(window.innerHeight);
      sheetCloseTimerRef.current = setTimeout(() => {
        closeDetails();
      }, 280);
    } else {
      dragOffsetRef.current = 0;
      setDragOffset(0);
    }
  };

  return (
    <main className={`app-shell ${mobileDetailsOpen ? "mobile-modal-active" : ""}`}>
      <header className="topbar">
        <button
          className="mobile-menu"
          onClick={() => setSidebarOpen(!sidebarOpen)}
          aria-label="메뉴 열기 또는 닫기"
        >
          ☰
        </button>

        <div className="brand">
          <img
            className="aerofreq-brand-logo"
            src={`${import.meta.env.BASE_URL}aerofreq-logo.png`}
            alt="AeroFreq"
          />
        </div>

        <div className="topbar-center">
          <span className="status-dot" />
          <span>KOREA REGION</span>
          <span className="topbar-divider">/</span>
          <span className="muted">EXPLORER MODE</span>
        </div>

        <div className="topbar-right">
          <span className="version-label">v1.3.0</span>
          <div className="topbar-coordinate">
            36°30′N · 127°30′E
          </div>
        </div>
      </header>

      <div className={`workspace ${desktopDetailsOpen && selectedAirport ? "desktop-details-visible" : ""}`}>
        <aside className={`sidebar ${sidebarOpen ? '' : 'sidebar-hidden'}`}>
          <div className="sidebar-heading">
            <div>
              <div className="eyebrow">NAVIGATION</div>
              <h1>항공 정보 탐색</h1>
            </div>
            <span className="heading-icon">⌕</span>
          </div>

          <div className="search-box">
            <span className="search-icon">⌕</span>
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="공항명, ICAO, IATA 검색"
              aria-label="공항 검색"
            />
            <span className="search-shortcut">/</span>
          </div>

          <div className="search-hint">
            공항명 · ICAO 코드 · IATA 코드
          </div>

          {search.trim() && (
            <div style={{ marginTop: 12, marginBottom: 18 }}>
              <div className="section-heading">
                <span>SEARCH RESULTS</span>
                <span className="section-count">
                  {filteredAirports.length}
                </span>
              </div>

              {filteredAirports.map((airport) => (
                <button
                  key={airport.icao}
                  className="layer-row"
                  style={{ width: '100%', textAlign: 'left' }}
                  onClick={() => selectAirport(airport)}
                >
                  <span className="layer-symbol">✈</span>
                  <span className="layer-labels">
                    <span className="layer-name">
                      {airport.name_ko}
                    </span>
                    <span className="layer-detail">
                      {airport.icao} · {airport.iata || '—'}
                    </span>
                  </span>
                </button>
              ))}

              {filteredAirports.length === 0 && (
                <p className="search-hint">검색 결과가 없습니다.</p>
              )}
            </div>
          )}

          <div className="section-heading">
            <span>MAP LAYERS</span>
            <span className="section-count">
              {activeLayers.length.toString().padStart(2, '0')}
            </span>
          </div>

          <div className="layer-list">
            {initialLayers.map((layer) => {
              const enabled = activeLayers.includes(layer.id);

              return (
                <button
                  key={layer.id}
                  className={`layer-row ${
                    enabled ? 'layer-active' : ''
                  }`}
                  onClick={() => toggleLayer(layer.id)}
                  aria-pressed={enabled}
                >
                  <span className="layer-symbol">
                    {layer.symbol}
                  </span>
                  <span className="layer-labels">
                    <span className="layer-name">
                      {layer.label}
                    </span>
                    <span className="layer-detail">
                      {layer.detail}
                    </span>
                  </span>
                  <span className={`toggle ${
                    enabled ? 'toggle-on' : ''
                  }`}>
                    <span />
                  </span>
                </button>
              );
            })}
          </div>

          <div className="sidebar-spacer" />

          <div className="sidebar-footer">
            <span>DATA-DRIVEN AVIATION MAP</span>
            <span>v1.3.0</span>
          </div>
        </aside>

        <section className="map-area">
          <MapContainer
            center={[36.5, 127.8]}
            zoom={7}
            minZoom={5}
            maxZoom={15}
            zoomControl={false}
            className="leaflet-map"
            worldCopyJump={true}
          >
            <TileLayer
              attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors &copy; <a href="https://carto.com/attributions">CARTO</a>'
              url={`https://basemaps.cartocdn.com/rastertiles/dark_all/{z}/{x}/{y}.png?key=${import.meta.env.VITE_CARTO_API_KEY}`}
            />

            <ZoomControl position="bottomright" />
            <ResponsivePopupZoom onZoomChange={setMapZoom} />
            <MapSelectionController onClear={clearMapSelection} />

            <MoveToAirport airport={selectedAirport} />
            {activeLayers.includes('airspaces') && <SectorPolygons
              groups={sectorGroups}
              selectedRef={selectedMapItemRef}
              onSelect={(id) => { selectedMapItemRef.current = { type: 'sector', id }; setSelectedSector(id); }}
              onClear={clearMapSelection}
            />}

            {activeLayers.includes('airports') &&
              filteredAirports.map((airport) => (
                <Marker
                  key={airport.icao}
                  position={[
                    Number(airport.latitude),
                    Number(airport.longitude),
                  ]}
                  icon={airportIcon}
                  eventHandlers={{
                    popupopen: () => selectMapItem('airport', airport.icao),
                    click: (event) => {
                      if (window.matchMedia('(min-width: 769px)').matches) {
                        selectAirport(airport, false);
                      }
                    },
                  }}
                >
                  <Popup className="aerofreq-airport-popup" maxWidth={190} minWidth={190}>
                    <div className="popup-zoom-sizing" style={{ '--popup-scale': Math.max(0.78, Math.min(1, 0.78 + (mapZoom - 5) * 0.055)) }}>
                    <div className="airport-popup-card">
                      <div className="airport-popup-eyebrow">AIRPORT INFORMATION</div>
                      <div className="airport-popup-name">{airport.name_ko}</div>
                      <div className="airport-popup-english">{airport.name_en}</div>
                      <div className="airport-popup-codes">
                        <div><small>ICAO</small><strong>{airport.icao}</strong></div>
                        <div><small>IATA</small><strong>{airport.iata || '—'}</strong></div>
                      </div>
                      <button type="button" className="airport-popup-action"
                        onClick={() => selectAirport(airport, true)}>
                        상세 정보 <span aria-hidden="true">↗</span>
                      </button>
                    </div>
                    </div>
                  </Popup>
                </Marker>
              ))}
            {activeLayers.includes('routes') && validAirways.map((route) => (
              <Polyline
                key={`airway-${route.id}`}
                positions={route.points.map((point) => [point.latitude, point.longitude])}
                pathOptions={{
                  color: selectedAirway === route.id ? '#ffcc73' : route.type === 'rnav' ? '#69b9ef' : '#b39af6',
                  weight: selectedAirway === route.id ? Math.max(2.2, Math.min(4, 2.6 + (mapZoom - 8) * 0.3)) : Math.max(0.85, Math.min(2.4, 1.1 + (mapZoom - 6) * 0.26)),
                  opacity: selectedAirway === route.id ? 0.95 : 0.62,
                  bubblingMouseEvents: false,
                }}
                eventHandlers={{ click: () => { selectMapItem('route', route.id); setSelectedAirway(route.id); }, popupopen: () => { selectMapItem('route', route.id); setSelectedAirway(route.id); }, popupclose: () => { setSelectedAirway(null); if (selectedMapItemRef.current?.type === 'route' && selectedMapItemRef.current.id === route.id) selectedMapItemRef.current = null; } }}
              >
                <Tooltip sticky direction="top" opacity={0.95}>
                  {route.id} · {route.type === 'rnav' ? 'RNAV' : 'Conventional'}
                </Tooltip>
                <Popup className="aerofreq-airport-popup aerofreq-navigation-popup" maxWidth={190} minWidth={190}>
                  <div className="airport-popup-card airway-popup-card">
                    <div className="airport-popup-eyebrow">ATS ROUTE · {route.type === 'rnav' ? 'RNAV' : 'CONVENTIONAL'}</div>
                    <div className="airport-popup-name">{route.id}</div>
                    <div className="airport-popup-english">{route.points.length}개 경유 지점 · {route.source}</div>
                    <div className="airway-point-list">{route.points.map((point) => point.id).join(' → ')}</div>
                    <div className="airway-popup-notice">실제 항공 운항 및 관제 목적으로 사용하지 마십시오</div>
                  </div>
                </Popup>
              </Polyline>
            ))}
            {activeLayers.includes('routes') && <AirwayLabels routes={validAirways} zoom={mapZoom} />}
            {activeLayers.includes('navaids') && validVors.map((vor) => (
              <Marker key={`vor-${vor.id}`} position={[Number(vor.latitude), Number(vor.longitude)]} icon={vorIcon} eventHandlers={{ popupopen: () => selectMapItem('vor', vor.id) }}>
                <Popup className="aerofreq-airport-popup aerofreq-navigation-popup" maxWidth={190} minWidth={190}>
                  <div className="popup-zoom-sizing" style={{ '--popup-scale': Math.max(0.78, Math.min(1, 0.78 + (mapZoom - 5) * 0.055)) }}>
                    <div className="airport-popup-card">
                      <div className="airport-popup-eyebrow">NAVIGATION AID · VOR</div>
                      <div className="airport-popup-name">{vor.id}</div>
                      <div className="airport-popup-english">{vor.name || 'VHF Omnidirectional Range'}</div>
                      <div className="airport-popup-codes">
                        <div><small>TYPE</small><strong>{vor.type || 'VOR'}</strong></div>
                        <div><small>IDENT</small><strong>{vor.id}</strong></div>
                      </div>
                    </div>
                  </div>
                </Popup>
              </Marker>
            ))}
            {activeLayers.includes('waypoints') && validFixes.map((fix) => (
              <Marker key={`fix-${fix.id}`} position={[Number(fix.latitude), Number(fix.longitude)]} icon={fix.reporting_type === 'compulsory' ? fixIcons.compulsory : fixIcons.on_request} eventHandlers={{ popupopen: () => selectMapItem('fix', fix.id) }}>
                <Popup className="aerofreq-airport-popup aerofreq-navigation-popup" maxWidth={190} minWidth={190}>
                  <div className="popup-zoom-sizing" style={{ '--popup-scale': Math.max(0.78, Math.min(1, 0.78 + (mapZoom - 5) * 0.055)) }}>
                    <div className="airport-popup-card">
                      <div className="airport-popup-eyebrow">WAYPOINT INFORMATION</div>
                      <div className="airport-popup-name">{fix.id}</div>
                      <div className="airport-popup-english">{fix.reporting_type === 'compulsory' ? '필수보고지점 · Compulsory' : fix.reporting_type === 'on_request' ? '비필수보고지점 · On-request' : 'FIX / Waypoint'}</div>
                      <div className="airport-popup-codes">
                        <div><small>TYPE</small><strong>{fix.code_type || 'FIX'}</strong></div>
                        <div><small>IDENT</small><strong>{fix.id}</strong></div>
                      </div>
                    </div>
                  </div>
                </Popup>
              </Marker>
            ))}
          </MapContainer>

          <div className="map-top-label">
            <span className="map-label-dot" />
            <span>REPUBLIC OF KOREA</span>
            <span className="map-label-separator">/</span>
            <span className="map-label-muted">SOUTH KOREA</span>
          </div>

          <div className="map-tools">
            <button
              className="map-tool"
              title="전체 레이어 켜기"
              onClick={() =>
                setActiveLayers(initialLayers.map((layer) => layer.id))
              }
            >
              <span>▤</span>
              <span className="map-tool-label">레이어 전체</span>
            </button>

            <button
              className="map-tool"
              title="레이어 모두 끄기"
              onClick={() => setActiveLayers([])}
            >
              <span>◌</span>
              <span className="map-tool-label">초기화</span>
            </button>
          </div>

          <div className="map-bottom-note">
            <span className="bottom-note-dot" />
            <span>MAP DATA © OPENSTREETMAP · CARTO</span>
          </div>
        </section>

        <aside className={`details-panel ${desktopDetailsOpen && selectedAirport ? 'desktop-details-open' : ''} ${mobileDetailsOpen && selectedAirport ? 'mobile-details-open' : ''} ${dragging ? 'is-dragging' : ''} ${sheetClosing ? 'is-closing' : ''}`}
          style={{ '--sheet-drag-y': `${dragOffset}px` }}>
          <div className="details-header mobile-swipe-handle"
            onTouchStart={onDragStart} onTouchMove={onDragMove}
            onTouchEnd={onDragEnd} onTouchCancel={onDragEnd}>
            {selectedAirport && <div className="mobile-drag-indicator" aria-hidden="true" />}
            {selectedAirport && <button type="button" className="desktop-details-close" onClick={closeDetails} aria-label="정보창 닫기">×</button>}
            {selectedAirport && <button type="button" className="mobile-details-close" onClick={closeDetails} aria-label="상세 정보 닫기">×</button>}
            <div className="eyebrow">INFORMATION</div>
            <h2>항공 정보</h2>
            <p>
              지도에서 공항을 선택하면 상세 정보가 표시됩니다.
            </p>
          </div>

          {selectedAirport ? (
            <div ref={detailsScrollRef} className="airport-detail-content" style={{ padding: '22px', overflowY: 'auto' }}>
              <div className="eyebrow">SELECTED AIRPORT</div>

              <h2 style={{ marginTop: 10, marginBottom: 6 }}>
                {selectedAirport.name_ko}
              </h2>

              <p style={{ opacity: 0.65, marginBottom: 24 }}>
                {selectedAirport.name_en}
              </p>

              {[
                ['ICAO', selectedAirport.icao],
                ['IATA', selectedAirport.iata || '미등록'],
                ['위도', `${Number(selectedAirport.latitude).toFixed(6)}°`],
                ['경도', `${Number(selectedAirport.longitude).toFixed(6)}°`],
                ['공항 유형', selectedAirport.airport_type || '—'],
                ['운항 유형', selectedAirport.traffic_types || '—'],
              ].map(([label, value]) => (
                <div className="detail-stat" key={label}>
                  <span>{label}</span>
                  <strong>{value}</strong>
                </div>
              ))}

              <div className="sidebar-divider" />

              <div className="section-heading">
                <span>FREQUENCIES</span>
              </div>

              <div className="frequency-section">
                <div className="frequency-view-switch" role="group" aria-label="주파수 표시 방식">
                  <button
                    type="button"
                    className={`frequency-view-button ${frequencyView === 'list' ? 'is-active' : ''}`}
                    aria-pressed={frequencyView === 'list'}
                    onClick={() => setFrequencyView('list')}
                  >
                    목록 보기
                  </button>
                  <button
                    type="button"
                    className={`frequency-view-button ${frequencyView === 'group' ? 'is-active' : ''}`}
                    aria-pressed={frequencyView === 'group'}
                    onClick={() => setFrequencyView('group')}
                  >
                    업무별 보기
                  </button>
                </div>

                {selectedFrequencies.length === 0 ? (
                  <p className="frequency-empty">등록된 주파수 정보가 없습니다.</p>
                ) : frequencyView === 'list' ? (
                  <>
                    <div className="frequency-list">
                      {visibleFrequencies.map((frequency, index) => (
                        <FrequencyCard
                          key={frequency.frequency_id || `${frequency.icao}-${index}`}
                          frequency={frequency}
                        />
                      ))}
                    </div>
                    {(hasHiddenFrequencies || showAllFrequencies) && (
                      <button
                        type="button"
                        className="frequency-expand-button"
                        aria-expanded={showAllFrequencies}
                        onClick={() => setShowAllFrequencies((current) => !current)}
                      >
                        {showAllFrequencies
                          ? '▲ 주파수 목록 접기'
                          : `▼ 전체 주파수 보기 (${selectedFrequencies.length}개)`}
                      </button>
                    )}
                    {!showAllFrequencies && defaultFrequencies.length === 0 && (
                      <p className="frequency-empty">
                        기본 표시 주파수가 지정되지 않아 첫 번째 기록만 임시 표시합니다.
                      </p>
                    )}
                  </>
                ) : (
                  <div className="frequency-groups">
                    {frequencyGroups.map(({ code, items }) => {
                      const expanded = expandedServices.includes(code);
                      return (
                        <div className="frequency-group" key={code}>
                          <button
                            type="button"
                            className="frequency-group-trigger"
                            aria-expanded={expanded}
                            onClick={() => setExpandedServices((current) =>
                              current.includes(code)
                                ? current.filter((item) => item !== code)
                                : [...current, code]
                            )}
                          >
                            <span className="frequency-group-label">
                              <span className="frequency-service">{code}</span>
                              <span>{SERVICE_NAMES[code] || code}</span>
                            </span>
                            <span className="frequency-group-count">
                              {items.length}개 <span aria-hidden="true">{expanded ? '▲' : '▼'}</span>
                            </span>
                          </button>
                          {expanded && (
                            <div className="frequency-group-content frequency-list">
                              {items.map((frequency, index) => (
                                <FrequencyCard
                                  key={frequency.frequency_id || `${code}-${index}`}
                                  frequency={frequency}
                                />
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                <p className="frequency-disclaimer">
                  실제 항공 운항 및 관제 목적으로 사용하지 마십시오
                </p>
              </div>
              <button
                className="layer-row"
                style={{ width: '100%', marginTop: 20 }}
                onClick={closeDetails}
              >
                × 상세 정보 닫기
              </button>
            </div>
          ) : (
            <div className="details-empty">
              <div className="empty-illustration">
                <div className="empty-circle">
                  <span>⬡</span>
                </div>
                <div className="empty-orbit orbit-one" />
                <div className="empty-orbit orbit-two" />
              </div>

              <div className="empty-title">
                선택된 항목 없음
              </div>
              <div className="empty-description">
                지도에서 공항을 선택하거나 검색하여
                공항 정보를 확인할 수 있습니다.
              </div>
            </div>
          )}

          <div className="details-bottom">
            <div className="detail-stat">
              <span>등록 공항</span>
              <strong>{validAirports.length}</strong>
            </div>
            <div className="detail-stat">
              <span>활성 레이어</span>
              <strong>{activeLayers.length}</strong>
            </div>
            <div className="detail-stat">
              <span>관제 섹터</span>
              <strong>{sectorData.groups.length}개</strong>
            </div>
          </div>
        </aside>
      </div>
    </main>
  );
}

export default App;
