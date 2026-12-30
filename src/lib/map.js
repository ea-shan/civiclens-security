import { el, icon } from "./dom.js";

const CENTER = { lat: 26.575, lng: 93.85 };

let googleLoad = null;
function loadGoogle(key) {
  googleLoad ||= new Promise((resolve, reject) => {
    // Google calls this when the key is wrong, unbilled or not allowed on this site.
    window.gm_authFailure = () => {
      window.dispatchEvent(new Event("civiclens:maps-refused"));
      reject(new Error("refused"));
    };
    window.civiclensMapsReady = resolve;
    const script = el("script", {
      async: true,
      src: `https://maps.googleapis.com/maps/api/js?${new URLSearchParams({ key, v: "weekly", loading: "async", callback: "civiclensMapsReady", region: "IN" })}`
    });
    script.onerror = () => reject(new Error("offline"));
    document.head.append(script);
    setTimeout(() => reject(new Error("timeout")), 15000);
  });
  return googleLoad;
}

async function googleMap(box, { mapId, dark }) {
  const { Map: GoogleMap, TrafficLayer } = await google.maps.importLibrary("maps");
  const { AdvancedMarkerElement } = await google.maps.importLibrary("marker");
  const map = new GoogleMap(box, {
    center: CENTER, zoom: 11, mapId: mapId || "DEMO_MAP_ID", colorScheme: dark ? "DARK" : "LIGHT",
    streetViewControl: true, mapTypeControl: true, fullscreenControl: false, clickableIcons: false, gestureHandling: "cooperative"
  });
  const traffic = new TrafficLayer({ map });
  let line = null;
  let halo = null;
  return {
    provider: "google",
    marker(content, position, { title, onClick, onDrag, z = 1 }) {
      const marker = new AdvancedMarkerElement({ map, position, content, title, zIndex: z, gmpClickable: true, gmpDraggable: Boolean(onDrag) });
      marker.addEventListener("gmp-click", onClick);
      if (onDrag) marker.addEventListener("gmp-dragend", () => {
        const { lat, lng } = marker.position;
        onDrag({ lat: typeof lat === "function" ? lat() : lat, lng: typeof lng === "function" ? lng() : lng });
      });
      return () => { marker.map = null; };
    },
    trail(points, accuracyM) {
      line?.setMap(null);
      halo?.setMap(null);
      line = halo = null;
      if (points.length > 1) line = new google.maps.Polyline({ map, path: points, strokeColor: "#1d6fe0", strokeWeight: 4, strokeOpacity: 0.85 });
      if (points.length && accuracyM) halo = new google.maps.Circle({ map, center: points.at(-1), radius: accuracyM, strokeWeight: 1, strokeColor: "#1d6fe0", fillColor: "#1d6fe0", fillOpacity: 0.12, clickable: false });
    },
    focus(point, zoom) { map.panTo(point); map.setZoom(zoom); },
    fit(points) {
      const bounds = new google.maps.LatLngBounds();
      points.forEach((point) => bounds.extend(point));
      map.fitBounds(bounds, 48);
    },
    traffic(on) { traffic.setMap(on ? map : null); },
    resize() {},
    destroy() { box.replaceChildren(); }
  };
}

async function openMap(box) {
  const [{ default: L }] = await Promise.all([import("leaflet"), import("leaflet/dist/leaflet.css")]);
  const map = L.map(box, { center: CENTER, zoom: 11, scrollWheelZoom: false });
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
  }).addTo(map);
  let layers = [];
  return {
    provider: "openstreetmap",
    marker(content, position, { title, onClick, onDrag, z = 1 }) {
      const marker = L.marker(position, {
        icon: L.divIcon({ html: content, className: "map-pin-box", iconSize: null }), title, alt: title, draggable: Boolean(onDrag), zIndexOffset: z * 100, keyboard: true
      }).addTo(map).on("click", onClick);
      if (onDrag) marker.on("dragend", () => onDrag({ lat: marker.getLatLng().lat, lng: marker.getLatLng().lng }));
      return () => marker.remove();
    },
    trail(points, accuracyM) {
      layers.forEach((layer) => layer.remove());
      layers = [];
      if (points.length > 1) layers.push(L.polyline(points, { color: "#1d6fe0", weight: 4 }).addTo(map));
      if (points.length && accuracyM) layers.push(L.circle(points.at(-1), { radius: accuracyM, color: "#1d6fe0", weight: 1, fillOpacity: 0.12, interactive: false }).addTo(map));
    },
    focus(point, zoom) { map.setView(point, zoom); },
    fit(points) { map.fitBounds(L.latLngBounds(points), { padding: [48, 48] }); },
    traffic() {},
    resize() { map.invalidateSize(); },
    destroy() { map.remove(); }
  };
}

/** Sites, live devices and open incidents on Google Maps, or on OpenStreetMap when there is no key. */
export class SiteMap {
  constructor(box, { maps, dark, onSite, onIncident, onMove, onProvider }) {
    Object.assign(this, { box, maps, dark, onSite, onIncident, onMove, onProvider, clean: [], data: null, editing: false, trafficOn: true });
    this.refused = false;
    window.addEventListener("civiclens:maps-refused", () => {
      this.refused = true;
      this.build();
    });
    this.build();
  }

  async build() {
    const turn = this.turn = (this.turn || 0) + 1;
    this.view?.destroy();
    this.view = null;
    this.clean = [];
    const stage = el("div", { class: "map-stage" });
    this.box.replaceChildren(stage);
    let view;
    let reason = this.maps.key ? "" : "no-key";
    if (this.maps.key && !this.refused) {
      try {
        await loadGoogle(this.maps.key);
        view = await googleMap(stage, { mapId: this.maps.mapId, dark: this.dark });
      } catch {
        reason = "refused";
      }
    } else if (this.refused) reason = "refused";
    if (turn !== this.turn) return view?.destroy();
    view ||= await openMap(stage);
    if (turn !== this.turn) return view.destroy();
    this.view = view;
    view.traffic(this.trafficOn);
    this.onProvider(view.provider, reason);
    this.draw();
    if (this.data) this.showAll();
  }

  setTheme(dark) {
    if (dark === this.dark) return;
    this.dark = dark;
    // Google fixes the color scheme when the map is made. OpenStreetMap is recolored in CSS.
    if (this.view?.provider === "google") this.build();
  }
  setTraffic(on) { this.trafficOn = on; this.view?.traffic(on); }
  setEditing(on) { this.editing = on; this.draw(); }
  setData(data) { this.data = data; this.draw(); }
  focus(point, zoom = 16) { this.view?.focus({ lat: point.lat, lng: point.lng }, zoom); }
  showAll() { if (this.data) this.view?.fit(this.data.sites.map(({ lat, lng }) => ({ lat, lng }))); }
  resize() { this.view?.resize(); }

  draw() {
    if (!this.view || !this.data) return;
    const { sites, nodes, incidents, trail, selected } = this.data;
    const key = JSON.stringify([sites, nodes.map((node) => [node.siteId, node.position]), incidents.map((item) => [item.id, item.status, item.escalated]), selected, this.editing, this.view.provider]);
    this.view.trail(trail.points, trail.accuracyM);
    if (key === this.key && this.clean.length) return;
    this.key = key;
    this.clean.forEach((remove) => remove());
    this.clean = [];
    const place = (content, point, options) => this.clean.push(this.view.marker(content, { lat: point.lat, lng: point.lng }, options));
    for (const site of sites) {
      const live = nodes.some((node) => node.siteId === site.id);
      place(
        el("div", { class: "map-pin", data: { live: String(live), pin: site.pin, selected: String(site.id === selected) } }, el("span", { class: "map-dot" }, icon("camera")), el("span", { class: "map-name" }, site.name, site.pin === "approximate" ? el("small", {}, "approx.") : null)),
        site,
        { title: `${site.name}${live ? ", live" : ", no live camera"}`, onClick: () => this.onSite(site.id), onDrag: this.editing ? (point) => this.onMove(site.id, point) : null, z: 2 }
      );
    }
    for (const node of nodes) {
      if (!node.position) continue;
      place(el("div", { class: "map-device" }), node.position, { title: `Live camera device, run by ${node.by}`, onClick: () => this.onSite(node.siteId), z: 3 });
    }
    const offsets = new Map();
    for (const item of incidents.slice(0, 60)) {
      // Several incidents at one site would hide each other, so they fan out.
      const spot = `${item.position.lat},${item.position.lng}`;
      const index = offsets.get(spot) || 0;
      offsets.set(spot, index + 1);
      if (index > 3) continue;
      const content = el("div", { class: "map-alert", data: { severity: item.severity } }, icon("alert"));
      content.style.setProperty("--shift", String(index));
      place(content, item.position, { title: `${item.ref}: ${item.title}`, onClick: () => this.onIncident(item.id), z: 4 });
    }
  }
}
