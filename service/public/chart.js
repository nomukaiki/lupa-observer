// A single-series line chart in SVG: crosshair, tooltip, keyboard, and the same
// numbers as a table. Text goes in with textContent, because names come from apps.

const SVG = "http://www.w3.org/2000/svg";
const PAD = { top: 10, right: 12, bottom: 24, left: 44 };

export function el(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  set(node, attributes);
  node.append(...children);
  return node;
}

function svg(tag, attributes = {}, text) {
  const node = document.createElementNS(SVG, tag);
  set(node, attributes);
  if (text !== undefined) node.textContent = text;
  return node;
}

function set(node, attributes) {
  for (const [name, value] of Object.entries(attributes)) {
    // Kept by name, so that morph.js can hand them on.
    if (name.startsWith("on")) {
      // A handler that returns false would undo the click, on a checkbox too.
      node[name] = (event) => void value(event);
      node.handlers = [...(node.handlers ?? []), name];
    }
    else if (value !== false && value !== undefined) node.setAttribute(name, value === true ? "" : value);
  }
}

export const compact = (n) =>
  n < 10_000 ? n.toLocaleString("en") : new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(n);

/** Taller where it is wide, so that a rise looks as steep as it does on a small screen. */
const heightFor = (width) => Math.round(Math.min(320, Math.max(200, width * 0.27)));

/** The top of the axis and its step: 1, 2 or 5 times a power of ten, whole numbers only. */
export function axis(max) {
  const rough = Math.max(max, 4) / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((m) => m * power).find((s) => s >= rough);
  return { step, top: Math.ceil(Math.max(max, 1) / step) * step };
}

/** `points`: [{ label, value }]. `unit`: what is counted, for the tooltip and the table. */
export function lineChart(title, unit, points) {
  const plot = el("div", { class: "plot" });
  const card = el("section", { class: "card" }, el("h2", {}, title), plot, table(title, unit, points));
  let width = 0;
  plot.points = points;
  plot.selected = -1;
  /** New numbers, with the reading a person has open kept open. */
  plot.morph = ({ points: next }) => {
    if (JSON.stringify(next) === JSON.stringify(plot.points)) return;
    const label = plot.points[plot.selected]?.label;
    const focused = plot.contains(document.activeElement);
    plot.points = next;
    if (width === 0) return;
    draw(plot, title, unit, next, width);
    if (focused) plot.querySelector("svg").focus({ preventScroll: true });
    if (label !== undefined) plot.show(next.findIndex((p) => p.label === label));
  };
  new ResizeObserver(([entry]) => {
    const next = Math.round(entry.contentRect.width);
    if (next > 0 && next !== width) {
      width = next;
      draw(plot, title, unit, plot.points, width);
    }
  }).observe(plot);
  return card;
}

function draw(plot, title, unit, points, width) {
  const { step, top } = axis(Math.max(...points.map((p) => p.value)));
  const height = heightFor(width);
  const right = width - PAD.right;
  const base = height - PAD.bottom;
  const x = (i) => PAD.left + (points.length === 1 ? 0 : (i / (points.length - 1)) * (right - PAD.left));
  const y = (v) => base - (v / top) * (base - PAD.top);

  const root = svg("svg", { viewBox: `0 0 ${width} ${height}`, height, role: "img", tabindex: 0, "aria-label": `${title}. Use the arrow keys to read values.` });
  for (let v = 0; v <= top; v += step) {
    root.append(
      svg("line", { class: v === 0 ? "base" : "grid", x1: PAD.left, x2: right, y1: y(v), y2: y(v) }),
      svg("text", { x: PAD.left - 8, y: y(v) + 4, "text-anchor": "end" }, compact(v)),
    );
  }
  const every = Math.max(1, Math.ceil(points.length / Math.max(2, Math.floor((right - PAD.left) / 76))));
  points.forEach((p, i) => {
    // Counted from the end, so that today always has its label.
    if ((points.length - 1 - i) % every !== 0) return;
    const anchor = i === points.length - 1 ? "end" : i === 0 ? "start" : "middle";
    root.append(svg("text", { x: x(i), y: height - 6, "text-anchor": anchor }, p.label));
  });

  const line = points.map((p, i) => `${i ? "L" : "M"}${x(i)},${y(p.value)}`).join("");
  root.append(
    svg("path", { class: "area", d: `${line}L${x(points.length - 1)},${base}L${x(0)},${base}Z` }),
    svg("path", { class: "line", d: line }),
  );

  const cross = svg("line", { class: "cross", y1: PAD.top, y2: base, visibility: "hidden" });
  const dot = svg("circle", { class: "dot", r: 5, visibility: "hidden" });
  const tooltip = el("div", { class: "tooltip", hidden: true, role: "status" });
  root.append(cross, dot);
  const show = (i) => {
    plot.selected = i;
    const visible = i >= 0;
    for (const mark of [cross, dot]) mark.setAttribute("visibility", visible ? "visible" : "hidden");
    tooltip.hidden = !visible;
    if (!visible) return;
    const p = points[i];
    set(cross, { x1: x(i), x2: x(i) });
    set(dot, { cx: x(i), cy: y(p.value) });
    tooltip.replaceChildren(el("strong", {}, p.value.toLocaleString("en")), `${unit}, ${p.label}`);
    const room = x(i) + 12 + tooltip.offsetWidth <= width;
    tooltip.style.left = `${room ? x(i) + 12 : Math.max(0, x(i) - 12 - tooltip.offsetWidth)}px`;
  };
  root.addEventListener("pointermove", (event) => {
    const at = event.clientX - root.getBoundingClientRect().left;
    const i = Math.round(((at - PAD.left) / (right - PAD.left)) * (points.length - 1));
    show(Math.min(points.length - 1, Math.max(0, i)));
  });
  root.addEventListener("pointerleave", () => show(-1));
  root.addEventListener("focus", () => show(points.length - 1));
  root.addEventListener("blur", () => show(-1));
  root.addEventListener("keydown", (event) => {
    const move = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (!move) return;
    event.preventDefault();
    show(Math.min(points.length - 1, Math.max(0, plot.selected + move)));
  });
  plot.replaceChildren(root, tooltip);
  plot.selected = -1;
  plot.show = show;
}

function table(title, unit, points) {
  const rows = points.map((p) => el("tr", {}, el("td", {}, p.label), el("td", { class: "num" }, p.value.toLocaleString("en"))));
  return el("details", {}, el("summary", {}, "Show as table"),
    el("div", { class: "scroll", tabindex: 0, role: "group", "aria-label": title },
      el("table", {},
        el("thead", {}, el("tr", {}, el("th", { scope: "col" }, "When"), el("th", { scope: "col", class: "num" }, unit))),
        el("tbody", {}, ...rows))));
}
