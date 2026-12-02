/* League analytics: renders docs/data.json (built by scripts/build.py). */
"use strict";

let data, T = {}, ids = [];
// ?theme=dark / ?theme=light forces a theme (handy for previews)
const forcedTheme = new URLSearchParams(location.search).get("theme");
if (forcedTheme === "dark" || forcedTheme === "light") document.documentElement.dataset.theme = forcedTheme;
const state = { hl: null, temp: null };
try { state.hl = Number(localStorage.getItem("hl")) || null; } catch (e) { /* storage blocked */ }

// ---------- helpers ----------
const $ = (s, el = document) => el.querySelector(s);
const css = v => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const isDark = () => css("--page").toLowerCase() === "#0d0d0d";
const clean = s => (s || "").replace(/\s+/g, " ").trim();
const name = id => T[id] ? T[id].name : `Team ${id}`;
const short = (id, n = 18) => { const s = name(id); return s.length > n ? s.slice(0, n - 1) + "…" : s; };
const fmtPct = x => x == null ? "–" : x >= 0.995 && x < 1 ? ">99%" : x > 0 && x < 0.005 ? "<1%" : Math.round(x * 100) + "%";
const f1 = x => (x == null ? "–" : (+x).toFixed(1));
const signed = (x, d = 1) => (x > 0 ? "+" : x < 0 ? "−" : "") + Math.abs(x).toFixed(d);
const rec = t => `${t.wins}-${t.losses}`.replace(/\.0/g, "");
const isHl = id => id === state.hl;

function el(tag, attrs = {}, text) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") e.className = v; else if (k === "style") e.style.cssText = v; else e.setAttribute(k, v);
  }
  if (text != null) e.textContent = text;
  return e;
}

function section(id, title, lede) {
  const s = el("section", { id });
  s.append(el("h2", {}, title));
  if (lede) s.append(el("p", { class: "lede" }, lede));
  $("#app").append(s);
  return s;
}

function card(parent, title, sub, { wide = false } = {}) {
  let grid = parent.querySelector(":scope > .grid");
  if (!grid) { grid = el("div", { class: "grid" }); parent.append(grid); }
  const c = el("div", { class: "card" + (wide ? " wide" : "") });
  c.append(el("h3", {}, title));
  if (sub) c.append(el("p", { class: "sub" }, sub));
  const chart = el("div", { class: "chart" });
  c.append(chart);
  grid.append(c);
  return { card: c, chart };
}

function legend(host, items) {
  const l = el("div", { class: "legend" });
  for (const it of items) {
    const s = el("span");
    const i = el("i", { class: it.line ? "line" : "" });
    i.style.background = it.color;
    s.append(i, document.createTextNode(it.label));
    l.append(s);
  }
  host.before(l);
}

/** Table twin for a chart (every chart's values are reachable without hovering). */
function table(host, cols, rows, { open = false, title = "Show table" } = {}) {
  const wrap = open ? el("div", { class: "scroll" }) : el("details");
  if (!open) wrap.append(el("summary", {}, title));
  const box = open ? wrap : el("div", { class: "scroll" });
  if (!open) wrap.append(box);
  const t = el("table");
  const tr = el("tr");
  cols.forEach(c => tr.append(el("th", { class: c.num ? "num" : "" }, c.label)));
  const thead = el("thead");
  thead.append(tr);
  t.append(thead);
  const tb = el("tbody");
  rows.forEach(r => {
    const row = el("tr", { class: r.__team && isHl(r.__team) ? "hl" : "" });
    cols.forEach(c => {
      const td = el("td", { class: (c.num ? "num " : "") + (c.cls || "") });
      const v = c.render ? c.render(r) : (c.fmt ? c.fmt(r[c.k], r) : r[c.k]);
      if (v instanceof Node) td.append(v); else td.textContent = v == null ? "–" : v;
      row.append(td);
    });
    tb.append(row);
  });
  t.append(tb);
  box.append(t);
  (host.closest(".card") || host).append(wrap);
  return t;
}

// ---------- tooltip ----------
const tip = () => $("#tooltip");
function showTip(evt, title, rows) {
  const t = tip();
  t.replaceChildren();
  if (title) t.append(el("div", { class: "tt-title" }, title));
  for (const r of rows) {
    const row = el("div", { class: "tt-row" });
    const left = el("span");
    if (r.color) { const k = el("i", { class: "tt-key" }); k.style.background = r.color; left.append(k); }
    left.append(document.createTextNode(r.label));
    if (r.bold) left.style.fontWeight = "600";
    row.append(left, el("b", {}, r.value));
    t.append(row);
  }
  t.hidden = false;
  const pad = 14, w = t.offsetWidth, h = t.offsetHeight;
  let x = evt.clientX + pad, y = evt.clientY + pad;
  if (x + w > innerWidth - 8) x = evt.clientX - w - pad;
  if (y + h > innerHeight - 8) y = evt.clientY - h - pad;
  t.style.left = Math.max(8, x) + "px";
  t.style.top = Math.max(8, y) + "px";
}
const hideTip = () => { tip().hidden = true; };

// ---------- svg primitives ----------
function svgIn(host, w, h) {
  return d3.select(host).append("svg").attr("viewBox", `0 0 ${w} ${h}`).attr("width", w).attr("height", h)
    .style("max-width", "100%");
}

/** Bar with 4px rounded data end, square at the baseline. */
function barPath(x0, x1, y, h, r = 4) {
  const w = Math.abs(x1 - x0);
  if (w < 0.5) return "";
  r = Math.min(r, w, h / 2);
  const s = x1 >= x0 ? 1 : -1;
  return `M${x0},${y}H${x1 - s * r}Q${x1},${y} ${x1},${y + r}V${y + h - r}Q${x1},${y + h} ${x1 - s * r},${y + h}H${x0}Z`;
}

function seqColor(t) { // sequential blue, mode-aware
  const [a, b] = isDark() ? ["#1f2630", "#86b6ef"] : ["#eef4fc", "#104281"];
  return d3.interpolateLab(a, b)(Math.max(0, Math.min(1, t)));
}
function divColor(t) { // t in [-1, 1]: negative = warm pole, positive = blue pole
  const mid = css("--mid"), pos = css("--s1"), neg = css("--neg");
  return t >= 0 ? d3.interpolateLab(mid, pos)(Math.min(1, t)) : d3.interpolateLab(mid, neg)(Math.min(1, -t));
}
const inkOn = c => (d3.lab(c).l > 62 ? "#0b0b0b" : "#ffffff");

/** Horizontal bars, one row per team. Diverging when values cross zero. */
function hbars(host, rows, { fmt = f1, diverging = false, color, tipRows, title } = {}) {
  const W = Math.max(300, host.clientWidth), rowH = 28, barH = 16;
  const labelW = Math.min(170, W * 0.36), right = 56, left = labelW + (diverging ? 44 : 8);
  const H = rows.length * rowH + 8;
  const svg = svgIn(host, W, H);
  const lo = Math.min(0, d3.min(rows, r => r.value)), hi = Math.max(0, d3.max(rows, r => r.value));
  const x = d3.scaleLinear().domain([lo, hi]).nice().range([left, W - right]);
  const x0 = x(0);
  svg.append("line").attr("x1", x0).attr("x2", x0).attr("y1", 0).attr("y2", H).attr("stroke", css("--axis"));
  rows.forEach((r, i) => {
    const y = i * rowH + 4, g = svg.append("g");
    if (isHl(r.team)) g.append("rect").attr("x", 0).attr("y", y - 2).attr("width", W).attr("height", rowH).attr("rx", 6).attr("fill", css("--wash"));
    g.append("text").attr("x", 4).attr("y", y + barH / 2 + 4).attr("class", isHl(r.team) ? "lbl-strong" : "lbl").text(short(r.team, Math.floor(labelW / 7)));
    const c = color ? color(r) : diverging ? (r.value >= 0 ? css("--s1") : css("--neg")) : css("--s1");
    g.append("path").attr("d", barPath(x0, x(r.value), y + (rowH - 8 - barH) / 2, barH)).attr("fill", c);
    const tipX = x(r.value) + (r.value >= 0 ? 6 : -6);
    g.append("text").attr("x", tipX).attr("y", y + barH / 2 + 4).attr("text-anchor", r.value >= 0 ? "start" : "end")
      .attr("class", "lbl").text(r.label ?? fmt(r.value));
    g.append("rect").attr("class", "hit").attr("x", 0).attr("y", y - 2).attr("width", W).attr("height", rowH)
      .on("pointermove", e => showTip(e, name(r.team), tipRows ? tipRows(r) : [{ label: title || "Value", value: fmt(r.value) }]))
      .on("pointerleave", hideTip);
  });
}

/** Lines per team; everything muted except the highlighted (or nearest-hovered) team. */
function teamLines(host, series, { xLabel = "Week", yFmt = f1, yDomain, invert = false, endLabels = "hl", yTicks = 5, valueLabel = "Value", height = 300 } = {}) {
  const W = Math.max(300, host.clientWidth);
  const labelAll = endLabels === "all";
  const m = { t: 10, r: labelAll ? Math.min(140, W * 0.3) : 90, b: 28, l: 40 };
  const H = height;
  const svg = svgIn(host, W, H);
  const xs = series[0].values.map(v => v.x);
  const x = d3.scaleLinear().domain(d3.extent(xs)).range([m.l, W - m.r]);
  const allY = series.flatMap(s => s.values.map(v => v.y));
  const y = d3.scaleLinear().domain(yDomain || d3.extent(allY)).nice().range(invert ? [m.t, H - m.b] : [H - m.b, m.t]);
  svg.append("g").attr("class", "gridline").attr("transform", `translate(${m.l},0)`)
    .call(d3.axisLeft(y).ticks(yTicks).tickSize(-(W - m.l - m.r)).tickFormat(yFmt)).call(g => g.select(".domain").remove())
    .call(g => g.selectAll("text").attr("x", -6));
  svg.append("g").attr("class", "axis").attr("transform", `translate(0,${H - m.b})`)
    .call(d3.axisBottom(x).ticks(Math.min(xs.length, W / 60)).tickFormat(d3.format("d")).tickSizeOuter(0));
  const line = d3.line().x(v => x(v.x)).y(v => y(v.y)).curve(d3.curveMonotoneX);
  const g = svg.append("g");
  const cross = svg.append("line").attr("y1", m.t).attr("y2", H - m.b).attr("stroke", css("--axis")).style("display", "none");

  function draw(active) {
    g.selectAll("*").remove();
    const order = [...series].sort((a, b) => (a.team === active) - (b.team === active));
    for (const s of order) {
      const on = s.team === active;
      g.append("path").attr("d", line(s.values)).attr("fill", "none")
        .attr("stroke", on ? css("--s1") : css("--dim")).attr("stroke-width", on ? 2.5 : 1.25)
        .attr("stroke-linejoin", "round").attr("stroke-linecap", "round");
      const last = s.values[s.values.length - 1];
      if (on) g.append("circle").attr("cx", x(last.x)).attr("cy", y(last.y)).attr("r", 4).attr("fill", css("--s1"))
        .attr("stroke", css("--surface")).attr("stroke-width", 2);
      if (labelAll || on) {
        g.append("text").attr("x", x(last.x) + 8).attr("y", y(last.y) + 4)
          .attr("class", on ? "lbl-strong" : "lbl")
          .text((labelAll ? "" : yFmt(last.y) + "  ") + short(s.team, labelAll ? Math.floor(m.r / 7) - 1 : 12));
      }
    }
  }
  draw(state.hl);
  svg.append("rect").attr("class", "hit").attr("x", m.l).attr("y", 0).attr("width", W - m.l - m.r + (labelAll ? m.r : 0)).attr("height", H)
    .on("pointermove", e => {
      const [px, py] = d3.pointer(e);
      const xv = xs.reduce((a, b) => Math.abs(x(b) - px) < Math.abs(x(a) - px) ? b : a);
      let near = null, best = Infinity;
      for (const s of series) {
        const v = s.values.find(v => v.x === xv);
        if (v && Math.abs(y(v.y) - py) < best) { best = Math.abs(y(v.y) - py); near = s.team; }
      }
      draw(near);
      cross.attr("x1", x(xv)).attr("x2", x(xv)).style("display", null);
      const rows = series.map(s => ({ team: s.team, v: s.values.find(v => v.x === xv) })).filter(r => r.v)
        .sort((a, b) => invert ? a.v.y - b.v.y : b.v.y - a.v.y)
        .map(r => ({ label: short(r.team, 22), value: yFmt(r.v.y), color: r.team === near ? css("--s1") : null, bold: r.team === near }));
      showTip(e, `${xLabel} ${xv} · ${valueLabel}`, rows);
    })
    .on("pointerleave", () => { draw(state.hl); cross.style("display", "none"); hideTip(); });
}

/** Scatter with nearest-point hover, selective labels. */
function scatter(host, pts, { x, y, xLabel, yLabel, xFmt = f1, yFmt = f1, label = () => false, diag = false, quadrants, tipRows, xLog = false, yLog = false, invertY = false, height = 340, dot } = {}) {
  const W = Math.max(300, host.clientWidth), H = height, m = { t: 14, r: 20, b: 40, l: 48 };
  const svg = svgIn(host, W, H);
  const mk = (log, dom, range) => (log ? d3.scaleLog() : d3.scaleLinear()).domain(dom).range(range);
  const xd = d3.extent(pts, x), yd = d3.extent(pts, y);
  const padD = (d, log) => log ? [Math.max(0.8, d[0] * 0.8), d[1] * 1.25] : [d[0] - (d[1] - d[0]) * 0.08, d[1] + (d[1] - d[0]) * 0.08];
  let xs = mk(xLog, padD(xd, xLog), [m.l, W - m.r]), ys = mk(yLog, padD(yd, yLog), invertY ? [m.t, H - m.b] : [H - m.b, m.t]);
  if (diag) { // shared domain so y = x is the diagonal
    const lo = Math.min(xs.domain()[0], ys.domain()[0]), hi = Math.max(xs.domain()[1], ys.domain()[1]);
    xs.domain([lo, hi]); ys.domain([lo, hi]);
  }
  if (!xLog) xs.nice(); if (!yLog) ys.nice();
  const logTicks = s => [1, 2, 5, 10, 20, 50, 100, 200, 500].filter(v => v >= s.domain()[0] && v <= s.domain()[1]);
  const yAxis = d3.axisLeft(ys).tickSize(-(W - m.l - m.r));
  if (yLog) yAxis.tickValues(logTicks(ys)).tickFormat(d3.format("~d")); else yAxis.ticks(5).tickFormat(yFmt);
  svg.append("g").attr("class", "gridline").attr("transform", `translate(${m.l},0)`).call(yAxis).call(g => g.select(".domain").remove());
  const xAxis = d3.axisBottom(xs).tickSizeOuter(0);
  if (xLog) xAxis.tickValues(logTicks(xs)).tickFormat(d3.format("~d")); else xAxis.ticks(Math.max(3, W / 80)).tickFormat(xFmt);
  svg.append("g").attr("class", "axis").attr("transform", `translate(0,${H - m.b})`).call(xAxis);
  // Label placement: greedy, skip any label that would collide with one already placed.
  const placed = [];
  const fits = b => b.x0 >= 0 && b.x1 <= W && !placed.some(p => b.x0 < p.x1 && b.x1 > p.x0 && b.y0 < p.y1 && b.y1 > p.y0);
  const box = (x, y, text, anchor) => { const w = text.length * 6.3; const x0 = anchor === "end" ? x - w : x; return { x0, x1: x0 + w, y0: y - 10, y1: y + 3 }; };
  svg.append("text").attr("class", "lbl").attr("x", W - m.r).attr("y", H - 4).attr("text-anchor", "end").text(xLabel);
  svg.append("text").attr("class", "lbl").attr("x", 4).attr("y", m.t - 2).text(yLabel);
  if (diag) {
    const [a, b] = xs.domain();
    svg.append("line").attr("x1", xs(a)).attr("y1", ys(a)).attr("x2", xs(b)).attr("y2", ys(b)).attr("stroke", css("--axis"));
  }
  if (quadrants) {
    const [qx, qy, labels] = quadrants;
    svg.append("line").attr("x1", xs(qx)).attr("x2", xs(qx)).attr("y1", m.t).attr("y2", H - m.b).attr("stroke", css("--axis"));
    svg.append("line").attr("x1", m.l).attr("x2", W - m.r).attr("y1", ys(qy)).attr("y2", ys(qy)).attr("stroke", css("--axis"));
    const [tl, tr, bl, br] = labels;
    for (const [t, x, y, a] of [[tl, m.l + 6, m.t + 12, "start"], [tr, W - m.r - 6, m.t + 12, "end"], [bl, m.l + 6, H - m.b - 8, "start"], [br, W - m.r - 6, H - m.b - 8, "end"]]) {
      svg.append("text").attr("class", "lbl").attr("x", x).attr("y", y).attr("text-anchor", a).attr("fill-opacity", 0.8).text(t);
      placed.push(box(x, y, t, a));
    }
  }
  const anyHl = state.hl != null && pts.some(p => p.team === state.hl);
  const sorted = [...pts].sort((a, b) => (a.team === state.hl) - (b.team === state.hl));
  for (const p of sorted) {
    const on = !anyHl || p.team === state.hl;
    svg.append("circle").attr("cx", xs(x(p))).attr("cy", ys(y(p))).attr("r", p.team === state.hl ? 6 : 4.5)
      .attr("fill", dot ? dot(p, on) : on ? css("--s1") : css("--dim")).attr("stroke", css("--surface")).attr("stroke-width", 2);
  }
  pts.forEach(p => placed.push({ x0: xs(x(p)) - 5, x1: xs(x(p)) + 5, y0: ys(y(p)) - 5, y1: ys(y(p)) + 5 }));
  const want = [...pts].filter(p => label(p) || (anyHl && p.team === state.hl && !p.noTeamLabel))
    .sort((a, b) => (b.team === state.hl) - (a.team === state.hl));
  for (const p of want) {
    const px = xs(x(p)), py = ys(y(p)), t = p.text || short(p.team, 16);
    const tries = [[px + 9, py + 4, "start"], [px - 9, py + 4, "end"], [px, py - 10, "middle"], [px, py + 17, "middle"]];
    for (const [tx, ty, a] of tries) {
      const b = a === "middle" ? { ...box(tx - t.length * 3.15, ty, t, "start") } : box(tx, ty, t, a);
      // ignore this point's own dot when testing
      const own = placed.findIndex(q => q.x0 === px - 5 && q.y0 === py - 5);
      const saved = own >= 0 ? placed.splice(own, 1)[0] : null;
      const ok = fits(b);
      if (saved) placed.push(saved);
      if (!ok) continue;
      placed.push(b);
      svg.append("text").attr("x", tx).attr("y", ty).attr("text-anchor", a)
        .attr("class", p.team === state.hl ? "lbl-strong" : "lbl").text(t);
      break;
    }
  }
  const del = d3.Delaunay.from(pts, p => xs(x(p)), p => ys(y(p)));
  svg.append("rect").attr("class", "hit").attr("x", m.l).attr("y", m.t).attr("width", W - m.l - m.r).attr("height", H - m.t - m.b)
    .on("pointermove", e => {
      const [px, py] = d3.pointer(e);
      const i = del.find(px, py), p = pts[i];
      if (Math.hypot(xs(x(p)) - px, ys(y(p)) - py) > 40) return hideTip();
      showTip(e, p.title || name(p.team), tipRows(p));
    })
    .on("pointerleave", hideTip);
}

/** Heatmap grid: rows × cols with a value → color, optional in-cell text. */
function heatmap(host, rows, cols, { cell, color, text, tipRows, rowLabel = r => short(r, 18), colLabel = c => c, colTitle = "", markCol, cellH = 26 } = {}) {
  const W = Math.max(300, host.clientWidth), labelW = Math.min(150, W * 0.32), top = 22;
  const cw = (W - labelW) / cols.length, H = top + rows.length * cellH + 4;
  const svg = svgIn(host, W, H);
  cols.forEach((c, j) => svg.append("text").attr("class", "lbl").attr("x", labelW + j * cw + cw / 2).attr("y", 14)
    .attr("text-anchor", "middle").text(cw < 22 && j % 2 ? "" : colLabel(c)));
  rows.forEach((r, i) => {
    const y = top + i * cellH;
    svg.append("text").attr("x", 4).attr("y", y + cellH / 2 + 4).attr("class", isHl(r) ? "lbl-strong" : "lbl").text(rowLabel(r));
    cols.forEach((c, j) => {
      const v = cell(r, c);
      const fill = v == null ? "transparent" : color(v, r, c);
      const g = svg.append("g");
      g.append("rect").attr("x", labelW + j * cw + 1).attr("y", y + 1).attr("width", Math.max(0, cw - 2)).attr("height", cellH - 2)
        .attr("rx", 3).attr("fill", fill).attr("stroke", isHl(r) ? css("--s1") : "none").attr("stroke-width", isHl(r) ? 1 : 0);
      const t = v == null || !text ? null : text(v, r, c);
      if (t && cw >= t.length * 6.5 + 4) {
        g.append("text").attr("x", labelW + j * cw + cw / 2).attr("y", y + cellH / 2 + 4).attr("text-anchor", "middle")
          .attr("font-size", 11).attr("fill", inkOn(fill === "transparent" ? css("--surface") : fill)).text(t);
      }
      g.append("rect").attr("class", "hit").attr("x", labelW + j * cw).attr("y", y).attr("width", cw).attr("height", cellH)
        .on("pointermove", e => showTip(e, `${name(r)} · ${colTitle}${colLabel(c)}`, tipRows(v, r, c)))
        .on("pointerleave", hideTip);
    });
  });
  if (markCol != null) {
    const x = labelW + markCol * cw;
    svg.append("line").attr("x1", x).attr("x2", x).attr("y1", top - 4).attr("y2", H).attr("stroke", css("--text-2")).attr("stroke-width", 1.5);
  }
}

/** Dumbbell: two values per team on one axis. */
function dumbbell(host, rows, { a, b, aColor, bColor, fmt = f1, domain, tipRows } = {}) {
  const W = Math.max(300, host.clientWidth), rowH = 28, labelW = Math.min(170, W * 0.36), right = 24;
  const H = rows.length * rowH + 30;
  const svg = svgIn(host, W, H);
  const x = d3.scaleLinear().domain(domain || d3.extent(rows.flatMap(r => [a(r), b(r)]))).nice().range([labelW + 10, W - right]);
  svg.append("g").attr("class", "gridline").attr("transform", `translate(0,${H - 24})`)
    .call(d3.axisBottom(x).ticks(Math.max(3, W / 90)).tickSize(-(H - 24)).tickFormat(fmt)).call(g => g.select(".domain").remove());
  rows.forEach((r, i) => {
    const y = i * rowH + rowH / 2;
    if (isHl(r.team)) svg.append("rect").attr("x", 0).attr("y", y - rowH / 2).attr("width", W).attr("height", rowH).attr("rx", 6).attr("fill", css("--wash"));
    svg.append("text").attr("x", 4).attr("y", y + 4).attr("class", isHl(r.team) ? "lbl-strong" : "lbl").text(short(r.team, Math.floor(labelW / 7)));
    svg.append("line").attr("x1", x(a(r))).attr("x2", x(b(r))).attr("y1", y).attr("y2", y).attr("stroke", css("--axis")).attr("stroke-width", 2);
    for (const [fn, c] of [[a, aColor], [b, bColor]]) {
      svg.append("circle").attr("cx", x(fn(r))).attr("cy", y).attr("r", 5).attr("fill", c).attr("stroke", css("--surface")).attr("stroke-width", 2);
    }
    svg.append("rect").attr("class", "hit").attr("x", 0).attr("y", y - rowH / 2).attr("width", W).attr("height", rowH)
      .on("pointermove", e => showTip(e, name(r.team), tipRows(r))).on("pointerleave", hideTip);
  });
}

// ---------- sections ----------
const proj = id => data.projection.find(p => p.team === id);
const luckOf = id => data.luck.teams.find(t => t.team === id);

function renderHeader() {
  $("#title").textContent = clean(data.league);
  $("#eyebrow").textContent = `${data.season} season · Fantasy football`;
  const upd = new Date(data.updated);
  $("#meta").textContent = `Through week ${data.completed_week} · week ${data.current_week} ${data.matchups.length ? "in progress" : ""} · updated ${upd.toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}`;
  const sel = $("#highlight");
  if (sel.options.length === 1) {
    [...ids].sort((a, b) => name(a).localeCompare(name(b))).forEach(id => sel.append(el("option", { value: id }, name(id))));
    sel.value = state.hl || "";
    sel.addEventListener("change", () => {
      state.hl = Number(sel.value) || null;
      try { localStorage.setItem("hl", state.hl || ""); } catch (e) { /* ignore */ }
      render();
    });
  }
}

function renderGlance() {
  const s = section("glance", "At a glance");
  const box = el("div", { class: "callouts" });
  const by = (arr, k, dir = 1) => [...arr].sort((a, b) => dir * (b[k] - a[k]))[0];
  const fav = by(data.projection, "champ");
  const lucky = by(data.luck.teams, "luck_index"), unlucky = by(data.luck.teams, "luck_index", -1);
  const hurt = by(data.injuries.teams, "lost");
  const mgr = by(data.efficiency.teams, "efficiency");
  const top = data.power[data.power.length - 1].teams[0];
  const items = [
    ["Title favorite", fav.team, `${fmtPct(fav.champ)} to win it all`],
    ["#1 in power rankings", top.team, `Rating ${top.rating}`],
    ["Luckiest", lucky.team, `${signed(lucky.record_luck)} wins vs. expected`],
    ["Unluckiest", unlucky.team, `${signed(unlucky.record_luck)} wins vs. expected`],
    ["Hit hardest by injuries", hurt.team, `${f1(hurt.lost)} points lost`],
    ["Sharpest lineups", mgr.team, `${(mgr.efficiency * 100).toFixed(1)}% of max possible points`],
  ];
  for (const [k, id, d] of items) {
    const c = el("div", { class: "callout" });
    c.append(el("div", { class: "k" }, k), el("div", { class: "v" }, name(id)), el("div", { class: "d" }, d));
    box.append(c);
  }
  s.append(box);
}

function renderWeek() {
  const s = section("week", `Week ${data.current_week}`, data.matchups.length
    ? "Projected scores assume every manager starts their best possible lineup from ESPN projections; players whose games have kicked off are locked to their actual points."
    : "No regular-season matchups in progress.");
  if (!data.matchups.length) return;
  const box = el("div", { class: "matchups" });
  for (const m of data.matchups) {
    const c = el("div", { class: "mu" + (isHl(m.home) || isHl(m.away) ? " hl" : "") });
    for (const [id, p, col] of [[m.home, m.home_proj, "--s1"], [m.away, m.away_proj, "--s2"]]) {
      const r = el("div", { class: "row" });
      const n = el("span", { class: "team" });
      const k = el("i", { style: `display:inline-block;width:8px;height:8px;border-radius:4px;margin-right:8px;background:${css(col)}` });
      n.append(k, document.createTextNode(name(id)));
      r.append(n, el("span", { class: "p" }, `${f1(p)} proj`));
      c.append(r);
    }
    const bar = el("div", { class: "bar", role: "img", "aria-label": `${name(m.home)} ${fmtPct(m.home_win)} to win, ${name(m.away)} ${fmtPct(1 - m.home_win)}` });
    const a = el("b"), b = el("b");
    a.style.cssText = `flex:${m.home_win};background:${css("--s1")}`;
    b.style.cssText = `flex:${1 - m.home_win};background:${css("--s2")}`;
    bar.append(a, b);
    const pc = el("div", { class: "pct" });
    pc.append(el("span", {}, `${fmtPct(m.home_win)} win`), el("span", {}, `${fmtPct(1 - m.home_win)} win`));
    c.append(bar, pc);
    const stakes = [m.home, m.away].map(id => {
      const p = proj(id);
      if (p.if_win == null || Math.abs(p.if_win - p.if_loss) < 0.01) return null;
      return `${short(id, 16)}: ${fmtPct(p.if_win)} playoff odds with a win, ${fmtPct(p.if_loss)} with a loss`;
    }).filter(Boolean);
    if (stakes.length) stakes.forEach(t => c.append(el("div", { class: "stakes" }, t)));
    box.append(c);
  }
  s.append(box);
}

function renderOdds() {
  const s = section("odds", "Playoff odds",
    `${data.playoff_teams} of ${ids.length} teams make the playoffs (top ${data.playoff_teams === 6 ? 2 : 0} get a bye). Each line is the team's playoff chance after that week, from ${data.model.sims.toLocaleString()} simulations of the rest of the season using only what was known at the time.`);
  // Current odds table
  const { chart } = card(s, "Current odds", "Playoffs, first-round bye, making the final, winning the title.", { wide: true });
  const rows = [...data.projection].sort((a, b) => b.playoff - a.playoff || b.champ - a.champ).map(p => ({ ...p, __team: p.team }));
  const meter = v => { const w = el("span", { style: "white-space:nowrap" }); const m = el("span", { class: "meter" }); const b = el("b"); b.style.width = (v * 100) + "%"; m.append(b); w.append(m, document.createTextNode(fmtPct(v))); return w; };
  table(chart, [
    { label: "Team", render: r => name(r.team), cls: "team" },
    { label: "Record", render: r => rec(T[r.team]) },
    { label: "Playoffs", render: r => meter(r.playoff) },
    { label: "Bye", num: true, render: r => fmtPct(r.bye) },
    { label: "Final", num: true, render: r => fmtPct(r.final) },
    { label: "Title", render: r => meter(r.champ) },
    { label: "Proj. wins", num: true, render: r => `${f1(r.wins_mean)} (${r.wins_p10}–${r.wins_p90})` },
  ], rows, { open: true });

  // Small multiples of odds history
  const sm = card(s, "Playoff odds by week", "One panel per team, ordered by current odds. Hover a panel for each week's numbers.", { wide: true });
  const grid = el("div", { class: "multiples" });
  sm.chart.append(grid);
  const order = rows.map(r => r.team);
  const weeks = data.odds_history.map(h => h.week);
  for (const id of order) {
    const i = ids.indexOf(id);
    const vals = data.odds_history.map(h => ({ x: h.week, y: h.playoff[i], c: h.champ[i] }));
    const panel = el("div", { class: "panel" + (isHl(id) ? " hl" : "") });
    panel.append(el("div", { class: "pt" }, name(id)), el("div", { class: "pv" }, `${fmtPct(vals[vals.length - 1].y)} now`));
    grid.append(panel);
    const w = Math.max(140, panel.clientWidth - 8), h = 80, m = { t: 6, b: 16, l: 2, r: 6 };
    const svg = svgIn(panel, w, h);
    const x = d3.scaleLinear().domain(d3.extent(weeks)).range([m.l, w - m.r]);
    const y = d3.scaleLinear().domain([0, 1]).range([h - m.b, m.t]);
    [0, 0.5, 1].forEach(t => svg.append("line").attr("x1", m.l).attr("x2", w - m.r).attr("y1", y(t)).attr("y2", y(t)).attr("stroke", css("--grid")));
    svg.append("path").attr("d", d3.area().x(v => x(v.x)).y0(y(0)).y1(v => y(v.y)).curve(d3.curveMonotoneX)(vals)).attr("fill", css("--wash"));
    svg.append("path").attr("d", d3.line().x(v => x(v.x)).y(v => y(v.y)).curve(d3.curveMonotoneX)(vals)).attr("fill", "none").attr("stroke", css("--s1")).attr("stroke-width", 2);
    const last = vals[vals.length - 1];
    svg.append("circle").attr("cx", x(last.x)).attr("cy", y(last.y)).attr("r", 4).attr("fill", css("--s1")).attr("stroke", css("--surface")).attr("stroke-width", 2);
    svg.append("text").attr("class", "lbl").attr("x", m.l).attr("y", h - 2).text(`Wk ${weeks[0]}`);
    svg.append("text").attr("class", "lbl").attr("x", w - m.r).attr("y", h - 2).attr("text-anchor", "end").text(`Wk ${last.x}`);
    const cross = svg.append("line").attr("y1", m.t).attr("y2", h - m.b).attr("stroke", css("--axis")).style("display", "none");
    svg.append("rect").attr("class", "hit").attr("width", w).attr("height", h)
      .on("pointermove", e => {
        const [px] = d3.pointer(e);
        const v = vals.reduce((a, b) => Math.abs(x(b.x) - px) < Math.abs(x(a.x) - px) ? b : a);
        cross.attr("x1", x(v.x)).attr("x2", x(v.x)).style("display", null);
        showTip(e, `${name(id)} · after week ${v.x}`, [{ label: "Playoffs", value: fmtPct(v.y), color: css("--s1") }, { label: "Title", value: fmtPct(v.c) }]);
      })
      .on("pointerleave", () => { cross.style("display", "none"); hideTip(); });
  }
  table(sm.chart, [{ label: "Team", render: r => name(r.team), cls: "team" }, ...weeks.map((w, j) => ({ label: `Wk ${w}`, num: true, render: r => fmtPct(r.vals[j]) }))],
    order.map(id => ({ team: id, __team: id, vals: data.odds_history.map(h => h.playoff[ids.indexOf(id)]) })));

  // Leverage
  const lev = data.projection.filter(p => p.if_win != null && Math.abs(p.if_win - p.if_loss) >= 0.005)
    .map(p => ({ ...p, swing: p.if_win - p.if_loss })).sort((a, b) => b.swing - a.swing);
  if (lev.length) {
    const c = card(s, `What week ${data.current_week} is worth`, "Playoff odds with a loss vs. with a win this week. Teams already clinched or eliminated aren't shown.");
    legend(c.chart, [{ label: "If they lose", color: css("--neg") }, { label: "If they win", color: css("--s1") }]);
    dumbbell(c.chart, lev, { a: r => r.if_loss, b: r => r.if_win, aColor: css("--neg"), bColor: css("--s1"), fmt: d3.format(".0%"), domain: [0, 1],
      tipRows: r => [{ label: "With a win", value: fmtPct(r.if_win) }, { label: "With a loss", value: fmtPct(r.if_loss) }, { label: "Swing", value: `${Math.round(r.swing * 100)} pts` }] });
    table(c.chart, [{ label: "Team", render: r => name(r.team) }, { label: "Win", num: true, render: r => fmtPct(r.if_win) }, { label: "Loss", num: true, render: r => fmtPct(r.if_loss) }, { label: "Swing", num: true, render: r => `${Math.round(r.swing * 100)}` }], lev.map(r => ({ ...r, __team: r.team })));
  }
}

function renderFinish() {
  const s = section("finish", "Projected finish", "Chance of finishing in each regular-season seed. The line marks the playoff cut.");
  const { chart } = card(s, "Final seed probabilities", "Stronger color = more likely. Rows ordered by expected seed.", { wide: true });
  const exp = p => p.seed_dist.reduce((a, v, i) => a + v * (i + 1), 0);
  const rows = [...data.projection].sort((a, b) => exp(a) - exp(b)).map(p => p.team);
  const seeds = d3.range(1, ids.length + 1);
  const max = d3.max(data.projection.flatMap(p => p.seed_dist));
  heatmap(chart, rows, seeds, {
    cell: (r, c) => proj(r).seed_dist[c - 1],
    color: v => v < 0.005 ? css("--surface") : seqColor(Math.sqrt(v / max)),
    text: v => v >= 0.01 ? Math.round(v * 100) + "" : null,
    colLabel: c => c, colTitle: "seed ", markCol: data.playoff_teams,
    tipRows: (v, r) => [{ label: "Chance", value: fmtPct(v) }, { label: "Projected wins", value: f1(proj(r).wins_mean) }],
  });
  table(chart, [{ label: "Team", render: r => name(r.team) }, { label: "Exp. seed", num: true, render: r => exp(proj(r.team)).toFixed(1) }, ...seeds.map(sd => ({ label: `#${sd}`, num: true, render: r => fmtPct(proj(r.team).seed_dist[sd - 1]) }))],
    rows.map(id => ({ team: id, __team: id })));
}

function renderPower() {
  const w = data.model.power_weights;
  const s = section("power", "Power rankings",
    `How good each team is right now, with credit for what it has done so far: recent form ${w.form * 100}% (scoring with recent weeks weighted most), all-play record ${w.allplay * 100}%, actual record ${w.record * 100}%, roster outlook ${w.outlook * 100}% (ESPN projection of the best lineup next week).`);
  const latest = data.power[data.power.length - 1];
  const { chart } = card(s, `After week ${latest.week}`, null, { wide: true });
  table(chart, [
    { label: "#", num: true, render: r => r.rank },
    { label: "", render: r => { const sp = el("span", { class: r.move > 0 ? "up" : r.move < 0 ? "down" : "" }, r.move > 0 ? `▲${r.move}` : r.move < 0 ? `▼${-r.move}` : "–"); return sp; } },
    { label: "Team", render: r => { const d = el("div"); d.append(el("div", { class: "team" }, name(r.team)), el("div", { class: "why" }, r.why)); return d; } },
    { label: "Rating", num: true, render: r => f1(r.rating) },
    { label: "Record", num: true, render: r => rec(T[r.team]) },
    { label: "Form", num: true, render: r => f1(r.form) },
    { label: "All-play", num: true, render: r => fmtPct(r.allplay) },
    { label: "Outlook", num: true, render: r => f1(r.outlook) },
  ], latest.teams.map(r => ({ ...r, __team: r.team })), { open: true });

  const b = card(s, "Rank by week", "Hover to follow a team; pick one in Highlight team to pin it.", { wide: true });
  const series = ids.map(id => ({ team: id, values: data.power.map(p => ({ x: p.week, y: p.teams.find(t => t.team === id).rank })) }));
  teamLines(b.chart, series, { invert: true, yDomain: [1, ids.length], yFmt: d => "#" + d, endLabels: "all", yTicks: ids.length, valueLabel: "power rank", height: 340 });
  table(b.chart, [{ label: "Team", render: r => name(r.team) }, ...data.power.map(p => ({ label: `Wk ${p.week}`, num: true, render: r => p.teams.find(t => t.team === r.team).rank }))],
    latest.teams.map(r => ({ team: r.team, __team: r.team })));
}

function renderLuck() {
  const s = section("luck", "Luck",
    "Two kinds of luck. Record luck: actual wins minus the wins you'd expect from your weekly scores against the whole league (all-play). Opponent luck: how far below their usual average your opponents scored against you. The Luck Index blends the two (70% record luck).");
  const L = data.luck.teams;
  const idx = card(s, "Luck Index", "Right = lucky, left = unlucky.");
  hbars(idx.chart, [...L].sort((a, b) => b.luck_index - a.luck_index).map(t => ({ team: t.team, value: t.luck_index })), {
    diverging: true, fmt: v => signed(v, 2), tipRows: r => { const t = luckOf(r.team); return [
      { label: "Luck Index", value: signed(t.luck_index, 2) }, { label: "Wins vs. expected", value: signed(t.record_luck, 2) },
      { label: "Opponent luck", value: signed(t.opp_luck) + " pts" }, { label: "Close games", value: `${t.close_w}-${t.close_l}` }]; } });
  table(idx.chart, [{ label: "Team", render: r => name(r.team) }, { label: "Index", num: true, render: r => signed(r.luck_index, 2) }, { label: "Wins", num: true, k: "wins" }, { label: "Expected", num: true, render: r => f1(r.xwins) }, { label: "Opp. luck", num: true, render: r => signed(r.opp_luck) }],
    [...L].sort((a, b) => b.luck_index - a.luck_index).map(t => ({ ...t, __team: t.team })));

  const q = card(s, "Good or lucky?", "All-play win % (how good your scores were) vs. actual win %. Above the diagonal = winning more than your scores deserve.");
  const extreme = new Set([...L].sort((a, b) => b.record_luck - a.record_luck).filter((_, i, a) => i < 2 || i >= a.length - 2).map(t => t.team));
  scatter(q.chart, L, {
    x: t => t.allplay_pct, y: t => t.win_pct, xLabel: "All-play win %", yLabel: "Actual win %", xFmt: d3.format(".0%"), yFmt: d3.format(".0%"), diag: true,
    label: t => extreme.has(t.team),
    tipRows: t => [{ label: "Record", value: rec(T[t.team]) },{ label: "Expected wins", value: f1(t.xwins) }, { label: "All-play", value: fmtPct(t.allplay_pct) }, { label: "Actual", value: fmtPct(t.win_pct) }],
  });

  const d = card(s, "Wins vs. expected wins", "Expected wins = all-play win % × games played.");
  legend(d.chart, [{ label: "Expected", color: css("--dim") }, { label: "Actual", color: css("--s1") }]);
  dumbbell(d.chart, [...L].sort((a, b) => b.record_luck - a.record_luck), { a: r => r.xwins, b: r => r.wins, aColor: css("--dim"), bColor: css("--s1"),
    tipRows: r => [{ label: "Actual wins", value: r.wins }, { label: "Expected", value: f1(r.xwins) }, { label: "Difference", value: signed(r.record_luck, 2) }] });

  const o = card(s, "Opponent luck, cumulative", "Running total of points your opponents scored below (+) or above (−) their usual. Hover to follow a team.");
  const weeks = [...new Set(data.luck.weekly.map(w => w.week))].sort((a, b) => a - b);
  const series = ids.map(id => ({ team: id, values: weeks.map(w => { const r = data.luck.weekly.find(x => x.team === id && x.week === w); return { x: w, y: r ? r.cum_opp_luck : 0 }; }) }));
  teamLines(o.chart, series, { yFmt: v => signed(v, 0), valueLabel: "opponent luck", endLabels: "hl" });
  table(o.chart, [{ label: "Week", k: "week" }, { label: "Team", render: r => name(r.team) }, { label: "Opp. scored", num: true, render: r => f1(r.opp_pts) }, { label: "Opp. usual", num: true, render: r => f1(r.opp_usual) }, { label: "Luck", num: true, render: r => signed(r.opp_luck) }],
    data.luck.weekly.filter(r => !state.hl || r.team === state.hl).map(r => ({ ...r, __team: r.team })), { title: state.hl ? `Show ${name(state.hl)}'s weeks` : "Show every game" });

  const c = card(s, `Close games (under ${data.model.close_game} points)`, "Record in coin-flip games.");
  hbars(c.chart, [...L].filter(t => t.close_w + t.close_l > 0).sort((a, b) => (b.close_w - b.close_l) - (a.close_w - a.close_l))
    .map(t => ({ team: t.team, value: t.close_w - t.close_l, label: `${t.close_w}-${t.close_l}` })), {
    diverging: true, tipRows: r => data.luck.close_games.filter(g => g.team === r.team).map(g => ({ label: `Wk ${g.week} vs ${short(g.opp, 14)}`, value: (g.margin > 0 ? "W " : "L ") + signed(g.margin) })) });
}

function renderSos() {
  const s = section("sos", "Strength of schedule", "Opponent strength = the season scoring average of the opponents you've faced (or still face), compared with the league average.");
  const S = data.sos.teams;
  const p = card(s, "Schedule so far", "Points per game above (+, tougher) or below (−, easier) league average.");
  hbars(p.chart, [...S].sort((a, b) => b.past - a.past).map(t => ({ team: t.team, value: t.past })), { diverging: true, fmt: v => signed(v),
    color: r => r.value >= 0 ? css("--neg") : css("--s1"),
    tipRows: r => { const t = S.find(x => x.team === r.team); return [{ label: "Opponent strength", value: signed(t.past) }, { label: "Points against / game", value: f1(t.pa_avg) }]; } });
  if (S.some(t => t.remaining != null)) {
    const r = card(s, "Remaining schedule", "Same measure for the regular-season games left.");
    hbars(r.chart, S.filter(t => t.remaining != null).sort((a, b) => b.remaining - a.remaining).map(t => ({ team: t.team, value: t.remaining })), { diverging: true, fmt: v => signed(v),
      color: x => x.value >= 0 ? css("--neg") : css("--s1") });
  }
  legend(p.chart, [{ label: "Tougher", color: css("--neg") }, { label: "Easier", color: css("--s1") }]);

  const sw = card(s, "Schedule swap", "Each row's record if it had played the column team's schedule. Blue = more wins than it actually has, red = fewer. The diagonal is the real record.", { wide: true });
  const { teams, wins } = data.sos.swap;
  const actual = i => wins[i][i];
  const maxDiff = d3.max(teams.flatMap((_, i) => wins[i].map(v => Math.abs(v - actual(i))))) || 1;
  heatmap(sw.chart, teams, teams.map((_, j) => j), {
    rowLabel: r => `${T[r].abbrev || ""} · ${short(r, 14)}`,
    cell: (r, j) => wins[teams.indexOf(r)][j],
    color: (v, r, j) => teams.indexOf(r) === j ? css("--grid") : divColor((v - actual(teams.indexOf(r))) / maxDiff),
    text: v => String(v).replace(".5", "½"),
    colLabel: j => (T[teams[j]].abbrev || short(teams[j], 4)),
    tipRows: (v, r, j) => [{ label: `With ${short(teams[j], 18)}'s schedule`, value: `${v}-${(data.completed_week - v)}` }, { label: "Actual", value: rec(T[r]) }],
  });
  table(sw.chart, [{ label: "Team ↓ / schedule →", render: r => name(r.team) }, ...teams.map((t, j) => ({ label: T[t].abbrev || short(t, 4), num: true, render: r => wins[teams.indexOf(r.team)][j] }))],
    teams.map(t => ({ team: t, __team: t })));
}

function renderInjuries() {
  const s = section("injuries", "Injuries",
    "Points lost when a player who'd normally start missed a game. A player's value is his average in games he actually played; what's lost is that average minus what his replacement scored (the full average if the manager started him anyway). Bye weeks don't count.");
  const I = data.injuries.teams;
  const b = card(s, "Points lost to injury", "Season total.");
  hbars(b.chart, [...I].sort((a, b) => b.lost - a.lost).map(t => ({ team: t.team, value: t.lost })), {
    tipRows: r => { const t = I.find(x => x.team === r.team); return [{ label: "Points lost", value: f1(t.lost) }, { label: "Starter-games missed", value: t.games_missed },
      { label: "Losses injuries flipped", value: t.flipped.length }, ...t.top_players.slice(0, 3).map(p => ({ label: `${p.player} (${p.weeks} wk)`, value: f1(p.lost) }))]; } });
  table(b.chart, [{ label: "Team", render: r => name(r.team) }, { label: "Lost", num: true, render: r => f1(r.lost) }, { label: "Games missed", num: true, k: "games_missed" },
    { label: "Flipped losses", num: true, render: r => r.flipped.length }, { label: "Biggest absence", render: r => r.top_players[0] ? `${r.top_players[0].player} (${f1(r.top_players[0].lost)})` : "–" }],
    [...I].sort((a, b) => b.lost - a.lost).map(t => ({ ...t, __team: t.team })));

  const h = card(s, "When injuries hit", "Points lost each week.");
  const weeks = d3.range(1, data.completed_week + 1);
  const lookup = new Map(data.injuries.weekly.map(w => [`${w.team}-${w.week}`, w.lost]));
  const rows = [...I].sort((a, b) => b.lost - a.lost).map(t => t.team);
  const max = d3.max(data.injuries.weekly, w => w.lost) || 1;
  heatmap(h.chart, rows, weeks, {
    cell: (r, w) => lookup.get(`${r}-${w}`) ?? 0, color: v => v <= 0 ? css("--mid") : seqColor(0.15 + 0.85 * v / max),
    colTitle: "week ", tipRows: (v, r, w) => [{ label: "Points lost", value: f1(v) }, ...data.injuries.events.filter(e => e.team === r && e.week === w)
      .map(e => ({ label: `${e.player}${e.started_anyway ? " (started)" : ""}`, value: f1(e.lost) }))],
  });

  const flipped = I.flatMap(t => t.flipped.map(f => ({ ...f, team: t.team })));
  const f = card(s, "Losses injuries flipped", "Games lost by less than the points lost to injury that week.");
  if (flipped.length) {
    table(f.chart, [{ label: "Team", render: r => name(r.team), cls: "team" }, { label: "Week", num: true, k: "week" }, { label: "Opponent", render: r => name(r.opp) }, { label: "Lost by", num: true, render: r => f1(-r.margin) }, { label: "Injury pts lost", num: true, render: r => f1(r.lost) }],
      flipped.sort((a, b) => a.week - b.week).map(r => ({ ...r, __team: r.team })), { open: true });
  } else f.chart.append(el("p", { class: "sub" }, "None so far."));

  const top = data.injuries.events.reduce((m, e) => { const k = `${e.team}|${e.player}`; const o = m.get(k) || { team: e.team, player: e.player, pos: e.pos, weeks: 0, lost: 0, avg: e.avg }; o.weeks++; o.lost += e.lost; m.set(k, o); return m; }, new Map());
  const tp = card(s, "Costliest absences", "Players whose missed games cost their team the most.");
  table(tp.chart, [{ label: "Player", render: r => `${r.player} (${r.pos})`, cls: "team" }, { label: "Team", render: r => short(r.team, 20) }, { label: "Avg", num: true, render: r => f1(r.avg) }, { label: "Missed", num: true, k: "weeks" }, { label: "Lost", num: true, render: r => f1(r.lost) }],
    [...top.values()].sort((a, b) => b.lost - a.lost).slice(0, 10).map(r => ({ ...r, __team: r.team })), { open: true });
}

function renderManagers() {
  const s = section("managers", "Managers", "Efficiency compares the lineup each manager actually played with the best lineup they could have set in hindsight.");
  const E = data.efficiency.teams;
  const e = card(s, "Lineup efficiency", "Actual points as a share of the best possible lineup. Dot = efficiency.");
  const rows = [...E].sort((a, b) => b.efficiency - a.efficiency);
  dumbbell(e.chart, rows, { a: r => r.efficiency, b: r => r.efficiency, aColor: css("--s1"), bColor: css("--s1"), fmt: d3.format(".0%"),
    domain: [Math.floor(d3.min(rows, r => r.efficiency) * 50) / 50 - 0.02, 1],
    tipRows: r => [{ label: "Efficiency", value: (r.efficiency * 100).toFixed(1) + "%" }, { label: "Points left on bench", value: f1(r.left) }, { label: "Losses a better lineup would have won", value: r.blown_losses }] });
  const left = card(s, "Points left on the bench", "Season total of best-possible minus actual. Label = losses the best lineup would have won.");
  hbars(left.chart, [...E].sort((a, b) => b.left - a.left).map(t => ({ team: t.team, value: t.left, label: `${f1(t.left)} · ${t.blown_losses} L` })), {
    color: () => css("--s2"), tipRows: r => { const t = E.find(x => x.team === r.team); return [{ label: "Points left", value: f1(t.left) }, { label: "Blown losses", value: t.blown_losses }]; } });
  table(left.chart, [{ label: "Team", render: r => name(r.team) }, { label: "Efficiency", num: true, render: r => (r.efficiency * 100).toFixed(1) + "%" }, { label: "Left", num: true, render: r => f1(r.left) }, { label: "Blown losses", num: true, k: "blown_losses" }],
    rows.map(t => ({ ...t, __team: t.team })));

  const C = data.consistency;
  const c = card(s, "Consistency", "Average score vs. week-to-week swing (standard deviation). Lower = steadier.");
  const mx = d3.median(C, t => t.mean), my = d3.median(C, t => t.sd);
  scatter(c.chart, C, { x: t => t.mean, y: t => t.sd, xLabel: "Points per game", yLabel: "Swing (std. dev.)", quadrants: [mx, my, ["Boom or bust", "Explosive", "Steady but low", "Steady and good"]],
    label: t => t.mean === d3.max(C, x => x.mean) || t.sd === d3.max(C, x => x.sd) || t.sd === d3.min(C, x => x.sd),
    tipRows: t => [{ label: "Average", value: f1(t.mean) }, { label: "Std. dev.", value: f1(t.sd) }, { label: "High", value: f1(t.high) }, { label: "Low", value: f1(t.low) }] });

  const h = card(s, "Weekly scoring rank", "Where each team's score ranked that week. Stronger color = higher rank.", { wide: true });
  const weeks = d3.range(1, data.completed_week + 1);
  const lk = new Map(data.heatmap.map(r => [`${r.team}-${r.week}`, r]));
  const order = [...ids].sort((a, b) => T[b].pf - T[a].pf);
  heatmap(h.chart, order, weeks, {
    cell: (r, w) => lk.get(`${r}-${w}`)?.rank, color: v => seqColor(1 - (v - 1) / (ids.length - 1)),
    text: v => String(v), colTitle: "week ", tipRows: (v, r, w) => [{ label: "Rank", value: `#${v}` }, { label: "Points", value: f1(lk.get(`${r}-${w}`).pts) }],
  });
  table(h.chart, [{ label: "Team", render: r => name(r.team) }, ...weeks.map(w => ({ label: `Wk ${w}`, num: true, render: r => f1(lk.get(`${r.team}-${w}`)?.pts) }))], order.map(t => ({ team: t, __team: t })));
}

function renderDraft() {
  const s = section("draft", "Draft & moves", "Where each player was drafted at his position vs. where he ranks at his position in season points. Above the diagonal = outperformed his draft slot.");
  const D = data.draft.filter(p => p.finish_pos_rank);
  for (const pos of ["QB", "RB", "WR", "TE"]) {
    const ps = D.filter(p => p.pos === pos);
    if (!ps.length) continue;
    const c = card(s, `${pos}s`, `${ps.length} drafted.`);
    const v = [...ps].sort((a, b) => b.value - a.value);
    const lab = new Set([...v.slice(0, 2), ...v.slice(-2)].map(p => p.pick));
    scatter(c.chart, ps.map(p => ({ ...p, title: `${p.player} · ${name(p.team)}`, text: p.player.split(" ").filter(w => !/^(Jr\.?|Sr\.?|II|III|IV|V)$/.test(w)).slice(-1)[0], noTeamLabel: true })), {
      x: p => p.drafted_pos_rank, y: p => p.finish_pos_rank, xLog: true, yLog: true, invertY: true, diag: true, height: 300,
      xLabel: `Drafted (${pos}#)`, yLabel: `Finished (${pos}#)`, label: p => lab.has(p.pick) || (state.hl && p.team === state.hl && Math.abs(p.value) > 5),
      tipRows: p => [{ label: "Pick", value: `#${p.pick} (round ${p.round})` }, { label: "Drafted", value: `${pos}${p.drafted_pos_rank}` }, { label: "Finished", value: `${pos}${p.finish_pos_rank}` }, { label: "Season points", value: f1(p.pts) }],
    });
  }
  const steals = [...D].filter(p => p.round <= 12).sort((a, b) => b.value - a.value).slice(0, 8);
  const busts = [...D].filter(p => p.round <= 6).sort((a, b) => a.value - b.value).slice(0, 8);
  const cols = [{ label: "Player", render: r => `${r.player} (${r.pos})`, cls: "team" }, { label: "Team", render: r => short(r.team, 18) }, { label: "Pick", num: true, k: "pick" }, { label: "Drafted", num: true, render: r => r.pos + r.drafted_pos_rank }, { label: "Finished", num: true, render: r => r.pos + r.finish_pos_rank }];
  table(card(s, "Biggest steals", "Rounds 1–12.").chart, cols, steals.map(r => ({ ...r, __team: r.team })), { open: true });
  table(card(s, "Biggest busts", "Rounds 1–6.").chart, cols, busts.map(r => ({ ...r, __team: r.team })), { open: true });

  // Acquisitions: stacked bars
  const A = data.acquisitions.teams;
  const keys = ["Draft", "Trade", "Waiver/FA"], colors = { Draft: css("--s1"), Trade: css("--s2"), "Waiver/FA": css("--s3") };
  const a = card(s, "Where the points came from", "Points scored by starters, split by how the team got each player. A player traded in counts as a trade from then on.", { wide: true });
  legend(a.chart, keys.map(k => ({ label: k, color: colors[k] })));
  const W = Math.max(300, a.chart.clientWidth), rowH = 28, barH = 16, labelW = Math.min(170, W * 0.36);
  const rows = [...A].sort((x, y) => d3.sum(keys, k => y[k] || 0) - d3.sum(keys, k => x[k] || 0));
  const x = d3.scaleLinear().domain([0, d3.max(rows, r => d3.sum(keys, k => r[k] || 0))]).nice().range([labelW, W - 50]);
  const svg = svgIn(a.chart, W, rows.length * rowH + 8);
  rows.forEach((r, i) => {
    const y = i * rowH + 4;
    if (isHl(r.team)) svg.append("rect").attr("x", 0).attr("y", y - 2).attr("width", W).attr("height", rowH).attr("rx", 6).attr("fill", css("--wash"));
    svg.append("text").attr("x", 4).attr("y", y + barH / 2 + 4).attr("class", isHl(r.team) ? "lbl-strong" : "lbl").text(short(r.team, Math.floor(labelW / 7)));
    let acc = 0;
    const segs = keys.filter(k => (r[k] || 0) > 0);
    segs.forEach((k, j) => {
      const x0 = x(acc) + (j ? 1 : 0), x1 = x(acc + r[k]) - (j < segs.length - 1 ? 1 : 0);
      acc += r[k];
      const last = j === segs.length - 1;
      svg.append(last ? "path" : "rect").call(sel => last ? sel.attr("d", barPath(x0, x1, y + (rowH - 8 - barH) / 2, barH)) : sel.attr("x", x0).attr("y", y + (rowH - 8 - barH) / 2).attr("width", Math.max(0, x1 - x0)).attr("height", barH)).attr("fill", colors[k]);
    });
    svg.append("text").attr("class", "lbl").attr("x", x(acc) + 6).attr("y", y + barH / 2 + 4).text(Math.round(acc));
    svg.append("rect").attr("class", "hit").attr("x", 0).attr("y", y - 2).attr("width", W).attr("height", rowH)
      .on("pointermove", e => showTip(e, name(r.team), keys.map(k => ({ label: k, value: `${f1(r[k] || 0)} (${fmtPct((r[k] || 0) / acc)})`, color: colors[k] }))))
      .on("pointerleave", hideTip);
  });
  table(a.chart, [{ label: "Team", render: r => name(r.team) }, ...keys.map(k => ({ label: k, num: true, render: r => f1(r[k] || 0) }))], rows.map(r => ({ ...r, __team: r.team })));

  const t = card(s, "Best pickups", "Most starter points from players acquired after the draft.");
  table(t.chart, [{ label: "Player", render: r => `${r.player} (${r.pos})`, cls: "team" }, { label: "Team", render: r => short(r.team, 18) }, { label: "How", k: "source" }, { label: "Points", num: true, render: r => f1(r.pts) }],
    data.acquisitions.top.slice(0, 10).map(r => ({ ...r, __team: r.team })), { open: true });
}

function renderMethod() {
  const s = section("method", "How this works");
  const m = el("div", { class: "method" });
  const sd = Object.entries(data.model.proj_error_sd).map(([k, v]) => `${k} ±${v}`).join(", ");
  const parts = [
    ["Simulations", `Every number about the future comes from simulating the rest of the season and the playoff bracket ${data.model.sims.toLocaleString()} times. Games already played are never simulated; their real results count. Ties in the standings are broken by total points.`],
    ["This week and beyond", `Each team is assumed to start its best possible lineup (by ESPN projection) from its current roster, skipping players who are out, on IR, or on bye. Each player's score is his projection plus random error sized by how far off ESPN's projections have been for his position in this league this season (${sd}). Players whose games have started are locked to their actual points in the slot their manager put them.`],
    ["Odds history", "To show what the odds were after an earlier week, the model only uses scores through that week (later projections would leak information about injuries and trades). Each team's future scores are drawn from its average and spread so far, pulled toward the league average early in the season. The latest point uses the player-level model above."],
    ["Power rankings", "Each component is converted to a z-score (how far above or below the league average), weighted, and mapped to a 0–100 rating. Recent form weights each past week by half every 3 weeks."],
    ["Injuries", "ESPN doesn't keep injury reports by week, so a missed game is inferred: the player's NFL team played, but he has no game recorded. That also catches healthy scratches and suspensions. Players who got hurt mid-game aren't counted."],
    ["Trades", "Inferred from roster history: a player who moves directly from one team to another between weeks was traded."],
  ];
  for (const [h, p] of parts) m.append(el("h3", {}, h), el("p", {}, p));
  s.append(m);
  $("#app").append(el("footer", {}, `Data from ESPN Fantasy · refreshed automatically by GitHub Actions · last build ${new Date(data.updated).toLocaleString()}`));
}

// ---------- boot ----------
function render() {
  const y = scrollY;
  $("#app").replaceChildren();
  hideTip();
  renderHeader();
  renderGlance();
  renderWeek();
  renderOdds();
  renderFinish();
  renderPower();
  renderLuck();
  renderSos();
  renderInjuries();
  renderManagers();
  renderDraft();
  renderMethod();
  scrollTo(0, y);
}

fetch("data.json", { cache: "no-store" }).then(r => r.json()).then(d => {
  data = d;
  ids = d.team_ids;
  d.teams.forEach(t => { T[t.id] = { ...t, name: clean(t.name) }; });
  if (state.hl && !T[state.hl]) state.hl = null;
  render();
  let lastW = innerWidth, timer;
  addEventListener("resize", () => { if (Math.abs(innerWidth - lastW) < 20) return; lastW = innerWidth; clearTimeout(timer); timer = setTimeout(render, 150); });
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", render);
}).catch(err => {
  $("#title").textContent = "Couldn't load league data";
  $("#meta").textContent = String(err);
});
