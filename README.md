# À contre clichés Studio

Logiciel gratuit pour enregistrer le podcast **À contre clichés** à distance, sans Teams et sans la perte de qualité de Teams.

- L'animatrice lance l'app et envoie un **lien** à ses invités (4 participants au maximum, elle comprise).
- Les invités ouvrent le lien dans leur navigateur (Mac, Windows, iPhone, Android) : ni compte, ni installation.
- L'app enregistre **une piste WAV par personne** (48 kHz, 24 bits), en version **brute** et en version **filtrée** (anti-bruit), plus **une vidéo 720p par participant** et une **mosaïque** de tous les participants, animatrice comprise (son prénom s'affiche si elle n'a pas de caméra).
- Pendant la séance, chacun entend les autres à travers un **filtre anti-bruit** (RNNoise) ; les pistes enregistrées restent brutes.
- Un **fil de messages** relie l'animatrice et les invités (en cas de problème, chacun peut y envoyer son diagnostic de connexion en un clic).
- L'enregistrement peut être **mis en pause puis repris** : les passages en pause sont retirés de toutes les pistes, qui restent alignées.
- Tout est utilisable avec **VoiceOver** (Mac, iPhone), **NVDA** (Windows) et **TalkBack** (Android), au clavier comme à la souris.

## Installer

Téléchargez la dernière version dans la page [Releases](../../releases) (une nouvelle version y est publiée automatiquement à chaque amélioration) :

- Mac (puce Apple M1, M2…) : fichier `.dmg` — voir le [guide d'installation Mac](docs/installation-mac.md).
- Windows : fichier `.exe` — voir le [guide d'installation Windows](docs/installation-windows.md).

Au premier lancement, l'app demande **4 informations Cloudflare** (compte gratuit, sans carte bancaire), obtenues avec le tutoriel fourni séparément. L'app installe ensuite toute seule le service qui fait fonctionner les liens d'invitation.

## Utilisation

1. **Copier le lien** et l'envoyer aux invités (message, e-mail…).
2. Attendre que chaque invité apparaisse comme « connecté(e) » dans **Participants**.
3. **Démarrer l'enregistrement**. Les invités sont prévenus sur leur page.
4. **Arrêter l'enregistrement**. L'app crée ensuite les versions filtrées, puis annonce la fin.
5. **Ouvrir le dossier des enregistrements** : un dossier par séance, par exemple `2026-11-29_14h30_AContreCliches`.

Fichiers d'une séance :

| Fichier | Contenu |
| --- | --- |
| `…_Justine_brut.wav` / `…_Justine_filtre.wav` | Micro de l'animatrice, sans perte |
| `…_Marc_brut.wav` / `…_Marc_filtre.wav` | Son de l'invité Marc |
| `…_Marc_video.mp4` | Vidéo 720p de Marc (avec son son, pour la synchronisation) |
| `…_mosaique.mp4` | Tous les invités côte à côte, avec le son de tout le monde |

Toutes les pistes WAV démarrent au même instant et ont la même durée : il suffit de les glisser dans GarageBand, elles sont alignées. Un invité arrivé en cours de route commence par du silence.

## Mises à jour

Menu **Aide › Rechercher les mises à jour…** (sur Mac, aussi dans le menu de l'app). L'app télécharge la dernière version, se ferme, s'installe et se rouvre toute seule. Au démarrage, elle signale aussi qu'une nouvelle version existe.

## Raccourcis clavier (app de l'animatrice)

Sur Windows, remplacez Cmd par Ctrl. Chaque action existe aussi sous forme de bouton et dans les menus.

| Raccourci | Action |
| --- | --- |
| Cmd + Maj + R | Démarrer ou arrêter l'enregistrement |
| Cmd + Maj + P | Mettre en pause ou reprendre l'enregistrement |
| Cmd + Maj + M | Couper ou réactiver mon micro |
| Cmd + Maj + C | Copier le lien d'invitation |
| Cmd + Maj + L | Générer un nouveau lien (l'ancien cesse de fonctionner) |
| Cmd + Maj + E | Annoncer l'état : service, invités, durée d'enregistrement |
| Cmd + Maj + T | Aller au champ de message |
| Cmd + Maj + O | Ouvrir le dossier des enregistrements |

Page des invités : **Alt + Maj + M** (Option + Maj + M sur Mac) pour couper le micro, **Alt + Maj + Q** pour quitter.

## Comment ça marche

- **Son et vidéo** : connexions directes entre participants (WebRTC), son Opus réglé au maximum de qualité (pleine bande, 256 kb/s, sans coupure dans les silences), vidéo jusqu'à 4 Mb/s en 720p.
- **Enregistrement** : le son de chaque participant est capté sans recompression sur l'ordinateur de l'animatrice et écrit directement en WAV 24 bits.
- **Filtre** : RNNoise (même famille de filtre que les appels vocaux), appliqué après l'enregistrement ; le décalage du filtre est compensé pour rester aligné avec la piste brute.
- **Mise en relation** : un petit service Cloudflare gratuit (Worker + Durable Object) sur le compte de l'animatrice, plus le relais TURN de Cloudflare quand une box bloque la connexion directe. Le son et la vidéo ne passent pas par ce service.

## Développement

```bash
npm install
npm start               # lance l'app
npm test                # tests unitaires (WAV, noms de fichiers, filtre, SDP)
npm run test:e2e        # service local + app + 2 invités dans Chrome, avec contrôle d'accessibilité (axe-core)
npm run test:electron   # la vraie app Electron, fichiers écrits sur disque (Linux : via xvfb-run)
npm run dist:mac        # fabrique le .dmg (sur un Mac)
npm run dist:win        # fabrique le .exe (sur Windows)
```

Les fabrications Mac et Windows sont faites automatiquement par GitHub Actions à chaque envoi sur `main`, puis publiées comme version `v0.1.<numéro>` dans Releases.
