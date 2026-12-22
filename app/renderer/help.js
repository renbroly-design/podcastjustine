// Aide : manuel intégré (hors ligne), recherche de fonction, aide contextuelle (F1),
// raccourcis personnalisables et nouveautés affichées une seule fois.
/* global MANUAL, studio, PostUI, Keys */
/* exported Help */

const Help = (() => {
  const $ = (id) => document.getElementById(id);
  const norm = (x) => String(x || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  const isMac = navigator.platform.startsWith('Mac');
  let api = null; // { runAction, announce }
  const NOTES_ID = 'post-production-2026-12-e';

  // ---------- Manuel ----------
  let manIndex = 0;
  let manList = MANUAL.slice();
  function renderToc(keepId) {
    const q = norm($('man-search').value.trim());
    const words = q.split(/\s+/).filter(Boolean);
    manList = words.length ? MANUAL.filter((s) => words.every((w) => norm(s.title + ' ' + s.text).includes(w))) : MANUAL.slice();
    const toc = $('man-toc');
    toc.textContent = '';
    let group = null, gName = null;
    for (const s of manList) {
      if (s.part !== gName) { gName = s.part; group = document.createElement('optgroup'); group.label = s.part; toc.appendChild(group); }
      const o = document.createElement('option');
      o.value = s.id; o.textContent = s.title;
      group.appendChild(o);
    }
    $('man-count').textContent = words.length ? `${manList.length} section${manList.length > 1 ? 's' : ''} contiennent « ${$('man-search').value.trim()} ».` : '';
    const id = keepId && manList.some((s) => s.id === keepId) ? keepId : manList[0] && manList[0].id;
    if (id) showSection(id, false);
    else { $('man-section-title').textContent = 'Aucun résultat'; $('man-content').textContent = ''; $('man-part').textContent = ''; }
  }
  function highlight(root, words) {
    if (!words.length) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    for (const n of nodes) {
      const t = n.nodeValue, nt = norm(t);
      const w = words.find((x) => nt.includes(x));
      if (!w) continue;
      const i = nt.indexOf(w);
      const mark = document.createElement('mark');
      mark.textContent = t.slice(i, i + w.length);
      const after = n.splitText(i);
      after.nodeValue = after.nodeValue.slice(w.length);
      n.parentNode.insertBefore(mark, after);
    }
  }
  function showSection(id, focus = true) {
    const s = MANUAL.find((x) => x.id === id);
    if (!s) return;
    manIndex = MANUAL.indexOf(s);
    $('man-toc').value = id;
    $('man-part').textContent = s.part;
    $('man-section-title').textContent = s.title;
    $('man-content').innerHTML = s.html; // contenu de l'app (docs/manuel.md), pas de saisie extérieure
    highlight($('man-content'), norm($('man-search').value.trim()).split(/\s+/).filter(Boolean));
    $('man-prev').disabled = manIndex === 0;
    $('man-next').disabled = manIndex === MANUAL.length - 1;
    if (focus) { $('man-body').focus(); api.announce(`${s.title}.`); }
  }
  function openManual(id) {
    const dlg = $('manual-dialog');
    if (!dlg.open) { $('man-search').value = ''; renderToc(id); dlg.showModal(); }
    showSection(id || (MANUAL[manIndex] || MANUAL[0]).id, true);
  }

  // ---------- Aide contextuelle (F1) ----------
  const DIALOG_HELP = {
    'post-export-dialog': 'post-export-son', 'post-video-dialog': 'video', 'vfx-dialog': 'video', 'mc-dialog': 'video', 'dress-dialog': 'video',
    'ov-dialog': 'video', 'card-dialog': 'video', 'speed-dialog': 'video', 'thumb-dialog': 'video', 'ag-dialog': 'video', 'vprev-dialog': 'video',
    'tr-dialog': 'texte', 'txt-dialog': 'texte', 'find-dialog': 'texte', 'ins-dialog': 'post-inserer', 'lib-dialog': 'post-inserer',
    'vo-dialog': 'post-inserer', 'fx-dialog': 'post-traiter', 'dn-dialog': 'post-traiter', 'sync-dialog': 'post-traiter',
    'kick-dialog': 'invitation', 'pkg-dialog': 'post-ouvrir', 'cmd-dialog': 'aide', 'keys-dialog': 'aide', 'notes-dialog': 'aide', 'shortcuts-dialog': 'aide', 'setup-dialog': 'installation',
    'chef-dialog': 'assistant', 'tpl-dialog': 'post-modeles', 'yt-dialog': 'post-youtube',
    'ts-dialog': 'studio-miniature', 'gs-dialog': 'studio-generique', 'trl-dialog': 'transitions', 'vfl-dialog': 'effets-video', 'afl-dialog': 'effets-audio', 'photos-dialog': 'photos', 'sfx-dialog': 'bruitages', 'addkind-dialog': 'post-inserer',
    'post-settings-dialog': 'post-fenetre', 'post-changes-dialog': 'post-timelines', 'post-append-dialog': 'post-ouvrir',
  };
  function contextSection() {
    const open = [...document.querySelectorAll('dialog[open]')].filter((d) => d.id !== 'manual-dialog').pop();
    if (open) return DIALOG_HELP[open.id] || (open.id.startsWith('post') ? 'post-timelines' : 'bienvenue');
    const a = document.activeElement;
    if (a && a.closest && a.closest('.lane-body')) return 'post-clavier';
    if (a && a.closest && a.closest('#post-text-panel')) return 'post-texte-montage';
    if (a && a.closest && (a.closest('.panel-head') || a.closest('.dock-splitter'))) return 'post-fenetre';
    if (a && a.closest && a.closest('#post-panel')) return 'post-timelines';
    const sec = a && a.closest && a.closest('section[aria-labelledby]');
    const map = { 'invite-title': 'invitation', 'rec-title': 'enregistrer', 'videos-title': 'enregistrer', 'people-title': 'invitation', 'chat-title': 'invitation', 'sound-title': 'reglages', 'settings-title': 'reglages' };
    if (sec && map[sec.getAttribute('aria-labelledby')]) return map[sec.getAttribute('aria-labelledby')];
    return PostUI.isActive() ? 'post-timelines' : 'bienvenue';
  }

  // ---------- Rechercher une fonction ----------
  let commands = [];
  const showAcc = (a) => Keys.accel(a, isMac);
  async function loadCommands() {
    const menu = (await studio.commands()).map((c) => ({ ...c, label: Keys.adapt(c.label, isMac), keys: showAcc(c.accelerator), kind: 'menu' }));
    const timeline = PostUI.keymap().map((k) => ({ action: 'key:' + k.id, label: Keys.adapt(k.label, isMac), menu: 'Post-production › Timeline', keys: Keys.adapt(k.key.replace(/\+/g, ' + '), isMac), kind: 'key', key: k.key, defaultKey: k.defaultKey, id: k.id }));
    commands = menu.concat(timeline);
    return commands;
  }
  function renderCmds() {
    const words = norm($('cmd-search').value.trim()).split(/\s+/).filter(Boolean);
    const list = $('cmd-list');
    const found = commands.filter((c) => words.every((w) => norm(`${c.label} ${c.menu}`).includes(w)));
    list.textContent = '';
    for (const c of found) {
      const o = document.createElement('option');
      o.value = c.action;
      o.textContent = `${c.label.replace(/…$/, '')}${c.keys ? ` (${c.keys})` : ''} — ${c.menu}`;
      list.appendChild(o);
    }
    if (found.length) list.selectedIndex = 0;
    $('cmd-count').textContent = `${found.length} fonction${found.length > 1 ? 's' : ''}.`;
    return found.length;
  }
  async function openCommands() {
    await loadCommands();
    $('cmd-search').value = '';
    renderCmds();
    $('cmd-dialog').showModal();
    $('cmd-search').focus();
  }
  function runCommand() {
    const v = $('cmd-list').value;
    if (!v) return;
    $('cmd-dialog').close();
    setTimeout(() => {
      if (v.startsWith('key:')) PostUI.runKey(v.slice(4)); else api.runAction(v);
    }, 50);
  }
  const ACTION_HELP = (a) => (/^post:(vfx-lib|vfx-posed)/.test(a) ? 'effets-video' : /^post:(afx-lib|afx-posed|afx-track)/.test(a) ? 'effets-audio' : /^post:(templates)/.test(a) ? 'post-modeles' : /^post:(youtube)/.test(a) ? 'post-youtube' : /^post:(clip|cut-fillers|toggle-text-edit|panel:text)/.test(a) ? 'post-texte-montage' : a === 'assistant' ? 'assistant' : /^post:(vfx|multicam|shot|dress|add-|card|credits|speed|video-preview|thumbnail|audiogram|export-video)/.test(a) ? 'video'
    : /^post:(transcribe|text|find|export-srt|export-txt|voiceover-ad)/.test(a) ? 'texte' : /^post:(insert|library|voiceover)/.test(a) ? 'post-inserer'
      : /^post:(fx|sync|denoise|compare)/.test(a) ? 'post-traiter' : /^post:export/.test(a) ? 'post-export-son' : /^(key:|post:)/.test(a) ? 'post-clavier'
        : /record|pause/.test(a) ? 'enregistrer' : /link|chat|mute/.test(a) ? 'invitation' : 'aide');

  // ---------- Personnaliser les raccourcis ----------
  let capturing = null;
  async function renderKeys(keep) {
    await loadCommands();
    const words = norm($('keys-search').value.trim()).split(/\s+/).filter(Boolean);
    const list = $('keys-list');
    const prev = keep || list.value;
    list.textContent = '';
    for (const c of commands.filter((x) => words.every((w) => norm(`${x.label} ${x.menu}`).includes(w)))) {
      const o = document.createElement('option');
      o.value = c.action;
      const changed = c.kind === 'menu' ? c.accelerator !== c.defaultAccelerator : c.key !== c.defaultKey;
      o.textContent = `${c.label.replace(/…$/, '')} : ${c.keys || 'aucun raccourci'}${changed ? ' (modifié)' : ''} — ${c.menu}`;
      list.appendChild(o);
    }
    if (prev && [...list.options].some((o) => o.value === prev)) list.value = prev; else if (list.options.length) list.selectedIndex = 0;
  }
  const keyCmd = () => commands.find((c) => c.action === $('keys-list').value);
  function accelFromEvent(e) {
    const named = { ArrowLeft: 'Left', ArrowRight: 'Right', ArrowUp: 'Up', ArrowDown: 'Down', ' ': 'Space', Enter: 'Return', Escape: 'Escape', Delete: 'Delete', Backspace: 'Backspace', Tab: 'Tab', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown', '+': 'Plus' };
    let k = named[e.key] || (/^F\d{1,2}$/.test(e.key) ? e.key : null);
    if (!k && e.code && /^Key[A-Z]$/.test(e.code)) k = e.code.slice(3);
    if (!k && e.code && /^Digit\d$/.test(e.code)) k = e.code.slice(5);
    if (!k && e.key.length === 1) k = e.key.toUpperCase();
    if (!k) return null;
    const mods = [];
    if (isMac ? e.metaKey : e.ctrlKey) mods.push('CmdOrCtrl');
    if (isMac && e.ctrlKey) mods.push('Ctrl');
    if (e.altKey) mods.push('Alt');
    if (e.shiftKey) mods.push('Shift');
    return { accel: [...mods, k].join('+'), mods, k };
  }
  async function captureKey(e) {
    e.preventDefault(); e.stopPropagation();
    if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return;
    const c = capturing;
    const stop = () => { capturing = null; $('keys-capture').hidden = true; $('keys-list').focus(); };
    if (e.key === 'Escape') { stop(); api.announce('Modification annulée.'); return; }
    const r = accelFromEvent(e);
    if (!r) return;
    if (c.kind === 'menu') {
      if (!r.mods.length && !/^F\d+$/.test(r.k)) { $('keys-status').textContent = 'Un raccourci de menu doit utiliser Ctrl (Cmd sur Mac), Alt, ou une touche F. Réessayez.'; api.announce($('keys-status').textContent); return; }
      const taken = commands.find((x) => x.kind === 'menu' && x.action !== c.action && x.accelerator === r.accel);
      await studio.setShortcut(c.action, r.accel);
      stop();
      await renderKeys(c.action);
      const msg = `${c.label.replace(/…$/, '')} : ${showAcc(r.accel)}.${taken ? ` « ${taken.label.replace(/…$/, '')} » n'a plus de raccourci.` : ''}`;
      $('keys-status').textContent = msg; api.announce(msg);
    } else {
      if (r.mods.includes('CmdOrCtrl') || r.mods.includes('Ctrl')) { $('keys-status').textContent = 'Dans les timelines, choisissez une lettre, avec ou sans Maj ou Alt. Réessayez.'; api.announce($('keys-status').textContent); return; }
      const combo = `${e.altKey ? 'Alt+' : ''}${e.shiftKey && /^[A-Z]$/.test(r.k) ? 'Maj+' : ''}${e.key.length === 1 ? e.key.toUpperCase() : e.key}`;
      const res = PostUI.setKey(c.id, combo);
      if (!res.ok) { $('keys-status').textContent = res.message + ' Réessayez.'; api.announce($('keys-status').textContent); return; }
      stop();
      await renderKeys(c.action);
      const msg = `${c.label} : ${combo.replace(/\+/g, ' + ')}.${res.lost ? ` « ${res.lost} » n'a plus de raccourci.` : ''}`;
      $('keys-status').textContent = msg; api.announce(msg);
    }
  }
  async function openKeys() {
    $('keys-search').value = '';
    $('keys-status').textContent = '';
    await renderKeys();
    $('keys-dialog').showModal();
    $('keys-list').focus();
  }

  // ---------- Liste des raccourcis (à jour, même personnalisés) ----------
  async function shortcutsHtml(box) {
    await loadCommands();
    box.textContent = '';
    const groups = new Map();
    for (const c of commands) if (c.keys) { const g = c.kind === 'key' ? 'Post-production : timelines (lettres)' : c.menu.split(' › ')[0]; if (!groups.has(g)) groups.set(g, []); groups.get(g).push([c.keys, c.label.replace(/…$/, '')]); }
    groups.set('Post-production : déplacement dans les timelines (fixes)', PostUI.FIXED_KEYS);
    for (const [title, list] of groups) {
      const h = document.createElement('h3'); h.textContent = title;
      const ul = document.createElement('ul');
      for (const [k, label] of list) { const li = document.createElement('li'); const kb = document.createElement('kbd'); kb.textContent = Keys.adapt(k, isMac); li.append(kb, ' : ' + Keys.adapt(label, isMac)); ul.appendChild(li); }
      box.append(h, ul);
    }
  }

  // ---------- Nouveautés ----------
  const NOTES_HTML = `
    <h3>Nouveau dans cette version</h3>
    <ul><li><strong>Menu Effets</strong> : trois bibliothèques bien séparées, Transitions, Effets vidéo et Effets audio (aussi dans le menu contextuel › Effets).</li>
    <li><strong>Bibliothèque d'effets vidéo</strong> (Cmd/Ctrl + Alt + Maj + V), comme dans After Effects : couleurs et looks, styles (VHS, glitch, dessin…), flou, mouvements de caméra (zoom lent, coup de zoom, tremblement), lumière, arrêt sur image, cadres, effets 3D ; sur toute l'image, seulement la personne ou seulement le fond ; intensité, apparition et disparition progressives, préréglages, liste des effets posés.</li>
    <li><strong>Éléments animés et titres 3D</strong> : flammes, feux d'artifice, étincelles, confettis, neige, pluie, fumée, bulles, cœurs, étoiles, paillettes, même derrière la personne ; titre en relief qui arrive en tournant.</li>
    <li><strong>Bibliothèque d'effets audio</strong> (Cmd/Ctrl + Alt + Maj + A) : téléphone, radio, talkie-walkie, mégaphone, robot, voix plus grave ou plus aiguë, écho, réverbérations, sous l'eau, à travers un mur, voix lointaine, distorsion, vieux disque, 8 bits, trémolo, chorus, son à l'envers ; écoute avant d'appliquer.</li>
    <li><strong>Transitions 3D</strong> : cube, carte qui se retourne ou bascule, porte, page qui se tourne.</li>
    <li>Envoi sur YouTube réparé (erreur « net::ERR_INVALID_ARGUMENT »).</li></ul>
    <h3>Dans la version précédente</h3>
    <ul><li><strong>Studio de miniature</strong> (menu Vidéo, Cmd/Ctrl + Alt + N) : une miniature pour YouTube, Shorts, le podcast YouTube, TikTok et Instagram, créée une fois et déclinée dans chaque format. Textes avec effets, photos et logo incrustés, personne détourée avec contour façon autocollant, formes, flèches, émojis, retouches, zones à respecter, aperçu comme sur la plateforme, contrôle de lisibilité, 3 versions à comparer, charte du podcast, modèles.</li>
    <li><strong>Studio de générique</strong> (Cmd/Ctrl + Alt + G, ou dans la bibliothèque de génériques) : générique animé (apparition de chaque élément, mot par mot, logo, générique qui défile), fond couleur, image ou extrait de l'épisode, musique et bruitages ; enregistré dans la bibliothèque et modifiable ensuite.</li>
    <li><strong>Bibliothèque de transitions</strong> (Cmd/Ctrl + Alt + Maj + T) : une cinquantaine de transitions classées par familles, une par jonction, avec aperçu animé, favorites et petit fondu du son.</li>
    <li><strong>Insérer des photos</strong> (Cmd/Ctrl + Alt + I) : diaporama inséré ou photos par-dessus la vidéo, avec mouvement, cadrage, légende et description.</li>
    <li><strong>Bibliothèque de bruitages</strong> (Cmd/Ctrl + Alt + U) : sons libres livrés avec l'app, sans compte ; recherche en français, favoris, téléchargement d'autres sons, import de vos sons.</li>
    <li><strong>Publier sur YouTube</strong> : assistant de première connexion en 5 étapes, avec les noms actuels des pages de Google et des messages d'erreur expliqués.</li>
    <li><strong>Passages insérés</strong> : déplacer une intro avant ou après le générique, passer d'inséré à superposé, transformer en intro un fichier ajouté par erreur comme enregistrement de la séance, retirer une piste.</li>
    <li><strong>Corrigé</strong> : une vidéo enregistrée avec l'app s'insère maintenant avec sa vraie durée (elle ne se pose plus par-dessus le début, hachée par les coupes) ; un extrait vertical ne rend plus vertical l'export suivant ; bord du flou plus net et aperçu avec les effets de 5 à 30 secondes ; barre de lecture qui ne déborde plus.</li></ul>
    <h3>Version précédente</h3>
    <ul><li><strong>Chef assistant</strong> : le bouton avec le logo, en haut de la fenêtre (Cmd/Ctrl + Maj + A). Posez une question avec vos mots ; il montre la partie du manuel et les raccourcis qui correspondent, et peut lancer la fonction.</li>
    <li><strong>Montage par le texte</strong> (option) : dans le texte de l'épisode, sélectionnez des mots et Suppr les coupe sur toutes les pistes, son et image. « Couper toutes les hésitations » en une fois.</li>
    <li><strong>Extraits pour les réseaux</strong> : une phrase sélectionnée devient une vidéo verticale sous-titrée (Cmd/Ctrl + Alt + X).</li>
    <li><strong>Modèles d'épisode</strong> : votre habillage habituel (génériques, logo, transitions, réglages d'export) appliqué en une fois, ou automatiquement à chaque nouvelle séance.</li>
    <li><strong>Coupes adoucies</strong> : le saut d'image d'une coupe au milieu d'une phrase filmée devient presque invisible (menu Vidéo).</li>
    <li><strong>Publier sur YouTube</strong> directement depuis l'app (Cmd/Ctrl + Alt + Y), avec chapitres, sous-titres et miniature.</li></ul>
    <h3>Version précédente : une post-production plus légère et à votre main</h3>
    <ul><li>Fenêtre allégée : plus de textes d'aide ni de rangée de boutons en double ; tout est dans les menus et les menus contextuels.</li>
    <li>Boutons en icônes (comme Premiere ou Final Cut) : leur nom complet et leur raccourci sont lus par VoiceOver et NVDA, et s'affichent en info-bulle à la souris comme au clavier. Affichage › « icônes seules ou icônes et texte ».</li>
    <li>Panneaux déplaçables et redimensionnables (barre de lecture, timelines, aperçu, exports), détachables sur un autre écran ; disposition retenue séparément pour un écran et pour plusieurs écrans. Si un écran manque, tout revient dans la fenêtre principale. F6 : panneau suivant. Menu Fenêtre.</li>
    <li>Barre de lecture fine sur une ligne, que l'on peut masquer.</li>
    <li>Timelines : hauteur propre à chacune (Alt + flèches), « Ajuster toutes les timelines à la fenêtre », mode compact, règle graduée, version brute ou filtrée dans le nom.</li>
    <li>« Ajouter une séance ou des fichiers à la suite » (après un arrêt) : chaque fichier va sur la timeline de la bonne personne, d'après son prénom.</li>
    <li>Coupes et insertions visibles sur toutes les timelines, [ et ] pour aller de l'une à l'autre, « Liste des modifications » pour en retirer une seule.</li>
    <li>Raccourcis, info-bulles et manuel adaptés à votre ordinateur : Cmd et Option sur Mac (avec Fn + flèches pour Début, Fin et Page précédente / suivante), Ctrl et Alt sur Windows.</li>
    <li>Un générique inséré depuis la timeline générale va sur les timelines choisies : image et son sur les vidéos, son seul sur les pistes audio.</li></ul>
    <p>Grosse mise à jour : l'onglet <strong>Post-production</strong> permet de monter, d'habiller et de publier vos podcasts dans l'app, au clavier, avec VoiceOver ou NVDA. Les fichiers d'origine ne sont jamais modifiés et tout s'annule.</p>
    <h3>Montage et son</h3>
    <ul><li>Une timeline générale et une par personne ou fichier : lecture, marqueurs, chapitres, silences, coupes sur toutes les pistes, annuler avec le nom de l'action.</li>
    <li>Insertion de génériques et de musiques, bibliothèque de génériques, voix off, synchronisation automatique, traitements de la voix, musique qui baisse quand on parle.</li>
    <li>Export du son : piste fusionnée, pistes séparées, version casque 3D, version audiodécrite, chapitres pour YouTube.</li></ul>
    <h3>Vidéo (menu Vidéo)</h3>
    <ul><li>Export vidéo découpé selon le montage, avec le son de votre choix.</li>
    <li>Flou ou fond remplacé par une IA sur l'ordinateur, multicaméra selon qui parle, bandeaux de nom, logo, cartons de titre, transitions, ralentis.</li>
    <li>Formats vertical et carré recadrés sur la personne, miniature YouTube, audiogramme.</li></ul>
    <h3>Texte (menu Texte)</h3>
    <ul><li>Transcription gratuite sur l'ordinateur (Whisper), avec la carte graphique la plus puissante choisie automatiquement.</li>
    <li>Sous-titres activables ou incrustés, texte de l'épisode, repérage des longs silences, bruits et hésitations, audiodescription.</li></ul>
    <h3>Production et projet</h3>
    <ul><li>Retirer un invité (avec ou sans possibilité de revenir) et verrouiller le canal, à la main ou au début de l'enregistrement.</li>
    <li>« Exporter le projet complet » : tout le montage et ses fichiers dans un dossier, pour continuer sur un autre ordinateur, Mac ou Windows.</li></ul>
    <h3>Aide</h3>
    <ul><li>Manuel intégré, F1 sur n'importe quel élément, « Rechercher une fonction » (${isMac ? 'Cmd' : 'Ctrl'} + Maj + F), raccourcis personnalisables (menu Aide).</li></ul>
    <p>Ces nouveautés restent disponibles dans Aide › Nouveautés de cette version.</p>`;
  function openNotes() {
    $('notes-content').innerHTML = Keys.adapt(NOTES_HTML, isMac);
    $('notes-dialog').showModal();
    $('notes-title').focus();
  }
  async function maybeShowNotes(config) {
    if (config.notesSeen === NOTES_ID) return;
    await studio.setConfig({ notesSeen: NOTES_ID });
    setTimeout(() => { if (!document.querySelector('dialog[open]')) openNotes(); }, 1200);
  }

  function init(opts) {
    api = opts;
    $('man-search').addEventListener('input', () => { renderToc($('man-toc').value); });
    $('man-toc').addEventListener('change', () => showSection($('man-toc').value, false));
    $('man-toc').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); showSection($('man-toc').value, true); } });
    $('man-prev').addEventListener('click', () => showSection(MANUAL[Math.max(0, manIndex - 1)].id));
    $('man-next').addEventListener('click', () => showSection(MANUAL[Math.min(MANUAL.length - 1, manIndex + 1)].id));
    $('cmd-search').addEventListener('input', () => { const n = renderCmds(); clearTimeout(init.t); init.t = setTimeout(() => api.announce(`${n} fonction${n > 1 ? 's' : ''}.`), 500); });
    $('cmd-search').addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); $('cmd-list').focus(); }
      if (e.key === 'Enter') { e.preventDefault(); runCommand(); }
    });
    $('cmd-list').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); runCommand(); } });
    $('cmd-list').addEventListener('dblclick', runCommand);
    $('cmd-run').addEventListener('click', runCommand);
    $('cmd-help-btn').addEventListener('click', () => { const v = $('cmd-list').value; if (v) openManual(ACTION_HELP(v)); });
    $('keys-search').addEventListener('input', () => renderKeys());
    $('keys-change').addEventListener('click', () => {
      const c = keyCmd();
      if (!c) return;
      capturing = c;
      $('keys-status').textContent = '';
      $('keys-capture').hidden = false;
      $('keys-capture').focus();
    });
    $('keys-capture').addEventListener('keydown', captureKey);
    $('keys-capture').addEventListener('blur', () => { if (capturing) { capturing = null; $('keys-capture').hidden = true; } });
    $('keys-clear').addEventListener('click', async () => { const c = keyCmd(); if (!c) return; if (c.kind === 'menu') await studio.setShortcut(c.action, ''); else PostUI.setKey(c.id, ''); await renderKeys(c.action); api.announce(`${c.label.replace(/…$/, '')} : aucun raccourci.`); });
    $('keys-default').addEventListener('click', async () => { const c = keyCmd(); if (!c) return; if (c.kind === 'menu') await studio.setShortcut(c.action, null); else PostUI.setKey(c.id, null); await renderKeys(c.action); api.announce(`${c.label.replace(/…$/, '')} : raccourci d'origine remis.`); });
    $('keys-reset').addEventListener('click', async () => { await studio.resetShortcuts(); PostUI.resetKeys(); await renderKeys(); api.announce("Tous les raccourcis sont remis d'origine."); });
    $('keys-list').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('keys-change').click(); } });
    $('notes-manual').addEventListener('click', () => { $('notes-dialog').close(); openManual('bienvenue'); });
  }

  // Pour le Chef assistant : liste des commandes (avec raccourcis à jour) et lancement.
  function run(action) { if (action.startsWith('key:')) PostUI.runKey(action.slice(4)); else api.runAction(action); }
  return { init, openManual, openCommands, openKeys, openNotes, maybeShowNotes, contextSection, shortcutsHtml, NOTES_ID, commands: loadCommands, run, helpFor: ACTION_HELP };
})();
