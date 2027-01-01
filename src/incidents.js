import { parsePlate, showPlate } from "./plates.js";
import { ago, clock, dateTime, el, icon, percent, toast } from "./lib/dom.js";

export const SEVERITY_ORDER = ["critical", "high", "medium", "low"];
const cap = (word) => word[0].toUpperCase() + word.slice(1);
const STATUS_TONE = { new: "blue", acknowledged: "medium", dispatched: "good", resolved: "", dismissed: "" };
const SEND_STATE = { logged: ["", "Logged, not sent"], delivered: ["good", "Delivered"], failed: ["critical", "Failed"] };
const ACTION = { opened: "opened this", acknowledged: "acknowledged", dispatched: "dispatched", "dispatch failed": "tried to dispatch", resolved: "resolved", dismissed: "dismissed as a false alarm", note: "added a note", "plate checked": "checked a number plate", escalated: "escalated this" };

export function incidentBadges(item) {
  return [
    el("span", { class: "badge", data: { tone: item.severity } }, item.severity === "low" ? null : icon("alert"), cap(item.severity)),
    el("span", { class: "badge", data: { tone: STATUS_TONE[item.status] } }, cap(item.status)),
    item.escalated ? el("span", { class: "badge", data: { tone: "critical" } }, "Not acknowledged in time") : null
  ].filter(Boolean);
}

// What the operator is typing must survive a live update from another screen.
let draft = { agency: null, note: "", remark: "", busy: false };
export function closeIncident() {
  draft = { agency: null, note: "", remark: "", busy: false };
}

export function renderIncident(drawer, item, actions) {
  const { state, change, showOnMap } = actions;
  const again = () => renderIncident(drawer, state.incidents.find((entry) => entry.id === item.id) || item, actions);
  const open = ["new", "acknowledged", "dispatched"].includes(item.status);
  const allowed = state.user.role !== "viewer";
  const focused = drawer.contains(document.activeElement) ? document.activeElement.dataset.keep : null;
  const caret = focused ? document.activeElement.selectionStart : null;
  const scroll = drawer.scrollTop;

  async function act(path, body, message) {
    if (draft.busy) return;
    draft.busy = true;
    try {
      const reply = await change(path, body);
      if (message) toast(message(reply), reply.dispatch?.state === "failed" ? "error" : "info");
    } catch (error) {
      toast(error.message, "error");
    } finally {
      draft.busy = false;
      again();
    }
  }

  const button = (label, onclick, kind = "") => el("button", { type: "button", class: kind, onclick }, label);
  const statusButtons = !allowed ? [] : [
    item.status === "new" ? button("Acknowledge", () => act("status", { status: "acknowledged" }), "primary") : null,
    ["acknowledged", "dispatched"].includes(item.status) ? button("Resolve", () => act("status", { status: "resolved", note: draft.remark }), "primary") : null,
    ["new", "acknowledged"].includes(item.status) ? button("False alarm", () => act("status", { status: "dismissed", note: draft.remark })) : null
  ];

  const agencyRow = (agency) => {
    const sent = item.dispatches.filter((entry) => entry.agency === agency.id).at(-1);
    const picking = draft.agency === agency.id;
    return el("div", { class: "dispatch" },
      icon(agency.id),
      el("span", {}, el("b", {}, agency.name), item.suggested.includes(agency.id) ? " · suggested" : "", el("small", {}, sent ? `${SEND_STATE[sent.state][1]} at ${clock(sent.at)} by ${sent.by}` : agency.role)),
      el("span", { class: "row" },
        agency.phone ? el("a", { class: "call", href: `tel:${agency.phone}`, "aria-label": `Call ${agency.name} on ${agency.phone}` }, icon("phone"), agency.phone) : null,
        open && allowed && !picking ? button(sent ? "Dispatch again" : "Dispatch", () => { draft.agency = agency.id; again(); }) : null),
      picking && open ? el("div", { class: "confirm" },
        el("p", {}, agency.connected ? `This sends the incident, its location and your note to ${agency.name} now.` : `This is recorded in CivicLens only. ${agency.name} will not get a message, so call them if you need them.`),
        el("textarea", { rows: 2, maxlength: "400", placeholder: "Note for the responder", "aria-label": "Note for the responder", data: { keep: "note" }, oninput: (event) => { draft.note = event.target.value; } }),
        el("div", { class: "row end" }, button("Cancel", () => { draft.agency = null; again(); }),
          button(agency.connected ? `Send to ${agency.name}` : "Record dispatch", () => {
            const note = draft.note;
            draft.agency = null;
            draft.note = "";
            act("dispatch", { agency: agency.id, note }, ({ dispatch }) => `${agency.name}: ${dispatch.detail}`);
          }, "primary"))) : null);
  };
  const agencies = [...state.agencies].sort((a, b) => Number(item.suggested.includes(b.id)) - Number(item.suggested.includes(a.id)));

  const PLATE = { read: ["medium", "Machine read, check before use"], checked: ["good", "Checked"], unclear: ["", "Unreadable"] };
  const vehicleRow = (vehicle) => {
    const key = `plate-${vehicle.id}`;
    const where = parsePlate(vehicle.plate)?.registered;
    return el("div", { class: "vehicle-case" },
      vehicle.hasPicture ? el("img", { src: `/api/incidents/${item.id}/vehicles/${vehicle.id}/picture?v=${vehicle.pictureAt || 0}`, alt: `Enlarged ${vehicle.kind} and its number plate` }) : null,
      el("div", {},
        el("b", { class: vehicle.plate ? "plate" : "" }, vehicle.plate ? showPlate(vehicle.plate) : "Plate unreadable"),
        el("div", { class: "row" }, el("span", { class: "badge", data: { tone: PLATE[vehicle.status][0] } }, PLATE[vehicle.status][1])),
        el("p", { class: "hint" }, [vehicle.kind[0].toUpperCase() + vehicle.kind.slice(1), where ? `registered in ${where}` : null,
          vehicle.checkedBy ? `checked by ${vehicle.checkedBy}` : vehicle.status === "read" ? `${vehicle.machine.frames} frames agree` : vehicle.machine?.reason?.toLowerCase()].filter(Boolean).join(" · ")),
        allowed ? el("form", { class: "row", onsubmit: (event) => {
          event.preventDefault();
          const plate = draft[key] ?? vehicle.plate ?? "";
          delete draft[key];
          act(`vehicles/${vehicle.id}/plate`, { plate }, () => (plate.trim() ? "Number plate saved as checked" : "Saved as unreadable"));
        } }, el("input", { class: "grow mono", placeholder: "Plate as you read it", "aria-label": "Number plate as you read it", maxlength: "20", value: vehicle.plate || "", autocomplete: "off", spellcheck: "false", data: { keep: key }, oninput: (event) => { draft[key] = event.target.value; } }),
        el("button", {}, vehicle.checkedBy ? "Update" : "Confirm")) : null));
  };

  const fact = (name, ...value) => [el("dt", {}, name), el("dd", {}, value)];
  const inside = el("div", { class: "drawer-in" },
    el("div", { class: "drawer-head" }, el("div", {}, el("div", { class: "row" }, incidentBadges(item)), el("h2", { id: "drawerTitle" }, item.title), el("p", {}, `${item.ref} · ${item.siteName} · ${ago(item.createdAt)}`)),
      el("button", { type: "button", class: "icon-btn", "aria-label": "Close", onclick: () => drawer.close() }, icon("close"))),
    statusButtons.some(Boolean) ? el("div", { class: "row" }, statusButtons) : null,
    item.hasSnapshot ? el("img", { class: "evidence", src: `/api/incidents/${item.id}/snapshot`, alt: `Picture taken when this was detected at ${item.siteName}` }) : null,
    el("dl", { class: "facts" },
      fact("Detected by", { ai: "CivicLens AI, several frames", "scene-check": "AI scene check, opened by an operator", operator: "Operator report" }[item.source]),
      item.confidence === null ? null : fact("Score", percent(item.confidence)),
      item.evidence ? fact("Evidence", item.evidence) : null,
      fact("Sightings", item.sightings > 1 ? `${item.sightings}, latest ${ago(item.lastSeenAt)}` : "1"),
      fact("Opened", dateTime(item.createdAt)),
      item.owner ? fact("Handled by", item.owner) : null,
      fact("Location", el("span", { class: "coords" }, `${item.position.lat.toFixed(6)}, ${item.position.lng.toFixed(6)}`), ` from the ${{ device: `camera device${item.position.accuracyM ? `, within ${item.position.accuracyM} m` : ""}`, site: "site pin", "approximate site": "site's approximate pin" }[item.positionSource]}`),
      fact("Map", el("a", { href: `https://www.google.com/maps/search/?api=1&query=${item.position.lat},${item.position.lng}`, target: "_blank", rel: "noopener" }, "Google Maps"), " · ", el("a", { href: "#map", onclick: (event) => { event.preventDefault(); showOnMap(item); } }, "CivicLens map"))),
    item.vehicles?.length ? el("section", {}, el("h3", {}, item.vehicles.length > 1 ? `Vehicles (${item.vehicles.length})` : "Vehicle"), item.vehicles.map(vehicleRow)) : null,
    el("section", {}, el("h3", {}, "Dispatch"), agencies.map(agencyRow)),
    el("section", {}, el("h3", {}, "Timeline"),
      el("ol", { class: "timeline" }, [...item.timeline].reverse().map((entry) => el("li", {}, el("time", { datetime: entry.at, title: dateTime(entry.at) }, clock(entry.at, true)), el("span", {}, el("b", {}, entry.by), ` ${ACTION[entry.action] || entry.action}`, entry.note ? el("small", {}, entry.note) : null)))),
      allowed ? el("form", { class: "row", onsubmit: (event) => {
        event.preventDefault();
        const note = draft.remark;
        if (!note.trim()) return;
        draft.remark = "";
        act("notes", { note });
      } }, el("input", { class: "grow", placeholder: "Add a note", "aria-label": "Add a note", maxlength: "400", data: { keep: "remark" }, oninput: (event) => { draft.remark = event.target.value; } }), el("button", {}, "Add note")) : null));
  for (const input of inside.querySelectorAll("[data-keep]")) input.value = draft[input.dataset.keep] ?? input.value;
  drawer.replaceChildren(inside);
  drawer.scrollTop = scroll;
  if (focused) {
    const input = drawer.querySelector(`[data-keep="${focused}"]`);
    input?.focus();
    input?.setSelectionRange(caret, caret);
  }
}
