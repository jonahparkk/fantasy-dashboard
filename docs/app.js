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
function table(host, cols, rows, { open = false, title = "Show table", list = false } = {}) {
  const wrap = open ? el("div", { class: "scroll" + (list ? " list" : "") }) : el("details");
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
function hbars(host, rows, { fmt = f1, diverging = false, color, tipRows, title, rowLabel } = {}) {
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
    g.append("text").attr("x", 4).attr("y", y + barH / 2 + 4).attr("class", isHl(r.team) ? "lbl-strong" : "lbl").text(rowLabel ? rowLabel(r, i) : short(r.team, Math.floor(labelW / 7)));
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
function dumbbell(host, rows, { a, b, aColor, bColor, fmt = f1, domain, tipRows, end } = {}) {
  const W = Math.max(300, host.clientWidth), rowH = 28, labelW = Math.min(170, W * 0.36), right = end ? 56 : 24;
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
    if (end) svg.append("text").attr("class", "lbl").attr("x", x(Math.max(a(r), b(r))) + 10).attr("y", y + 4).text(end(r));
    svg.append("rect").attr("class", "hit").attr("x", 0).attr("y", y - rowH / 2).attr("width", W).attr("height", rowH)
      .on("pointermove", e => showTip(e, name(r.team), tipRows(r))).on("pointerleave", hideTip);
  });
}

// ---------- sections ----------
const proj = id => data.projection.find(p => p.team === id);
const luckOf = id => data.luck.teams.find(t => t.team === id);
const ord = n => n + ([, "st", "nd", "rd"][(n % 100 >> 3 ^ 1) && n % 10] || "th");
const plural = (n, w) => `${n} ${w}${Math.abs(n) === 1 ? "" : "s"}`;

/** "What they need" text from the simulation scenarios. */
function needText(p) {
  const over = p.scenarios.length <= 1;  // regular season finished
  if (p.playoff >= 1) return over ? "In the playoffs" : "Safe no matter what";
  if (p.playoff <= 0) return over ? "Missed the playoffs" : "Can't make it";
  return p.scenarios.filter(s => s.playoff != null && s.share >= 0.001).map(s => `${s.wins}-${s.losses}: ${fmtPct(s.playoff)}`).join(" · ");
}

function renderHeader() {
  $("#title").textContent = clean(data.league);
  $("#eyebrow").textContent = `${data.season} season · Fantasy football`;
  const upd = new Date(data.updated);
  $("#meta").textContent = `Results through week ${data.completed_week}${data.matchups.length ? ` · week ${data.current_week} up next` : ""} · updated ${upd.toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}`;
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
  const bench = by(data.efficiency.teams, "efficiency");
  const top = data.power[data.power.length - 1].teams[0];
  const items = [
    ["Title favorite", fav.team, `${fmtPct(fav.champ)} chance to win the championship`],
    ["Playing best right now", top.team, `#1 in the power rankings`],
    ["Luckiest", lucky.team, `#1 in the luck ranking: ${signed(lucky.record_luck)} wins vs. what their scores deserved`],
    ["Unluckiest", unlucky.team, `Last in the luck ranking: ${signed(unlucky.record_luck)} wins vs. what their scores deserved`],
    ["Hit hardest by injuries", hurt.team, `${Math.round(hurt.lost)} points lost to missed games`],
    ["Most efficient manager", bench.team, `Scored ${(bench.efficiency * 100).toFixed(0)}% of their best possible points`],
  ];
  for (const [k, id, d] of items) {
    const c = el("div", { class: "callout" });
    c.append(el("div", { class: "k" }, k), el("div", { class: "v" }, name(id)), el("div", { class: "d" }, d));
    box.append(c);
  }
  s.append(box);
}

function renderWeek() {
  const inPlayoffs = data.current_week > data.regular_season_weeks;
  const s = section("week", inPlayoffs ? `Playoffs: week ${data.current_week}` : `Week ${data.current_week} matchups`, data.matchups.length
    ? "Projected scores assume each team starts its best possible lineup (by ESPN projections). Once games kick off, actual points replace projections."
    : "No regular-season games left.");
  if (!data.matchups.length) return;
  const box = el("div", { class: "matchups" });
  for (const m of data.matchups) {
    const c = el("div", { class: "mu" + (isHl(m.home) || isHl(m.away) ? " hl" : "") });
    for (const [id, p, col] of [[m.home, m.home_proj, "--s1"], [m.away, m.away_proj, "--s2"]]) {
      const r = el("div", { class: "row" });
      const n = el("span", { class: "team" });
      const k = el("i", { style: `display:inline-block;width:8px;height:8px;border-radius:4px;margin-right:8px;background:${css(col)}` });
      n.append(k, document.createTextNode(`${name(id)} (${rec(T[id])})`));
      r.append(n, el("span", { class: "p" }, `${f1(p)} projected`));
      c.append(r);
    }
    const bar = el("div", { class: "bar", role: "img", "aria-label": `${name(m.home)} ${fmtPct(m.home_win)} to win, ${name(m.away)} ${fmtPct(1 - m.home_win)}` });
    const a = el("b"), b = el("b");
    a.style.cssText = `flex:${m.home_win};background:${css("--s1")}`;
    b.style.cssText = `flex:${1 - m.home_win};background:${css("--s2")}`;
    bar.append(a, b);
    const pc = el("div", { class: "pct" });
    pc.append(el("span", {}, `${fmtPct(m.home_win)} to win`), el("span", {}, `${fmtPct(1 - m.home_win)} to win`));
    c.append(bar, pc);
    for (const id of [m.home, m.away]) {
      const p = proj(id);
      if (p.if_win == null || Math.abs(p.if_win - p.if_loss) < 0.01) continue;
      c.append(el("div", { class: "stakes" }, `${name(id)} playoff chances: ${fmtPct(p.if_win)} with a win, ${fmtPct(p.if_loss)} with a loss`));
    }
    box.append(c);
  }
  s.append(box);
}

function renderOdds() {
  const s = section("odds", "Playoff chances",
    `The top ${data.playoff_teams} teams make the playoffs${data.playoff_teams === 6 ? " and the top 2 get a first-round bye" : ""}. Ties in the standings go to the team with more total points. To get these numbers, the rest of the season and the playoffs are played out ${data.model.sims.toLocaleString()} times using each team's projected lineups; a team's playoff chance is how often it got in.`);
  const { chart } = card(s, "Where everyone stands", "“What they need” shows a team's playoff chance for each possible record in its remaining games.", { wide: true });
  const rows = [...data.projection].sort((a, b) => a.place - b.place).map(p => ({ ...p, __team: p.team }));
  const meter = v => { const w = el("span", { style: "white-space:nowrap" }); const m = el("span", { class: "meter" }); const b = el("b"); b.style.width = (v * 100) + "%"; m.append(b); w.append(m, document.createTextNode(fmtPct(v))); return w; };
  const showEspn = rows.some(r => r.espn_playoff != null);
  table(chart, [
    { label: "Now", num: true, render: r => ord(r.place) },
    { label: "Team", render: r => name(r.team), cls: "team" },
    { label: "Record", render: r => rec(T[r.team]) },
    { label: "Playoff chance", render: r => meter(r.playoff) },
    ...(showEspn ? [{ label: "ESPN says", num: true, render: r => fmtPct(r.espn_playoff) }] : []),
    { label: "What they need", render: r => el("span", { class: "why", style: "white-space:nowrap" }, needText(r)) },
    { label: "Bye", num: true, render: r => fmtPct(r.bye) },
    { label: "Win title", render: r => meter(r.champ) },
  ], rows, { open: true });
  if (showEspn) chart.closest(".card").append(el("p", { class: "sub", style: "margin-top:10px" },
    "ESPN runs its own simulation and doesn't publish how. Ours uses each team's projected lineups and the points tiebreaker; see How this works at the bottom."));

  // History, one panel per team
  const sm = card(s, "How each team's playoff chances changed", "Each panel shows one team's playoff chance after every week of the season, in standings order. Hover for exact numbers.", { wide: true });
  const grid = el("div", { class: "multiples" });
  sm.chart.append(grid);
  const order = rows.map(r => r.team);
  const weeks = data.odds_history.map(h => h.week);
  for (const id of order) {
    const i = ids.indexOf(id);
    const vals = data.odds_history.map(h => ({ x: h.week, y: h.playoff[i], c: h.champ[i] }));
    const panel = el("div", { class: "panel" + (isHl(id) ? " hl" : "") });
    panel.append(el("div", { class: "pt" }, name(id)), el("div", { class: "pv" }, `${ord(proj(id).place)} place · ${fmtPct(vals[vals.length - 1].y)} now`));
    grid.append(panel);
    const w = Math.max(140, panel.clientWidth - 8), h = 92, m = { t: 6, b: 16, l: 30, r: 8 };
    const svg = svgIn(panel, w, h);
    const x = d3.scaleLinear().domain(d3.extent(weeks)).range([m.l, w - m.r]);
    const y = d3.scaleLinear().domain([0, 1]).range([h - m.b, m.t]);
    [0, 0.5, 1].forEach(t => {
      svg.append("line").attr("x1", m.l).attr("x2", w - m.r).attr("y1", y(t)).attr("y2", y(t)).attr("stroke", css("--grid"));
      svg.append("text").attr("class", "lbl").attr("x", m.l - 4).attr("y", y(t) + 4).attr("text-anchor", "end").attr("font-size", 10).text(t * 100 + "%");
    });
    svg.append("path").attr("d", d3.area().x(v => x(v.x)).y0(y(0)).y1(v => y(v.y)).curve(d3.curveMonotoneX)(vals)).attr("fill", css("--wash"));
    svg.append("path").attr("d", d3.line().x(v => x(v.x)).y(v => y(v.y)).curve(d3.curveMonotoneX)(vals)).attr("fill", "none").attr("stroke", css("--s1")).attr("stroke-width", 2);
    const last = vals[vals.length - 1];
    svg.append("circle").attr("cx", x(last.x)).attr("cy", y(last.y)).attr("r", 4).attr("fill", css("--s1")).attr("stroke", css("--surface")).attr("stroke-width", 2);
    svg.append("text").attr("class", "lbl").attr("x", m.l).attr("y", h - 2).attr("font-size", 10).text(`Wk ${weeks[0]}`);
    svg.append("text").attr("class", "lbl").attr("x", w - m.r).attr("y", h - 2).attr("text-anchor", "end").attr("font-size", 10).text(`Wk ${last.x}`);
    const cross = svg.append("line").attr("y1", m.t).attr("y2", h - m.b).attr("stroke", css("--axis")).style("display", "none");
    svg.append("rect").attr("class", "hit").attr("width", w).attr("height", h)
      .on("pointermove", e => {
        const [px] = d3.pointer(e);
        const v = vals.reduce((a, b) => Math.abs(x(b.x) - px) < Math.abs(x(a.x) - px) ? b : a);
        cross.attr("x1", x(v.x)).attr("x2", x(v.x)).style("display", null);
        showTip(e, `${name(id)} · after week ${v.x}`, [{ label: "Playoff chance", value: fmtPct(v.y), color: css("--s1") }, { label: "Title chance", value: fmtPct(v.c) }]);
      })
      .on("pointerleave", () => { cross.style("display", "none"); hideTip(); });
  }
  table(sm.chart, [{ label: "Team", render: r => name(r.team), cls: "team" }, ...weeks.map((w, j) => ({ label: `Wk ${w}`, num: true, render: r => fmtPct(r.vals[j]) }))],
    order.map(id => ({ team: id, __team: id, vals: data.odds_history.map(h => h.playoff[ids.indexOf(id)]) })));

  const lev = data.projection.filter(p => p.if_win != null && Math.abs(p.if_win - p.if_loss) >= 0.005)
    .map(p => ({ ...p, swing: p.if_win - p.if_loss })).sort((a, b) => b.swing - a.swing);
  if (lev.length) {
    const c = card(s, `How much week ${data.current_week} matters`, "Each team's playoff chance if it loses (red) vs. wins (blue) this week. The longer the line, the bigger the game. Teams already in or out aren't shown.");
    legend(c.chart, [{ label: "If they lose", color: css("--neg") }, { label: "If they win", color: css("--s1") }]);
    dumbbell(c.chart, lev, { a: r => r.if_loss, b: r => r.if_win, aColor: css("--neg"), bColor: css("--s1"), fmt: d3.format(".0%"), domain: [0, 1],
      tipRows: r => [{ label: "With a win", value: fmtPct(r.if_win) }, { label: "With a loss", value: fmtPct(r.if_loss) }] });
  }

  const exp = p => p.seed_dist.reduce((a, v, i) => a + v * (i + 1), 0);
  const f = card(s, "Where each team will likely finish", `Chance (%) of ending the regular season in each spot. Spots 1–${data.playoff_teams} (left of the line) make the playoffs.`, { wide: !lev.length });
  const frows = [...data.projection].sort((a, b) => exp(a) - exp(b)).map(p => p.team);
  const seeds = d3.range(1, ids.length + 1);
  const max = d3.max(data.projection.flatMap(p => p.seed_dist));
  heatmap(f.chart, frows, seeds, {
    cell: (r, c) => proj(r).seed_dist[c - 1],
    color: v => v < 0.005 ? css("--surface") : seqColor(Math.sqrt(v / max)),
    text: v => v >= 0.01 ? Math.round(v * 100) + "" : null,
    colLabel: c => ord(c), colTitle: "", markCol: data.playoff_teams, rowLabel: r => short(r, 16),
    tipRows: (v, r, c) => [{ label: `Finishes ${ord(c)}`, value: fmtPct(v) }],
  });
  table(f.chart, [{ label: "Team", render: r => name(r.team) }, ...seeds.map(sd => ({ label: ord(sd), num: true, render: r => fmtPct(proj(r.team).seed_dist[sd - 1]) }))],
    frows.map(id => ({ team: id, __team: id })));
}

function renderPower() {
  const w = data.model.power_weights;
  const s = section("power", "Power rankings",
    `Who's playing best right now, with credit for results so far. This is not a prediction and doesn't use the simulations. The 0–100 rating blends: recent scoring ${w.form * 100}% (last few weeks count most; any single week counts as at most ${data.model.form_cap} points so one monster game can't dominate), all-play record ${w.allplay * 100}% (your record if you'd played every team every week, which removes schedule luck), actual record ${w.record * 100}%, and next week's projected lineup ${w.outlook * 100}% (catches injuries and trades). 50 = league average.`);
  const latest = data.power[data.power.length - 1];
  const { chart } = card(s, `After week ${latest.week}`, "Arrows show movement from the week before.", { wide: true });
  table(chart, [
    { label: "#", num: true, render: r => r.rank },
    { label: "", render: r => el("span", { class: r.move > 0 ? "up" : r.move < 0 ? "down" : "" }, r.move > 0 ? `▲${r.move}` : r.move < 0 ? `▼${-r.move}` : "–") },
    { label: "Team", render: r => { const d = el("div"); d.append(el("div", { class: "team" }, name(r.team)), el("div", { class: "why" }, r.why)); return d; } },
    { label: "Rating", num: true, render: r => f1(r.rating) },
    { label: "Record", num: true, render: r => rec(T[r.team]) },
    { label: "Recent pts/wk", num: true, render: r => f1(r.form) },
    { label: "All-play win %", num: true, render: r => fmtPct(r.allplay) },
    { label: "Next wk proj.", num: true, render: r => f1(r.outlook) },
  ], latest.teams.map(r => ({ ...r, __team: r.team })), { open: true });

  const b = card(s, "Power ranking by week", "Hover a line to follow a team, or pick one under Highlight your team.", { wide: true });
  const series = ids.map(id => ({ team: id, values: data.power.map(p => ({ x: p.week, y: p.teams.find(t => t.team === id).rank })) }));
  teamLines(b.chart, series, { invert: true, yDomain: [1, ids.length], yFmt: d => "#" + d, endLabels: "all", yTicks: ids.length, valueLabel: "power ranking", height: 340 });
  table(b.chart, [{ label: "Team", render: r => name(r.team) }, ...data.power.map(p => ({ label: `Wk ${p.week}`, num: true, render: r => p.teams.find(t => t.team === r.team).rank }))],
    latest.teams.map(r => ({ team: r.team, __team: r.team })));
}

function renderLuck() {
  const s = section("luck", "Luck",
    "Your scores are the part you control. Luck is everything else: who you happened to play and when.");
  const L = data.luck.teams;
  const n = ids.length - 1;

  const luckWord = v => v >= 0.75 ? "Very lucky" : v >= 0.25 ? "Lucky" : v > -0.25 ? "About average" : v > -0.75 ? "Unlucky" : "Very unlucky";
  const ranked = [...L].sort((a, b) => b.luck_index - a.luck_index);
  const lr = card(s, "Luck ranking", `Luckiest to unluckiest. Combines three things below: wins vs. what your scores deserved (${data.model.luck_weights.record_luck * 100}%), opponents scoring below their average against you (${data.model.luck_weights.opp_luck * 100}%), and catching opponents shorthanded by byes and injuries (${data.model.luck_weights.short_luck * 100}%).`);
  hbars(lr.chart, ranked.map(t => ({ team: t.team, value: t.luck_index, label: luckWord(t.luck_index) })), {
    diverging: true, rowLabel: (r, i) => `${i + 1}. ${short(r.team, Math.floor(Math.min(170, lr.chart.clientWidth * 0.36) / 7) - 3)}`,
    tipRows: r => { const t = luckOf(r.team); return [{ label: "Luck score", value: signed(t.luck_index, 2) }, { label: "Wins vs. deserved", value: signed(t.record_luck) },
      { label: "Opponents vs. their average", value: signed(t.opp_luck, 0) + " pts" }, { label: "Shorthanded edge", value: signed(t.short_luck, 0) + " pts" }, { label: "Close games", value: `${t.close_w}-${t.close_l}` }]; } });
  table(lr.chart, [{ label: "#", num: true, render: r => r.__rank }, { label: "Team", render: r => name(r.team) }, { label: "Luck score", num: true, render: r => signed(r.luck_index, 2) },
    { label: "Wins vs. deserved", num: true, render: r => signed(r.record_luck) }, { label: "Opponent luck", num: true, render: r => signed(r.opp_luck, 0) + " pts" }, { label: "Shorthanded edge", num: true, render: r => signed(r.short_luck, 0) + " pts" }],
    ranked.map((t, i) => ({ ...t, __team: t.team, __rank: i + 1 })));
  const d = card(s, "Wins vs. wins deserved", `"Deserved" wins: if you'd played all ${n} other teams every week, how often you'd have won, times games played. Teams above the gray dot have won more than their scores earned.`);
  legend(d.chart, [{ label: "Deserved wins", color: css("--dim") }, { label: "Actual wins", color: css("--s1") }]);
  dumbbell(d.chart, [...L].sort((a, b) => b.record_luck - a.record_luck), { a: r => r.xwins, b: r => r.wins, aColor: css("--dim"), bColor: css("--s1"),
    end: r => signed(r.record_luck), tipRows: r => [{ label: "Actual wins", value: r.wins }, { label: "Deserved", value: f1(r.xwins) }, { label: "Difference", value: signed(r.record_luck) }] });
  table(d.chart, [{ label: "Team", render: r => name(r.team) }, { label: "Wins", num: true, k: "wins" }, { label: "Deserved", num: true, render: r => f1(r.xwins) }, { label: "Difference", num: true, render: r => signed(r.record_luck) }],
    [...L].sort((a, b) => b.record_luck - a.record_luck).map(t => ({ ...t, __team: t.team })));

  const o = card(s, "Did opponents play badly against you?", "Season total of how far each team's opponents scored below (+, lucky) or above (−, unlucky) their own average in the game against them.");
  hbars(o.chart, [...L].sort((a, b) => b.opp_luck - a.opp_luck).map(t => ({ team: t.team, value: t.opp_luck })), { diverging: true, fmt: v => signed(v, 0) + " pts",
    tipRows: r => data.luck.weekly.filter(w => w.team === r.team).sort((a, b) => Math.abs(b.opp_luck) - Math.abs(a.opp_luck)).slice(0, 4)
      .map(w => ({ label: `Wk ${w.week}: opp. scored ${f1(w.opp_pts)} (avg ${f1(w.opp_usual)})`, value: signed(w.opp_luck, 0) })) });
  table(o.chart, [{ label: "Week", k: "week" }, { label: "Team", render: r => name(r.team) }, { label: "Opponent scored", num: true, render: r => f1(r.opp_pts) }, { label: "Opponent's average", num: true, render: r => f1(r.opp_usual) }, { label: "Difference", num: true, render: r => signed(r.opp_luck) }],
    data.luck.weekly.filter(r => !state.hl || r.team === state.hl).map(r => ({ ...r, __team: r.team })), { title: state.hl ? `Show every game for ${name(state.hl)}` : "Show every game" });

  const sh = card(s, "Did you catch opponents shorthanded?", "Starter points your opponents were missing to byes and injuries in their games against you, compared with what the average opponent was missing. Positive = your opponents were more shorthanded than usual. Your own absences don't count (see Injuries).");
  hbars(sh.chart, [...L].sort((a, b) => b.short_luck - a.short_luck).map(t => ({ team: t.team, value: t.short_luck })), { diverging: true, fmt: v => signed(v, 0) + " pts",
    tipRows: r => { const t = luckOf(r.team); return [{ label: "Opponents were missing (season)", value: f1(t.opp_missing) + " pts" },
      ...data.luck.weekly.filter(w => w.team === r.team && w.opp_missing >= 10).sort((a, b) => b.opp_missing - a.opp_missing).slice(0, 3)
        .map(w => ({ label: `Wk ${w.week}: opponent missing`, value: f1(w.opp_missing) + " pts" }))]; } });
  table(sh.chart, [{ label: "Week", k: "week" }, { label: "Team", render: r => name(r.team) }, { label: "Opponent missing", num: true, render: r => f1(r.opp_missing) }, { label: "From byes", num: true, render: r => f1(r.opp_missing_bye) }, { label: "vs. average", num: true, render: r => signed(r.short_luck, 0) }],
    data.luck.weekly.filter(r => (!state.hl || r.team === state.hl) && r.opp_missing).map(r => ({ ...r, __team: r.team })), { title: state.hl ? `Show every game for ${name(state.hl)}` : "Show every game" });

  // Single games
  const G = data.games;
  const beat = g => Math.round(g.allplay * n);
  const badLoss = G.filter(g => g.win === 0).sort((a, b) => b.allplay - a.allplay || b.pts - a.pts).slice(0, 6);
  const luckyWin = G.filter(g => g.win === 1).sort((a, b) => a.allplay - b.allplay || a.pts - b.pts).slice(0, 6);
  const gcols = (what) => [{ label: "Week", num: true, k: "week" }, { label: "Team", render: r => name(r.team), cls: "team" }, { label: "Score", num: true, render: r => `${f1(r.pts)}–${f1(r.opp_pts)}` }, { label: "Opponent", render: r => short(r.opp, 18) },
    { label: what, render: r => el("span", { class: "why" }, `Outscored ${beat(r)} of ${n} teams`) }];
  table(card(s, "Toughest losses", "Lost with one of the highest scores of the week.").chart, gcols("That week"), badLoss.map(r => ({ ...r, __team: r.team })), { open: true });
  table(card(s, "Luckiest wins", "Won with one of the lowest scores of the week.").chart, gcols("That week"), luckyWin.map(r => ({ ...r, __team: r.team })), { open: true });

  const c = card(s, `Close games (decided by under ${data.model.close_game} points)`, "Record in near coin-flip games.");
  hbars(c.chart, [...L].filter(t => t.close_w + t.close_l > 0).sort((a, b) => (b.close_w - b.close_l) - (a.close_w - a.close_l))
    .map(t => ({ team: t.team, value: t.close_w - t.close_l, label: `${t.close_w}-${t.close_l}` })), {
    diverging: true, tipRows: r => data.luck.close_games.filter(g => g.team === r.team).map(g => ({ label: `Wk ${g.week} vs ${short(g.opp, 14)}`, value: (g.margin > 0 ? "Won by " : "Lost by ") + Math.abs(g.margin).toFixed(1) })) });
}

function renderSos() {
  const s = section("sos", "Strength of schedule", "How good your opponents have been, measured by each opponent's season scoring average compared with the league average.");
  const S = data.sos.teams;
  const { teams, wins } = data.sos.swap;
  const p = card(s, "Toughest schedules so far", "Average opponent strength in points per game above (+, tougher) or below (−, easier) the league average.");
  legend(p.chart, [{ label: "Tougher", color: css("--neg") }, { label: "Easier", color: css("--s1") }]);
  hbars(p.chart, [...S].sort((a, b) => b.past - a.past).map(t => ({ team: t.team, value: t.past })), { diverging: true, fmt: v => signed(v),
    color: r => r.value >= 0 ? css("--neg") : css("--s1"),
    tipRows: r => { const t = S.find(x => x.team === r.team); return [{ label: "Opponents vs. average", value: signed(t.past) + " pts/game" }, { label: "Points scored against you / game", value: f1(t.pa_avg) }]; } });
  if (S.some(t => t.remaining != null)) {
    const r = card(s, "Toughest remaining schedules", "Same measure for the regular-season games still to play.");
    legend(r.chart, [{ label: "Tougher", color: css("--neg") }, { label: "Easier", color: css("--s1") }]);
    hbars(r.chart, S.filter(t => t.remaining != null).sort((a, b) => b.remaining - a.remaining).map(t => ({ team: t.team, value: t.remaining })), { diverging: true, fmt: v => signed(v),
      color: x => x.value >= 0 ? css("--neg") : css("--s1") });
  }
  table(p.chart, [{ label: "Team ↓ with this schedule →", render: r => name(r.team) }, ...teams.map((t, j) => ({ label: short(t, 10), num: true, render: r => wins[teams.indexOf(r.team)][j] }))],
    teams.map(t => ({ team: t, __team: t })), { title: "Show each team's record with every other team's schedule" });
}

function renderInjuries() {
  const s = section("injuries", "Injuries",
    "Points lost when a player good enough to start missed a game (bye weeks don't count). Each missed game costs the player's average in games he played, minus what his replacement scored. If the manager started him anyway, it costs his full average.");
  const I = data.injuries.teams;
  const b = card(s, "Points lost to injuries", "Season total. Hover for the players behind it.");
  hbars(b.chart, [...I].sort((a, b) => b.lost - a.lost).map(t => ({ team: t.team, value: t.lost, label: `${Math.round(t.lost)} pts` })), {
    tipRows: r => { const t = I.find(x => x.team === r.team); return [{ label: "Points lost", value: f1(t.lost) }, { label: "Starter games missed", value: t.games_missed },
      ...t.top_players.slice(0, 3).map(p => ({ label: `${p.player} (${plural(p.weeks, "game")})`, value: f1(p.lost) }))]; } });
  table(b.chart, [{ label: "Team", render: r => name(r.team) }, { label: "Points lost", num: true, render: r => f1(r.lost) }, { label: "Games missed", num: true, k: "games_missed" },
    { label: "Losses it caused", num: true, render: r => r.flipped.length }, { label: "Biggest absence", render: r => r.top_players[0] ? `${r.top_players[0].player} (${f1(r.top_players[0].lost)})` : "–" }],
    [...I].sort((a, b) => b.lost - a.lost).map(t => ({ ...t, __team: t.team })));

  const h = card(s, "When injuries hit", "Points lost each week. Stronger color = more lost. Hover for who was out.");
  const weeks = d3.range(1, data.completed_week + 1);
  const lookup = new Map(data.injuries.weekly.map(w => [`${w.team}-${w.week}`, w.lost]));
  const rows = [...I].sort((a, b) => b.lost - a.lost).map(t => t.team);
  const max = d3.max(data.injuries.weekly, w => w.lost) || 1;
  heatmap(h.chart, rows, weeks, {
    cell: (r, w) => lookup.get(`${r}-${w}`) ?? 0, color: v => v <= 0 ? css("--mid") : seqColor(0.15 + 0.85 * v / max),
    colTitle: "week ", tipRows: (v, r, w) => [{ label: "Points lost", value: f1(v) }, ...data.injuries.events.filter(e => e.team === r && e.week === w)
      .map(e => ({ label: `${e.player}${e.started_anyway ? " (left in lineup)" : ""}`, value: f1(e.lost) }))],
  });

  const flipped = I.flatMap(t => t.flipped.map(f => ({ ...f, team: t.team })));
  const f = card(s, "Losses caused by injuries", "Games lost by fewer points than the team lost to injuries that week.");
  if (flipped.length) {
    table(f.chart, [{ label: "Team", render: r => name(r.team), cls: "team" }, { label: "Week", num: true, k: "week" }, { label: "Lost to", render: r => name(r.opp) }, { label: "Lost by", num: true, render: r => f1(-r.margin) }, { label: "Lost to injuries", num: true, render: r => f1(r.lost) }],
      flipped.sort((a, b) => a.week - b.week).map(r => ({ ...r, __team: r.team })), { open: true });
  } else f.chart.append(el("p", { class: "sub" }, "None so far."));

  const top = data.injuries.events.reduce((m, e) => { const k = `${e.team}|${e.player}`; const o = m.get(k) || { team: e.team, player: e.player, pos: e.pos, weeks: 0, lost: 0, avg: e.avg }; o.weeks++; o.lost += e.lost; m.set(k, o); return m; }, new Map());
  const tp = card(s, "Costliest absences", "The injured players who cost their teams the most points.");
  table(tp.chart, [{ label: "Player", render: r => `${r.player} (${r.pos})`, cls: "team" }, { label: "Team", render: r => short(r.team, 20) }, { label: "His avg", num: true, render: r => f1(r.avg) }, { label: "Missed", num: true, render: r => plural(r.weeks, "game") }, { label: "Pts lost", num: true, render: r => f1(r.lost) }],
    [...top.values()].sort((a, b) => b.lost - a.lost).slice(0, 10).map(r => ({ ...r, __team: r.team })), { open: true });
}

function renderManagers() {
  const s = section("managers", "Managers", "How well each manager set their lineup, compared with the best lineup they could have started each week knowing the results.");
  const E = data.efficiency.teams;
  const left = card(s, "Points left on the bench", "Season total of points the best possible lineup would have added. The label shows how many losses a better lineup would have turned into wins.");
  hbars(left.chart, [...E].sort((a, b) => b.left - a.left).map(t => ({ team: t.team, value: t.left, label: `${Math.round(t.left)} pts · ${plural(t.blown_losses, "loss").replace("losss", "losses")}` })), {
    color: () => css("--s2"), tipRows: r => { const t = E.find(x => x.team === r.team); return [{ label: "Points left on bench", value: f1(t.left) }, { label: "Share of best possible scored", value: (t.efficiency * 100).toFixed(1) + "%" }, { label: "Losses a better lineup would have won", value: t.blown_losses }]; } });
  table(left.chart, [{ label: "Team", render: r => name(r.team) }, { label: "Pts left", num: true, render: r => f1(r.left) }, { label: "% of best possible", num: true, render: r => (r.efficiency * 100).toFixed(1) + "%" }, { label: "Losses it cost", num: true, k: "blown_losses" }],
    [...E].sort((a, b) => b.left - a.left).map(t => ({ ...t, __team: t.team })));

  const C = data.consistency;
  const c = card(s, "Steady or streaky?", "Each dot is a team: how much it scores on average (left to right) vs. how much its score swings from week to week (bottom to top). Lines mark the league middle.");
  const mx = d3.median(C, t => t.mean), my = d3.median(C, t => t.sd);
  scatter(c.chart, C, { x: t => t.mean, y: t => t.sd, xLabel: "Average points per week", yLabel: "Week-to-week swing (pts)", quadrants: [mx, my, ["Low and streaky", "High but streaky", "Low but steady", "High and steady"]],
    label: () => true, height: 360,
    tipRows: t => [{ label: "Average", value: f1(t.mean) }, { label: "Typical swing (std. dev.)", value: "±" + f1(t.sd) }, { label: "Best week", value: f1(t.high) }, { label: "Worst week", value: f1(t.low) }] });

  const h = card(s, "Weekly scoring rank", "Where each team's score ranked that week (1 = highest score). Stronger color = higher rank.", { wide: true });
  const weeks = d3.range(1, data.completed_week + 1);
  const lk = new Map(data.heatmap.map(r => [`${r.team}-${r.week}`, r]));
  const order = [...ids].sort((a, b) => T[b].pf - T[a].pf);
  heatmap(h.chart, order, weeks, {
    cell: (r, w) => lk.get(`${r}-${w}`)?.rank, color: v => seqColor(1 - (v - 1) / (ids.length - 1)),
    text: v => String(v), colTitle: "week ", tipRows: (v, r, w) => [{ label: "Rank that week", value: `#${v}` }, { label: "Points", value: f1(lk.get(`${r}-${w}`).pts) }],
  });
  table(h.chart, [{ label: "Team", render: r => name(r.team) }, ...weeks.map(w => ({ label: `Wk ${w}`, num: true, render: r => f1(lk.get(`${r.team}-${w}`)?.pts) }))], order.map(t => ({ team: t, __team: t })));
}

function renderDraft() {
  const s = section("draft", "Draft & moves");
  const D = data.draft;
  const haul = ids.map(id => ({ team: id, value: d3.sum(D.filter(p => p.team === id), p => p.pts) })).sort((a, b) => b.value - a.value);
  const h = card(s, "Best drafts", "Total season points scored by the players each team drafted, wherever they play now.");
  hbars(h.chart, haul.map(r => ({ ...r, label: Math.round(r.value) + " pts" })), {
    tipRows: r => D.filter(p => p.team === r.team).sort((a, b) => b.pts - a.pts).slice(0, 4).map(p => ({ label: `${p.player} (rd ${p.round})`, value: f1(p.pts) })) });

  const A = data.acquisitions.teams;
  const keys = ["Draft", "Trade", "Waiver/FA"], colors = { Draft: css("--s1"), Trade: css("--s2"), "Waiver/FA": css("--s3") };
  const a = card(s, "Where each team's points came from", "Points scored by starters, split by how the team got each player.");
  legend(a.chart, [{ label: "Drafted", color: colors.Draft }, { label: "Traded for", color: colors.Trade }, { label: "Waivers / free agents", color: colors["Waiver/FA"] }]);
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

  const valued = D.filter(p => p.finish_pos_rank);
  const steals = [...valued].filter(p => p.value_pts > 0).sort((a, b) => b.value_pts - a.value_pts).slice(0, 50).map((r, i) => ({ ...r, __rank: i + 1 }));
  const busts = [...valued].filter(p => p.value_pts < 0).sort((a, b) => a.value_pts - b.value_pts).slice(0, 50).map((r, i) => ({ ...r, __rank: i + 1 }));
  const cols = [{ label: "Player", render: r => `${r.player}`, cls: "team" }, { label: "Drafted by", render: r => short(r.team, 18) }, { label: "Taken as", num: true, render: r => r.pos + r.drafted_pos_rank }, { label: "Ranks now", num: true, render: r => r.pos + r.finish_pos_rank },
    { label: "Pts vs. slot", num: true, render: r => signed(r.value_pts, 0) }];
  cols.unshift({ label: "#", num: true, render: r => r.__rank });
  table(card(s, "Biggest draft steals", "Points scored above what his draft slot usually produces. “Taken as WR44” = the 44th receiver drafted, so he's compared with what the 44th-best receiver scored this season. Scroll for more.").chart, cols, steals.map(r => ({ ...r, __team: r.team })), { open: true, list: true });
  table(card(s, "Biggest draft busts", "Points scored below what the draft slot usually produces (e.g. a WR7 pick vs. what the 7th-best receiver scored). Missed games count. Scroll for more.").chart, cols, busts.map(r => ({ ...r, __team: r.team })), { open: true, list: true });

  const t = card(s, "Best pickups", "Most points scored as a starter by players added after the draft. Scroll for more.");
  table(t.chart, [{ label: "#", num: true, render: r => r.__rank }, { label: "Player", render: r => `${r.player} (${r.pos})`, cls: "team" }, { label: "Team", render: r => short(r.team, 18) }, { label: "Added by", render: r => r.source === "Trade" ? "Trade" : "Waivers / FA" }, { label: "Points", num: true, render: r => f1(r.pts) }],
    data.acquisitions.top.map((r, i) => ({ ...r, __team: r.team, __rank: i + 1 })), { open: true, list: true });
}

function renderMethod() {
  const s = section("method", "How this works");
  const m = el("div", { class: "method" });
  const sd = Object.entries(data.model.proj_error_sd).map(([k, v]) => `${k} ±${Math.round(v)}`).join(", ");
  const parts = [
    ["Playoff and title chances", `Games already played count as they happened. The remaining regular-season games and the whole playoff bracket are played out ${data.model.sims.toLocaleString()} times. A team's playoff chance is the share of those runs where it finished in the top ${data.playoff_teams}. Ties in the standings go to the team with more total points, same as the league settings.`],
    ["How a simulated game is scored", `Each team is assumed to start its best possible lineup from its current roster, by ESPN projections, skipping players who are out, on IR, or on bye. Each player scores his projection plus a random miss the size ESPN's projections have actually missed by in this league this season (${sd} points by position, widened ${Math.round((data.model.proj_sd_scale - 1) * 100)}% because players on the same team tend to boom or bust together). Playoff games that have been played keep their real scores. Once a game kicks off, that player's real points are used.`],
    ["The history charts", "Same method as today's odds. After each past week, the real results up to then are kept, and the rest of the season is simulated from the projected lineups ESPN published for the following week (later weeks' projections didn't exist yet)."],
    ["Why projections and not past scores", "Both were tested on every game this season. Teams favored by projections won about as often as predicted; teams favored by their past scores won less than half the time. So projections drive the simulations."],
    ["Why ESPN's numbers differ", "ESPN runs its own simulation and doesn't publish how it works, so the two won't match exactly. Ours is built from the projected lineups and this league's points tiebreaker."],
    ["Power rankings", "Each ingredient is compared with the league average, weighted, and turned into a 0–100 rating where 50 is average. For recent scoring, each week counts half as much as one three weeks newer."],
    ["Injuries", "ESPN doesn't keep weekly injury reports, so a missed game means the player's NFL team played and he didn't. That also counts healthy scratches and suspensions. Players hurt during a game aren't counted."],
    ["Byes and luck", "A starter-quality player whose NFL team had a bye is counted as missing, the same way as an injured one (his average minus his replacement's score). Byes don't count in the injury charts, but they do count in the luck ranking when your opponent is the one missing players. Your own absences never count as luck."],
    ["Trades", "A player who moves straight from one team's roster to another's between weeks counts as traded."],
  ];
  for (const [h, p] of parts) m.append(el("h3", {}, h), el("p", {}, p));
  s.append(m);
  $("#app").append(el("footer", {}, `Data from ESPN Fantasy · updates automatically · last update ${new Date(data.updated).toLocaleString()}`));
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
