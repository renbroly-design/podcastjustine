// Bibliothèque de transitions (filtre « xfade » de FFmpeg), classées par familles comme dans
// Premiere Pro, avec un nom clair et une description lue au lecteur d'écran.
/* exported TransitionLib */
'use strict';
const TransitionLib = (() => {
  const F = [
    ['Fondus', [
      ['fade', 'Fondu enchaîné', "l'image se fond doucement dans la suivante"],
      ['fadeblack', 'Fondu au noir', "l'image passe par le noir avant la suivante"],
      ['fadewhite', 'Fondu au blanc', "l'image passe par le blanc avant la suivante"],
      ['fadegrays', 'Fondu en noir et blanc', "l'image perd ses couleurs, puis la suivante apparaît"],
      ['dissolve', 'Dissolution', "l'image se désagrège en petits points"],
      ['distance', 'Fondu par les couleurs', 'les couleurs proches changent en premier'],
    ]],
    ['Balayages', [
      ['wipeleft', 'Balayage vers la gauche', "une ligne traverse l'image de droite à gauche et découvre la suivante"],
      ['wiperight', 'Balayage vers la droite', "une ligne traverse l'image de gauche à droite"],
      ['wipeup', 'Balayage vers le haut', "une ligne remonte et découvre l'image suivante"],
      ['wipedown', 'Balayage vers le bas', "une ligne descend et découvre l'image suivante"],
      ['wipetl', 'Balayage en diagonale vers le haut à gauche', 'la nouvelle image part du coin en bas à droite'],
      ['wipetr', 'Balayage en diagonale vers le haut à droite', 'la nouvelle image part du coin en bas à gauche'],
      ['wipebl', 'Balayage en diagonale vers le bas à gauche', 'la nouvelle image part du coin en haut à droite'],
      ['wipebr', 'Balayage en diagonale vers le bas à droite', 'la nouvelle image part du coin en haut à gauche'],
    ]],
    ['Glissements', [
      ['slideleft', 'Glissement vers la gauche', 'les deux images glissent ensemble vers la gauche'],
      ['slideright', 'Glissement vers la droite', 'les deux images glissent ensemble vers la droite'],
      ['slideup', 'Glissement vers le haut', 'les deux images glissent ensemble vers le haut'],
      ['slidedown', 'Glissement vers le bas', 'les deux images glissent ensemble vers le bas'],
      ['smoothleft', 'Glissement doux vers la gauche', 'la suivante arrive par la droite, avec un bord adouci'],
      ['smoothright', 'Glissement doux vers la droite', 'la suivante arrive par la gauche, avec un bord adouci'],
      ['smoothup', 'Glissement doux vers le haut', 'la suivante arrive par le bas, avec un bord adouci'],
      ['smoothdown', 'Glissement doux vers le bas', 'la suivante arrive par le haut, avec un bord adouci'],
      ['coverleft', 'Recouvrement par la droite', "la nouvelle image glisse par-dessus l'ancienne, de droite à gauche"],
      ['coverright', 'Recouvrement par la gauche', "la nouvelle image glisse par-dessus l'ancienne, de gauche à droite"],
      ['coverup', 'Recouvrement par le bas', "la nouvelle image monte par-dessus l'ancienne"],
      ['coverdown', 'Recouvrement par le haut', "la nouvelle image descend par-dessus l'ancienne"],
      ['revealleft', 'Dévoilement vers la gauche', "l'ancienne image part vers la gauche et dévoile la nouvelle"],
      ['revealright', 'Dévoilement vers la droite', "l'ancienne image part vers la droite et dévoile la nouvelle"],
      ['revealup', 'Dévoilement vers le haut', "l'ancienne image part vers le haut et dévoile la nouvelle"],
      ['revealdown', 'Dévoilement vers le bas', "l'ancienne image part vers le bas et dévoile la nouvelle"],
    ]],
    ['Formes', [
      ['circleopen', 'Cercle qui s’ouvre', "un cercle grandit au centre et découvre l'image suivante"],
      ['circleclose', 'Cercle qui se ferme', "un cercle se referme vers le centre sur l'image suivante"],
      ['circlecrop', 'Iris en cercle', "l'image se ferme en cercle sur du noir, puis la suivante s'ouvre"],
      ['rectcrop', 'Iris en rectangle', "l'image se ferme en rectangle sur du noir, puis la suivante s'ouvre"],
      ['horzopen', 'Rideau horizontal qui s’ouvre', "deux bandes s'écartent vers le haut et le bas"],
      ['horzclose', 'Rideau horizontal qui se ferme', 'deux bandes se rejoignent au milieu'],
      ['vertopen', 'Rideau vertical qui s’ouvre', "deux bandes s'écartent vers la gauche et la droite"],
      ['vertclose', 'Rideau vertical qui se ferme', 'deux bandes se rejoignent au milieu'],
      ['diagtl', 'Diagonale vers le haut à gauche', 'un triangle grandit depuis un coin'],
      ['diagtr', 'Diagonale vers le haut à droite', 'un triangle grandit depuis un coin'],
      ['diagbl', 'Diagonale vers le bas à gauche', 'un triangle grandit depuis un coin'],
      ['diagbr', 'Diagonale vers le bas à droite', 'un triangle grandit depuis un coin'],
    ]],
    ['Volets', [
      ['hlslice', 'Volets vers la gauche', "des lamelles verticales découvrent l'image suivante, de droite à gauche"],
      ['hrslice', 'Volets vers la droite', "des lamelles verticales découvrent l'image suivante, de gauche à droite"],
      ['vuslice', 'Volets vers le haut', "des lamelles horizontales découvrent l'image suivante, du bas vers le haut"],
      ['vdslice', 'Volets vers le bas', "des lamelles horizontales découvrent l'image suivante, du haut vers le bas"],
    ]],
    ['Zoom et mouvement', [
      ['zoomin', 'Zoom avant', "l'image grossit et laisse place à la suivante"],
      ['squeezeh', 'Compression horizontale', "l'image s'écrase de gauche à droite"],
      ['squeezev', 'Compression verticale', "l'image s'écrase de haut en bas"],
      ['radial', 'Rotation radiale', "une aiguille tourne comme sur une horloge et découvre l'image suivante"],
    ]],
    ['Effets', [
      ['pixelize', 'Pixelisation', "l'image se transforme en gros carrés, puis la suivante se précise"],
      ['hblur', 'Flou horizontal', "l'image se brouille horizontalement vers la suivante"],
      ['hlwind', 'Coup de vent vers la gauche', "l'image est balayée par des traînées, vers la gauche"],
      ['hrwind', 'Coup de vent vers la droite', "l'image est balayée par des traînées, vers la droite"],
      ['vuwind', 'Coup de vent vers le haut', "l'image est balayée par des traînées, vers le haut"],
      ['vdwind', 'Coup de vent vers le bas', "l'image est balayée par des traînées, vers le bas"],
    ]],
    ['3D', [
      ['cube3dl', 'Cube 3D vers la gauche', "l'image tourne comme la face d'un cube et la suivante arrive par la droite"],
      ['cube3dr', 'Cube 3D vers la droite', "l'image tourne comme la face d'un cube et la suivante arrive par la gauche"],
      ['flip3d', 'Carte qui se retourne', "l'image se retourne comme une carte et montre la suivante au dos"],
      ['flip3dv', 'Carte qui bascule', "l'image bascule de haut en bas et montre la suivante au dos"],
      ['door3d', 'Porte qui s’ouvre', "l'image s'ouvre comme une porte sur la suivante"],
      ['page3d', 'Page qui se tourne', "l'image se soulève comme une page et découvre la suivante"],
    ]],
  ];
  const families = F.map(([family, list]) => ({ family, items: list.map(([id, name, desc]) => ({ id, name, desc, family })) }));
  const all = families.flatMap((f) => f.items);
  const byId = (id) => all.find((x) => x.id === id) || null;
  const label = (id) => { const t = byId(id); return t ? t.name : id === 'none' ? 'Coupe franche' : id; };
  return { families, all, byId, label };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = { TransitionLib };
