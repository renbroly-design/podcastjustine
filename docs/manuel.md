# Général

## Bienvenue {#bienvenue}
À contre clichés Studio enregistre des podcasts à distance en haute qualité (onglet **Production**), puis permet de les monter, de les exporter et de les publier (onglet **Post-production**). L'app est gratuite, fonctionne sur Mac et sur Windows, et s'utilise entièrement au clavier avec VoiceOver ou NVDA.

- Les fichiers d'origine ne sont jamais modifiés : le montage est gardé dans un projet.
- Tout est facultatif : chaque traitement est une option, et vos derniers choix sont repris.
- Chaque fonction est dans un menu de la barre de menus et dans le menu contextuel (clic droit, touche Menu ou Maj + F10).
- Pour trouver une fonction par son nom : Aide › Rechercher une fonction (Cmd/Ctrl + Maj + F).
- Sur n'importe quel élément ou fenêtre, F1 ouvre ce manuel à la bonne page.

## Chef assistant {#assistant}
- Le bouton **Chef assistant** (logo et nom, en haut de la fenêtre, dans les deux onglets), le menu Aide ou Cmd/Ctrl + Maj + A ouvrent une petite fenêtre de discussion.
- Posez votre question en français courant, avec vos mots : « comment enlever un bout ? », « raccourci pour la voix off », « je me suis trompé », « faire un short pour TikTok »… puis Entrée.
- La réponse montre la partie du manuel qui correspond et les fonctions avec leur raccourci (touches de votre ordinateur, Mac ou Windows). Boutons : « Ouvrir le manuel » à la bonne page, « Lancer » pour utiliser la fonction tout de suite.
- Tout se passe sur l'ordinateur, sans Internet, instantanément. Le Chef assistant n'invente rien : il ne répond qu'avec ce qui est dans le manuel. S'il n'est pas sûr, il le dit et propose ce qui s'en approche le plus.
- Maj + Tab depuis la question : relire la réponse et ses boutons. « Effacer la discussion » pour repartir de zéro.

## Aide et raccourcis {#aide}
- **Rechercher une fonction** (Ctrl/Cmd + Maj + F) : tapez quelques lettres (par exemple « sous-titres », « flou », « couper ») ; la liste ne garde que les fonctions correspondantes, avec leur raccourci. Entrée lance la fonction choisie.
- **F1** : aide sur l'élément ou la fenêtre où vous êtes.
[Windows] - **Manuel** (Aide › Manuel d'utilisation) : sommaire, titres pour naviguer (touche H avec NVDA) et recherche dans tout le manuel.
[Mac] - **Manuel** (Aide › Manuel d'utilisation) : sommaire, titres pour naviguer (VO + Cmd + H avec VoiceOver) et recherche dans tout le manuel.
- **Raccourcis clavier** : Aide › Liste des raccourcis clavier (adaptée à votre ordinateur, Mac ou Windows, comme ce manuel). Pour les changer : Aide › Personnaliser les raccourcis. Choisissez la fonction, « Modifier », puis appuyez sur la nouvelle combinaison (Échap pour annuler). Si elle est déjà prise, l'autre fonction perd la sienne (c'est annoncé). « Remettre celui d'origine » et « Tout remettre d'origine » sont disponibles. Les touches de déplacement dans les timelines (flèches, Début, Fin, Espace, Page précédente et suivante) ne changent pas.
- **Nouveautés** : affichées une seule fois après une grosse mise à jour ; relisibles par Aide › Nouveautés.

# Production

## Installer le service (une seule fois) {#installation}
La mise en relation avec les invités passe par un petit service gratuit chez Cloudflare (offre gratuite, sans carte bancaire), installé par l'app. Au premier lancement, indiquez votre prénom, l'identifiant du compte Cloudflare (Account ID) et un jeton d'installation, puis « Installer le service ». Ne donnez jamais ces jetons à personne et ne les envoyez pas dans une conversation ou une capture d'écran.

- Relais de secours (facultatif) : si la connexion directe avec un invité échoue (réseau d'entreprise, box stricte), l'app passe par un relais. ExpressTURN est recommandé (gratuit, 1 000 Go par mois, sans carte bancaire) ; Cloudflare TURN est possible mais demande une carte bancaire.
- Pour changer ces réglages plus tard : Réglages › Reconfigurer le service Cloudflare (Ctrl/Cmd + virgule).

## Inviter des personnes {#invitation}
- Le **lien d'invitation** est affiché en haut. « Copier le lien » (Ctrl/Cmd + Maj + C) puis envoyez-le par message ou courriel. Les invités n'ont ni compte ni logiciel à installer : le lien s'ouvre dans leur navigateur (ordinateur, iPhone ou Android).
- « Générer un nouveau lien » (Ctrl/Cmd + Maj + L) ferme l'ancien lien et efface les messages.
- Jusqu'à 4 personnes, vous comprise. Chaque invité indique son prénom, qui sert à nommer ses fichiers.
- La liste **Participants** montre qui est connecté et si son micro est ouvert. Vous pouvez couper le micro d'un invité et lui demander de le réactiver. « Copier le diagnostic de connexion » aide en cas de souci.
- **Messages** : fil de discussion avec les invités (Ctrl/Cmd + Maj + T pour aller au champ de message). Les invités peuvent vous envoyer leur diagnostic de connexion.
- Ctrl/Cmd + Maj + E annonce l'état complet : service, invités, enregistrement.
- **Retirer un invité** : dans Participants, bouton « Retirer … du canal ». Deux choix : le retirer (il peut revenir avec le lien) ou le retirer et l'empêcher de revenir (le lien ne fonctionne plus depuis son navigateur). Sa piste déjà enregistrée est conservée.
- **Verrouiller le canal** (bouton dans Participants, ou Ctrl/Cmd + Maj + K) : plus personne d'autre ne peut entrer ; les invités présents peuvent se reconnecter s'ils sont coupés. Même bouton pour déverrouiller. Option dans Réglages : verrouiller automatiquement au début de l'enregistrement. Pour une sécurité totale, générez un nouveau lien.

## Enregistrer {#enregistrer}
- « Démarrer l'enregistrement » (Ctrl/Cmd + Maj + R) ; même raccourci pour arrêter. « Mettre en pause » (Ctrl/Cmd + Maj + P) : les passages en pause sont retirés de toutes les pistes, qui restent alignées.
- Tout est enregistré sur votre ordinateur : votre micro en WAV 48 kHz 24 bits, chaque invité dans sa propre piste WAV (son reçu en très haute qualité), et les vidéos (un fichier par personne, une mosaïque et un « plan de l'orateur »).
- Chaque piste existe en deux versions : **brute** (intacte) et **filtrée** (bruits de fond retirés, volume égalisé, crêtes limitées). Les versions filtrées sont créées à l'arrêt.
- Pendant la séance, l'écoute est filtrée (anti-bruit, anti-écho, volume égalisé). « Volume de sortie » ne règle que votre écoute.
- Sécurité : tout est écrit sur le disque au fur et à mesure. Si l'app ou l'ordinateur s'arrête brutalement, la séance est réparée automatiquement à la réouverture. L'écran ne se met pas en veille pendant l'enregistrement.
- « Ouvrir le dossier des enregistrements » (Ctrl/Cmd + Maj + O). Un dossier par séance, par exemple « 2026-12-03_14h30_AContreCliches », avec un journal.

## Son, image et réglages {#reglages}
- **Son et image** : volume de sortie, couper votre micro (Ctrl/Cmd + Maj + M), choix du micro, de la sortie audio et de votre caméra (pour la mosaïque).
- **Réglages** : votre prénom (nom de votre piste), dossier des enregistrements, thème (automatique, clair, sombre), reconfiguration du service, raccourcis clavier.
- Aide › Rechercher les mises à jour : l'app vérifie s'il existe une version plus récente et propose de l'installer.

# Post-production
## Accéder à la post-production {#post-acces}

- Onglets « Production » et « Post-production » en haut de la fenêtre.
- Ou menu Affichage, ou Cmd/Ctrl + 2 (Cmd/Ctrl + 1 pour revenir).

## Ouvrir un montage {#post-ouvrir}

- « Séances récentes » : un bouton par séance du dossier des enregistrements.
- « Ouvrir une séance enregistrée… » (Cmd/Ctrl + O) : choisir le dossier d'une séance.
- « Ouvrir des fichiers audio ou vidéo… » : n'importe quel format (WAV, MP3, M4A, FLAC, OGG, Opus, AIFF… et MP4, MOV, MKV, WebM, AVI, vidéos d'iPhone…).
- « Ajouter des fichiers audio ou vidéo » : pour compléter un projet ouvert.
- « Ajouter une séance ou des fichiers à la suite… » (Cmd/Ctrl + Maj + I, menu Fichier) : après un arrêt (plantage, coupure), la suite de l'enregistrement est ajoutée à la fin des timelines, à la tête de lecture ou au début. Choisissez la nouvelle séance ou les fichiers : chacun est rattaché à la timeline de la bonne personne d'après le prénom dans son nom (versions brute et filtrée, vidéo). Une liste permet de vérifier et de changer avant de valider (timeline, nouvelle timeline, ou ignorer). Les autres timelines reçoivent un silence (ou une image noire) de même durée : tout reste synchronisé. Les fichiers d'origine ne sont pas modifiés ; Annuler retire tout en une fois.
- « Projets récents » : reprendre un montage là où il était.
- Les pistes s'analysent (environ 15 à 20 secondes par piste pour 2 h), puis c'est gardé.

## Exporter le projet complet {#post-projet-complet}
Pour continuer le montage sur un autre ordinateur (Mac ou Windows) : Fichier › « Post-production : exporter le projet complet (pour un autre ordinateur) » (aussi au clic droit).

- Choisissez le dossier de destination (clé USB, disque externe…) ; le nombre de fichiers et la taille sont indiqués avant de commencer, et la place disponible est vérifiée.
- Le dossier créé (« … (projet complet) ») contient le montage, son historique (Annuler fonctionne toujours), les pistes et vidéos utilisées, les génériques, images, transcriptions… Les fichiers déjà exportés sont inclus si vous cochez la case.
- Sur l'autre ordinateur : Post-production › Ouvrir un projet, puis « Post-production/projet.json » dans ce dossier. Les aperçus sont recréés automatiquement.
- Rien n'est déplacé ni modifié chez vous ; un nouvel export crée un nouveau dossier sans rien écraser.

## La fenêtre : panneaux et boutons {#post-fenetre}

- Quatre panneaux : BARRE DE LECTURE (une ligne fine), TIMELINES, APERÇU VIDÉO, EXPORTS.
- Boutons en ICÔNES : leur nom complet et leur raccourci sont lus par VoiceOver et NVDA, et apparaissent en info-bulle au survol de la souris ou au passage du clavier. Affichage › « boutons en icônes seules ou icônes et texte » (choix retenu).
- Masquer ou afficher la barre de lecture : Affichage (Cmd/Ctrl + Alt + J) ; les raccourcis restent actifs.
- DÉPLACER un panneau : le glisser par sa poignée (à gauche de son titre) sur un bord d'un autre panneau, ou au centre pour échanger les places ; ou bouton « ⋮ Disposition » du panneau (aussi au clavier) : placer à gauche, à droite, en haut, en bas, détacher, masquer.
- REDIMENSIONNER : glisser la séparation entre deux panneaux, ou la sélectionner avec Tab et utiliser les flèches (Maj : plus vite).
- PLUSIEURS ÉCRANS : « Détacher dans une fenêtre » place le panneau sur l'autre écran. La disposition est retenue à part pour un écran et pour plusieurs écrans, et reprise automatiquement selon les écrans branchés. Si un écran manque (au démarrage ou en cours de travail), les panneaux reviennent dans la fenêtre principale, sans fenêtre perdue hors de l'écran, et c'est annoncé. Fermer une fenêtre détachée remet son panneau.
- Menu Fenêtre : F6 / Maj + F6 (panneau suivant / précédent), « Aller au panneau », « Détacher un panneau », « Rattacher tous les panneaux », dispositions toutes prêtes (montage, son, vidéo) et « Revenir à la disposition d'origine ».
- Réglages (annonces, pas des flèches, hauteur, sons, magnétisme…) : Affichage › « Post-production : réglages… » (Cmd/Ctrl + Alt + virgule).

## Montage par le texte {#post-texte-montage}
Option (menu Texte, menu contextuel ou réglages de la post-production) : activée, elle affiche le panneau « Montage par le texte » dès qu'une transcription existe (menu Texte › Transcrire).

- Le panneau contient le texte de l'épisode dans l'ordre du montage, une ligne par prise de parole (« Justine (00:01:23) : … »). Cmd/Ctrl + Alt + K pour y aller ; F6 aussi.
- On s'y déplace comme dans un texte (flèches, mot par mot, ligne par ligne) : la tête de lecture suit le curseur.
- Sélectionner des mots (Maj + flèches, ou à la souris) puis **Suppr** : ils sont coupés sur toutes les pistes, son et image, exactement comme une coupe sur la timeline générale. Le texte se met à jour ; Annuler remet tout.
- Espace : écouter la sélection (ou depuis le curseur). Entrée : aller à ce moment dans la timeline générale (avec la sélection).
- « Couper toutes les hésitations » (euh, hum… ; menu Texte ou icône du panneau) : une seule action, annulable. Une hésitation pendant laquelle quelqu'un d'autre parle n'est pas coupée. Pour que les hésitations soient écrites, transcrivez avec « Écrire aussi les hésitations ».
- EXTRAIT POUR LES RÉSEAUX (Cmd/Ctrl + Alt + X, icône du panneau ou menu Texte) : sélectionnez une phrase forte (dans le texte ou sur une timeline) : l'export vidéo s'ouvre déjà réglé pour un extrait vertical 9:16 sous-titré, cadré sur la personne (Instagram, TikTok, YouTube Shorts). Tout reste modifiable (carré, horizontal…). Sans vidéo dans le projet, l'extrait est exporté en son.
- Toutes les coupes faites par le texte apparaissent dans la Liste des modifications.

## Modèles d'épisode {#post-modeles}
- Fichier › « Modèles d'épisode… » (ou menu contextuel de la timeline générale) : un modèle garde votre habillage habituel : génériques et fichiers du début et de la fin (insérés ou superposés, avec leurs fondus, volume, traitements), logo, transitions et fondus de la vidéo, réglages d'export son et vidéo.
- Préparez un épisode complet, puis « Enregistrer le projet ouvert comme modèle » (nom au choix, éléments à garder au choix). Les fichiers sont copiés dans l'app : ils restent disponibles pour tous les épisodes.
- « Appliquer au projet ouvert » : tout est ajouté en une seule étape (Annuler retire tout le modèle).
- « Appliquer automatiquement ce modèle à chaque nouvelle séance » : à l'ouverture d'une nouvelle séance, le modèle est appliqué tout seul (c'est annoncé ; Annuler le retire).

## Les timelines {#post-timelines}

- En haut : la TIMELINE GÉNÉRALE (toutes les pistes incluses). En dessous : les vidéos, puis une piste audio par personne.
- Le nom indique la version utilisée : « Justine — version filtrée » ou « — version brute ».
- Tab ou flèches haut et bas pour passer de l'une à l'autre (NVDA passe en mode formulaire).
- Au-dessus de chaque piste, en icônes : Inclure, forme d'onde ou spectrogramme, version, niveau (export), traitements, zoom, hauteur, Options (tout est aussi dans le menu contextuel).
- Une RÈGLE GRADUÉE en bas de chaque timeline donne le temps ; elle suit le zoom et le défilement.
- HAUTEUR propre à chaque timeline : icônes de hauteur ou Alt + flèche bas / haut (indépendant du zoom, retenu). « Ajuster toutes les timelines à la fenêtre » (Cmd/Ctrl + Alt + 0) : toutes visibles sans faire défiler. « Timelines compactes » (Affichage) : le nom dans une colonne étroite à gauche.
- MODIFICATIONS VISIBLES : jonctions des coupes (triangle rouge) et blocs d'insertion (orange, avec le nom ; plein sur les timelines qui reçoivent le fichier, plus pâle sur les autres, qui sont en silence) sur toutes les timelines.
- « Liste des modifications » (Cmd/Ctrl + Alt + Maj + L, menu Édition) : coupes, insertions, superpositions et silences dans l'ordre. Entrée : y aller ; Suppr : retirer cette modification seulement (Annuler la remet).

## Clavier dans une timeline {#post-clavier}
Raccourcis d'origine ; ceux des lettres et des menus peuvent être changés (Aide › Personnaliser les raccourcis).
[Windows] Version Windows de ce manuel : les raccourcis utilisent Ctrl et Alt.
[Mac] Version Mac de ce manuel : les raccourcis utilisent Cmd et Option. Sur un clavier de Mac sans touches Début, Fin, Page précédente, Page suivante et Suppr : Début = Fn + flèche gauche, Fin = Fn + flèche droite, Page précédente = Fn + flèche haut, Page suivante = Fn + flèche bas, Suppr = Retour arrière (ou Fn + Retour arrière). Menu contextuel : Ctrl-clic, ou VO + Maj + M avec VoiceOver.

- **Espace ou Entrée** : Lire / pause (la sélection si elle existe, sinon depuis la tête)
- **J / K / L** : Lecture arrière / pause / lecture avant (appuyer encore : plus vite)
- **Flèches gauche, droite** : Déplacer la tête de lecture (1 s par défaut, réglable à 0,5, 1, 2 ou 5 s ; avec Alt : 0,1 s ; avec Cmd/Ctrl : 10 s)
- **Maj + flèches** : Sélectionner
- **Début / Fin** : Début / fin du montage (avec Maj : sélectionner jusque-là)
- **A / B / Échap** : Tout sélectionner / entre deux marqueurs / effacer la sélection
- **M / Maj + M** : Marqueur de montage / chapitre (avec un titre)
- **Page précédente / suivante** : Marqueur précédent / suivant
- **Maj + X** : Supprimer le marqueur le plus proche
- **[ / ]** : Modification précédente / suivante (coupe, insertion…), annoncée
- **Alt + flèche bas / haut** : Agrandir / réduire la hauteur de cette timeline
- **F6 / Maj + F6** : Panneau suivant / précédent
- **S / Maj + S** : Silence / ambiance de la pièce sur la sélection (ne décale rien)
- **R** : Rétablir le son de la sélection
- **Suppr** : Timeline générale : COUPER sur toutes les pistes ; piste : silence
- **+ / − / 0** : Zoom avant / arrière / tout afficher (avec Alt : toutes les timelines)
- **V / I / P** : Forme d'onde ou spectrogramme / exclure la piste / annoncer la position
- **Touche Menu ou Maj + F10** : Menu contextuel avec toutes les options (aussi clic droit)
- **Cmd/Ctrl + Z** : Annuler (le nom de l'action est dans le menu Édition)
[Mac] - **Cmd + Maj + Z** : Rétablir
[Windows] - **Ctrl + Y** : Rétablir
- **Cmd/Ctrl + S** : Enregistrer ; Cmd/Ctrl + Maj + S : nouvelle version
- **C** : Écouter sans les traitements (avant) / avec (après)
- **Cmd/Ctrl + I** : Insérer un fichier (générique, jingle, musique)
- **Cmd/Ctrl + Alt + R** : Enregistrer une voix off
- **Cmd/Ctrl + E** : Exporter le son
- **Cmd/Ctrl + Alt + E** : Exporter une vidéo

## La vidéo dans le montage {#post-video}

- Les vidéos de la séance (plan de l'orateur, mosaïque, vidéo de chaque personne) sont ajoutées automatiquement au projet, y compris dans un projet déjà commencé.
- La première fois, chaque vidéo est préparée (aperçu allégé, vignettes, son) : cela prend quelques minutes par heure de vidéo, une seule fois. Le montage audio reste utilisable pendant ce temps.
- Timeline vidéo en DOUBLE BLOC : les images en haut, le son en dessous (forme d'onde ou spectrogramme). Une coupe agit sur les deux ; un silence ne touche que le son.
- « Son de la vidéo dans la timeline générale » : décoché par défaut pour les vidéos de la séance (leur son double les voix déjà enregistrées à part) ; coché pour une vidéo importée (c'est souvent son seul son). Disponible aussi dans le menu contextuel.
- APERÇU VIDÉO : le panneau « Aperçu vidéo » affiche l'image de la vidéo choisie ; elle suit la tête de lecture et les coupes. Icône « Voir dans l'aperçu » sur chaque vidéo.
- EXPORTER UNE VIDÉO : Cmd/Ctrl + Alt + E, menu Fichier, ou menu contextuel d'une vidéo. Choix : . la vidéo, tout le montage ou la sélection ; . le son : son d'origine, piste fusionnée à la place, mélange des deux, ou aucun son (avec voies, volume final −14 LUFS pour YouTube et fondus) ; . le format : MP4 H.264 (YouTube, partout), MP4 H.265 (plus léger), MOV (Final Cut, iMovie), WebM ; la résolution (d'origine, 1080p, 720p, 480p) et la qualité ; . « Utiliser la puce vidéo » : bien plus rapide (puce Apple, carte NVIDIA, Intel ou AMD) ; si elle refuse, l'app recommence toute seule avec l'encodage classique ; . le titre, les chapitres dans la vidéo et la liste des chapitres pour YouTube. La vidéo d'origine est utilisée en pleine qualité (l'aperçu n'est qu'une copie allégée).
- Pour simplement CONVERTIR une vidéo MKV de la séance en MP4 : exporter cette vidéo sans aucune coupe, avec son son d'origine.

## Insérer, génériques, voix off {#post-inserer}

INSÉRER UN FICHIER (icône de la barre de lecture, Cmd/Ctrl + I, menu Fichier) :
- n'importe quel son ou vidéo (copié dans le projet, l'original ne bouge pas) ;
- OÙ : au début, à la tête de lecture, ou à la fin ;
- COMMENT : . « Insérer » : tout ce qui suit est décalé, sur TOUTES les pistes (générique, jingle) ; . « Superposer » : ajouté par-dessus, rien ne bouge (musique de fond) ;
- TIMELINES QUI REÇOIVENT le fichier inséré (mode Insérer) : depuis la timeline générale, toutes les timelines incluses sont cochées ; décochez celles qui n'en veulent pas. Une timeline VIDÉO reçoit l'image et le son du générique ; une timeline AUDIO seulement le son (l'image est retirée automatiquement). Dans l'export « pistes séparées », chaque piste contient le générique qu'elle a reçu. Tout reste aligné et s'annule en une fois ;
- fondus d'entrée et de sortie, et « fondu enchaîné avec le montage » (le générique et la suite se chevauchent en douceur ; « Aucun » par défaut, le résumé prévient du chevauchement) ;
- « Baisser ce son quand quelqu'un parle » : la musique baisse automatiquement sous les voix (−6 à −24 dB) ;
- pour un SON inséré, l'image dans une vidéo exportée : noir, une couleur ou une image (logo) ;
- « Ajouter à la bibliothèque de génériques » avec ces réglages.
- « Au début » et « À la fin » proposent « Insérer » ; choisir un générique de la bibliothèque reprend ses réglages et annonce si « Comment » change. Le résumé, lu avant de valider, dit si le fichier sera placé AVANT (la suite est décalée) ou PAR-DESSUS (rien n'est décalé).
- Une vidéo enregistrée avec l'app (onglet Production) s'insère avec sa vraie durée ; si un fichier n'a pas de durée lisible, rien n'est inséré (message clair). Pendant la préparation d'une longue vidéo insérée, l'app annonce « en préparation », puis « prêt ».
Chaque fichier inséré a sa propre timeline (« — inséré » ou « — superposé »). Menu contextuel :
réglages de l'insertion, baisser quand on parle, déplacer à la tête de lecture (superposé),
« Déplacer ce passage » (tout au début, à la fin, à la tête de lecture, juste avant ou juste après un autre passage inséré : pour mettre l'intro avant ou après le générique), « Passer en superposé » ou « Passer en inséré » (sans le supprimer),
supprimer (pour une insertion, la suite revient en place).

AJOUTER DES FICHIERS (menu Fichier) : l'app demande d'abord ce que c'est. « Une vidéo ou un son à placer dans le montage (intro, générique, jingle…) » ouvre « Insérer un fichier ». « Un enregistrement de cette séance » (autre micro, autre caméra) l'ajoute comme une piste de plus, qui démarre avec les autres et reçoit les mêmes coupes.
Sur une piste ajoutée ainsi par erreur : menu contextuel › « Transformer en passage inséré » (au début, à la tête de lecture, à la fin). « Retirer … du projet » enlève une piste du montage (le fichier reste sur le disque ; Annuler la remet).

BIBLIOTHÈQUE DE GÉNÉRIQUES (menu Fichier ou menu contextuel) : vos génériques et jingles, gardés dans
l'app pour tous les épisodes, chacun avec ses réglages. Un clic : « Insérer au début », « à la
tête de lecture » ou « à la fin ». Pour chacun : « Comment l'insérer » (Insérer : placé avant, décale la suite ; Superposer : par-dessus), « Autres réglages… » pour changer une fois, « Modifier dans le Studio de générique » (génériques créés dans le studio), « Retirer ». « Créer un générique dans le Studio… » ouvre le Studio de générique.

VOIX OFF (icône micro de la barre de lecture, Cmd/Ctrl + Alt + R) : choix du micro,
superposer ou insérer à la tête de lecture, écoute du montage pendant l'enregistrement (au
casque), version filtrée (anti-bruit, volume) créée automatiquement. « Commencer », puis
« Arrêter et placer la voix off ».

## Bibliothèque de transitions {#transitions}
Menu Effets › Transitions › « Bibliothèque de transitions… » (Cmd/Ctrl + Alt + Maj + T), aussi dans le menu Vidéo et le menu contextuel › Effets. Les transitions, les effets vidéo et les effets audio sont trois bibliothèques bien séparées.
- Une soixantaine de transitions classées par familles, comme dans Premiere Pro : fondus (enchaîné, au noir, au blanc, en noir et blanc, dissolution), balayages, glissements, recouvrements et dévoilements, formes (cercle, iris, rideaux, diagonales), volets, zoom et mouvement, effets (pixelisation, flou, coups de vent), et 3D (cube vers la gauche ou la droite, carte qui se retourne, carte qui bascule, porte qui s'ouvre, page qui se tourne). Chacune a un nom clair et une description lue par le lecteur d'écran ; seules celles que l'ordinateur sait faire sont proposées.
- Aperçu animé de la transition choisie (deux images de test A et B), et « Aperçu sur la vraie jonction » (avec les effets).
- Durée : 0,25 à 2 secondes. La durée du son ne change jamais.
- Où : à la jonction la plus proche de la tête de lecture, aux jonctions de la sélection, à toutes les coupes, autour de tous les passages insérés (génériques, photos), ou partout (transition par défaut du projet). Une transition propre à une jonction l'emporte sur celle par défaut. « Retirer (coupe franche) à cet endroit ».
- Option « Petit fondu du son sur les coupes concernées » : évite un « clic » à la coupe.
- Favorites (étoile) et récentes en haut de la liste. Les modèles d'épisode reprennent la transition par défaut.
- Si un morceau entre deux jonctions est plus court que la transition, celle-ci est sautée (coupe franche).

## Bibliothèque d'effets vidéo {#effets-video}
Menu Effets › Effets vidéo › « Bibliothèque d'effets vidéo… » (Cmd/Ctrl + Alt + Maj + V), menu contextuel › Effets. Comme dans After Effects, avec des noms clairs et une description de chaque effet lue par le lecteur d'écran. Seuls les effets que l'ordinateur sait faire sont proposés.
- Familles : couleur et étalonnage (look cinéma, teal & orange, chaud, froid, vintage, sépia, noir et blanc, bichromie, luminosité/contraste/saturation, développement croisé, couleurs délavées, négatif, LUT .cube importée) ; stylisation (grain, vignette, VHS, glitch, aberration chromatique, pixelisation, postérisation, dessin animé, croquis, miroir) ; flou et netteté (flou, flou de mouvement, netteté, peau adoucie, rêve) ; mouvement de caméra (zoom avant ou arrière lent, coup de zoom, tremblement, légère rotation, miroir, à l'envers) ; lumière (lueur, flash blanc, fuites de lumière, surexposition, nuit) ; temps (arrêt sur image, lecture à l'envers, traînées, saccades) ; cadre (bandes cinéma, bordure, cadre flottant, photo instantanée) ; 3D (inclinaison vers la gauche ou la droite, bascule vers l'arrière, rotation complète, carte flottante, avec la vidéo floutée ou du noir derrière).
- Éléments animés : flammes, feux d'artifice, étincelles, confettis, neige, pluie, fumée, bulles, cœurs, étoiles, paillettes (où, densité, taille, vitesse, couleur). Titre en 3D : texte en relief éclairé (police, couleurs de face et du relief, épaisseur, taille, position) qui arrive en tournant, de loin, en se redressant, se balance ou tourne. Ils sont dessinés par l'app sur fond transparent : aperçu animé directement dans la fenêtre ; en les appliquant, l'app prépare leur vidéo (annoncé en pourcentage), rangée dans « effets » du projet.
- Recherche (« zoom », « 3D », « flammes »…), favoris (étoile) et récents en haut. Dans la liste : Entrée = appliquer.
- Réglages propres à l'effet (curseurs lus avec leur valeur, listes, couleurs), préréglages enregistrés et rechargés, intensité (20 à 100 %), apparition et disparition progressives.
- Sur quoi : toute l'image, seulement la personne, ou seulement le fond (détourage par l'IA sur l'ordinateur, préparé à l'aperçu ou à l'export). Éléments animés : « Derrière la personne » (la neige ou les feux d'artifice passent derrière elle).
- Où : sur la sélection, à la tête de lecture pendant 2 à 30 secondes, sur le passage inséré le plus proche (générique, intro, photos) ou sur tout le montage.
- « Aperçu sur la vraie vidéo » : 3 secondes à la tête de lecture, avec les autres effets. « Aperçu avec les effets » (menu Vidéo) montre tout le montage.
- « Effets vidéo déjà posés » : dans l'ordre où ils s'appliquent ; Aller à (Entrée), Modifier (les réglages reviennent dans la fenêtre, « au même endroit » ; puis « Appliquer l'effet »), Monter et Descendre (ordre), Activer ou désactiver sans retirer, Retirer (Suppr). Tout est annulable.
- Les effets restent à leur place quand on insère un passage avant eux. Le son n'est jamais modifié ici.

## Bibliothèque d'effets audio {#effets-audio}
Menu Effets › Effets audio › « Bibliothèque d'effets audio… » (Cmd/Ctrl + Alt + Maj + A), menu contextuel › Effets, ou menu contextuel d'une piste › « Effet audio sur… ». Séparée du filtre anti-bruit et des traitements de la voix.
- Voix : téléphone, vieille radio, talkie-walkie, mégaphone, robot, voix plus grave ou plus aiguë (le rythme ne change pas). Espace : écho, réverbération (petite pièce, grande salle, cathédrale), sous l'eau, à travers un mur, voix lointaine. Style : distorsion, vieux disque, jeu vidéo 8 bits, trémolo, chorus, son à l'envers (20 secondes au plus).
- Les effets qui saturent gardent le même volume que la voix d'origine ; les échos et réverbérations continuent un peu après la zone, comme dans une vraie pièce.
- Sur quelle piste : une personne, un bruitage ou une musique, ou toutes les pistes entendues. Où : sélection, tête de lecture pendant 2 à 30 secondes, ou toute la piste. Intensité (mélange avec le son d'origine), fondus d'entrée et de sortie de l'effet, réglages propres (délai et répétitions de l'écho, demi-tons…), préréglages.
- « Écouter » (Espace dans la liste) : 5 secondes à la tête de lecture, avec l'effet ; appuyer de nouveau arrête. Les effets s'entendent ensuite à la lecture et dans tous les exports.
- « Effets audio déjà posés » : Aller à, Modifier, Monter, Descendre, Activer ou désactiver, Retirer. Tout est annulable.
- Le ralenti ou l'accéléré du son ne sont pas proposés ici : ils décaleraient tout le reste du montage (voir « Ralenti ou accéléré sur la sélection » pour l'image).

## Insérer des photos {#photos}
Menu Vidéo › « Insérer des photos… » (Cmd/Ctrl + Alt + I), menu contextuel.
- « Ajouter des photos » (plusieurs d'un coup), dans l'ordre voulu (boutons Monter et Descendre), chacune avec une description (pour l'audiodescription ; elle figure aussi dans le texte de l'épisode exporté) et une légende facultative à l'écran.
- Comment : « Insérer » = diaporama placé dans le montage (la suite est décalée), silencieux ou avec une musique, sur les timelines choisies ; « Superposer » = par-dessus la vidéo pendant qu'on parle (le son continue), plein écran ou dans un coin.
- Où : au début, à la tête de lecture ou à la fin. Durée de chaque photo (2 à 10 s, retenue).
- Cadrage : remplir l'écran, ou photo entière sur fond flouté (photos en hauteur). Mouvement (diaporama) : fixe, zoom avant ou arrière lent, alterné, glissement doux. Transition entre les photos.
- Tout est annulable et visible dans la Liste des modifications.

## Bibliothèque de bruitages {#bruitages}
Menu Vidéo › « Bibliothèque de bruitages… » (Cmd/Ctrl + Alt + U), menu contextuel.
- Des sons libres (CC0, domaine public) de BigSoundBank (Joseph Sardin) sont livrés avec l'app : sans Internet, sans compte, sans crédit obligatoire.
- Recherche en français ou en anglais (« applaudissements », « porte », « whoosh »…), catégories, favoris (étoile). Dans la liste : Espace = écouter, Entrée = insérer.
- « Télécharger plus de sons » : d'autres sons libres de la catégorie choisie, depuis l'app, sans compte (Internet nécessaire). « Importer mes sons » : vos sons libres de droits (Mixkit, Pixabay…) dans « Mes sons ».
- Placement, toujours par-dessus (rien n'est décalé) : à la tête de lecture (durée naturelle), sur la sélection (répété ou raccourci pour la remplir), ou au début de la sélection. Volume, fondus, « Baisser le bruitage quand quelqu'un parle ». Inclus dans les exports son et vidéo.
- Option « Proposer “Sons additionnels : Joseph Sardin – BigSoundBank.com” dans la description YouTube » (facultatif).

## Studio de miniature {#studio-miniature}
Menu Vidéo › « Studio de miniature… » (Cmd/Ctrl + Alt + N).
- Réseau : YouTube (16:9), YouTube Shorts (9:16), podcast YouTube (carré), TikTok (couverture 9:16), Instagram Reels (9:16). Une création, tous les formats : chaque élément garde sa place relative ; un format modifié garde ses propres réglages.
- Zones de la plateforme affichées (jaune : recadrée, rouge : masquée, par exemple la durée sur YouTube) ; un texte qui y entre est signalé.
- Éléments : textes (police libre incluse, taille, gras, italique, couleur, dégradé, contour simple ou double, ombre, lueur, mot mis en valeur d'une autre couleur, bandeau derrière), photos, logo et images (recadrage, forme, bordure, ombre, contour façon autocollant, miroir, retouches, « Détourer la personne »), formes (rectangle, cercle, cercle d'attention, flèche), émojis.
- Fond : couleur, dégradé, image choisie, ou image de la vidéo à la tête de lecture (avec vos effets) ; bouton « Personne de la vidéo détourée » (IA sur l'ordinateur) ; retouches du fond (luminosité, contraste, couleurs, flou, bords assombris).
- Liste des éléments (du premier plan à l'arrière-plan) et formulaire de réglages de l'élément choisi. Zone de dessin : clic pour choisir, glisser pour déplacer (aimanté au centre et aux autres éléments), carré bleu pour la taille ; au clavier, flèches pour déplacer (Maj : plus vite), Alt + flèches pour la taille, Suppr pour retirer, Cmd/Ctrl + Z pour annuler. Aligner, avancer ou reculer d'un plan, grouper, verrouiller, masquer, dupliquer.
- Aperçu comme sur la plateforme (en petit, fond clair et sombre, avec la durée) et contrôle de lisibilité (contraste et zones), lu à chaque modification.
- 3 versions à comparer (A, B, C) pour le test de miniatures de YouTube Studio ; charte du podcast (couleurs, police, logo) enregistrée une fois et appliquée partout ; modèles de miniature.
- « Exporter pour ce réseau », « Exporter pour tous les réseaux » (JPG sous la limite de chaque réseau, dans « Exports »), « Utiliser pour YouTube » (proposée dans « Publier sur YouTube »). « Miniature YouTube rapide » reste disponible.

## Studio de générique {#studio-generique}
Menu Vidéo › « Studio de générique… » (Cmd/Ctrl + Alt + G), ou bibliothèque de génériques › « Créer un générique dans le Studio… ». Une fenêtre séparée du Studio de miniature, avec les mêmes outils.
- Durée, format (horizontal 16:9 ou vertical 9:16), nom dans la bibliothèque.
- Fond : couleur, dégradé, image, ou extrait de l'épisode à la tête de lecture (flouté ou net).
- Chaque élément a un moment d'apparition et de disparition et une animation d'entrée (fondu, glissement, zoom, rebond, mot par mot) et de sortie. « Générique qui défile » : une ligne par mention, « # » devant pour un titre.
- Musique (fondus d'entrée et de sortie, « Durée du générique = durée de la musique ») et bruitages de la bibliothèque placés au moment affiché (curseur « Moment affiché »).
- « Aperçu animé » (sans le son), puis « Enregistrer dans la bibliothèque de génériques » : la vidéo se dessine en temps réel, puis la musique et les bruitages sont ajoutés. Le générique se rouvre ensuite depuis la bibliothèque (« Modifier dans le Studio de générique »).

## Synchroniser, traiter, comparer {#post-traiter}

- SYNCHRONISER OU DÉCALER (menu contextuel d'une piste, ou menu Édition) : l'app cale automatiquement un enregistrement fait à part (téléphone d'un invité…) ou une vidéo décalée de son son, sur la timeline générale ou sur une piste choisie (précision d'environ 5 ms). Elle prévient si le résultat est incertain. On peut aussi entrer un décalage à la main.
- TRAITEMENTS DE LA PISTE (icône « Traitements » de chaque piste, ou menu contextuel) : voix plus chaude, plus claire ou « radio » ; réduction des sifflantes ; suppression du ronflement 50 Hz (Europe) ou 60 Hz ; suppression des clics. « Appliquer aussi à toutes les autres pistes de voix ».
- INTENSITÉ DU FILTRE ANTI-BRUIT (menu Édition ou menu contextuel, sur une sélection) : de 0 % (son brut) à 100 % (filtre complet), seulement sur la zone choisie ; « Revenir au réglage d'origine ». Pour les pistes de séance et les voix off (qui ont une version brute et une filtrée).
- ÉCOUTER SANS LES TRAITEMENTS (touche C ou icône oreille de la barre de lecture) : compare « avant » (son d'origine, sans traitements, silences ni filtre réglé) et « après ».
Tout passe aussi dans les exports audio et vidéo (dans une vidéo, un générique vidéo inséré
apparaît à l'image ; pour un son inséré, le fond choisi).

## Publier sur YouTube {#post-youtube}
- Fichier › « Publier sur YouTube… » (Cmd/Ctrl + Alt + Y), menu contextuel, ou bouton « Publier sur YouTube… » sous un export vidéo terminé.
- PREMIÈRE FOIS : dans la fenêtre, ouvrez « Première fois : relier l'app à YouTube ». Un assistant en 5 étapes guide pas à pas (une étape à la fois, boutons « Étape précédente » et « Étape suivante » ; l'étape atteinte est retenue). Chaque étape a un bouton qui ouvre la bonne page de Google. C'est gratuit, sans carte bancaire, et ça prend 10 à 15 minutes, une seule fois. Gardez la fenêtre de l'app et le navigateur côte à côte.
- Étape 1 — Créer le projet Google Cloud : « Ouvrir « Nouveau projet » », connectez-vous avec le compte Google de la chaîne. La première fois : pays, acceptation des conditions, « Accepter et continuer ». Nom du projet : A contre cliches Studio, « Emplacement » : « Aucune organisation », « Créer ». Vérifiez ensuite, en haut de la page, que ce projet est bien sélectionné.
- Étape 2 — Activer l'API : « Ouvrir la page de l'API », bouton « Activer » (Enable) ; c'est fait quand il devient « Gérer » (Manage). Ne cliquez pas « Créer des identifiants » à cet endroit.
- Étape 3 — Google Auth Platform (anciennement « Écran de consentement OAuth ») : « Commencer » (Get started) ; nom de l'application : A contre cliches Studio (les mots YouTube et Google sont refusés) ; adresse d'assistance : la vôtre ; Cible (Audience) : « Externe » ; coordonnées : votre adresse ; acceptez le règlement, « Créer ». LE PLUS IMPORTANT : menu de gauche « Cible » › « Utilisateurs test » › « + Add users » › l'adresse Gmail du compte de la chaîne › « Enregistrer ». Laissez « État de publication » sur « Test ».
- Étape 4 — La clé de l'app : « Clients » › « + Créer un client » ; type « Application de bureau » (Desktop app), jamais « Application Web » ; « Créer ». Copiez tout de suite l'« ID client » (se termine par .apps.googleusercontent.com) et le « Code secret du client » (commence en général par GOCSPX-), ou « Télécharger le fichier JSON » : Google n'affiche plus le code secret ensuite (sinon : ouvrir le client, « + Ajouter un code secret »).
- Étape 5 — Dans l'app : collez l'ID client et le code secret (les espaces sont retirés), « Enregistrer », puis « Se connecter à YouTube ». Dans le navigateur : choisissez le compte de la chaîne (celui ajouté en utilisateur test), puis la chaîne À contre clichés si Google le demande. « Google n'a pas validé cette application » est normal : « Continuer » (ou « Paramètres avancés » › « Accéder à A contre cliches Studio (non sécurisé) »). Cochez TOUTES les autorisations, « Continuer ». La page « Connecté à YouTube » s'affiche : revenez dans l'app. L'app attend jusqu'à 15 minutes ; « Annuler la connexion » pour recommencer.
- L'app ne voit jamais votre mot de passe ; l'autorisation est rangée chiffrée sur l'ordinateur. Ne transmettez jamais l'ID client ni le code secret, ni en message ni en capture d'écran.
- Tant que l'app Google reste en mode « Test », Google demande de se reconnecter tous les 7 jours : l'app le signale.
- PROBLÈMES FRÉQUENTS (l'app explique le message de Google et l'étape à refaire) :
  - « Temps dépassé » : la connexion n'a pas été terminée dans le navigateur ; refaire l'étape 5 jusqu'à « Connecté à YouTube ».
  - « Accès bloqué » ou « access_denied » : le compte n'est pas dans « Utilisateurs test » (étape 3).
  - « invalid_client » : ID client ou code secret mal copié (étape 4).
  - « redirect_uri_mismatch » : client créé en « Application Web » ; en créer un en « Application de bureau » (étape 4).
  - « YouTube Data API v3 has not been used » : API non activée, ou dans un autre projet (étape 2).
  - « Autorisations incomplètes » : une case n'a pas été cochée ; « Se déconnecter », puis refaire l'étape 5 en cochant tout.
  - Pas de miniature personnalisée : la chaîne doit être validée par téléphone sur youtube.com/verify.
- PUBLIER : choisir la vidéo (la dernière exportée est proposée), titre, description (les chapitres sont ajoutés automatiquement au format YouTube), visibilité (privée par défaut, non répertoriée ou publique), « conçue pour les enfants », sous-titres d'après la transcription, miniature (JPG ou PNG).
- L'envoi se fait par morceaux, avec la progression annoncée (25, 50, 75 %), et peut être arrêté. À la fin : le lien de la vidéo et « Ouvrir la vidéo sur YouTube ». YouTube traite encore la vidéo quelques minutes.

## Exporter le son {#post-export-son}

Bouton « Exporter le son… », Cmd/Ctrl + E, menu Fichier, ou menu contextuel (« Exporter la
sélection… », « Exporter [prénom] seule… »). Tous les choix sont mémorisés pour la fois suivante.

- Que créer : une piste fusionnée (le podcast), chaque piste séparément, ou les deux.
- Pistes à utiliser : cochez celles qui comptent (toutes par défaut).
- Partie : tout le montage, ou seulement la sélection (pour un extrait).
- Préréglages : Podcast (MP3 320 kb/s mono, −16 LUFS), Podcast stéréo (voix placées), Podcast au casque (binaural 3D), YouTube/Spotify (AAC 256 kb/s, −14 LUFS), Archive (WAV 24 bits). Tout reste modifiable : format (MP3, AAC/M4A, WAV, FLAC, Opus), qualité, fréquence (48 ou 44,1 kHz), son (mono, stéréo, stéréo avec placement des voix, binaural 3D au casque), volume final (−16, −14, −19 LUFS ou inchangé), fondus au début et à la fin.
- Placement des voix : un curseur par personne (gauche ↔ droite, ou angle en binaural), bouton « Répartir automatiquement ». Mémorisé dans le projet.
- Version pour le casque : « Créer aussi une version binaurale 3D de la piste fusionnée » ajoute un fichier « … podcast casque (binaural) » EN PLUS de la version choisie (par exemple le MP3 mono habituel + la version casque), avec ses propres angles.
- Informations du fichier : titre, numéro d'épisode, auteur, nom du podcast, année, description, image de couverture (JPEG ou PNG ; pas en WAV ni en Opus).
- Chapitres : vos chapitres (Maj + M) sont inscrits dans le fichier (MP3, M4A, FLAC, Opus), et l'app peut créer la liste « 00:00 Titre » pour la description YouTube. Elle prévient si la liste ne respecte pas les règles de YouTube (commencer à 00:00, au moins 3 chapitres, 10 secondes minimum chacun).
- Dossier : « Exports » dans le projet, ou un autre dossier (mémorisé).

Pendant l'export, vous pouvez continuer à travailler. La section « Exports » montre la
progression et le temps restant ; l'avancement est annoncé à 25, 50 et 75 %, et la fin aussi.
À la fin, chaque fichier est relu pour vérifier sa durée ; son volume et sa crête sont
affichés. Aucun fichier existant n'est écrasé. Boutons : Annuler cet export, Ouvrir le dossier
d'export, Copier la liste des chapitres pour YouTube.

Le volume est toujours protégé par un limiteur (crêtes à −1 dB au plus), même si vous ne
changez pas le volume.

## Menu Vidéo : effets, multicaméra, habillage, formats {#video}

Tout est facultatif et réversible (Annuler) ; les vidéos d'origine ne sont jamais modifiées.
Chaque fonction est dans le menu Vidéo de la barre de menus ET dans le clic droit (ou touche Menu ou Maj + F10) › sous-menu « Vidéo ». Vos derniers choix sont repris à chaque fois.

- Aperçu avec les effets (Ctrl/Cmd + Alt + P) : à partir de la tête de lecture, avec tous les effets (flou, fond, retouches), sans le son. Durée au choix dans la fenêtre d'aperçu : 5, 10, 15 ou 30 secondes (30 par défaut, choix retenu), avec « Refaire l'aperçu avec cette durée ». Le panneau « Aperçu vidéo » montre la vidéo d'origine, sans calcul des effets, pour rester fluide. Bouton « Aperçu avec les effets » aussi dans chaque fenêtre.
- Effets de la vidéo (Ctrl/Cmd + Alt + F), pour la vidéo choisie :
  - Arrière-plan : flouter, ou remplacer par une image ou une couleur. Le bord autour de la personne est affiné sur les vrais contours de l'image (cheveux, épaules) et lissé dans le temps ; deux réglages : « Douceur du bord » (0 = net, 100 = très doux) et « Bord autour de la personne » (beaucoup plus serré … beaucoup plus large). Une IA repère la personne, sur l'ordinateur, sans Internet. La première fois, elle analyse la vidéo (environ la moitié de sa durée, progression annoncée à 25, 50, 75 %) ; ensuite c'est immédiat. Sur toute la vidéo, ou seulement sur la sélection (les zones s'additionnent). Prévu pour une personne face caméra.
  - Retouches : rotation, miroir, recadrage (pourcentage par bord), stabilisation, couleurs automatiques ou réglées à la main (luminosité, contraste, saturation, teinte).
  - Case « Appliquer aussi aux autres vidéos ».
- Montage multicaméra (Ctrl/Cmd + Alt + M) : la vidéo passe d'une caméra à l'autre selon QUI PARLE (la voix de chaque personne est associée automatiquement à sa vidéo). Durée minimale d'un plan, et quand plusieurs personnes parlent : grille (tout le monde) ou caméra en cours. Ensuite, à la main, au clic droit : « Montrer X à partir d'ici », « Montrer tout le monde (grille) », « Retirer le changement de plan le plus proche ». P annonce la caméra affichée. À l'export vidéo, choisir « Montage multicaméra » comme vidéo à exporter.
- COUPES ADOUCIES (menu Vidéo, menu contextuel › Vidéo, ou Habillage › Transition « Coupe adoucie ») : quand on coupe au milieu d'une phrase filmée, l'image saute ; avec cette option, un fondu très court (un quart de seconde) rend le saut presque invisible. Seulement aux coupes (pas autour des passages insérés) ; la durée ne change pas ; visible dans l'export vidéo.
- Habillage (Ctrl/Cmd + Alt + H) : liste des éléments à l'écran (Entrée pour modifier, Suppr pour retirer), logo en filigrane (position, taille, opacité), transitions aux coupes et passages insérés (coupe franche, fondu enchaîné, fondu au noir), fondu au noir de l'image au début et à la fin. Le son et la durée ne changent pas.
- Bandeau de nom (Ctrl/Cmd + Alt + B) : nom et deuxième ligne, couleurs, position, durée, apparition en fondu. Pris à la tête de lecture, ou sur la sélection.
- Image à l'écran et image dans l'image : une image, ou une autre vidéo du projet dans un coin (bordure blanche au choix).
- Carton de titre (Ctrl/Cmd + Alt + T) et générique de fin : texte sur une couleur ou une image, zoom lent possible, au début, à la tête de lecture ou à la fin, silencieux ou avec une musique. Il s'insère comme un générique : la suite est décalée.
- Ralenti ou accéléré sur la sélection : seule l'image change de vitesse (plan de réaction), le son reste intact.
- Images fixes insérées : dans « Insérer… », choix « Mouvement de l'image » (zoom avant ou arrière lent).
- Export vidéo : « Format de l'image » : horizontal, VERTICAL 9:16 (Shorts, Reels, TikTok) ou CARRÉ 1:1. Le résumé lu avant d'exporter rappelle le format ; exporter TOUT le montage en vertical ou en carré demande une confirmation. Les extraits pour les réseaux ont leurs propres réglages : ils ne changent pas ceux de l'export normal. Le cadre suit la personne automatiquement (ou centre, ou position fixe). Les cartons, images et la grille sont adaptés au format au lieu d'être coupés. Un résumé des effets actifs est lu dans la fenêtre.
- Miniature YouTube : image 1280 × 720 à la tête de lecture, avec vos effets, texte facultatif sur un bandeau, moins de 2 Mo. Enregistrée dans « Exports ».
- Audiogramme : vidéo pour les réseaux à partir du son seul (fond couleur ou image, onde ou barres qui bougent avec la voix, titre), carré, vertical ou horizontal, pour la sélection ou tout le montage, volume adapté aux réseaux.

## Menu Texte : transcription, sous-titres, repérage, audiodescription {#texte}

Aussi au clic droit › sous-menu « Texte et repérage ». Choix mémorisés.

- Transcrire (Ctrl/Cmd + Alt + W) : Whisper écrit ce qui est dit, piste par piste (on sait donc qui parle). Tout se passe sur l'ordinateur : gratuit, sans compte, rien n'est envoyé.
  - Modèle : « Rapide » (190 Mo), « Recommandé » (550 Mo) ou « Le plus précis » (1,6 Go). Il se télécharge UNE fois (bouton « Télécharger ce modèle », progression annoncée), puis reste sur l'ordinateur. Bouton pour le supprimer si besoin de place.
  - Vitesse : sur le Mac M2 de Justine, la carte graphique travaille (bien plus rapide que la durée du son). Sur Windows, la carte graphique la plus puissante est utilisée (Vulkan), sinon le processeur (à peu près la durée du son avec le modèle recommandé).
  - Langue (français par défaut, ou détection automatique), pistes à transcrire, option « Écrire aussi les hésitations » (pour les repérer ensuite).
  - On peut fermer la fenêtre et continuer : l'avancement (25, 50, 75 %) et la fin sont annoncés. Les phrases que Whisper invente parfois dans les silences (« Sous-titrage… ») sont repérées et exclues des sous-titres.
- Texte de l'épisode et sous-titres (Ctrl/Cmd + Alt + L) : liste des passages dans l'ordre du montage (heure, personne, texte). Taper un mot dans « Rechercher » ne garde que les passages qui le contiennent ; Entrée va à ce moment ; « Écouter ce passage » ; « Corriger » puis « Enregistrer la correction » ; « Exclure des sous-titres ». Les coupes et passages insérés sont pris en compte. Exports : sous-titres .srt (YouTube) ou WebVTT, texte de l'épisode (.txt, une prise de parole par paragraphe avec l'heure). Les « euh » n'y figurent pas.
- Export vidéo : choix « Sous-titres » : aucun, fichier .srt à côté (sur YouTube, chaque spectateur les active ou non — réglage par défaut), .srt + sous-titres activables dans la vidéo, incrustés dans l'image (réseaux sociaux), ou incrustés + .srt. Option : nom de la personne quand elle prend la parole.
- Repérer (Ctrl/Cmd + Alt + D) : longs silences (durée minimale au choix), bruits forts et soudains (choc, toux), hésitations (d'après la transcription). Liste : Entrée = aller et sélectionner, Espace = écouter, Suppr = retirer de la liste ; boutons Remplacer par un silence, Couper. Pour toute la liste en une seule action (annulable) : raccourcir tous les longs silences (à 0,5 / 0,8 / 1 / 1,5 s), couper toutes les hésitations, remplacer tous les bruits forts par un silence, poser un marqueur sur chacun.
- Audiodescription (description de l'image pour les personnes aveugles ou malvoyantes) : « Enregistrer une audiodescription… » (comme une voix off, case cochée), ou clic droit sur une piste › « Piste d'audiodescription ». Les longs silences repérés sont les bons endroits où la placer. À l'export (son et vidéo), « Version audiodécrite en plus » : les fichiers habituels sont sans elle, et un fichier « … audiodécrit » est créé en plus.

## À savoir (post-production) {#post-savoir}

- Sur la timeline générale, S et « Rétablir le son » agissent sur toutes les pistes incluses ; sur une piste, seulement sur elle. Lire depuis une piste la fait entendre seule.
- Une coupe retire le passage sur TOUTES les pistes du projet : rien ne peut se décaler.
- « Volume d'écoute » ne sert qu'à écouter ; « Niveau de la piste (export) » est appliqué à l'export.
- Réglages (en bas de l'onglet) : annonces détaillées ou brèves, pas des flèches, hauteur des timelines, sons d'interface, magnétisme, contraste élevé, tête de lecture épaisse…
- Problème ? Menu Aide › « Rapport de diagnostic de la post-production… » : Copier, puis me le coller dans la conversation.
- L'export et la vidéo utilisent FFmpeg, logiciel libre (licence GPL) intégré à l'app : voir Aide › « Licences des logiciels libres inclus ».
- Si une vidéo semble décalée de son son : « Synchroniser ou décaler… » sur sa timeline.
- Les images choisies (fonds, logos) sont copiées dans le projet : il reste complet.
- Transcriptions et corrections : dossier « transcriptions » du projet.

# Dépannage {#depannage}

## En cas de problème {#probleme}
- Aide › **Rapport de diagnostic de la post-production** : Copier, puis transmettez-le à la personne qui vous aide (il ne contient ni mots de passe ni jetons).
- Aide › Afficher le journal de l'app : historique des actions et des erreurs.
- Un invité n'entend rien ou n'arrive pas à se connecter : demandez-lui « Envoyer mon diagnostic de connexion » ; essayez un nouveau lien ; le relais de secours règle la plupart des réseaux stricts.
- La transcription est lente sous Windows : vérifiez dans « Transcrire » que la carte graphique est bien choisie (« Calcul ») et que son pilote est à jour.
- Licences des logiciels libres inclus : Aide › Licences.
