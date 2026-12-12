/* ============================================================
   charts.js — 纯 SVG 图表（无第三方依赖，随容器自适应）
   ============================================================ */

const SVG_NS = 'http://www.w3.org/2000/svg';

function svgEl(tag, attrs = {}) {
  const n = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  return n;
}

/** 取一个「轴刻度好读」的上界：步长取 1 / 2 / 2.5 / 5 / 10 × 10ⁿ，共 4 格 */
function niceScale(rawMax) {
  const v = Math.max(rawMax, 1) * 1.06;
  const mag = Math.pow(10, Math.floor(Math.log10(v / 4)));
  const candidates = [1, 2, 2.5, 5, 10].map((m) => m * mag);
  const step = candidates.find((s) => s * 4 >= v) || candidates[candidates.length - 1];
  return { max: step * 4, step };
}

/** 折线图：labels 与 series[].data 等长 */
function lineChart({ labels = [], series = [], height = 210, yFormat = (v) => fmtNum(v) }) {
  const W = 620;
  const H = height;
  const pad = { t: 14, r: 16, b: 26, l: 46 };
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;
  const all = series.flatMap((s) => s.data);
  const scale = niceScale(Math.max(1, ...all));
  const max = scale.max;
  const svg = svgEl('svg', {
    class: 'chart', viewBox: `0 0 ${W} ${H}`, role: 'img',
    'aria-label': series.map((s) => s.name).join(' 与 ') + ' 趋势图',
  });
  svg.style.height = H + 'px';

  const grid = svgEl('g', { class: 'chart-grid' });
  const axis = svgEl('g', { class: 'chart-axis' });
  for (let i = 0; i <= 4; i++) {
    const y = pad.t + (ih / 4) * i;
    grid.append(svgEl('line', { x1: pad.l, y1: y, x2: W - pad.r, y2: y }));
    const t = svgEl('text', { x: pad.l - 8, y: y + 3.5, 'text-anchor': 'end' });
    t.textContent = yFormat(max - scale.step * i);
    axis.append(t);
  }
  svg.append(grid);

  const n = labels.length;
  labels.forEach((lb, i) => {
    const x = pad.l + (n <= 1 ? iw / 2 : (iw / (n - 1)) * i);
    const t = svgEl('text', { x, y: H - 8, 'text-anchor': 'middle' });
    t.textContent = lb;
    axis.append(t);
  });

  series.forEach((s) => {
    const pts = s.data.map((v, i) => {
      const x = pad.l + (n <= 1 ? iw / 2 : (iw / (n - 1)) * i);
      const y = pad.t + ih - (v / max) * ih;
      return [x, y];
    });
    const d = pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' ');

    if (s.area) {
      const area = svgEl('path', {
        d: `${d} L${pts[pts.length - 1][0].toFixed(1)} ${pad.t + ih} L${pts[0][0].toFixed(1)} ${pad.t + ih} Z`,
        fill: s.color, opacity: '.1',
      });
      svg.append(area);
    }
    svg.append(svgEl('path', {
      d, fill: 'none', stroke: s.color, 'stroke-width': '2',
      'stroke-linejoin': 'round', 'stroke-linecap': 'round',
    }));
    pts.forEach((p, i) => {
      const c = svgEl('circle', { cx: p[0], cy: p[1], r: 2.6, fill: '#fff', stroke: s.color, 'stroke-width': '1.8' });
      const tip = svgEl('title');
      tip.textContent = `${labels[i]} ${s.name}：${yFormat(s.data[i])}`;
      c.append(tip);
      svg.append(c);
    });
  });

  svg.append(axis);
  return svg;
}

/** 环形图 */
function donutChart(items, { size = 150, thickness = 17, centerLabel = '合计', centerValue = '' } = {}) {
  const total = items.reduce((s, i) => s + (i.value || 0), 0) || 1;
  const r = (size - thickness) / 2;
  const c = size / 2;
  const circ = 2 * Math.PI * r;
  const svg = svgEl('svg', {
    viewBox: `0 0 ${size} ${size}`, width: size, height: size, role: 'img',
    'aria-label': items.map((i) => `${i.name} ${((i.value / total) * 100).toFixed(0)}%`).join('，'),
  });
  svg.append(svgEl('circle', { cx: c, cy: c, r, fill: 'none', stroke: '#eef2f6', 'stroke-width': thickness }));

  let offset = 0;
  items.forEach((item) => {
    const frac = item.value / total;
    const seg = svgEl('circle', {
      cx: c, cy: c, r, fill: 'none', stroke: item.color, 'stroke-width': thickness,
      'stroke-dasharray': `${(circ * frac - 1.5).toFixed(2)} ${(circ - circ * frac + 1.5).toFixed(2)}`,
      'stroke-dashoffset': (-circ * offset).toFixed(2),
      transform: `rotate(-90 ${c} ${c})`,
      'stroke-linecap': 'butt',
    });
    const tip = svgEl('title');
    tip.textContent = `${item.name}：${fmtMoney(item.value)}`;
    seg.append(tip);
    svg.append(seg);
    offset += frac;
  });

  const t1 = svgEl('text', {
    x: c, y: c - 2, 'text-anchor': 'middle',
    'font-size': '10.5', fill: '#8b98a5',
  });
  t1.textContent = centerLabel;
  const t2 = svgEl('text', {
    x: c, y: c + 15, 'text-anchor': 'middle',
    'font-size': '13', 'font-weight': '600', fill: '#16232f',
  });
  t2.textContent = centerValue;
  svg.append(t1, t2);
  return svg;
}

/** 横向条形列表（HTML，比 SVG 更易读） */
function barList(items, { format = (v) => fmtMoney(v), max: forceMax = null } = {}) {
  const max = forceMax || Math.max(1, ...items.map((i) => i.value));
  const wrap = el('div', { class: 'bars' });
  items.forEach((item) => {
    wrap.append(el('div', { class: 'bar-row' },
      el('span', { class: 'name', title: item.name }, item.name),
      el('span', { class: 'bar-track' },
        el('span', { class: 'bar-fill', style: { width: Math.max(2, (item.value / max) * 100) + '%', background: item.color ? `linear-gradient(90deg, ${item.color}AA, ${item.color})` : '' } })
      ),
      el('span', { class: 'val' }, format(item.value))
    ));
  });
  return wrap;
}

/** 迷你折线（KPI 卡片装饰） */
function sparkline(values, color = '#1a6ae0', w = 62, h = 22) {
  const max = Math.max(...values, 1);
  const min = Math.min(...values, 0);
  const span = max - min || 1;
  const svg = svgEl('svg', { viewBox: `0 0 ${w} ${h}`, width: w, height: h, 'aria-hidden': 'true', class: 'kpi-spark' });
  const d = values.map((v, i) => {
    const x = (w / Math.max(1, values.length - 1)) * i;
    const y = h - 2 - ((v - min) / span) * (h - 4);
    return (i ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1);
  }).join(' ');
  svg.append(svgEl('path', { d, fill: 'none', stroke: color, 'stroke-width': '1.6', 'stroke-linecap': 'round', opacity: '.75' }));
  return svg;
}
