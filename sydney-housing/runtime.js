// 房价页面原来放在 Claude 的 Artifact 平台上，由平台提供 window.dash。
// 这里按页面实际用到的部分重写：读取 CSV、计算派生数据、画图和重画。
// 郊区明细占数据的九成，所以打开时只取大悉尼和议会区，选了某个郊区再取它的文件。
(function () {
  const BASE = 'data/';
  const FILES = window.HOUSING_FILES;
  const sources = new Map(); // 数据源名 -> { status, data }
  const calcs = new Map(); // 派生数据名 -> { inputs, fn, seen, result }
  const draws = new Map(); // 画图名 -> 函数
  const listeners = [];
  const LOADING = { status: 'loading', data: [] };
  const FAILED = { status: 'error', data: [] };

  const toValue = (text) => (text === '' ? null : /^-?\d+(\.\d+)?$/.test(text) ? +text : text);

  function data(name) {
    if (sources.has(name)) return sources.get(name);
    const calc = calcs.get(name);
    if (!calc) return FAILED;
    const inputs = calc.inputs.map(data);
    if (inputs.some((d) => d.status === 'error')) return FAILED;
    if (inputs.some((d) => d.status === 'loading')) return LOADING;
    if (!calc.seen || inputs.some((d, i) => d.data !== calc.seen[i])) {
      calc.seen = inputs.map((d) => d.data);
      calc.result = { status: 'ok', data: calc.fn(...calc.seen) };
    }
    return calc.result;
  }

  function drawInto(el) {
    const name = el.getAttribute('data-draw'), fn = draws.get(name);
    if (!fn || waitsForSuburb(el)) return;
    try { fn(el); } catch (e) { console.error('draw ' + name, e); }
  }

  function run(name) {
    for (const el of document.querySelectorAll('[data-draw="' + name + '"]')) drawInto(el);
  }

  // 同一刻的多次重画合并成一次；页面脚本全部就绪后才开始画
  let ready = false, queued = false;
  function redraw() {
    if (!ready || queued) return;
    queued = true;
    setTimeout(() => { queued = false; for (const name of draws.keys()) run(name); }, 0);
  }

  window.dash = {
    colors: ['var(--dash-blue)', 'var(--dash-orange)'],
    data,
    calc: (name, spec) => { calcs.set(name, spec); },
    draw: (name, fn) => { if (fn) { draws.set(name, fn); redraw(); } else run(name); },
    onData: (fn) => { listeners.push(fn); },
  };

  async function getText(file) {
    const res = await fetch(BASE + file);
    if (!res.ok) throw new Error(file + ' ' + res.status);
    return (await res.text()).replace(/^\uFEFF/, '');
  }
  const parse = (text) => d3.csvParse(text, (r) => {
    for (const k in r) r[k] = toValue(r[k]);
    return r;
  });

  const suburbs = new Map(); // area_id -> { area, council, file, status, trends, rs_index }
  const core = {}; // trends、rs_index 中大悉尼和议会区的部分

  // 还没下载的郊区先放一行空记录，让它出现在下拉菜单里；它的图和数字要等 waitsForSuburb 放行才画
  const placeholder = (id, s) => ({ area_id: id, level: 'suburb', area: s.area, council: s.council, lot_band: '', year: 2001, sales: 0, median_price: null, p25: null, p75: null, median_land_m2: null });
  function combine(name) {
    if (!core[name]) return;
    const rows = core[name].slice();
    for (const [id, s] of suburbs) {
      if (s.status === 'ok') rows.push(...s[name]);
      else if (name === 'trends') rows.push(placeholder(id, s));
    }
    sources.set(name, { status: 'ok', data: rows });
  }

  async function loadSuburb(s) {
    s.status = 'loading';
    try {
      const [trends, index] = (await getText('suburbs/' + s.file)).split(/\r?\n\r?\n/);
      s.trends = parse(trends);
      s.rs_index = parse(index);
      s.status = 'ok';
      combine('trends');
      combine('rs_index');
      for (const fn of listeners) fn();
    } catch (e) {
      console.error(e);
      s.status = 'error';
    }
    document.querySelectorAll('[data-draw][aria-busy]').forEach(drawInto);
  }

  // 这个位置所在的卡片选了还没下载的郊区时返回 true，并开始下载。下拉菜单不用等
  function waitsForSuburb(el) {
    if (el.tagName === 'SELECT') return false;
    const card = el.closest('.tk-card');
    const state = card && window.hx && window.hx.state && window.hx.state[card.id];
    const s = state && suburbs.get(state.area);
    if (!s || s.status === 'ok') { el.removeAttribute('aria-busy'); return false; }
    if (s.status === 'error') { showFailed(el); return true; }
    el.setAttribute('aria-busy', 'true');
    if (!s.status) loadSuburb(s);
    return true;
  }

  function showFailed(el) {
    el.removeAttribute('aria-busy');
    if (!el.classList.contains('tk-chart')) { el.replaceChildren(el.classList.contains('tk-val') ? '—' : ''); return; }
    el.classList.remove('dash-skeleton');
    const p = document.createElement('p');
    p.className = 'tk-empty';
    p.textContent = window.tk.L(el, '这个郊区的数据没有加载成功，请检查网络后重新选择。', 'The data for this suburb did not load. Please check your connection and choose it again.');
    el.replaceChildren(p);
  }

  // 重新选择时，再试一次之前没有下载成功的郊区
  document.addEventListener('change', () => {
    for (const s of suburbs.values()) if (s.status === 'error') s.status = undefined;
  }, true);

  async function load(name, file) {
    try {
      if (name === 'trends') {
        const [text, list] = await Promise.all([getText(file), getText('suburbs.csv')]);
        for (const { area_id, area, council, file } of d3.csvParse(list)) suburbs.set(area_id, { area, council, file });
        core.trends = parse(text);
        combine('trends');
      } else if (name === 'rs_index') {
        core.rs_index = parse(await getText(file));
        combine('rs_index');
      } else {
        sources.set(name, { status: 'ok', data: parse(await getText(file)) });
      }
    } catch (e) {
      console.error(e);
      sources.set(name, FAILED);
    }
    for (const fn of listeners) fn();
    redraw();
  }

  for (const name of Object.keys(FILES)) sources.set(name, LOADING);

  document.addEventListener('DOMContentLoaded', () => {
    ready = true;
    for (const [name, file] of Object.entries(FILES)) load(name, file);
    redraw();
    let width = 0;
    new ResizeObserver(([entry]) => {
      if (Math.abs(entry.contentRect.width - width) < 1) return; // 只有宽度变化才需要重画
      width = entry.contentRect.width;
      redraw();
    }).observe(document.querySelector('.tk'));
  });
})();
