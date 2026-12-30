import { clock, el } from "./dom.js";

const NS = "http://www.w3.org/2000/svg";
function svg(tag, attributes, ...children) {
  const node = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  node.append(...children);
  return node;
}

const SERIES = [["density", "Density"], ["risk", "Risk"]];

/** Density and risk over the last 15 minutes. Both run from 0 to 100, so they share one axis. */
export function trendChart(box, points, windowMs = 15 * 60000) {
  const width = Math.max(260, box.clientWidth);
  const height = 168;
  const pad = { left: 30, right: 12, top: 10, bottom: 22 };
  const now = points.at(-1)?.at ?? Date.now();
  const x = (at) => pad.left + (1 - (now - at) / windowMs) * (width - pad.left - pad.right);
  const y = (value) => pad.top + (1 - value / 100) * (height - pad.top - pad.bottom);
  const chart = svg("svg", { viewBox: `0 0 ${width} ${height}`, width, height, role: "img", "aria-label": "Traffic density and risk score over the last 15 minutes" });
  for (const value of [0, 50, 100]) {
    const label = svg("text", { x: pad.left - 6, y: y(value) + 4, "text-anchor": "end", class: "tick" });
    label.textContent = value;
    chart.append(svg("line", { x1: pad.left, x2: width - pad.right, y1: y(value), y2: y(value), class: value ? "grid" : "axis" }), label);
  }
  for (const minutes of [15, 10, 5, 0]) {
    const label = svg("text", { x: x(now - minutes * 60000), y: height - 6, "text-anchor": minutes === 15 ? "start" : minutes ? "middle" : "end", class: "tick" });
    label.textContent = minutes ? `−${minutes} min` : "now";
    chart.append(label);
  }
  const shown = points.filter((point) => now - point.at <= windowMs);
  for (const [key] of SERIES) {
    // A gap longer than 30 seconds means the camera was off, so the line breaks there.
    let path = "";
    shown.forEach((point, index) => {
      const jump = !index || point.at - shown[index - 1].at > 30000;
      path += `${jump ? "M" : "L"}${x(point.at).toFixed(1)} ${y(point[key]).toFixed(1)}`;
    });
    chart.append(svg("path", { d: path, class: `line ${key}` }));
    const last = shown.at(-1);
    if (last) chart.append(svg("circle", { cx: x(last.at), cy: y(last[key]), r: 4, class: `mark ${key}` }));
  }
  const cross = svg("line", { y1: pad.top, y2: height - pad.bottom, class: "cross", visibility: "hidden" });
  chart.append(cross);
  const tip = el("div", { class: "tip", hidden: true });
  const hide = () => { tip.hidden = true; cross.setAttribute("visibility", "hidden"); };
  chart.addEventListener("pointerleave", hide);
  chart.addEventListener("pointermove", (event) => {
    if (!shown.length) return;
    const at = event.clientX - chart.getBoundingClientRect().left;
    const point = shown.reduce((best, item) => (Math.abs(x(item.at) - at) < Math.abs(x(best.at) - at) ? item : best));
    cross.setAttribute("x1", x(point.at));
    cross.setAttribute("x2", x(point.at));
    cross.setAttribute("visibility", "visible");
    tip.replaceChildren(el("b", {}, clock(point.at, true)), ...SERIES.map(([key, label]) => el("span", {}, el("i", { class: `key ${key}` }), `${label} ${point[key]}`)));
    tip.hidden = false;
    tip.style.left = `${Math.min(width - 130, Math.max(0, x(point.at) + 10))}px`;
  });
  box.replaceChildren(
    el("div", { class: "legend" }, SERIES.map(([key, label]) => el("span", {}, el("i", { class: `key ${key}` }), label))),
    el("div", { class: "plot" }, chart, tip, shown.length ? null : el("p", { class: "empty over" }, "The trend starts when a camera is live."))
  );
}

/** One hue, because the bars are one measure. The name and count carry the detail. */
export function classBars(box, totals) {
  if (!totals.length) {
    box.replaceChildren(el("p", { class: "empty" }, "No vehicles counted yet."));
    return;
  }
  const top = totals[0][1];
  box.replaceChildren(el("ul", { class: "bars" }, totals.map(([name, count]) => {
    const bar = el("span", { class: "bar" });
    bar.style.width = `${Math.max(2, (count / top) * 100)}%`;
    return el("li", { title: `${name}: ${count}` }, el("span", {}, name), el("span", { class: "track" }, bar), el("b", {}, String(count)));
  })));
}
