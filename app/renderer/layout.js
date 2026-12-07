// Disposition de la post-production : panneaux déplaçables et redimensionnables (souris et
// clavier), détachables dans leur propre fenêtre (autre écran), avec une disposition mémorisée
// par configuration d'écrans (un écran / plusieurs écrans). Si un écran mémorisé manque, les
// panneaux détachés reviennent dans la fenêtre principale : jamais de fenêtre « fantôme ».
/* global studio */
/* exported Layout */

const Layout = (() => {
  const NAMES = { transport: 'Barre de lecture', timelines: 'Timelines', preview: 'Aperçu vidéo', text: 'Montage par le texte', exports: 'Exports' };
  const AUTO = new Set(['transport']); // taille automatique (une ligne)
  const HIDEABLE = new Set(['transport', 'preview', 'text', 'exports']);
  const DEFAULT = () => ({
    tree: { dir: 'col', sizes: [0, 100], children: [{ panel: 'transport' }, { dir: 'row', sizes: [70, 30], children: [{ panel: 'timelines' }, { dir: 'col', sizes: [40, 38, 22], children: [{ panel: 'preview' }, { panel: 'text' }, { panel: 'exports' }] }] }] },
    hidden: [],
    detached: {},
  });
  const PRESETS = {
    montage: DEFAULT,
    son: () => ({ tree: { dir: 'col', sizes: [0, 70, 30], children: [{ panel: 'transport' }, { panel: 'timelines' }, { dir: 'row', sizes: [60, 20, 20], children: [{ panel: 'text' }, { panel: 'exports' }, { panel: 'preview' }] }] }, hidden: ['preview'], detached: {} }),
    video: () => ({ tree: { dir: 'col', sizes: [0, 55, 45], children: [{ panel: 'transport' }, { dir: 'row', sizes: [60, 25, 15], children: [{ panel: 'preview' }, { panel: 'text' }, { panel: 'exports' }] }, { panel: 'timelines' }] }, hidden: [], detached: {} }),
  };

  let opts = null; // { root, panels: {id: element}, announce, save, load, onResize, canShow(id) }
  let state = null; // disposition en cours
  let profileKey = 'single';
  let displays = [];
  const children = new Map(); // panneau détaché → fenêtre
  let drag = null;

  const clone = (x) => JSON.parse(JSON.stringify(x));
  const isSplit = (n) => n && Array.isArray(n.children);

  // ---------- Arbre ----------
  function leaves(n, out = []) { if (!n) return out; if (isSplit(n)) n.children.forEach((c) => leaves(c, out)); else out.push(n.panel); return out; }
  function normalize(n) {
    if (!isSplit(n)) return n;
    n.children = n.children.map(normalize).filter(Boolean);
    if (!n.sizes || n.sizes.length !== n.children.length) n.sizes = n.children.map(() => 100 / Math.max(1, n.children.length));
    // Fusion des séparations de même sens.
    const kids = [], sizes = [];
    n.children.forEach((c, i) => {
      if (isSplit(c) && c.dir === n.dir) { const tot = c.sizes.reduce((a, b) => a + b, 0) || 1; c.children.forEach((cc, j) => { kids.push(cc); sizes.push(n.sizes[i] * c.sizes[j] / tot); }); } else { kids.push(c); sizes.push(n.sizes[i]); }
    });
    n.children = kids; n.sizes = sizes;
    if (!n.children.length) return null;
    if (n.children.length === 1) return n.children[0];
    return n;
  }
  function remove(n, id) {
    if (!n) return null;
    if (!isSplit(n)) return n.panel === id ? null : n;
    const kept = [], sizes = [];
    n.children.forEach((c, i) => { const r = remove(c, id); if (r) { kept.push(r); sizes.push(n.sizes[i]); } });
    n.children = kept; n.sizes = sizes;
    return normalize(n);
  }
  function insertAt(n, target, id, zone) {
    if (!isSplit(n)) {
      if (n.panel !== target) return n;
      if (zone === 'center') return n;
      const dir = zone === 'left' || zone === 'right' ? 'row' : 'col';
      const first = zone === 'left' || zone === 'top';
      return { dir, sizes: [50, 50], children: first ? [{ panel: id }, n] : [n, { panel: id }] };
    }
    n.children = n.children.map((c) => insertAt(c, target, id, zone));
    return normalize(n);
  }
  function swap(n, a, b) {
    if (!isSplit(n)) return { panel: n.panel === a ? b : n.panel === b ? a : n.panel };
    n.children = n.children.map((c) => swap(c, a, b));
    return n;
  }
  function edge(tree, id, zone) {
    const dir = zone === 'left' || zone === 'right' ? 'row' : 'col';
    const first = zone === 'left' || zone === 'top';
    const size = AUTO.has(id) ? 0 : 28;
    if (!tree) return { panel: id };
    return normalize({ dir, sizes: first ? [size, 100 - size] : [100 - size, size], children: first ? [{ panel: id }, tree] : [tree, { panel: id }] });
  }

  // ---------- Affichage ----------
  let resizeRaf = 0;
  function resized() {
    if (!opts.onResize || resizeRaf) return;
    resizeRaf = requestAnimationFrame(() => { resizeRaf = 0; try { opts.onResize(); } catch (e) { console.error(e); } });
  }
  const visible = (id) => !state.hidden.includes(id) && !state.detached[id] && (!opts.canShow || opts.canShow(id));
  function render() {
    const root = opts.root;
    // Les panneaux sont d'abord rangés à part, puis replacés.
    for (const [id, elp] of Object.entries(opts.panels)) if (!state.detached[id] && elp.ownerDocument === document) opts.store.appendChild(elp);
    root.textContent = '';
    const build = (n, parentDir) => {
      if (!isSplit(n)) {
        if (!visible(n.panel)) return null;
        const cell = document.createElement('div');
        cell.className = 'dock-cell';
        cell.dataset.panel = n.panel;
        cell.appendChild(opts.panels[n.panel]);
        return cell;
      }
      const box = document.createElement('div');
      box.className = 'dock-split dir-' + n.dir;
      const shown = [];
      n.children.forEach((c, i) => { const e = build(c, n.dir); if (e) shown.push({ e, i, c }); });
      if (!shown.length) return null;
      if (shown.length === 1) return shown[0].e;
      shown.forEach((s, k) => {
        const auto = !isSplit(s.c) && AUTO.has(s.c.panel);
        s.e.style.flex = auto ? '0 0 auto' : `${Math.max(1, n.sizes[s.i])} 1 0`;
        box.appendChild(s.e);
        const next = shown[k + 1];
        if (next) {
          const nAuto = !isSplit(next.c) && AUTO.has(next.c.panel);
          if (!auto && !nAuto) box.appendChild(splitter(n, s, next, shown));
          else box.appendChild(Object.assign(document.createElement('div'), { className: 'dock-gap' }));
        }
      });
      void parentDir;
      return box;
    };
    let top = null;
    try { top = build(state.tree, null); } catch (e) { console.error(e); }
    if (top) root.appendChild(top);
    // Sécurité : un panneau visible qui n'aurait pas trouvé sa place revient dans la fenêtre.
    for (const [id, elp] of Object.entries(opts.panels)) if (visible(id) && !root.contains(elp)) { const c = document.createElement('div'); c.className = 'dock-cell'; c.dataset.panel = id; c.appendChild(elp); root.appendChild(c); }
    resized();
  }
  function label(n) { return isSplit(n) ? leaves(n).filter(visible).map((p) => NAMES[p]).join(' et ') : NAMES[n.panel]; }
  function splitter(node, a, b) {
    const s = document.createElement('div');
    s.className = 'dock-splitter dir-' + node.dir;
    s.tabIndex = 0;
    s.setAttribute('role', 'separator');
    s.setAttribute('aria-orientation', node.dir === 'row' ? 'vertical' : 'horizontal');
    s.setAttribute('aria-label', `Séparation entre ${label(a.c)} et ${label(b.c)}`);
    s.setAttribute('aria-valuemin', '10');
    s.setAttribute('aria-valuemax', '90');
    const pct = () => Math.round((node.sizes[a.i] / (node.sizes[a.i] + node.sizes[b.i])) * 100);
    const setPct = (p, say) => {
      p = Math.max(10, Math.min(90, p));
      const tot = node.sizes[a.i] + node.sizes[b.i];
      node.sizes[a.i] = tot * p / 100; node.sizes[b.i] = tot - node.sizes[a.i];
      a.e.style.flex = `${node.sizes[a.i]} 1 0`; b.e.style.flex = `${node.sizes[b.i]} 1 0`;
      s.setAttribute('aria-valuenow', String(p));
      s.setAttribute('aria-valuetext', `${label(a.c)} : ${p} %, ${label(b.c)} : ${100 - p} %`);
      if (say) opts.announce(`${label(a.c)} ${p} %.`);
      if (s.isConnected) resized();
    };
    setPct(pct(), false);
    s.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? 10 : 5;
      const back = node.dir === 'row' ? 'ArrowLeft' : 'ArrowUp', fwd = node.dir === 'row' ? 'ArrowRight' : 'ArrowDown';
      if (e.key === back) { e.preventDefault(); setPct(pct() - step, true); persist(); }
      else if (e.key === fwd) { e.preventDefault(); setPct(pct() + step, true); persist(); }
      else if (e.key === 'Home') { e.preventDefault(); setPct(10, true); persist(); }
      else if (e.key === 'End') { e.preventDefault(); setPct(90, true); persist(); }
    });
    s.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      s.setPointerCapture(e.pointerId);
      const ra = a.e.getBoundingClientRect(), rb = b.e.getBoundingClientRect();
      const start = node.dir === 'row' ? ra.left : ra.top;
      const total = node.dir === 'row' ? rb.right - ra.left : rb.bottom - ra.top;
      const move = (ev) => setPct(((node.dir === 'row' ? ev.clientX : ev.clientY) - start) / total * 100, false);
      const up = () => { s.removeEventListener('pointermove', move); s.removeEventListener('pointerup', up); persist(); };
      s.addEventListener('pointermove', move);
      s.addEventListener('pointerup', up);
    });
    return s;
  }

  // ---------- Glisser un panneau par son titre ----------
  function startDrag(id, e) {
    if (state.detached[id] || e.button !== 0) return;
    const ghost = document.createElement('div');
    ghost.className = 'dock-drop';
    ghost.hidden = true;
    document.body.appendChild(ghost);
    drag = { id, ghost, target: null, zone: null, moved: false, x: e.clientX, y: e.clientY };
    const move = (ev) => {
      if (!drag.moved && Math.hypot(ev.clientX - drag.x, ev.clientY - drag.y) < 8) return;
      drag.moved = true;
      const cell = document.elementsFromPoint(ev.clientX, ev.clientY).map((x) => x.closest && x.closest('.dock-cell')).find(Boolean);
      if (!cell || cell.dataset.panel === id) { ghost.hidden = true; drag.target = null; return; }
      const r = cell.getBoundingClientRect();
      const fx = (ev.clientX - r.left) / r.width, fy = (ev.clientY - r.top) / r.height;
      const zone = fx < 0.25 ? 'left' : fx > 0.75 ? 'right' : fy < 0.3 ? 'top' : fy > 0.7 ? 'bottom' : 'center';
      drag.target = cell.dataset.panel; drag.zone = zone;
      const z = { left: [0, 0, 0.5, 1], right: [0.5, 0, 0.5, 1], top: [0, 0, 1, 0.5], bottom: [0, 0.5, 1, 0.5], center: [0.1, 0.1, 0.8, 0.8] }[zone];
      Object.assign(ghost.style, { left: r.left + z[0] * r.width + 'px', top: r.top + z[1] * r.height + 'px', width: z[2] * r.width + 'px', height: z[3] * r.height + 'px' });
      ghost.hidden = false;
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      ghost.remove();
      const d = drag; drag = null;
      if (d && d.moved && d.target) movePanel(d.id, d.zone === 'center' ? { swap: d.target } : { target: d.target, zone: d.zone });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  // ---------- Actions ----------
  function movePanel(id, how) {
    if (how.swap) {
      state.tree = swap(state.tree, id, how.swap);
      opts.announce(`${NAMES[id]} échangé avec ${NAMES[how.swap]}.`);
    } else if (how.edge) {
      state.tree = edge(remove(state.tree, id), id, how.edge);
      opts.announce(`${NAMES[id]} placé ${{ left: 'à gauche', right: 'à droite', top: 'en haut', bottom: 'en bas' }[how.edge]} de la fenêtre.`);
    } else {
      state.tree = normalize(insertAt(remove(state.tree, id), how.target, id, how.zone));
      opts.announce(`${NAMES[id]} placé ${{ left: 'à gauche de', right: 'à droite de', top: 'au-dessus de', bottom: 'en dessous de' }[how.zone]} ${NAMES[how.target]}.`);
    }
    render(); persist();
  }
  function setHidden(id, hide) {
    if (!HIDEABLE.has(id)) return;
    state.hidden = state.hidden.filter((x) => x !== id);
    if (hide) state.hidden.push(id);
    if (!leaves(state.tree).includes(id) && !state.detached[id]) state.tree = edge(state.tree, id, id === 'transport' ? 'top' : 'right');
    render(); persist();
    const say = { transport: ['Barre de lecture masquée.', 'Barre de lecture affichée.'], preview: ['Aperçu vidéo masqué.', 'Aperçu vidéo affiché.'], text: ['Montage par le texte masqué.', 'Montage par le texte affiché.'], exports: ['Exports masqués.', 'Exports affichés.'] }[id];
    opts.announce(say[hide ? 0 : 1]);
  }
  const isHidden = (id) => state.hidden.includes(id);

  // ---------- Fenêtres séparées (autre écran) ----------
  function syncTheme(win) {
    const d = win.document;
    d.documentElement.className = document.documentElement.className;
    for (const a of document.documentElement.getAttributeNames()) if (a !== 'lang') d.documentElement.setAttribute(a, document.documentElement.getAttribute(a));
    d.body.className = document.body.className + ' panel-window';
  }
  function openChild(id, rect) {
    const r = rect || { x: window.screenX + 60, y: window.screenY + 60, w: 900, h: 600 };
    const feat = `popup=yes,width=${Math.round(r.w)},height=${Math.round(r.h)},left=${Math.round(r.x)},top=${Math.round(r.y)}`;
    const w = window.open('about:blank', 'acc-panel-' + id, feat);
    if (!w) return null;
    const css = new URL('style.css', location.href).href;
    w.document.open();
    w.document.write(`<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>${NAMES[id]} — À contre clichés Studio</title><link rel="stylesheet" href="${css}"></head><body><div class="visually-hidden" aria-live="polite" id="child-announcer"></div><main class="panel-window-main"></main></body></html>`);
    w.document.close();
    syncTheme(w);
    const elp = opts.panels[id];
    w.document.querySelector('main').appendChild(w.document.adoptNode(elp));
    const keep = () => { if (children.get(id) === w && !w.closed) { state.detached[id] = { x: w.screenX, y: w.screenY, w: w.outerWidth, h: w.outerHeight }; persistSoon(); } };
    w.addEventListener('resize', () => { keep(); resized(); });
    let moveTimer = setInterval(() => { if (w.closed) { clearInterval(moveTimer); return; } const d = state.detached[id]; if (d && (d.x !== w.screenX || d.y !== w.screenY)) keep(); }, 1500);
    // Fermer la fenêtre du panneau le remet dans la fenêtre principale.
    w.addEventListener('beforeunload', () => { clearInterval(moveTimer); if (children.get(id) === w) { children.delete(id); attachBack(id, w, true); } });
    if (opts.onChildKey) w.addEventListener('keydown', (e) => opts.onChildKey(e, w));
    children.set(id, w);
    setTimeout(resized, 100);
    return w;
  }
  function attachBack(id, w, fromClose) {
    const elp = opts.panels[id];
    if (elp.ownerDocument !== document) opts.store.appendChild(document.adoptNode(elp));
    delete state.detached[id];
    if (!leaves(state.tree).includes(id)) state.tree = edge(state.tree, id, 'right');
    if (!fromClose && w && !w.closed) { children.delete(id); w.close(); }
    render(); persist();
  }
  function detach(id) {
    if (state.detached[id] || !opts.panels[id]) return;
    state.tree = remove(state.tree, id) || { panel: 'timelines' };
    // Position proposée : sur un autre écran s'il y en a un, sinon à côté.
    const other = displays.find((d) => !(window.screenX >= d.bounds.x && window.screenX < d.bounds.x + d.bounds.width));
    const a = (other || displays[0] || { workArea: { x: window.screenX + 40, y: window.screenY + 40, width: 1000, height: 700 } }).workArea;
    const rect = other ? { x: a.x + 40, y: a.y + 40, w: Math.min(1200, a.width - 80), h: Math.min(800, a.height - 80) } : { x: window.screenX + 80, y: window.screenY + 80, w: 900, h: 600 };
    state.detached[id] = rect;
    render();
    openChild(id, rect);
    persist();
    opts.announce(`${NAMES[id]} détaché dans sa propre fenêtre${other ? ', sur l\'autre écran' : ''}. « Rattacher » ou fermer cette fenêtre le remet dans la fenêtre principale.`);
  }
  function attach(id) {
    const w = children.get(id);
    attachBack(id, w, false);
    opts.announce(`${NAMES[id]} rattaché à la fenêtre principale.`);
  }
  function attachAll(say = true) {
    for (const id of Object.keys(state.detached)) attachBack(id, children.get(id), false);
    if (say) opts.announce('Tous les panneaux sont dans la fenêtre principale.');
  }

  // ---------- Écrans, profils, sauvegarde ----------
  function visibleOn(rect) {
    // Au moins la moitié de la fenêtre (et sa barre de titre) doit être sur un écran présent.
    return displays.some((d) => {
      const a = d.workArea;
      const ix = Math.max(0, Math.min(rect.x + rect.w, a.x + a.width) - Math.max(rect.x, a.x));
      const iy = Math.max(0, Math.min(rect.y + rect.h, a.y + a.height) - Math.max(rect.y, a.y));
      const titleOk = rect.y >= a.y - 10 && rect.y < a.y + a.height - 30 && rect.x + rect.w > a.x + 60 && rect.x < a.x + a.width - 60;
      return ix * iy >= rect.w * rect.h * 0.5 && titleOk;
    });
  }
  function keyFor(list) { return list.length <= 1 ? 'single' : 'multi:' + list.map((d) => `${d.bounds.width}x${d.bounds.height}@${d.bounds.x},${d.bounds.y}`).sort().join('|'); }
  function loadProfile(key) {
    const all = opts.load() || {};
    let s = all[key];
    if (!s && key !== 'single') s = all.single ? { ...clone(all.single), detached: {} } : null;
    s = s ? clone(s) : DEFAULT();
    s.tree = normalize(s.tree) || DEFAULT().tree;
    s.hidden = s.hidden || [];
    s.detached = s.detached || {};
    for (const id of Object.keys(NAMES)) if (!leaves(s.tree).includes(id) && !s.detached[id]) s.tree = edge(s.tree, id, id === 'transport' ? 'top' : 'right');
    return s;
  }
  function persist() {
    const all = opts.load() || {};
    all[profileKey] = clone(state);
    opts.save(all);
  }
  let saveTimer = null;
  function persistSoon() { clearTimeout(saveTimer); saveTimer = setTimeout(persist, 800); }
  function applyProfile(key, say) {
    for (const id of [...children.keys()]) { const w = children.get(id); children.delete(id); const elp = opts.panels[id]; if (elp.ownerDocument !== document) opts.store.appendChild(document.adoptNode(elp)); try { w.close(); } catch (e) { /* fermée */ } }
    profileKey = key;
    state = loadProfile(key);
    const lost = [];
    for (const [id, rect] of Object.entries(state.detached)) {
      if (!visibleOn(rect)) { lost.push(id); delete state.detached[id]; if (!leaves(state.tree).includes(id)) state.tree = edge(state.tree, id, 'right'); }
    }
    render();
    for (const [id, rect] of Object.entries(state.detached)) openChild(id, rect);
    if (lost.length) { persist(); opts.announce(`Écran absent : ${lost.map((x) => NAMES[x]).join(', ')} remis dans la fenêtre principale.`); } else if (say) opts.announce(say);
  }
  async function onDisplays(list) {
    const before = profileKey;
    displays = list;
    const key = keyFor(list);
    if (key !== before) {
      applyProfile(key, key === 'single' ? 'Un seul écran : disposition « un écran » reprise.' : 'Plusieurs écrans : disposition multi-écran reprise.');
      return;
    }
    // Même configuration mais un panneau hors écran (changement de résolution…) : on le rapatrie.
    for (const [id, rect] of Object.entries(state.detached)) if (!visibleOn(rect)) { attachBack(id, children.get(id), false); opts.announce(`${NAMES[id]} remis dans la fenêtre principale (hors de l'écran).`); }
  }

  async function init(o) {
    opts = o;
    for (const [id, elp] of Object.entries(opts.panels)) {
      const head = elp.querySelector('.panel-grip');
      if (head) head.addEventListener('pointerdown', (e) => startDrag(id, e));
    }
    let list = [];
    try { list = (await studio.displays()) || []; } catch (e) { list = []; }
    displays = list;
    applyProfile(keyFor(list));
    if (studio.onDisplaysChanged) studio.onDisplaysChanged((l) => onDisplays(l || []));
    window.addEventListener('beforeunload', () => { for (const w of children.values()) { try { w.close(); } catch (e) { /* fermée */ } } });
  }
  function reset(preset) {
    attachAll(false);
    state = (PRESETS[preset] || DEFAULT)();
    render(); persist();
    opts.announce(preset && preset !== 'montage' ? `Disposition « ${preset === 'son' ? 'Son' : 'Vidéo'} » appliquée.` : "Disposition d'origine rétablie.");
  }

  // Menu d'un panneau (souris : bouton ⋮ ; clavier : même bouton).
  function menuItems(id) {
    const others = Object.keys(NAMES).filter((x) => x !== id && visible(x));
    const det = !!state.detached[id];
    const items = [];
    if (!det) {
      items.push({ label: 'Placer dans la fenêtre', submenu: [['left', 'À gauche'], ['right', 'À droite'], ['top', 'En haut'], ['bottom', 'En bas']].map(([z, l]) => ({ id: `edge:${z}`, label: l })) });
      for (const o of others) items.push({ label: `Placer par rapport à « ${NAMES[o]} »`, submenu: [['left', 'À gauche'], ['right', 'À droite'], ['top', 'Au-dessus'], ['bottom', 'En dessous'], ['center', 'Échanger les places']].map(([z, l]) => ({ id: `rel:${o}:${z}`, label: l })) });
    }
    items.push({ type: 'separator' }, det ? { id: 'attach', label: 'Rattacher à la fenêtre principale' } : { id: 'detach', label: 'Détacher dans une fenêtre (autre écran)' });
    if (HIDEABLE.has(id)) items.push({ id: 'hide', label: `Masquer ${NAMES[id].toLowerCase()}` });
    items.push({ type: 'separator' }, { id: 'reset', label: "Revenir à la disposition d'origine" });
    return items;
  }
  function runMenu(id, choice) {
    if (!choice) return;
    if (choice.startsWith('edge:')) movePanel(id, { edge: choice.slice(5) });
    else if (choice.startsWith('rel:')) { const [, o, z] = choice.split(':'); movePanel(id, z === 'center' ? { swap: o } : { target: o, zone: z }); }
    else if (choice === 'detach') detach(id);
    else if (choice === 'attach') attach(id);
    else if (choice === 'hide') setHidden(id, true);
    else if (choice === 'reset') reset();
  }

  return {
    init, render, reset, detach, attach, attachAll, setHidden, isHidden, menuItems, runMenu, movePanel,
    isDetached: (id) => !!(state && state.detached[id]),
    windows: () => [...children.values()].filter((w) => !w.closed),
    docs: () => [document, ...[...children.values()].filter((w) => !w.closed).map((w) => w.document)],
    NAMES,
    // Pour les tests.
    _state: () => clone({ state, profileKey, detached: [...children.keys()] }),
    _displays: (l) => onDisplays(l),
  };
})();
