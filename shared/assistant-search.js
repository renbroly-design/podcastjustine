// Recherche du « Chef assistant » : une question en français courant → les passages du manuel
// et les commandes (avec leurs raccourcis) qui y répondent. Tout est local et instantané :
// mots ramenés à leur racine, dictionnaire de sens propre au logiciel (« enlever un bout » =
// « couper », « plus fort » = « volume »…), tolérance aux fautes de frappe, classement BM25.
// Rien n'est inventé : seuls des passages existants sont proposés.
/* exported AssistantSearch */

const AssistantSearch = (() => {
  const strip = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/œ/g, 'oe').replace(/æ/g, 'ae');

  const STOP = new Set(('a au aux avec ce ces cet cette comment dans de des du elle en est et etre faire fais fait il ils je j la le les leur lui ma mais me meme mes moi mon ne ni nos notre nous on ou par pas peut peux pour quand que quel quelle quelles quels qui sa se ses si son sur ta te tes toi ton tu un une vos votre vous y c d l m n s t qu est-ce ca cela ceci veux voudrais aimerais faut dois doit possible moyen svp merci bonjour stp aide aider sais savoir trouver trouve ou quoi alors puis donc aussi tres plus moins bien comme tout toute tous toutes suis ai as avons avez ont mets met mettre mis veut voulez pouvez peut-on fois chose truc machin quelque dans').split(' '));
  // Mots que la racine confondrait (« boutons » ≠ « bout »).
  const KEEP = new Map([['bouton', 'bouton'], ['boutons', 'bouton'], ['son', 'son'], ['sons', 'son'], ['fond', 'fond'], ['fonds', 'fond'], ['suite', 'suite'], ['titre', 'titre'], ['titres', 'titre'], ['note', 'note'], ['notes', 'note'], ['ecran', 'ecran'], ['ecrans', 'ecran'], ['euh', 'euh']]);

  // Racine approximative d'un mot français (suffisants pour regrouper les formes).
  function stem(w) {
    if (KEEP.has(w)) return KEEP.get(w);
    let x = w;
    if (x.length > 5) x = x.replace(/(issements?|ements?|ations?|ateurs?|atrices?|ances?|ences?|ismes?|istes?|ites?|eurs?|euses?|ives?|ifs?)$/, '');
    if (x.length > 4) x = x.replace(/(erions|eriez|erais|erait|eront|erons|ions|iez|ais|ait|aient|ant|ent|ons|ez|er|ir|re|ee|ees|es|e|s|x)$/, '');
    return x.length >= 2 ? x : w;
  }

  // Dictionnaire de sens : chaque groupe de mots désigne la même idée (le premier sert de nom).
  const CONCEPTS = [
    ['couper', 'couper coupe coupure supprimer supprime suppression enlever enleve retirer retire effacer efface virer ciseaux trancher raccourcir bout morceau inutile'],
    ['silence', 'silence silencieux muet muette taire blanc vide pause ambiance calme'],
    ['annuler', 'annuler annule annulation defaire trompe tromper oups rattraper'],
    ['retablir', 'retablir refaire'],
    ['lire', 'lire lecture jouer ecouter entendre play pause lancer demarrer arreter stop'],
    ['volume', 'volume fort forte faible bas haut niveau gain son sonore puissance monter baisser augmenter diminuer normaliser normalisation loudness lufs'],
    ['bruit', 'bruit bruits souffle parasite parasites nettoyer nettoyage debruiter debruitage clic clics ronflement echo reverberation'],
    ['exporter', 'exporter export sortie fichier final enregistrer sauvegarder mp3 wav m4a flac publier publication rendu rendre fabriquer'],
    ['video', 'video videos image images camera cameras film filmer plan plans mosaique orateur'],
    ['sous-titre', 'sous-titre sous-titres soustitre soustitres sous titre titres srt vtt webvtt legende legendes'],
    ['transcrire', 'transcrire transcription texte ecrit ecrire mots whisper dictee'],
    ['marqueur', 'marqueur marqueurs repere reperes signet signets chapitre chapitres'],
    ['inserer', 'inserer insertion rajouter ajouter ajout generique generiques jingle musique intro outro debut fin'],
    ['voix-off', 'voix off voixoff narration commentaire'],
    ['raccourci', 'raccourci raccourcis touche touches clavier combinaison'],
    ['selection', 'selection selectionner selectionne choisir marquer zone plage'],
    ['zoom', 'zoom zoomer agrandir grossir reduire elargir loupe'],
    ['timeline', 'timeline timelines piste pistes ligne temps chronologie'],
    ['invite', 'invite invites invitation lien participant participants personne personnes inviter'],
    ['enregistrer-seance', 'enregistrement enregistrer seance micro micros camera demarrer commencer'],
    ['transition', 'transition transitions fondu fondus enchaine noir balayage glissement volet volets iris rideau'],
    ['miniature', 'miniature miniatures vignette vignettes couverture thumbnail affiche'],
    ['studio-generique', 'generique generiques credits credit defilant defile anime animation logo'],
    ['photo', 'photo photos diaporama image images diapo diapos slideshow'],
    ['effet-video', 'effet effets video image after effects look couleur couleurs etalonnage filtre filtres noir blanc sepia vintage vhs glitch zoom tremblement flamme flammes feu feux artifice neige pluie confettis fumee bulles coeurs etoiles paillettes titre 3d relief particule particules lut'],
    ['effet-audio', 'effet effets audio voix telephone radio robot echo reverberation reverb mégaphone megaphone talkie grave aigue sous eau mur lointaine distorsion disque vinyle 8 bits tremolo chorus envers'],
    ['bruitage', 'bruitage bruitages effet effets sonore sonores son sons applaudissement applaudissements whoosh cloche sonnette'],
    ['police', 'police polices ecriture typographie font contour ombre lueur degrade'],
    ['hesitation', 'hesitation hesitations euh hum heu tics'],
    ['assistant', 'assistant aide manuel mode emploi documentation'],
    ['panneau', 'panneau panneaux fenetre fenetres disposition ecran ecrans deplacer detacher'],
    ['reseaux', 'reseaux reseau social sociaux instagram tiktok shorts reel reels vertical carre extrait'],
    ['youtube', 'youtube chaine mettre ligne envoyer televerser upload'],
    ['modele', 'modele modeles gabarit habillage template'],
    ['projet', 'projet ouvrir sauvegarde version versions recuperer'],
    ['flou', 'flou flouter fond arriere-plan arriere plan decor remplacer'],
    ['multicam', 'multicamera multicam angle angles alterner'],
    ['vitesse', 'vitesse ralenti accelere rapide lent'],
    ['audiodescription', 'audiodescription audiodecrit aveugle aveugles malvoyant malvoyants'],
    ['synchroniser', 'synchroniser synchronisation decalage decale decaler aligner'],
    ['suite', 'suite plante plantage crash coupure reprendre continuer'],
  ];
  const CONCEPT_OF = new Map();
  for (const [name, list] of CONCEPTS) for (const w of list.split(/\s+/)) { const k = stem(strip(w)); if (!CONCEPT_OF.has(k)) CONCEPT_OF.set(k, new Set()); CONCEPT_OF.get(k).add('#' + name); }

  // Tournures courantes ramenées à l'idée qu'elles expriment.
  const PHRASES = [
    [/\b(plus|moins|trop|pas assez) (fort|bas|faible)\b|\bon (l|n)?entend (mal|pas|trop)\b/g, ' volume niveau '],
    [/\bretour en arriere\b|\bme suis trompe|\bj ai fait une (erreur|betise|bourde)/g, ' annuler '],
    [/\bmettre en ligne\b|\bpublier sur youtube\b/g, ' youtube publier '],
    [/\b(a|au|en) (la )?fin\b/g, ' fin '],
    [/\bmise en page\b|\bdisposition\b/g, ' panneau disposition '],
  ];
  function phrases(s) { let x = ' ' + strip(s).replace(/['’]/g, ' ') + ' '; for (const [re, by] of PHRASES) x = x.replace(re, by); return x; }

  function words(s) { return strip(s).replace(/[^a-z0-9#+\- ]+/g, ' ').split(/[\s\-]+/).filter(Boolean); }
  // Jetons d'un texte : racines (hors mots vides) + idées du dictionnaire.
  function tokens(s, keepStop) {
    const out = [];
    for (const w of words(phrases(s))) {
      if (!keepStop && STOP.has(w)) continue;
      const r = stem(w);
      out.push(r);
      const c = CONCEPT_OF.get(r);
      if (c) for (const x of c) out.push(x);
    }
    return out;
  }

  function lev1(a, b) {
    if (Math.abs(a.length - b.length) > 1) return false;
    let i = 0, j = 0, d = 0;
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) { i++; j++; continue; }
      if (++d > 1) return false;
      if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
    }
    return d + (a.length - i) + (b.length - j) <= 1;
  }

  // docs : [{ id, kind: 'manual'|'command', title, text, ... }]
  function build(docs) {
    const index = docs.map((d) => {
      const tt = tokens(d.title), bt = tokens(d.text);
      const tf = new Map();
      for (const t of bt) tf.set(t, (tf.get(t) || 0) + 1);
      for (const t of tt) tf.set(t, (tf.get(t) || 0) + 2.5); // le titre compte davantage
      return { d, tf, len: bt.length + tt.length * 2.5 };
    });
    const df = new Map();
    for (const x of index) for (const t of x.tf.keys()) df.set(t, (df.get(t) || 0) + 1);
    const avg = index.reduce((a, x) => a + x.len, 0) / Math.max(1, index.length);
    const vocab = [...df.keys()].filter((t) => !t.startsWith('#') && t.length >= 4);
    return { index, df, avg, N: index.length, vocab };
  }

  function search(ix, question, opts = {}) {
    let q = tokens(question);
    if (!q.length) q = tokens(question, true);
    const orig = new Set(q);
    // Fautes de frappe : un mot inconnu est rapproché d'un mot connu à une lettre près.
    const extra = [];
    for (const t of q) {
      if (t.startsWith('#') || ix.df.has(t) || CONCEPT_OF.has(t) || t.length < 5) continue;
      const near = ix.vocab.find((v) => lev1(t, v));
      if (near) { extra.push(near); const c = CONCEPT_OF.get(near); if (c) for (const x of c) extra.push(x); }
    }
    q = q.concat(extra);
    const k1 = 1.2, b = 0.4;
    const scored = ix.index.map((x) => {
      let s = 0, hit = 0, own = 0;
      for (const t of new Set(q)) {
        const f = x.tf.get(t);
        if (!f) continue;
        hit++;
        if (orig.has(t)) own++;
        const idf = Math.log(1 + (ix.N - ix.df.get(t) + 0.5) / (ix.df.get(t) + 0.5));
        s += idf * (f * (k1 + 1)) / (f + k1 * (1 - b + b * x.len / ix.avg)) * (t.startsWith('#') ? 0.9 : 1);
      }
      return { doc: x.d, score: s, hit, own };
    }).filter((r) => r.score > 0);
    scored.sort((a, c) => c.score - a.score);
    const best = scored[0] ? scored[0].score : 0;
    const max = opts.max || 8;
    // Sûr seulement si la meilleure réponse contient au moins un mot (ou une idée) de la question
    // elle-même, et pas seulement un mot rapproché d'une faute de frappe.
    const confident = best >= (opts.minScore || 2.2) && !!scored[0] && (scored[0].own > 0 || extra.length === 0);
    return { results: scored.slice(0, max), confident, terms: q };
  }

  // Découpe le manuel (sections déjà construites : { id, title, part, text, html }) en passages :
  // un passage par élément de liste ou paragraphe, rattaché à sa section.
  function manualDocs(sections) {
    const out = [];
    for (const s of sections) {
      const parts = String(s.html || '').split(/<\/li>|<\/p>|<li>|<p>/).map((h) => h.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim()).filter((t) => t.length > 12);
      parts.forEach((t, i) => {
        // Une liste d'exemples de questions (« comment… ? ») répondrait à tout : on la laisse de côté.
        if ((t.match(/«/g) || []).length >= 4 && /\?/.test(t)) return;
        out.push({ id: `${s.id}#${i}`, kind: 'manual', section: s.id, title: `${s.title} (${s.part})`, text: t });
      });
    }
    return out;
  }

  return { build, search, manualDocs, tokens, stem, strip };
})();

if (typeof module !== 'undefined') module.exports = AssistantSearch;
