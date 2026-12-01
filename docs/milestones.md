# Milestones — Agent Village

**PRD :** [`prd.md`](./prd.md)
**RFC :** [`rfc.md`](./rfc.md)

Dix jalons. M0 est bloquant : ses mesures peuvent invalider des choix de §3.5 et §3.7 du RFC. M3 et M4 sont parallélisables une fois M2 fermé ; tout le reste est séquentiel.

**Ces jalons ne sont pas des livraisons.** La livraison est en un bloc (décision actée au PRD) : rien n'est mis entre les mains de l'utilisateur avant M9. Ce sont des points de vérification internes — chacun doit être vérifiable seul, sinon on découvre les erreurs de conception à la fin, quand elles coûtent le plus cher.

**Definition of done, valable pour chaque jalon :**
1. `node --test` passe.
2. Aucune dépendance ajoutée hors du jeu validé (`@lydell/node-pty`, `node:sqlite` côté daemon ; Angular et `xterm.js` côté `ui/`). Toute nouvelle dépendance est une décision à consigner au RFC §4.
3. Le daemon démarre et s'arrête proprement, sans processus ni verrou orphelin — dès M2.
4. Aucune erreur en console du navigateur — dès M3.

Sans ces quatre, le jalon n'est pas fermé.

Taille relative : **S** = quelques fichiers, mécanique · **M** = logique nouvelle à tester · **L** = logique nouvelle + surface d'intégration large.

**Ordre :** `M0 → M1 → M2 → (M3 ∥ M4) → M5 → M6 → M7 → M8 → M9`

## Avancement

| Jalon | État | Tests |
|---|---|---|
| M0 — Mesures de risque | ✅ clos | 5 hypothèses invalidées |
| M1 — Lecteur de transcripts | ✅ clos | 32 |
| M2 — Socle du daemon | ✅ clos | 22 |
| M3 — Village en lecture | ✅ clos | budget 40 agents à vérifier au navigateur |
| M4 — Sociétés | ✅ clos | 18 |
| M5 — Workspaces git | ✅ clos | 18 |
| M6 — Embauche et sessions | ✅ clos | 27 |
| M7 — Terminal interactif | ✅ clos | 12 (suite séparée) |
| M8 — Blocages et notifications | ✅ clos | couvert par M1/M6 |
| M9 — Fin de mission et résilience | ✅ clos | vérifié en conditions réelles |

**274 tests verts** — 194 dans `npm test`, 12 dans `npm run test:pty`, 68 dans `npm --prefix ui test`. La suite PTY est séparée parce que node-pty laisse des handles ouverts sous Windows et empêchait le processus de se terminer.

Le décompte suit les décisions plutôt que la taille du code : il monte quand une règle est encodée, il redescend quand une règle disparaît. Le retrait des sessions externes en a supprimé plus qu’il n’en a ajouté, ce qui est le signe attendu quand un correctif enlève du produit au lieu d’en rajouter.

La garde `MAX_PATH` a été avancée de M5 à M4, parce que `roots.mjs` devait exister pour décider où cloner : le daemon refuse désormais de démarrer si la racine ne laisse pas assez de marge.

### Le frontend passe à Angular — 2026-07-31

Décision du propriétaire du projet, consignée au [RFC §4](./rfc.md#4-alternatives-écartées). `public/` disparaît au profit d'une application Angular 21 en TypeScript dans `ui/`, servie depuis `ui/dist/`.

Ce qui change pour la construction : **il faut `npm run build:ui`** avant que la page existe. Le daemon répond 503 avec la commande exacte, et `server.mjs` prévient au démarrage — une page blanche muette serait le pire des échecs.

**Une seule commande.** `npm start` lance `tools/dev.mjs`, qui construit l'interface, attend la fin du premier build, démarre le daemon, ouvre le navigateur — et surtout **redescend les deux ensemble**. Le daemon tourne dans le processus de l'orchestrateur ; le build est un enfant qu'il tue explicitement.

**Le rechargement, appris à la dure.** `ng build --watch` réécrit `dist/`, mais rien ne rechargeait l'onglet ouvert : chaque correctif continuait de s'exécuter en version périmée, et **un bug corrigé devient indiscernable d'un bug non corrigé**. C'est ainsi que « le bouton diff ne fonctionne pas » a survécu à trois tours où il était réellement réparé. Le `Cache-Control: no-store` n'y change rien — il ne sert qu'au moment d'un rechargement, et personne n'y pense.

Le daemon sonde déjà à 1 Hz : il compare l'empreinte des fichiers construits et émet un événement `reload` sur le flux SSE. La page se recharge seule. Vérifié en touchant le bundle et en écoutant le flux.

| | Commande | Quand |
|---|---|---|
| **Normal** | `npm start` | build en watch + daemon, un seul port (`7787`) |
| **Rechargement à chaud** | `npm run start:serve` | `ng serve` sur `4200` en plus, via le proxy |
| **Daemon seul** | `npm run daemon` | interface déjà construite, ou débogage du daemon |
| **Arrêt** | `Ctrl+C`, ou `npm run stop` depuis un autre terminal | |

**L'ordre d'enregistrement des handlers porte la fonctionnalité.** `start()` installe son propre handler SIGINT qui finit par `process.exit(0)`. Node exécute les handlers dans l'ordre d'enregistrement, donc celui de l'orchestrateur doit être posé **avant** le démarrage du daemon, et tuer l'enfant de façon **synchrone** — une fois `process.exit` parti, rien d'asynchrone ne s'exécute. C'est précisément comme ça qu'on orphelinait un `ng` qui gardait ensuite le port 4200.

**Deux gardes, toutes deux nées d'un défaut réel constaté pendant la mise au point :**

1. **Refus avant de construire.** Le verrou du daemon est lu en premier. Sans ça, une seconde instance construisait pendant quinze secondes avant d'échouer, derrière une sortie qui ressemblait à un succès.
2. **Récupération d'un build orphelin**, avec le **propriétaire** enregistré à côté de l'enfant. La première version ne notait que l'enfant — et un second `npm start` tuait joyeusement le build d'une première instance en parfaite santé, incapable de distinguer « abandonné » de « à quelqu'un d'autre ».

Vérifié : `npm run stop` depuis un autre terminal tue l'orchestrateur *et* le build, libère le port et nettoie les verrous. Le Ctrl+C réel emprunte le même chemin (`process.exit(0)` → handler `exit`), mais n'a pas pu être testé d'ici : sous Windows, un signal envoyé par `process.kill` n'exécute **aucun** handler JS — mesuré pour SIGINT comme pour SIGTERM — alors qu'un vrai Ctrl+C en console, lui, les exécute.

**Le piège du serveur de dev, payé une fois.** `ng serve` ne connaît aucune route `/api` : chaque appel répondait **404**, ce qui ressemble à s'y méprendre à un refus d'authentification — le jeton en a été accusé à tort. `ui/proxy.conf.json` renvoie `/api` vers le daemon en réécrivant `Host` et `Origin` pour satisfaire les deux allowlists, et `ng serve` ne relit `angular.json` qu'au démarrage : ajouter le proxy sans relancer ne change rien.

Les trois pannes sont maintenant nommées à l'écran plutôt que rendues par un village vide, parce qu'elles sont visuellement identiques et ont des correctifs opposés : **404** → proxy absent ; **5xx** → daemon éteint ; **403** → `Host`/`Origin` refusés.

Ce qui ne change pas : aucun CDN, transport SSE + POST inchangé, daemon toujours en `.mjs` avec **une seule dépendance de production** (`@lydell/node-pty`). Angular et xterm sont confinés à `ui/`, avec leur propre `package.json` : la frontière est réelle, pas déclarative.

**Le gain qui justifie l'opération.** L'invariant d'animation — les nœuds DOM doivent survivre au tick, sinon les personnages saccadent une fois par seconde — reposait sur la discipline : trois `Map` par id et un `if (textContent !== next)` avant chaque écriture. Il est maintenant garanti par `@for (… ; track id)` **et vérifié automatiquement** : `village.spec.ts` compare l'identité des nœuds SVG à travers trois ticks portant un graphe d'objets entièrement neuf. Le critère d'acceptation M3 cesse d'être une inspection visuelle.

---

## M0 — Mesures de risque

**Taille :** S · **Dépend de :** rien

Ne contient aucune ligne de produit. À faire en premier parce que deux décisions du RFC reposent sur des hypothèses non vérifiées, et que les invalider après M6 coûterait le double.

Dépôt cobaye : n'importe quel monorepo pnpm, y compris jetable. Rien n'est modifié dans l'arbre de travail existant.

- [ ] Mesurer `git worktree add` + `pnpm install --prefer-offline --frozen-lockfile` sur un gros monorepo pnpm. **Chronométrer et consigner le chiffre dans le RFC §3.7.**
- [ ] Mesurer l'espace disque réel consommé par un worktree une fois installé (liens matériels du store pnpm : vérifier qu'ils fonctionnent, ne pas le supposer).
- [ ] Si le total dépasse ~30 s : documenter le repli « workspace partagé » comme option par manager, et amender §3.7.
- [ ] Capturer une vraie invite de permission Claude Code dans un PTY. **Sauvegarder le flux brut, échappements ANSI compris**, en fixture.
- [ ] Figer les motifs de détection de §3.5 à partir de cette capture, pas de mémoire.
- [ ] Mesurer le délai réel entre la fin de la sortie et l'affichage de l'invite, pour calibrer le silence de 800 ms.
- [ ] Copier 3 transcripts en fixtures **anonymisées** (chemins et contenus de messages remplacés) : une session à dix sous-agents, une sans aucun sous-agent, une interrompue en plein appel d'outil.

**Acceptation :** deux chiffres consignés (temps d'embauche, espace disque), un jeu de motifs d'invite issu d'une capture réelle, trois fixtures anonymisées au dépôt. Si le temps d'embauche invalide le critère « 15 secondes » du PRD, le RFC est amendé **avant** M1.

### Résultats mesurés — 2026-07-31

Monorepo pnpm réaliste, Windows 11, NTFS, store pnpm chaud.

| Mesure | Résultat | Verdict |
|---|---|---|
| `git worktree add --detach` | 596 ms | négligeable |
| `pnpm install --prefer-offline --frozen-lockfile` | **37,3 s** | ✗ invalide le critère « 15 s » |
| Disque additionnel par worktree | quasi nul — liens durs vers le store confirmés (`nlink` 3–4) | ✓ un pool est viable |
| Traversée de `node_modules` | > 5 min | ✗ suppression synchrone impossible |
| `git worktree remove` | **échec** — `Filename too long` | ✗ `MAX_PATH` |

**Trois amendements au RFC §3.7, effectués.** Les 37 s ne sont pas du téléchargement : store chaud, mode offline. C'est du coût d'écriture d'entrées NTFS, insensible au réseau et croissant avec le nombre de dépendances.

1. **Pool de workspaces pré-chauffés** — un workspace prêt d'avance par société, la confirmation des liens durs le rend abordable en disque. Répercuté sur M6.
2. **Suppression asynchrone** — mise en file, jamais bloquante. Répercuté sur M5.
3. **`MAX_PATH` promu contrainte de premier ordre** — racine de workspaces courte et fixe, vérification au démarrage, séquence de suppression en trois temps. Répercuté sur M5.

Le lot a fait exactement ce pour quoi il existait : trois hypothèses de conception invalidées avant la première ligne de code produit, dont une (`MAX_PATH`) qui n'était identifiée nulle part au RFC et qui aurait produit des workspaces fantômes non supprimables chez l'utilisateur.

### Résultats de la capture PTY — 2026-07-31

Sonde : `tools/record-permission-prompt.mjs`, qui enregistre le flux brut horodaté plutôt que de tester des motifs supposés.

**Quatre découvertes, dont une critique.**

1. **`CLAUDE_CODE_CHILD_SESSION` hérité désactive l'écriture des transcripts.** La sonde a créé son dossier projet, exécuté sa commande, et laissé le dossier **vide — aucun `.jsonl`**. Toute la lecture d'état de §3.3 en dépend, et la panne est **silencieuse** : le village s'afficherait vide, sans erreur. Se produit dès que le daemon est lancé depuis un terminal Claude Code, c'est-à-dire le geste le plus naturel pour ce produit. → assainissement de tout le préfixe `CLAUDE_CODE_` + auto-test au démarrage (§3.4).
2. **L'invite « Do you trust this folder? » frappe chaque workspace neuf.** Le daemon en crée un par embauche : chaque manager naîtrait bloqué avant d'avoir travaillé. → la préparation d'un workspace du pool doit lever la confiance (§3.7).
3. **Le shim `claude` n'est pas spawnable via PTY** (code 2, zéro octet). La cible est un binaire natif `claude.exe`. Passer par `cmd.exe /c` marcherait mais interposerait un processus : `kill()` atteindrait l'enveloppe, pas Claude. → `resolveClaudeBin()` (§3.4).
4. **Calibration de la détection** : seuil de silence porté de 800 ms à **1 500 ms** (silences observés : 1 612 et 2 554 ms) ; le motif se cherche sur **l'écran courant, pas le tampon accumulé** — erreur commise dans la sonde, qui signalait un blocage permanent une fois la première invite passée ; comparaison sur une projection **sans espaces**, le TUI positionnant le curseur au lieu d'émettre des espaces.

**Prémisse des permissions : validée au second essai.** Le premier test, sur `echo HELLO`, n'avait produit aucune invite et laissait croire que les permissions ne bloquaient jamais — la commande était simplement jugée inoffensive. Avec une commande réellement sensible (`curl` : réseau sortant + écriture de fichier), l'invite apparaît :

```
This command requires approval
Do you want to proceed?
❯ 1. Yes
  2. Yes, and don’t ask again for: curl *
  3. No          Esc to cancel · Tab to amend · ctrl+e to explain
```

Le test était mauvais, pas l'hypothèse. Motifs consignés au RFC §3.5, avec un piège d'encodage que seule une capture révèle : l'apostrophe de `don’t` est typographique (U+2019), un motif écrit avec `'` ne correspondra jamais.

**Correctif d'environnement validé de bout en bout** : `dropped 6 CLAUDE_CODE_* vars` puis `transcript written? YES`. La session écrit bien son `.jsonl` une fois l'environnement assaini.

### Fixtures — 2026-07-31

`tools/make-fixtures.mjs` produit trois transcripts anonymisés (2,7 Mo au total) : une session à 14 sous-agents avec leurs `.meta.json`, une session sans sous-agent, une session coupée en plein appel d'outil.

**Leçon d'anonymisation, payée cash.** La première version remplaçait une liste de clés jugées sensibles — approche par liste noire. Elle a laissé passer **du code source** : `toolUseResult` transporte des contenus de fichiers, des sorties de `grep` et des diffs sous des clés que personne ne pense à lister. Une liste noire est toujours incomplète.

La version retenue fonctionne par **liste blanche stricte** : seuls survivent les champs structurels dont le parseur a besoin — types d'entrées, identifiants `tool_use`/`tool_result` et leur appariement, noms d'outils, horodatages, `agentId`, forme des `.meta.json`. Toute charge utile est régénérée synthétiquement, y compris les paramètres d'outils, choisis plausibles pour que les tests de libellés restent valables.

L'audit vérifie l'absence d'identifiants **et** de traces de code (`packages/`, `import `, `=>`, `function `). Une version fuyante avait déjà été commitée : historique réécrit et objets purgés, dépôt sans remote au moment des faits.

**M0 est clos.** Cinq hypothèses de conception invalidées ou corrigées avant la première ligne de code produit.

---

## M1 — Lecteur de transcripts

**Taille :** M · **Dépend de :** M0 (fixtures)

Aucun processus, aucun serveur, aucun réseau. Une fonction pure : des fichiers en entrée, un état en sortie. C'est le module dont tout le reste dépend, et le seul qui touche au format `.jsonl`.

- [ ] `src/claude/transcripts.mjs` — `readTail()` : 256 Ko, rejet de la première ligne partielle, gestion du fichier plus court que la fenêtre.
- [ ] Cache invalidé sur `(mtimeMs, size)`. Un fichier inchangé n'est jamais reparsé.
- [ ] Digestion en un passage : `Map` des `tool_use`, `Set` des `tool_result`, `pending` par différence.
- [ ] Dérivation d'état — implémenter la table §3.3 ligne à ligne.
- [ ] `shortLabel(name, input)` pour chaque outil connu (`Bash`, `Read`, `Edit`, `Write`, `Grep`, `Glob`, `Agent`, `SendMessage`, `WebSearch`, `WebFetch`, `Skill`), repli sur le nom d'outil.
- [ ] Lecture des `.meta.json` de sous-agents : `name`, `description`, `customAgentType`, `model`, `color`.
- [ ] Localisation d'une session par uuid : `~/.claude/projects/*/<uuid>.jsonl` et son dossier `subagents/`.
- [ ] Tests contre les trois fixtures.
- [ ] **Tests de robustesse** : ligne tronquée, JSON invalide, `type` inconnu, `message.content` en chaîne au lieu de tableau, fichier vide, fichier absent. Le parseur ne lève jamais.
- [ ] Test de la fenêtre de queue : couper une fixture au milieu d'un tour et vérifier que l'appariement reste correct.

**Acceptation :** sur les trois fixtures, l'état dérivé est exact ; aucune des six entrées malformées ne fait lever ; une fixture de 2 Mo est digérée en moins de 50 ms.

---

## M2 — Socle du daemon

**Taille :** L · **Dépend de :** M1

Le daemon devient un processus réel qui écoute. **Les gardes de sécurité sont dans ce jalon, pas dans un jalon final** : un socle qui écoute sans garde est un socle qu'on oublie de refermer.

- [ ] `src/store/db.mjs` — `node:sqlite`, schéma `societies` + `managers` du RFC §3.8, suppression de l'`ExperimentalWarning`.
- [ ] `src/daemon/daemon.mjs` — CLI `start` / `stop` / `status`, verrou par fichier PID dans `~/.agent-village/`, refus si un daemon vit déjà.
- [ ] `src/daemon/http.mjs` — écoute sur `127.0.0.1` **exclusivement**, jamais `0.0.0.0`. Vérifier par un test qui tente une connexion depuis une autre interface.
- [ ] **Validation `Origin` et `Host`** sur toute requête HTTP et sur la poignée de main WebSocket. Tout `Host` autre que `127.0.0.1:<port>` est rejeté. `Origin` est **exigé sur toute écriture**, facultatif en lecture — c'est ce qui remplace le jeton retiré.
- [x] ~~**Jeton de session** généré au démarrage, écrit dans `~/.agent-village/token` en permissions restreintes.~~ **Retiré sur décision du propriétaire** ([RFC §7](./rfc.md#7-sécurité)). Le compromis y est écrit : les vecteurs passant par le navigateur restent couverts, mais tout autre processus de la machine peut désormais piloter le daemon.
- [ ] `src/claude/watcher.mjs` — sondage des mtimes à 1 Hz. Pas de `fs.watch` récursif (§4).
- [ ] `src/daemon/protocol.mjs` — `world` à la connexion, `patch` si et seulement si l'état sérialisé a changé.
- [ ] Test : un client WebSocket reçoit `world` puis des `patch` quand une session externe évolue.
- [ ] Test : écriture refusée sans `Origin` ; refusée avec un `Host` étranger.

**Acceptation :** `agent-village start` puis `status` répond ; un client autorisé reçoit l'état des sessions Claude Code réellement en cours sur la machine ; une écriture sans `Origin`, ou une requête au `Host` forgé, est refusée. `stop` ne laisse ni processus ni verrou.

---

## M3 — Le village en lecture

**Taille :** L · **Dépend de :** M2 · **Parallélisable avec M4**

Premier rendu. À ce stade le village ne montre que les sessions lancées hors de l'app — c'est suffisant pour valider toute la chaîne d'affichage avant d'y ajouter le pilotage.

- [ ] `public/index.html` + service des assets depuis le disque. **Aucun CDN** — `xterm.js` viendra du disque en M7.
- [ ] `public/character.js` — personnage SVG inline, props `state` et `color`. Un seul composant pour manager et sous-agent, la distinction est une variante de taille.
- [ ] Une animation par état : `working` en mouvement continu, `thinking` respire, `idle` grisé immobile, `blocked` lève la main + bulle `?`, `done` assis.
- [ ] `public/village.js` — boucle de rendu avec **réconciliation par `id`**. Les éléments DOM sont réutilisés, jamais reconstruits : sinon les animations CSS redémarrent à chaque tick.
- [x] Groupement visuel à **trois niveaux** : société = le dépôt · worktree = une branche, un dossier isolé · manager + sa grappe de sous-agents = l'équipe qui y travaille.
- [ ] Densité : case de 72 px, cible de 30 agents lisibles simultanément.
- [ ] Test de charge : 40 agents synthétiques, mesurer les images par seconde.
- [ ] Test de non-régression d'animation : sur trois ticks consécutifs sans changement d'état, vérifier qu'aucune animation n'est réinitialisée.

**Acceptation :** les sessions Claude Code en cours sur la machine apparaissent et bougent en temps réel ; 40 agents tiennent 60 fps ; l'état de la flotte est lisible sans lire un mot.

### Le worktree devient visible — 2026-07-31

Le modèle de données portait le parallélisme depuis M5 — un workspace par manager, une branche chacun — mais **l'interface ne le montrait pas**. Elle dessinait des personnages, et la branche sur laquelle ils travaillaient n'apparaissait nulle part. Trois managers sur le même dépôt étaient indistinguables d'une foule dans une seule pièce, alors que l'isolation est précisément ce que le produit apporte.

La hiérarchie affichée compte donc trois niveaux : **société** (le dépôt) → **worktree** (une branche, un dossier isolé) → **manager et ses sous-agents**.

Le regroupement se fait par chemin de workspace, pas par manager. Conséquence utile : les sessions que l'app n'a pas lancées pointent toutes vers le répertoire du dépôt lui-même, donc elles se rassemblent sous une seule carte « arbre principal » au lieu de se faire passer pour des workspaces isolés. Elle est tracée en pointillés — ce n'est pas un workspace que l'app a créé.

Le blocage est signalé au niveau du worktree en plus de la société : c'est là qu'on agit.

Quatre tests, dont un qui vérifie que **le niveau de nesting supplémentaire ne casse pas la réutilisation des nœuds DOM** — sans quoi les animations mouraient avec lui.

**La casse de la lettre de lecteur, trouvée en usage réel.** `feature/recurrent2` s'affichait **deux fois** pour un même dépôt : cinq agents sous une carte, deux sous l'autre. Le `cwd` d'un transcript vient du shell qui a lancé la session, donc le même répertoire arrive tantôt en `C:\…`, tantôt en `c:\…`. Comparés comme des chaînes, ce sont deux endroits différents.

Le défaut existait aussi un cran plus bas : `isInside` comparait caractère par caractère alors que les systèmes de fichiers Windows sont insensibles à la casse — une session déclarant `c:\` n'aurait pas été reconnue comme appartenant à une société enregistrée en `C:\`. `canonicalPath()` normalise séparateurs et casse, et n'abaisse la casse que pour les chemins à lettre de lecteur, pour qu'un système POSIX garde la sienne. Vérifié sur les données réelles : 2 cartes → 1, les sept managers réunis.

### Le village devient une carte en pixel art — 2026-08-01

Vue de dessus façon Pokémon, sur `<canvas>`, avec déplacement à la Age of Empires : pousser le pointeur contre un bord fait défiler la carte, et le clic-glisser marche aussi — le défilement par les bords seul est pénible au trackpad. *(Le défilement par les bords a été retiré depuis, voir « La caméra se déplace au glisser et zoome à la molette ».)*

**Aucun asset.** Les sprites sont écrits en lignes de caractères, un par pixel, et cuits une fois au démarrage dans des canvas hors écran ; chaque image n'est ensuite qu'un `drawImage`. Ça respecte la règle « rien qui ne soit construit par le daemon », et ça évite une planche binaire à garder en phase avec la palette. `imageSmoothingEnabled = false` partout : agrandir du pixel art avec interpolation donne une photo floue de pixel art.

**L'invariant d'animation disparaît.** Il n'y a plus de nœuds DOM à préserver — c'était toute la contrainte qui avait façonné les deux versions précédentes de l'affichage. Ce qui le remplace : **la disposition doit être déterministe.** Le daemon renvoie un monde neuf chaque seconde ; si le placement dépendait d'autre chose que des données, le village se reconfigurerait à 1 Hz. La variation décorative vient d'un hash d'identifiant, jamais d'un aléa. C'est testé.

**Correspondance : une société est un bureau, et tous ceux qui travaillent sur ce dépôt sont dedans.** Un worktree est un **poste** étiqueté de sa branche, le manager s'y tient, ses sous-agents aux petits bureaux à côté. La pièce grandit avec le nombre de postes. Le mouvement porte l'état comme avant — marche pour `working`, respiration pour `thinking`, saut avec bulle `!` pour `blocked`, estompé pour `idle`/`done`/`orphan`.

**Le texte se dessine en coordonnées écran, pas dans le monde.** C'était la cause du rendu illisible : les libellés étaient tracés à l'intérieur de la transformation d'échelle, donc une police de 6 px était rendue à 6 px puis multipliée par trois — une bavure grise, pas des lettres. Réinitialiser la transformation et placer le texte à la main coûte deux multiplications et donne de vrais caractères nets. Le nom de société passe sur une **pancarte** plantée devant le bureau, au lieu de flotter sur un rectangle translucide.

**Les agents au repos sont assombris, pas rendus transparents.** Une faible opacité laissait voir le plancher au travers et se lisait comme un défaut de rendu ; une variante cuite plus sombre et désaturée se lit comme « endormi », ce qui est le sens voulu. Les personnages ont aussi été redessinés en 14×18 avec cheveux, côté éclairé et côté ombré, mains et chaussures — la version précédente était une tache dès qu'on s'éloignait.

Deux tests portent cette sémantique : **rien ne sort des murs** (un poste hors de la pièce mettrait un agent sur l'herbe, exactement ce que la pièce affirme impossible) et **deux bureaux ne se chevauchent jamais**.

**Bibliothèque de jeu : écartée, après recherche.** Phaser 4 est le plus complet mais pèse ~1 Mo pour de la physique, de l'audio et des scènes inutilisées ici, et veut posséder la boucle de rendu. PixiJS n'a ni caméra ni tilemap — il faudrait réécrire ce qui existe. Le renderer maison fait ~200 lignes testées, sans dépendance. Le vrai gain d'une bibliothèque serait l'édition de cartes (LDtk/Tiled) et les assets, pas le rendu.

**MCP de pixel art : écartés pour la même raison que le CDN.** PixelLab, Sprite Cook et consorts sont des services distants, ce qui contredit §7 (rien ne quitte la machine). Un MCP local sur Aseprite serait l'exception acceptable. À défaut, un tileset CC0 empaqueté localement.

**Tout se fait depuis la carte.** Cliquer une pièce — plutôt qu'un personnage — ouvre le panneau de la société : embaucher, choisir ses sous-agents, la retirer du village. La vue **Liste** garde l'affichage dense en cartes, mais plus rien n'y est exclusif.

**Les sous-agents s'affectent par société.** La bibliothèque reste globale ; chaque société en choisit un sous-ensemble, et c'est celui-là que propose le formulaire d'embauche. Vingt modèles en cases à cocher à chaque embauche est inutilisable, et la plupart n'ont aucun sens sur un dépôt donné — un expert Angular n'a rien à faire dans un projet Rust. Le choix se fait là où c'est justement la tâche.

Stocké dans une table `society_agents` plutôt qu'une colonne : retirer une société emporte son affectation, et un nom de modèle s'interroge au lieu de vivre dans un blob. Le nom ne référence la bibliothèque que par convention — les modèles sont des fichiers, et une clé étrangère vers un dossier n'existe pas ; une affectation nommant un modèle supprimé est simplement ignorée à la lecture.

Une entrée **Liste** garde l'ancien affichage en cartes : la carte est plus lisible d'un coup d'œil, la liste reste plus dense.

### Un vrai shell, à côté de l'agent — 2026-08-17

**Le terminal de cette app n'est pas un shell.** C'est la session Claude Code du manager : ce qu'on y tape est un message à l'agent, pas une commande. Donc quand un agent termine par « maintenant lance `git push -u origin …` », il n'y avait **nulle part dans l'application** où l'exécuter — précisément ce que le PRD promettait de ne jamais arriver.

Le correctif ne coûte presque rien, parce que tout existait déjà : le daemon possède un pool de pseudo-terminaux et la page sait déjà en dessiner un. Un shell n'est qu'un processus de plus dans ce pool, sous **un identifiant à lui**. Deux onglets dans l'en-tête — `agent` et `shell` —, un seul xterm qui rejoue le tampon de celui qu'on affiche.

**Le préfixe `sh:` porte l'invariant.** `livePtys` est comparé aux identifiants de **managers** pour décider qui est orphelin : un shell répondant à l'identifiant de son manager ferait passer une session morte pour vivante, et l'arrêter emporterait le terminal de l'agent. Vérifié en conditions réelles, shell ouvert : le manager reste `orphan`.

**Le shell démarre à la première demande**, pas à l'embauche : la plupart des managers n'en auront jamais besoin, et un PowerShell par manager qui dort est un processus par manager qui dort. Réouvrir l'onglet rattache celui qu'on avait laissé, avec son historique et son répertoire courant.

**PowerShell plutôt que `cmd`** sous Windows : c'est ce que tape l'utilisateur de cette machine, et les commandes que donnent les agents sont écrites pour lui. Ailleurs, `$SHELL`, en interactif. Et le même environnement assaini que les sessions — un `claude` lancé depuis ce shell doit écrire son transcript comme les autres.

**Congédier tue aussi le shell**, pour la même raison que l'aperçu : sous Windows, un processus assis dans un dossier empêche de le supprimer.

### Y toucher soi-même — 2026-08-17

Un worktree de manager est un dossier ordinaire avec une copie de travail ordinaire dedans : l'éditer à la main ne demande aucun mode spécial, seulement de savoir **où il est**. C'était tout le manque — le chemin vivait dans la base du daemon et n'apparaissait nulle part à l'écran.

Deux boutons, dans l'en-tête du terminal d'un manager (son workspace) et dans le panneau d'une société (le dépôt) : **dossier** et **éditeur**. Le second n'apparaît que si `code` répond sur cette machine — un bouton qui propose VS Code là où il n'est pas est un bouton qui ne fait qu'échouer. Le chemin complet s'affiche aussi en pied du terminal, **sélectionnable**, parce que le geste suivant est presque toujours de le coller ailleurs.

**La page n'envoie jamais de chemin.** Elle demande « ce manager » ou « cette société », et le daemon résout le dossier lui-même. Un client capable de nommer un répertoire serait un client capable de faire ouvrir n'importe quoi. Vérifié : un `dir` envoyé depuis la page est ignoré, la réponse est « aucune cible ».

**Les refus valent plus que le succès ici.** Un workspace congédié n'existe plus, un chemin peut désigner un fichier, un éditeur peut ne pas être installé : chacun revient en une phrase actionnable, parce que l'alternative est un bouton qui ne fait rien et ne dit rien.

**Et une leçon sur les tests eux-mêmes.** La première version du test de refus appelait `openFolder(dir, {mode:'editor'})` — sur une machine qui a VS Code, ça n'a rien refusé du tout : ça a **ouvert un éditeur sur un dossier temporaire**. Une suite de tests qui ouvre des fenêtres sur la machine qui l'exécute est une suite que personne ne veut lancer. Le contrôle du dossier passe avant tout lancement, donc un dossier absent exerce le refus sans le moindre effet de bord.

### Lancer le projet et le regarder — 2026-08-17

Un bouton **« lancer le projet »** dans l'en-tête du terminal d'un manager, et un autre dans le panneau d'une société. Il démarre le serveur de dev du dépôt et devient le lien dès qu'on sait où il écoute. Le manager lance **son** workspace — c'est tout l'intérêt : on regarde ce que cet agent a construit, pas le dépôt d'avant. La société lance le dépôt tel qu'il est sur le disque.

**Le port est tout le problème.** Le principe du village est d'avoir plusieurs managers sur un même dépôt, et chacun lancerait le même `npm run dev` sur le même port par défaut : le deuxième meurt, ou atterrit ailleurs sans le dire. Un port libre est donc réservé d'abord et passé en `PORT`. Puis l'URL réellement annoncée est relue dans la sortie, parce que **c'est le serveur qui sait où il écoute, pas nous**.

**Trois façons d'apprendre l'URL, dans cet ordre de confiance.** L'annonce dans la sortie (`Local: http://localhost:…`, quel que soit l'habillage du framework) ; à défaut, une sonde TCP sur le port qu'on a donné, car un serveur muet reste un serveur ; et l'annonce corrige la sonde si elle arrive après — le port s'ouvre souvent une fraction de seconde avant la bannière, donc l'URL est très souvent déduite puis confirmée.

**Et quand rien n'écoute, on le dit.** Vérifié en conditions réelles sur `calame`, dont le `dev` lance une CLI : la première version inventait `http://127.0.0.1:<port>` au bout de 30 secondes, c'est-à-dire **un lien vert vers une connexion refusée**, qui se lit comme une app cassée au lieu d'un projet qui n'a jamais été un site. D'où un état à part, `headless` : « tourne, rien à ouvrir ». Un `dev` qui se termine avec 0 est *arrêté*, pas *échoué* — c'est un script one-shot qui a fini son travail.

**Deux défauts trouvés en usage réel sur `capacitor-hsh` — écran vert, onglet mort.** Indépendants, et ils se cumulaient.

Le premier : **`ng serve` ignore `PORT`**. Toute l'allocation de port libre ne servait à rien pour un projet Angular — il va sur 4200 quoi qu'on lui dise, 4200 était déjà pris, et il mourait sur `Port 4200 is already in use` après avoir posé une question interactive à laquelle personne ne pouvait répondre. C'est exactement la collision que le port libre existe pour empêcher. Le port est donc aussi passé en `--port`, mais **seulement aux commandes connues pour l'accepter** : ajouter un drapeau inconnu à un script quelconque, c'est casser les scripts qui marchaient.

Le second, celui qui produisait le lien mort : **`localhost` n'est pas `127.0.0.1`**. Angular écoute sur `localhost`, ce qui sous Windows veut dire `::1` et rien d'autre. `findUrl` « nettoyait » l'hôte annoncé en `127.0.0.1` — une adresse où ce serveur n'a jamais écouté. Mesuré : `GET http://localhost:64053/` → **200** ; `GET http://127.0.0.1:64053/` → **connexion refusée**. L'hôte annoncé est désormais conservé tel quel, seules les adresses qu'un navigateur ne peut pas suivre (`0.0.0.0`) sont remplacées, et la sonde frappe **sur les deux piles**.

**Et seul npm avale le `--`.** Corollaire immédiat du correctif précédent, trouvé en le vérifiant sur un projet pnpm : pnpm et yarn transmettent le séparateur au script comme un argument ordinaire, si bien que `next dev --turbopack -- --port 62040` faisait lire `--port` à Next comme le nom du dossier du projet — `no such directory: …\--port`. Le vecteur d'arguments est donc construit par gestionnaire, et testé sans rien lancer.

**Éteindre depuis la carte : clic droit sur l'écran.** Action secondaire, bouton secondaire. Le `×` du panneau et de l'en-tête du terminal restent, mais ils obligeaient à quitter la carte pour arrêter un serveur qu'on voit d'ici. Le survol l'annonce, parce qu'un geste dont personne n'est informé n'existe pas.

**Un processus qu'on ne voit pas est un processus qu'on ne peut pas arrêter.** L'état `headless` n'était pas compté parmi les vivants : un second clic sur un projet qui ne sert rien en lançait **un deuxième à côté du premier**, et le premier, plus enregistré nulle part, ne pouvait plus être tué. Trouvé en se demandant simplement comment on éteint.

**La règle qui rend cette classe de bug impossible : rien ne passe au vert sans une connexion réussie.** Une URL annoncée est une promesse sur l'avenir ; un `connect` qui aboutit est un fait. Quelle que soit la source — bannière ou sonde — on frappe avant de donner un lien, et une URL que personne ne sert ne devient jamais un lien vert.

**Le kill d'arbre peut rater l'enfant qu'il visait.** `taskkill /T` parcourt les descendants qui existent *à cet instant* : arrêter un aperçu une seconde après l'avoir lancé attrape `cmd.exe` et `npm` en plein spawn, et le serveur que npm était en train de lancer naît juste après le balayage. **Trouvé par le test, pas en théorie** : la suite mettait 61 secondes à rendre la main au lieu de 2. Le port est donc balayé aussi, une seconde plus tard — qui écoute sur le port qu'on a donné, si c'est un `node.exe`, est le serveur qu'on a manqué. Restreint à node et à notre port, parce que tuer par port est sinon un excellent moyen d'abattre autre chose.

**Congédier tue l'aperçu d'abord, et ce n'est pas de la politesse.** Congédier supprime le worktree, et sous Windows un dossier ne s'efface pas tant qu'un processus y tient des fichiers ouverts : un serveur de dev qui surveille `node_modules` transformait la suppression en erreur de permission incompréhensible, longtemps après que quiconque puisse faire le lien.

**Rien n'est persisté.** Un aperçu est un processus, et un processus ne survit pas au redémarrage du daemon — le noter en base ressusciterait une URL qui ne répond à rien.

**Des écrans sur la carte, à deux niveaux.** Le bouton dans un panneau ne se voit pas ; le village, si. Un **écran devant chaque bureau** — il lance le dépôt tel qu'il est sur le disque — et un **écran à chaque poste dans la pièce**, qui lance *ce worktree-là*, c'est-à-dire ce que ce manager a construit. C'est la distinction qui compte : on compare une version d'agent, pas le dépôt d'avant.

La vitre est la case de teinte du sprite, exactement comme la couleur d'un personnage : une seule définition sert tous les états — éteint, blanc au démarrage, vert en ligne, gris acier quand ça tourne sans rien servir, rouge quand c'est mort. **L'ambre est écarté volontairement** : partout ailleurs dans ce village l'ambre veut dire qu'un agent est bloqué et t'attend, et un serveur qui démarre n'attend rien.

**La lueur porte plus loin que le sprite.** Au zoom où un écran fait six pixels de large, aucun état ne se lit — mais on voit lesquels sont allumés. Elle respire lentement, parce qu'un rectangle vert immobile se lit comme de la décoration. Le port s'affiche sous les écrans allumés, en espace écran, dès qu'on est assez près.

**Le clic sur la vitre passe avant tout le reste.** Un écran posé dans une pièce est dessiné par-dessus le plancher : cliquer la vitre doit vouloir dire l'écran, pas la société derrière. Le test qui compte est celui-là — les deux tests de collision répondent pour ce point, et c'est l'ordre qui tranche.

**Un poste partagé n'a qu'un écran.** Deux managers dans le même worktree, c'est un seul dossier à servir ; l'aperçu appartient au répertoire, pas à la personne.

**Le flux ne transporte que des changements**, donc une page ouverte alors qu'un serveur tourne déjà verrait tous ses écrans éteints. Une liste au démarrage règle ça — sans elle, la carte ment jusqu'au prochain événement.

**L'onglet ne s'ouvre pas toujours tout seul, et c'est expliqué.** Le serveur met des secondes à s'annoncer ; le clic est fini depuis longtemps, et les navigateurs bloquent `window.open` hors geste utilisateur. L'ouverture est tentée, et quand elle est refusée le lien reste à l'écran en le disant. Le deuxième clic passe toujours, lui.

### Bibliothèque de skills — 2026-08-17

Le jumeau de la bibliothèque de sous-agents : une entrée **Skills** au menu, création et édition, import depuis un dépôt, affectation par société, installation à l'embauche, ajout et retrait sur un manager déjà au travail. Volontairement la même disposition et les mêmes mots — deux bibliothèques qui se comporteraient différemment feraient deux choses à apprendre au lieu d'une.

**La seule vraie différence tient en un mot : un skill est un DOSSIER.** Un sous-agent est un fichier ; un skill est `<nom>/SKILL.md` plus ce qu'il embarque — `scripts/`, `references/`, des images. Copier le seul `SKILL.md` d'un skill qui porte des scripts installe un skill qui décrit des outils qu'il n'a plus, **et cet échec est silencieux** : rien ne plante, l'agent lit simplement des instructions qui mentent. Tout le module déplace donc des dossiers entiers, et c'est ce que vérifie le test central.

**L'éditeur ne possède que trois clés de frontmatter** — `name`, `description`, `allowed-tools`. Un skill adopté depuis un dépôt peut en déclarer d'autres ; les perdre au premier enregistrement serait modifier le travail de quelqu'un d'autre sans le lui dire. Les clés inconnues sont relues sur le disque et réécrites telles quelles. Les fichiers joints ne sont jamais touchés, et l'interface les **affiche** : un skill qui embarque des scripts ne doit pas ressembler à un simple fichier texte qu'on peut réécrire.

**Deux tables, pas une colonne `kind`.** `society_skills` est le jumeau de `society_agents`. Une ligne nommant un skill n'est pas interchangeable avec une ligne nommant un sous-agent : elles se choisissent au même endroit mais se copient depuis des dossiers différents. Deux tables ne coûtent rien et ne peuvent pas se confondre — testé, justement.

**Une liste absente n'est pas une liste vide.** Le panneau de la carte envoie toujours un ensemble, vide compris, et ce choix est respecté. La vue **Liste**, qui n'a pas de sélecteur de skills, n'envoie rien : l'embauche retombe alors sur l'affectation de la société, au lieu de livrer un manager déshabillé de ce qu'on venait de lui affecter.

**Le marqueur d'un skill est un carré, et sans couleur.** Les pastilles rondes colorées sont déjà prises : elles portent la couleur d'un sous-agent, celle que son personnage porte sur la carte. Emprunter cette palette dirait que les skills sont des agents ; l'ambre dirait qu'ils sont bloqués. La forme suffit.

**Et le même aveu que pour les sous-agents :** `.claude/skills` est lu au démarrage de la session. Toute modification sur un manager en cours affiche la bannière avec le bouton qui l'applique vraiment. Les deux listes partagent cet avertissement — une session relancée pour un skill récupère aussi un sous-agent — donc elles partagent le panneau, en deux onglets.

### La caméra se déplace au glisser et zoome à la molette — 2026-08-17

**Le défilement par les bords est retiré.** Sur le papier c'était Age of Empires ; en usage c'est un piège, parce que la carte n'occupe pas l'écran entier. Tout ce qui compte — le terminal, le panneau d'une société, le menu — est **au-delà d'un bord**, donc chaque trajet du pointeur vers l'interface faisait fuir le village avant qu'on l'atteigne. Un déplacement déclenché sans intention n'est pas un déplacement, c'est une dérive.

**Le zoom le remplace, et fait mieux que le remplacer.** La molette zoome sur le pointeur, sans modificateur. Trois boutons en bas à droite pour ceux qui les cherchent, et le pourcentage est lui-même le bouton « voir tout le village ». 100 % est l'échelle de dessin (×3), pas un 1:1 qui ne veut rien dire ici.

**Le zoom est ancré sur le curseur, pas sur le centre.** L'implémentation évidente — multiplier l'échelle et laisser le centre en place — fait glisser ce qu'on visait pendant qu'on s'en approche, et on le poursuit à la souris. Ancrer coûte deux lignes : on convertit le point sous le curseur en coordonnées monde avant, et on replace la caméra pour qu'il y retombe après.

**Le village entier au premier affichage.** La carte s'ouvre cadrée sur tout ce qui existe, jamais grossie au-delà de l'échelle naturelle : cadrer un bureau unique à la fenêtre en ferait un dessin animé, et « tout le village » demande à voir l'ensemble, pas à remplir l'écran.

**Ce qui a failli coûter cher : la boucle de tuiles est bornée par la fenêtre, pas par le monde.** Elle croît donc au carré du dézoom — à l'échelle minimale, ~45 000 `drawImage` par image pour des mouchetures plus petites qu'un pixel écran. Sous ×1, l'herbe et l'eau deviennent deux rectangles, et les pièces des bandes pleines ; personne ne peut voir la différence à cette distance, et la molette reste fluide. Même logique pour les étiquettes de branche : sous ×1,4 elles forment un tapis gris et disparaissent, le nom de la société reste.

**La caméra est arrondie en pixels *écran*.** Elle l'était en pixels monde, ce qui suffisait à échelle entière ; à une échelle fractionnaire un pixel monde vaut une fraction de pixel écran, et la grille de tuiles grouillait pendant le glissement.

### Bibliothèque de sous-agents — 2026-08-01

Un menu de gauche apparaît, avec deux vues : **Village** et **Sous-agents**. La seconde est une bibliothèque de modèles que l'on crée, édite, et **assigne à un manager au moment de l'embauche**.

**Le format est celui de Claude Code, pas un format à nous.** Un modèle est littéralement un fichier `.claude/agents/<nom>.md` — frontmatter YAML puis prompt système — rangé dans `~/.agent-village/agents/`. Assigner revient donc à **copier un fichier** : aucune traduction, rien à perdre dans un aller-retour, et un modèle édité à la main dans un éditeur apparaît tel quel dans l'app.

**La copie est un instantané.** Le manager reçoit les modèles tels qu'ils étaient le jour de son embauche ; éditer un modèle ensuite ne réécrit jamais les instructions sous lesquelles un agent travaille déjà. C'est testé.

**L'installation précède le spawn**, et c'est un ordre porteur : Claude Code lit `.claude/agents` à son démarrage, donc un modèle qui arrive une seconde trop tard est un modèle que le manager ne verra jamais. Le test capture le contenu du dossier *au moment du spawn*, pas après.

**Import depuis une société.** La plupart des projets qui utilisent des sous-agents en ont déjà de bons — 6 dans `capacitor-hsh`, 4 dans `calame`. On les adopte d'un clic plutôt que de les retaper.

**Le nom est validé, jamais échappé** : il devient un nom de fichier *et* l'identifiant sur lequel Claude Code fait la correspondance. `../../evil` est refusé avant que rien n'atteigne le disque.

**Ajouter ou retirer un sous-agent à un manager déjà au travail**, depuis le panneau du terminal. Avec une réserve qui change tout, et qui est **vérifiée en documentation avant d'être codée** : Claude Code lit `.claude/agents` **au démarrage de la session** et ne surveille jamais le dossier ensuite. Écrire le fichier ne change donc rien tant que la session n'est pas relancée.

Le panneau refuse de faire semblant : chaque modification lève un bandeau ambre portant le bouton qui l'applique réellement — `manager:reload`, soit un arrêt suivi d'un `--resume`, donc un nouveau processus et la même conversation. **Un contrôle qui ne fait silencieusement rien est pire que pas de contrôle.**

Retirer un sous-agent à un manager ne touche pas le modèle dans la bibliothèque, et c'est testé.

Une correction au passage : `AGENTS_DIR` était figé au chargement du module. Un test qui redirige `HOME` obtenait une copie neuve du module tandis que `hiring.mjs` gardait l'ancienne — les modèles étaient écrits dans un dossier et lus dans un autre. La résolution est devenue paresseuse, ce qui supprime la classe entière de problème.

### Le village ne montre que ce qu'il fait tourner — 2026-07-31

**Le modèle est réduit à ce qu'il aurait toujours dû être : société → worktrees → manager et ses sous-agents.** Une société est un dépôt que tu as ajouté ; ce qu'elle contient, ce sont des checkouts isolés, un par branche, chacun avec l'agent qui y travaille.

Les sessions lancées hors de l'app **ne sont plus projetées du tout**. Le RFC §3.2 les affichait en lecture seule, au motif que « les montrer ne coûte rien et le village aurait l'air cassé sans elles ». C'était vrai tant qu'il n'y avait rien d'autre à l'écran ; c'est devenu faux dès qu'il y a de vrais managers.

Claude Code écrit un transcript par session et le village en lisait **sept jours**. Mesuré : `capacitor-hsh` à lui seul apportait **7 personnages** — sept conversations terminées, non pilotables, qui enterraient tout ce qui comptait.

**Deux tentatives ratées avant la bonne, et c'est la leçon.** D'abord filtrer les vestiges de workspaces supprimés ; puis masquer les sessions externes derrière un bouton « Historique ». Les deux traitaient le symptôme : elles déplaçaient l'encombrement au lieu de constater que ces sessions n'avaient jamais eu leur place dans ce modèle. Le correctif honnête **supprime du code** au lieu d'en ajouter — `prettyProjectName`, `societyOfWorkspace`, les sociétés `ext:`, le drapeau `managed`, le bouton et sa préférence persistée sont partis.

Une société sans manager reste affichée : c'est là que vit le bouton d'embauche, et une société vide est une invitation, pas un défaut.

### Les fantômes du pool — 2026-07-31

Constaté en usage réel : **huit sociétés à l'écran, dont quatre inventées par le village lui-même** — `spare336`, `spare8b8`, `spareed6`, `sparef66`.

Claude Code tient un dossier de transcripts **par répertoire de travail**, et ces dossiers survivent au répertoire. Chaque workspace pré-chauffé du pool (`C:\av\w\<société>\spare???`) laissait donc le sien derrière lui. Le daemon les relisait, ne trouvait aucun manager correspondant en base, en concluait « projet étranger » et fabriquait une société en lecture seule par workspace mort.

Le tri de §3.3 raisonnait sur la base seule, alors que le daemon **connaît sa propre racine de workspaces**. La règle manquante : une session ayant tourné sous cette racine n'est jamais un projet étranger, quoi qu'en dise la base.

Le chemin porte l'identifiant de société (`<root>/<societyId 8>/<managerId 8>`, conséquence de la contrainte `MAX_PATH`), donc un workspace dont la société existe encore est **rattaché** à elle — une session lancée à la main dans un worktree reste visible. Tout le reste est le vestige d'un workspace disparu, et n'est pas affiché.

Trois tests encodent la règle, parce qu'elle n'est pas devinable en relisant le code.

---

## M4 — Sociétés

**Taille :** M · **Dépend de :** M2 · **Parallélisable avec M3**

- [ ] `src/git/repo.mjs` — lecture de `origin`, de la branche par défaut, validation que le chemin est bien un dépôt git.
- [ ] Ajout par **dossier local** : sélection d'un chemin, aucun clone, le dépôt principal n'est jamais modifié par l'app.
- [ ] Ajout par **URL GitHub** : clone dans `~/.agent-village/societies/<nom>`.
- [ ] Persistance en base, rechargement au démarrage du daemon.
- [ ] Gestion des cas d'erreur : chemin qui n'est pas un dépôt, URL injoignable, dépôt déjà ajouté, dépôt sans `origin` (légitime — un dépôt purement local reste une société valide).
- [ ] Messages `society:add` / `society:remove` au protocole.

**Acceptation :** ajouter un dépôt local et un dépôt cloné depuis une URL ; les deux survivent à un redémarrage du daemon ; les cinq cas d'erreur produisent un message lisible, jamais une exception non gérée.

---

## M5 — Workspaces git

**Taille :** M · **Dépend de :** M4, M0

Isolation seule, sans lancement de session. Le jalon qui rend la parallélisation possible.

- [ ] `src/git/worktree.mjs` — `git worktree add <dir> -b <branch> <defaultBranch>`, **arguments en tableau, jamais d'interpolation de chaîne** : une mission est du texte utilisateur qui finit près d'un nom de branche.
- [ ] Nommage de branche : `village/<slug-de-mission>-<6 hex>`. Tester avec une mission contenant accents, espaces, barres obliques et guillemets.
- [ ] **Racine courte et fixe** : `C:\av\<societyId 8>\<managerId 8>`. Le nom de mission ne va **jamais** dans le chemin — il va dans la branche, qui n'a pas de limite. Conséquence de M0.
- [ ] **Garde `MAX_PATH` au démarrage** : longueur de la racine + lecture de `LongPathsEnabled`. Refus de démarrer avec un message actionnable plutôt qu'un échec de suppression une heure plus tard.
- [ ] Installation des dépendances selon la stratégie de pool retenue en M0 (voir M6).
- [ ] Détection d'arbre sale, détection de branche non fusionnée.
- [ ] Suppression **gardée** : refusée sur arbre sale ou branche non fusionnée, sauf confirmation explicite portant le décompte des fichiers perdus.
- [ ] **Suppression en trois temps, dans cet ordre** — mesuré nécessaire en M0, où `git worktree remove` **et** `robocopy /MIR` ont tous deux échoué :
      1. `git worktree prune` d'abord — déréférence côté dépôt, instantané. Le dépôt de l'utilisateur est propre même si l'effacement disque échoue.
      2. Renommage vers une racine très courte (`C:\av-gc\<id>`) — instantané, ne traverse rien, redonne la marge sous `MAX_PATH`.
      3. Effacement via l'API à préfixe `\\?\`, **en file d'attente et en fond**. Jamais synchrone : la traversée seule dépasse 5 minutes.
- [ ] État `deleting` affiché — le personnage quitte le village immédiatement, le disque se libère ensuite.
- [ ] Gérer l'échec d'effacement (handle ouvert, antivirus) : réessai au prochain démarrage du daemon, jamais de blocage.
- [x] **Explorateur de diff** : l'arborescence complète du projet, les fichiers modifiés en vert **et tous leurs dossiers parents avec eux**, le avant/après à droite, en plein écran. Un changement est enterré six dossiers plus bas : ne marquer que le fichier revient à le cacher, alors que le vert propagé transforme l'arbre en carte. Seuls les chemins menant à une modification sont dépliés à l'ouverture. La liste vient de `git ls-files`, jamais du disque — c'est ce qui tient `node_modules` dehors (1234 fichiers au lieu de cent mille sur un vrai projet).
- [x] Diff de fin de mission : `git diff --stat <base>...HEAD` (trois points — ce que le manager a fait, pas ce que la base a bougé) + `git log --oneline`, **plus le travail en cours**. Constaté en usage : `base...HEAD` ne voit que le commité, et un manager au travail n'a rien commité — le panneau annonçait « aucun fichier modifié » sur un workspace qui venait d'être édité. `diff --stat HEAD` couvre l'indexé et le non-indexé, et les fichiers non suivis sont listés à part puisque aucun diff ne les montrera jamais.
- [ ] Test : deux worktrees simultanés sur le même dépôt, écriture dans le même fichier depuis les deux, aucun conflit.
- [ ] Test : suppression d'un workspace dont un fichier est verrouillé — le dépôt doit rester cohérent.

**Acceptation :** trois worktrees coexistent sur un dépôt, chacun sur sa branche ; la suppression d'un arbre sale est refusée ; une mission contenant `../` ou des guillemets produit un nom de branche valide et inoffensif ; **un échec d'effacement disque ne laisse jamais le dépôt de l'utilisateur incohérent**.

---

## M6 — Embauche et sessions

**Taille :** L · **Dépend de :** M5

Le moment où un personnage naît d'une phrase.

- [ ] **Pool de workspaces pré-chauffés** — conséquence directe des 37,3 s mesurées en M0. Un workspace prêt d'avance par société (taille configurable, défaut 1), créé et installé en fond, à vide.
- [ ] Réclamation d'un workspace chaud à l'embauche : renommage de branche sur un arbre déjà installé, de l'ordre de la seconde. C'est ce qui restaure le critère « 15 s » du PRD.
- [ ] Réapprovisionnement du pool déclenché immédiatement après une réclamation.
- [ ] État `preparing` quand le pool est vide (deux embauches coup sur coup) : le personnage apparaît **immédiatement**, en train de s'installer à son bureau, et démarre sa mission à la fin de l'installation. Jamais d'écran figé.
- [ ] `src/claude/session.mjs` — `crypto.randomUUID()` **avant** le spawn, passé en `--session-id`.
- [ ] Spawn via PTY : `claude --session-id <uuid> --name <label> <mission>`, `cwd` = le worktree.
- [ ] **Mode permissions normal.** Jamais `--dangerously-skip-permissions` : bypasser supprimerait la moitié des blocages à afficher (§4).
- [ ] `src/claude/pty.mjs` — pool d'un PTY par manager, propriété du daemon, indépendant de toute connexion navigateur.
- [ ] Buffer circulaire de 256 Ko par PTY.
- [ ] Liaison au transcript par recherche d'uuid, avec **délai de grâce de 15 s** avant `crashed` (le fichier n'existe pas immédiatement après le spawn).
- [ ] Message `manager:hire` : mission en entrée, worktree + branche + session en sortie.
- [ ] Message `manager:stop`.
- [ ] Apparition automatique des sous-agents dès l'écriture de leur `.meta.json`, avant même leur première action.
- [ ] Test : embaucher deux managers sur la même société simultanément, vérifier qu'aucun ne récupère le transcript de l'autre.

**Acceptation :** avec le pool garni, écrire une mission fait apparaître un personnage **au travail en moins de 15 s** dans le bon worktree — le critère du PRD, restauré malgré les 37,3 s d'installation. Pool vide, le personnage apparaît quand même immédiatement en `preparing`. Ses sous-agents apparaissent autour de lui quand il en crée. Deux embauches simultanées ne mélangent ni leurs transcripts ni leurs workspaces.

---

## M7 — Terminal interactif

**Taille :** M · **Dépend de :** M6

L'exigence dure du PRD : reprendre la main au clavier.

- [ ] `xterm.js` servi depuis le disque, jamais depuis un CDN.
- [ ] `public/terminal.js` — attachement au clic sur un personnage.
- [ ] **Rejeu du buffer** d'un bloc à l'attachement : l'historique visuel est là même en ouvrant la fenêtre une heure après le lancement.
- [ ] `pty:input` — la frappe clavier arrive au PTY.
- [ ] `pty:resize` — taille fixe `120×34` par défaut ; un client qui demande explicitement une autre taille l'impose. On ne suit pas la fenêtre du navigateur (reflow permanent si deux onglets diffèrent).
- [ ] **Détachement ≠ arrêt.** Fermer l'onglet laisse le PTY vivant.
- [ ] Attachement multiple : deux onglets sur le même terminal reçoivent le même flux.
- [ ] Test : taper une commande, détacher, rattacher, vérifier que la sortie produite pendant le détachement est présente.

**Acceptation :** cliquer un personnage ouvre son vrai terminal ; on y répond à une question et on valide une permission ; fermer l'onglet n'interrompt rien ; le rattachement restitue l'historique.

---

## M8 — Blocages et notifications

**Taille :** M · **Dépend de :** M7, M1

Le cœur de la valeur. Tout ce qui précède existe pour rendre ce jalon possible.

- [ ] Détection **question** depuis le transcript : `AskUserQuestion` en attente, libellé construit depuis les `header`.
- [ ] Détection **permission** depuis le flux du PTY : motifs figés en M0, déclenchement après le silence calibré en M0. Le silence est la condition discriminante — un agent qui produit encore du texte n'attend pas.
- [ ] Sortie de l'état `blocked` dès que le flux reprend ou que le résultat d'outil apparaît.
- [ ] `src/notify/alerts.mjs` — hash de blocage (`managerId` + nature + libellé).
- [ ] **Dédoublonnage sur transition de hash uniquement.** Sans cela un agent bloqué dix minutes émet six cents notifications.
- [ ] Web Notifications API, permission demandée au premier geste utilisateur.
- [ ] Son distinct selon `question` ou `permission`.
- [ ] Accumulation côté daemon quand aucune page n'est ouverte, rejeu en résumé à la reconnexion (« 3 agents t'attendent »).
- [ ] Mise en évidence visuelle : le personnage lève la main, le contour de sa société pulse.
- [ ] Test : provoquer une question et une permission, mesurer le délai de détection.

**Acceptation :** un agent bloqué est signalé en **moins de 30 secondes** (critère de succès n°1 du PRD), une seule notification par blocage, et fermer puis rouvrir la page restitue les blocages en attente.

---

## M9 — Fin de mission et résilience

**Taille :** M · **Dépend de :** M6

Ce qui transforme une démo en outil qu'on laisse tourner.

- [ ] Panneau de fin de mission : `--stat`, liste des commits, diff complet à la demande.
- [ ] Bouton de suppression du workspace, avec la garde de M5. **Jamais automatique.**
- [ ] Réconciliation au démarrage du daemon : tout manager en base sans processus vivant passe en `orphan`.
- [ ] Personnage `orphan` assis, avec un bouton **Réveiller**.
- [ ] Réveil : `claude --resume <sessionId>` dans le même worktree, nouveau PTY, la session reprend où elle s'était arrêtée.
- [ ] Nettoyage des PTY et du verrou à l'arrêt du daemon.
- [ ] Test : tuer le daemon brutalement pendant que trois managers travaillent, relancer, vérifier les trois en `orphan`, en réveiller un et vérifier qu'il poursuit sa mission.

**Acceptation :** tuer le daemon puis le relancer ne perd aucun travail ; un manager réveillé reprend sa conversation ; aucun processus orphelin ne survit à `stop`.

### Vérification de l'arrêt — 2026-07-31

Le troisième critère était coché sans mesure. Harnais : un daemon réel, isolé sur un `USERPROFILE` jetable, avec une session PTY vivante ; l'arrêt est demandé depuis un autre processus, comme le fait la CLI.

| Scénario | Orphelins | Verrou |
|---|---|---|
| Ancien chemin (SIGTERM externe), 3 exécutions | 0, 0, 0 | retiré |
| `stop()` actuel | 0 | retiré |
| `stop()` avec le vrai `claude.exe` dans le PTY | 0 | retiré |

**La fuite de processus supposée n'existe pas.** Windows détruit les enfants ConPTY avec le pseudo-console dès que son propriétaire meurt — y compris un petit-enfant lancé par la session. Le commentaire du code affirmait le contraire ; il a été corrigé. `pty.mjs` portait déjà la même rectification, pour la même observation mal attribuée : deux processus rescapés d'une série de tests avortée, dont le nettoyage n'avait jamais tourné.

**Ce qui était vrai, en revanche :** sous Windows, `process.kill(pid, 'SIGTERM')` ne déclenche pas le handler JS — mesuré, l'enfant sort en code 1 sans avoir rien écrit. `shutdown()` ne tournait donc jamais : ni `db.close()`, ni `http.close()`, ni `ptys.killAll()`. Les sessions mouraient quand même, mais par accident du système, pas par décision du daemon. L'arrêt passe désormais par l'API pour que ces trois fermetures s'exécutent réellement ; le tree kill reste en repli.

Piège de mesure, noté parce qu'il inversait la conclusion : la requête PowerShell qui cherchait les processus marqués portait le marqueur dans sa propre ligne de commande et se comptait elle-même. Tout scénario semblait alors fuir exactement un processus.

---

## Vérification finale, avant de considérer le produit livré

Reprise directe des critères de succès du PRD. Aucun n'est vérifié par un jalon isolé.

- [ ] Un agent bloqué est repéré en moins de 30 s.
- [ ] Trois managers tournent en parallèle sur le même dépôt, sur trois branches, sans un seul conflit de fichier.
- [ ] L'état complet de la flotte est compréhensible en une seconde, sans lire de texte.
- [ ] Lancer un nouveau chantier prend moins de 15 s.
- [ ] La fenêtre peut être fermée une demi-journée : à la réouverture, le travail a avancé.
- [ ] Une semaine d'usage réel sans rouvrir un terminal hors de l'app.

Le dernier critère est le seul qui compte vraiment, et le seul qu'aucun test automatique ne couvre.
