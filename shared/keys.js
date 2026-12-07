// Noms des touches selon le système : Ctrl et Alt sur Windows, Cmd et Option sur Mac.
// Sert au manuel (deux versions fabriquées par scripts/build-manual.mjs) et aux listes
// de raccourcis de l'app. Les textes sont écrits une fois, de façon neutre :
//   « Cmd/Ctrl » (ou « Ctrl/Cmd », « Ctrl ou Cmd ») → Cmd sur Mac, Ctrl sur Windows ;
//   « Alt » → Option sur Mac ;
//   « touche Menu ou Maj + F10 » → Ctrl-clic ou VO + Maj + M sur Mac ;
//   une ligne qui commence par [Mac] ou [Windows] n'apparaît que sur ce système.
/* exported Keys */

const Keys = (() => {
  const isMac = () => typeof navigator !== 'undefined' && /^Mac/.test(navigator.platform || '');

  function adapt(s, mac = isMac()) {
    if (!s) return s;
    let t = String(s)
      .replace(/\b(?:Ctrl\/Cmd|Cmd\/Ctrl|Ctrl ou Cmd|Cmd ou Ctrl)\b/g, mac ? 'Cmd' : 'Ctrl')
      .replace(/\b([Tt])ouche Menu ou Maj \+ F10\b/g, (m, c) => (mac ? `${c === 'T' ? 'C' : 'c'}trl-clic ou VO + Maj + M (VoiceOver)` : m));
    if (mac) t = t.replace(/\bAlt\b/g, 'Option').replace(/\(Début\)/g, '(Fn + flèche gauche)').replace(/\(Fin\)/g, '(Fn + flèche droite)').replace(/\(Suppr\)/g, '(Retour arrière)');
    return t;
  }

  // Texte en plusieurs lignes (manuel) : garde les lignes du système, adapte le reste.
  function adaptDoc(md, mac) {
    return md.split('\n')
      .filter((l) => { const m = /^\s*(?:- )?\[(Mac|Windows)\] /.exec(l); return !m || (m[1] === 'Mac') === mac; })
      .map((l) => l.replace(/^(\s*(?:- )?)\[(?:Mac|Windows)\] /, '$1'))
      .map((l) => adapt(l, mac))
      .join('\n');
  }

  // Combinaison au format Electron (« CmdOrCtrl+Alt+E ») → texte affiché.
  function accel(a, mac = isMac()) {
    if (!a) return '';
    return adapt(a.replace('CmdOrCtrl', mac ? 'Cmd' : 'Ctrl').replace(/Shift/g, 'Maj').replace(/\+/g, ' + '), mac);
  }

  return { adapt, adaptDoc, accel, isMac };
})();

if (typeof module !== 'undefined') module.exports = Keys;
