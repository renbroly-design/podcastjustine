// « Chef assistant » : une petite fenêtre de discussion. La question est comprise par la
// recherche locale (shared/assistant-search.js) ; la réponse montre les passages du manuel et
// les commandes correspondantes, avec leurs raccourcis (touches du Mac ou de Windows), un
// bouton pour ouvrir le manuel à la bonne page et un bouton pour lancer la fonction.
/* global MANUAL, AssistantSearch, Help, Keys, studio */
/* exported Assistant */

const Assistant = (() => {
  const $ = (id) => document.getElementById(id);
  const S = AssistantSearch;
  let api = null;
  let ix = null;
  let builtAt = 0;
  const el = (tag, attrs = {}, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'text') e.textContent = v; else if (k === 'on') for (const [ev, fn] of Object.entries(v)) e.addEventListener(ev, fn); else e.setAttribute(k, v);
    }
    for (const c of kids) if (c) e.append(c);
    return e;
  };

  async function index() {
    if (ix && Date.now() - builtAt < 60000) return ix;
    const docs = S.manualDocs(MANUAL);
    let cmds = [];
    try { cmds = await Help.commands(); } catch (e) { cmds = []; }
    for (const c of cmds) {
      const label = c.label.replace(/…$/, '');
      docs.push({ id: 'cmd:' + c.action, kind: 'command', title: label, text: `${label} ${c.menu || ''}${c.keys ? ' raccourci ' + c.keys : ''}`, action: c.action, keys: c.keys, label, menu: c.menu });
    }
    ix = S.build(docs);
    builtAt = Date.now();
    return ix;
  }

  function sectionTitle(id) { const s = MANUAL.find((x) => x.id === id); return s ? s.title : id; }

  // Réponse : la meilleure section du manuel (ses 3 meilleurs passages) et jusqu'à 3 commandes.
  function answer(res) {
    const man = res.results.filter((r) => r.doc.kind === 'manual');
    const cmd = res.results.filter((r) => r.doc.kind === 'command');
    const best = res.results[0] ? res.results[0].score : 0;
    const section = man[0] ? man[0].doc.section : null;
    const passages = man.filter((r) => r.doc.section === section).slice(0, 3);
    const other = man.find((r) => r.doc.section !== section && r.score >= best * 0.75);
    const commands = cmd.filter((r) => r.score >= best * 0.45).slice(0, 3);
    return { section, passages, other, commands, confident: res.confident };
  }

  function addMsg(who, nodes) {
    const box = el('div', { class: `chef-msg ${who}` });
    for (const n of nodes) box.append(n);
    $('chef-log').append(box);
    box.scrollIntoView({ block: 'end' });
    return box;
  }

  async function ask(q) {
    q = String(q || '').trim();
    if (!q) return;
    addMsg('me', [el('p', { text: q }), el('span', { class: 'visually-hidden', text: '(votre question)' })]);
    const res = S.search(await index(), q, { max: 30 });
    const a = answer(res);
    const nodes = [];
    if (!a.passages.length && !a.commands.length) {
      nodes.push(el('p', { text: "Je n'ai rien trouvé sur ce sujet dans le manuel. Essayez avec d'autres mots, ou ouvrez le manuel (F1) ou « Rechercher une fonction »." }));
      addMsg('bot', nodes);
      api.announce("Le Chef assistant n'a rien trouvé. Essayez d'autres mots.");
      return;
    }
    nodes.push(el('p', { class: 'chef-intro', text: a.confident ? `Dans le manuel, « ${sectionTitle(a.section)} » :` : `Je ne suis pas sûr d'avoir bien compris ; voici ce qui s'en approche le plus, dans « ${sectionTitle(a.section)} » :` }));
    if (a.passages.length) nodes.push(el('ul', {}, ...a.passages.map((p) => el('li', { text: Keys.adapt(p.doc.text) }))));
    const acts = el('div', { class: 'chef-actions' });
    if (a.section) acts.append(el('button', { type: 'button', text: `Ouvrir le manuel : ${sectionTitle(a.section)}`, on: { click: () => { $('chef-dialog').close(); Help.openManual(a.section); } } }));
    if (a.other) acts.append(el('button', { type: 'button', text: `Voir aussi : ${sectionTitle(a.other.doc.section)}`, on: { click: () => { $('chef-dialog').close(); Help.openManual(a.other.doc.section); } } }));
    nodes.push(acts);
    if (a.commands.length) {
      nodes.push(el('p', { class: 'chef-intro', text: a.commands.length > 1 ? 'Fonctions correspondantes :' : 'Fonction correspondante :' }));
      nodes.push(el('ul', { class: 'chef-cmds' }, ...a.commands.map((c) => el('li', {},
        el('span', { text: `${c.doc.label}${c.doc.keys ? ` (${c.doc.keys})` : ' (sans raccourci)'}${c.doc.menu ? ` — ${c.doc.menu}` : ''} ` }),
        el('button', { type: 'button', class: 'small', text: `Lancer : ${c.doc.label}`, on: { click: () => { $('chef-dialog').close(); setTimeout(() => Help.run(c.doc.action), 60); } } })))));
    }
    addMsg('bot', nodes);
    const first = a.passages[0] ? Keys.adapt(a.passages[0].doc.text) : '';
    const firstCmd = a.commands[0] ? `${a.commands[0].doc.label}${a.commands[0].doc.keys ? ', ' + a.commands[0].doc.keys : ''}` : '';
    api.announce(`${a.confident ? '' : 'Pas sûr. '}${first}${firstCmd ? ` Fonction : ${firstCmd}.` : ''} Maj + Tab pour les boutons.`);
  }

  async function open() {
    const dlg = $('chef-dialog');
    if (!dlg.open) dlg.showModal();
    $('chef-input').focus();
    index();
  }

  function init(opts) {
    api = opts;
    for (const b of [$('chef-btn'), $('chef-send')]) { b.setAttribute('aria-label', Keys.adapt(b.getAttribute('aria-label'))); b.dataset.tip = Keys.adapt(b.dataset.tip); }
    $('chef-btn').addEventListener('click', open);
    const send = () => { const v = $('chef-input').value; $('chef-input').value = ''; ask(v); };
    $('chef-send').addEventListener('click', send);
    $('chef-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); send(); } });
    $('chef-clear').addEventListener('click', () => {
      const log = $('chef-log');
      while (log.children.length > 1) log.lastChild.remove();
      $('chef-input').focus();
      api.announce('Discussion effacée.');
    });
    void studio;
  }

  return { init, open, ask, _index: index, _answer: answer };
})();
