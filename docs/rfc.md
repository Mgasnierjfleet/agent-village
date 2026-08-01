# RFC — Agent Village : cockpit local de flottes d'agents Claude Code

**Statut :** Proposé
**Date :** 2026-07-31
**PRD :** [`docs/prd.md`](./prd.md)
**Cible :** Windows 11, Node ≥ 22.5 (validé sur 24.14)

---

## 1. Résumé

Un daemon local possède la flotte : il crée les workspaces, lance les sessions Claude Code dans de vrais pseudo-terminaux, lit les transcripts que Claude Code écrit déjà sur disque, et diffuse un état agrégé à une page web servie sur `127.0.0.1`. L'interface n'est qu'une vitre — la fermer n'arrête rien.

Deux paris structurent le design :

1. **L'état se lit, il ne se demande pas.** Claude Code écrit déjà tout ce dont on a besoin dans `~/.claude/projects/`. Le daemon n'interroge aucune API : il dérive l'état d'un agent en appariant les `tool_use` et les `tool_result` de la queue de son transcript. Un `tool_use` sans résultat = une action en cours. Ce seul invariant donne l'occupation, le blocage et la fin de mission.
2. **Le daemon impose l'identité, il ne la devine pas.** `claude --session-id <uuid>` permet au daemon de choisir l'identifiant de session avant le lancement. Le transcript est donc localisable par nom de fichier, sans dépendre de la règle de nommage des dossiers projet ni d'une heuristique « fichier le plus récent ».

Le reste du système découle de ces deux points.

## 2. Non-goals

Repris du PRD parce qu'ils cadrent le design : pas de `push`, pas de PR, pas de merge, pas de chef d'orchestre au-dessus des managers, pas d'embauche manuelle de sous-agents, pas d'accès réseau, pas de support d'autres agents CLI que Claude Code.

Ajout propre au RFC : **pas de reconstruction de l'affichage conversationnel**. Le terminal fait foi. L'app n'essaie pas de re-rendre joliment une conversation Claude Code — elle affiche le vrai terminal et, à côté, un état dérivé. Toute tentative de réimplémenter le rendu serait un second client à maintenir en phase.

---

## 3. Design

### 3.1 Topologie des processus

```
┌─ daemon (node, détaché) ─────────────────────────────┐
│  http + ws  ······ 127.0.0.1:7777                    │
│  store      ······ node:sqlite                       │
│  watcher    ······ ~/.claude/projects/**             │
│  pty pool   ······ 1 PTY par manager                 │
└───────────┬──────────────────────────────────────────┘
            │ ws
     ┌──────┴───────┐
     │  navigateur  │  Chrome/Edge — vitre, jetable
     └──────────────┘
```

Un seul processus daemon. Les sessions Claude Code sont ses enfants, via PTY. Le navigateur peut être fermé, rouvert, ou ouvert en plusieurs onglets — chacun reçoit le même état.

**Conséquence assumée** : les enfants meurent avec le daemon. La reprise après arrêt du daemon passe par `--resume`, voir §3.12.

### 3.2 Modèle de domaine — `src/model/world.mjs`

> **Amendement — 2026-07-31.** Le village ne projette **que les sessions qu'il a lancées**. La hiérarchie est **société → worktrees → manager et ses sous-agents** : une société est un dépôt ajouté par l'utilisateur, et ce qu'elle contient, ce sont des checkouts isolés, un par branche, chacun avec l'agent qui y travaille.
>
> La version initiale projetait aussi les sessions lancées hors de l'app, dans des sociétés en lecture seule, au motif que « les montrer ne coûte rien et le village aurait l'air cassé sans elles ». Vrai tant qu'il n'y avait rien d'autre à l'écran, faux dès qu'il y a de vrais managers : Claude Code écrit un transcript par session et le village en lit sept jours, donc une semaine de travail ordinaire devenait une foule de personnages terminés et non pilotables — un seul projet en apportait sept — qui enterraient les managers réellement au travail.
>
> Deux correctifs partiels ont été essayés avant celui-ci : filtrer les vestiges de workspaces supprimés, puis masquer les sessions externes derrière un bouton. Tous deux déplaçaient l'encombrement au lieu de constater que ces sessions n'avaient pas leur place dans ce modèle. Conséquences : `prettyProjectName`, `societyOfWorkspace`, les sociétés `ext:` et le drapeau `managed` sont supprimés ; la limitation notée plus bas sur les blocages des sessions externes devient sans objet.

```js
/**
 * @typedef {'working'|'thinking'|'blocked'|'done'|'idle'|'orphan'|'crashed'} AgentState
 *
 * @typedef {object} Society        // un projet = un repo GitHub
 * @property {string} id
 * @property {string} name          // basename du repo
 * @property {string} repoPath      // clone principal, jamais modifié par l'app
 * @property {string|null} origin   // url github, pour l'affichage seul
 * @property {string} defaultBranch
 *
 * @typedef {object} Manager        // une session Claude Code = un worktree
 * @property {string} id
 * @property {string} societyId
 * @property {string} mission       // texte saisi par l'utilisateur
 * @property {string} sessionId     // uuid imposé au lancement (§3.4)
 * @property {string} worktreePath
 * @property {string} branch
 * @property {number|null} pid
 * @property {AgentState} state
 * @property {string} action        // libellé court de l'action en cours
 * @property {Blocker|null} blocker
 *
 * @typedef {object} Subagent       // créé par le manager, partage son workspace
 * @property {string} id            // agentId du transcript
 * @property {string} managerId
 * @property {string} name          // meta.name
 * @property {string} description   // meta.description
 * @property {string} agentType     // meta.customAgentType
 * @property {string} model         // meta.model
 * @property {string} color         // meta.color — la couleur du personnage
 * @property {AgentState} state
 * @property {string} action
 *
 * @typedef {object} Blocker
 * @property {'question'|'permission'} kind
 * @property {string} label
 * @property {string} hash          // dédoublonnage des notifications (§3.11)
 */
```

Le `Village` n'est pas un objet persistant : c'est la projection `societies → managers → subagents` recalculée à chaque tick.

**Note sur `color`** : les `.meta.json` des sous-agents portent déjà une couleur attribuée par Claude Code (`green`, `orange`, …). On la reprend telle quelle. Un manager, qui n'a pas de `.meta.json`, reçoit une couleur dérivée par hachage de son `sessionId`.

### 3.3 Lecture d'état — `src/claude/transcripts.mjs`

Module unique, seul point de contact avec le format `.jsonl`. Tout le reste du système en dépend mais l'ignore (cf. risque « format non documenté » du PRD).

**Lecture par la queue.** Les transcripts atteignent plusieurs Mo (2,1 Mo mesuré sur une session réelle de dix sous-agents). On ne lit que les derniers 256 Ko, on jette la première ligne partielle, on tolère toute ligne illisible.

```js
function readTail(file, bytes = 256 * 1024) {
  const fd = fs.openSync(file, 'r');
  try {
    const { size } = fs.fstatSync(fd);
    const start = Math.max(0, size - bytes);
    const buf = Buffer.allocUnsafe(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    const text = buf.toString('utf8');
    if (start === 0) return text;
    const nl = text.indexOf('\n');       // la 1re ligne est tronquée
    return nl === -1 ? '' : text.slice(nl + 1);
  } finally {
    fs.closeSync(fd);
  }
}
```

**Cache.** Clé `filePath`, invalidée sur `(mtimeMs, size)`. Un fichier inchangé n'est jamais reparsé.

**Digestion.** Un seul passage sur les entrées :

```js
for (const e of entries) {
  if (e.type === 'ai-title')  title  = e.aiTitle;
  if (e.gitBranch)            branch = e.gitBranch;
  if (e.timestamp)            lastTs = e.timestamp;
  const content = e.message?.content;
  if (!Array.isArray(content)) continue;
  for (const b of content) {
    if (b.type === 'tool_use')    uses.set(b.id, { name: b.name, input: b.input });
    if (b.type === 'tool_result') results.add(b.tool_use_id);
  }
}
const pending = [...uses].filter(([id]) => !results.has(id));
```

L'appariement est sûr malgré la lecture partielle : un `tool_result` précède toujours son `tool_use` dans le fichier, donc un `tool_use` présent dans la queue a forcément son résultat dans la queue — sauf s'il est réellement en attente. L'inverse (un résultat orphelin dont l'appel est hors fenêtre) est sans effet.

**Dérivation de l'état :**

| Condition | État |
|---|---|
| `pending` contient `AskUserQuestion` | `blocked` (kind `question`) |
| PTY signale une invite de permission (§3.5) | `blocked` (kind `permission`) |
| `pending` non vide | `working` |
| `pending` vide et mtime < 45 s | `thinking` |
| `pending` vide et mtime > 45 s | `idle` |
| sous-agent, mtime > 120 s, dernier bloc = texte | `done` |

**Libellé de l'action.** Dérivé du nom d'outil et de ses paramètres, pour que le village soit lisible sans lire de phrase : `Bash` → `input.description`, `Read`/`Edit`/`Write` → basename du `file_path`, `Grep` → le motif, `Agent` → `input.name`, `WebSearch` → la requête. Défaut : le nom de l'outil.

### 3.4 Liaison manager ↔ transcript — `src/claude/session.mjs`

Le daemon génère l'uuid **avant** le lancement :

```js
const sessionId = crypto.randomUUID();
pty.spawn(resolveClaudeBin(), [
  '--session-id', sessionId,
  '--name', missionLabel,          // titre lisible dans /resume et le titre de fenêtre
  mission,                          // prompt initial
], { cwd: worktreePath, cols, rows, env: sanitizedEnv() });
```

Les deux appels de cette ligne ne sont pas cosmétiques : chacun corrige un échec observé au lot L0.

**`sanitizedEnv()` — sans quoi rien ne fonctionne.** Un processus Claude Code lancé depuis un environnement portant `CLAUDE_CODE_CHILD_SESSION` **n'écrit aucun transcript**. Mesuré : la sonde L0 a créé son dossier projet, exécuté sa commande, et laissé le dossier vide — pas un seul `.jsonl`. Toute la lecture d'état de §3.3 dépend de ces fichiers, et l'échec est **silencieux** : le village s'afficherait vide, sans erreur, sans indice.

Six variables `CLAUDE_CODE_*` ont été observées dans un environnement contaminé (`CHILD_SESSION`, `SESSION_ID`, `SSE_PORT`, `EXPERIMENTAL_AGENT_TEAMS`, `ENTRYPOINT`, `EXECPATH`). Le daemon retire donc **tout le préfixe `CLAUDE_CODE_`** de l'environnement transmis, plutôt que de maintenir une liste noire qui se périmera.

Le cas n'est pas théorique : il se produit dès que l'utilisateur lance le daemon depuis un terminal Claude Code — ce qui est le geste le plus naturel du monde pour ce produit précis.

**Auto-test au démarrage.** Parce que la panne est silencieuse, le daemon vérifie au premier lancement qu'une session éphémère produit bien un `.jsonl`, et refuse de démarrer sinon avec un message explicite. Un village vide doit être un village vide, jamais une panne déguisée.

**`resolveClaudeBin()` — le shim n'est pas spawnable.** Sous Windows, `claude` sur le `PATH` est un `.cmd` qui appelle un binaire natif `claude.exe`. Le spawner via PTY échoue (code 2, zéro octet, observé). Passer par `cmd.exe /c` fonctionnerait mais interposerait un processus entre le daemon et la session : `kill()` atteindrait l'enveloppe, pas Claude. On résout donc le binaire et on le lance directement.

```js
// %APPDATA%\npm\node_modules\@anthropic-ai\claude-code\bin\claude.exe
```

Surchargeable par `CLAUDE_BIN` pour les installations non standard.

Le transcript est ensuite localisé par recherche directe :

```
~/.claude/projects/*/<sessionId>.jsonl              → le manager
~/.claude/projects/*/<sessionId>/subagents/*.jsonl  → ses sous-agents
~/.claude/projects/*/<sessionId>/subagents/*.meta.json
```

**Pourquoi ne pas dériver le dossier depuis le `cwd`.** Le nom de dossier projet est un encodage du chemin de travail (`C:\Users\x\Projets\monrepo` → `C--Users-x-Projets-monrepo`), dont la règle exacte est un détail d'implémentation non documenté — l'observation montre d'ailleurs que la casse de la lettre de lecteur est reprise telle quelle du `cwd`, donc deux dossiers peuvent coexister pour un même projet selon la façon dont la session a été ouverte. Chercher le fichier par son nom d'uuid supprime cette dépendance entièrement.

Le fichier n'existe pas immédiatement après le spawn : le manager reste en `thinking` tant qu'il est absent, avec un délai de grâce de 15 s avant de passer en `crashed`.

**Sous-agents.** Le `.meta.json` frère de chaque transcript de sous-agent porte `name`, `description`, `customAgentType`, `model`, `color`, `teamName`, `spawnDepth`. C'est la source d'identité ; le `.jsonl` ne sert qu'à l'état. Un sous-agent apparaît donc dans le village dès que son `.meta.json` est écrit, même avant sa première action.

### 3.5 Détection du blocage — deux sources

C'est le cœur fonctionnel du produit et le point le plus subtil du design.

**Source A — le transcript.** Un `tool_use` `AskUserQuestion` sans `tool_result` est une question en attente, sans ambiguïté. On en extrait les `header` de chaque question pour le libellé (`Scoping`, `Sous-coll.`, …). Fiable, et disponible aussi pour les sessions externes.

**Source B — le flux du PTY.** Une demande de **permission** n'est pas garantie d'apparaître dans le transcript avant d'être tranchée : c'est une interaction d'interface, pas un appel d'outil. Le transcript ne conserve que la trace *après* décision (`toolDenialKind` en cas de refus). S'appuyer uniquement sur la source A raterait donc la moitié des blocages.

Comme le daemon possède le PTY, il inspecte le flux sortant : après un silence, si l'écran correspond à un motif d'invite, le manager passe en `blocked`. Le silence est la condition discriminante : un agent qui produit encore du texte n'attend pas.

**Calibration mesurée au lot L0.** Une capture réelle a validé le principe et corrigé trois détails :

- **Seuil de silence : 1 500 ms**, pas 800. Les silences observés avant un écran stable étaient de 1 612 ms et 2 554 ms. 800 ms produisait des faux positifs pendant les pauses de génération.
- **Le motif se cherche sur l'écran courant, jamais sur le tampon accumulé.** Erreur commise dans la sonde : une fois la première invite apparue, toutes les analyses suivantes la retrouvaient dans l'historique et signalaient un blocage permanent. Le test porte sur la queue du buffer.
- **La comparaison se fait sur une projection sans espaces.** Le TUI positionne le curseur au lieu d'émettre des espaces ; après retrait des échappements, les mots sont collés (`Entertoconfirm`, `❯1.Yes,Itrustthisfolder`). Un motif contenant une espace ne correspondra jamais.

Deux invites bloquantes ont été capturées, de structures distinctes.

**Confiance du dossier** — au premier lancement dans un répertoire neuf :

```
❯ 1. Yes, I trust this folder
  2. No, exit
Enter to confirm · Esc to cancel
```

**Permission d'outil** — la prémisse centrale de ce paragraphe, désormais **vérifiée** :

```
Bash command
  curl -sS https://example.com -o probe-out.html
  Fetch example.com to a local file
This command requires approval
Do you want to proceed?
❯ 1. Yes
  2. Yes, and don’t ask again for: curl *
  3. No
Esc to cancel · Tab to amend · ctrl+e to explain
```

Motifs retenus, exprimés sur la projection sans espaces :

| Motif | Nature |
|---|---|
| `Thiscommandrequiresapproval` | permission — le plus spécifique, à privilégier |
| `Doyouwanttoproceed?` | permission |
| `Esctocancel·Tabtoamend` | permission — pied de l'invite |
| `❯1.Yes,Itrustthisfolder` | confiance du dossier |
| `Entertoconfirm·Esctocancel` | confiance du dossier |

**Piège d'encodage** : l'option 2 contient une apostrophe typographique `’` (U+2019), pas `'`. Un motif écrit avec l'apostrophe droite ne correspondra jamais. C'est le genre de détail qu'aucune spécification ne donne et que seule une capture révèle.

**Note de méthode.** Le premier essai, sur `echo HELLO`, n'a produit aucune invite et a fait croire que les permissions ne bloquaient jamais. La commande était simplement jugée inoffensive. C'est le test qui était mauvais, pas l'hypothèse — une sonde de permission doit employer une commande réellement sensible (réseau sortant, écriture hors périmètre) pour prouver quoi que ce soit.

**Observation annexe** : le `Bash` de Claude Code s'exécute en bac à sable, réseau sortant coupé, et son répertoire de travail se résout en chemin POSIX (`/tmp/claude/…`) et non en chemin Windows. Sans effet sur la détection, mais à garder en tête pour tout ce qui compare des chemins.

**Conséquence immédiate sur §3.7 : l'invite de confiance frappe chaque nouveau workspace.** Le daemon crée un répertoire neuf à chaque embauche ; chaque manager naîtrait donc bloqué sur « Is this a project you created or one you trust? » avant d'avoir travaillé une seconde. La préparation d'un workspace du pool doit inclure la levée de cette confiance, hors du regard de l'utilisateur.

**Limitation documentée** : les sessions externes (lancées hors de l'app) n'ont pas de PTY appartenant au daemon. Leurs blocages de permission sont invisibles ; seules leurs questions le sont. C'est acceptable — l'app est censée devenir le terminal.

**Décision liée** : les sessions lancées par l'app le sont **en mode permissions normal**, jamais avec `--dangerously-skip-permissions`. Bypasser les permissions supprimerait mécaniquement la moitié des bulles `?`, c'est-à-dire la moitié de la valeur du produit.

### 3.6 Pseudo-terminal et rejeu — `src/claude/pty.mjs`

`@lydell/node-pty` — **validé sur la machine cible** : installation en 1 s, aucune compilation native, session PowerShell interactive pilotée au clavier avec conservation d'état entre deux frappes, sortie propre en code 0.

- **Un PTY par manager**, propriété du daemon, indépendant de toute connexion navigateur.
- **Buffer circulaire de 256 Ko** par PTY. À l'attachement d'un onglet, le buffer est rejoué d'un bloc : l'utilisateur retrouve l'historique visuel même s'il ouvre la fenêtre une heure après le lancement.
- **Attachement multiple** : plusieurs onglets peuvent regarder le même terminal.
- **Redimensionnement** : le PTY garde une taille fixe (`120×34`) tant qu'un seul client est attaché à la taille par défaut ; un client qui demande explicitement une autre taille l'impose. On ne suit pas la fenêtre du navigateur, sous peine de reflow permanent quand deux onglets diffèrent.
- **Détachement ≠ arrêt.** Fermer l'onglet laisse le PTY vivant.

Côté navigateur, `xterm.js` — seule dépendance front, servie localement, jamais depuis un CDN.

### 3.7 Workspaces git — `src/git/worktree.mjs`

**Création.** Le clone principal d'une société n'est jamais modifié par l'app. Chaque manager reçoit :

```bash
git -C <repoPath> worktree add <villageHome>/<society>/<branch> -b <branch> <defaultBranch>
```

Nommage de branche : `village/<slug-de-mission>-<6 hex>`. Le slug rend la branche lisible dans `git branch`, le suffixe garantit l'unicité.

**Le point dur : `node_modules`.** Un worktree git ne copie pas les dépendances installées. Sur un monorepo pnpm, embaucher un manager impliquerait un `pnpm install` complet.

**Mesuré au lot L0** sur un monorepo pnpm réaliste (Windows 11, NTFS, store pnpm chaud) :

| Opération | Coût |
|---|---|
| `git worktree add --detach` | **596 ms** |
| `pnpm install --prefer-offline --frozen-lockfile` | **37,3 s** |
| Disque additionnel par worktree | **quasi nul** — liens durs vers le store confirmés (`nlink` 3–4) |
| Traversée complète de `node_modules` | **> 5 min** |

Trois conclusions, dont deux invalident le design initial.

**1. L'installation synchrone est morte.** 37 s contre un critère PRD de 15 s. Et ces 37 s ne sont pas du téléchargement : le store est chaud et l'installation est `--prefer-offline`. C'est le coût de création de centaines de milliers d'entrées de répertoire sur NTFS. Aucune amélioration de réseau ou de cache n'y changera quoi que ce soit, et le chiffre croît avec le nombre de dépendances.

**2. Le pool de workspaces pré-chauffés est la réponse, et il est viable.** La confirmation des liens durs est ce qui le rend possible : un worktree installé de plus ne coûte presque pas de disque. Le daemon maintient donc **un workspace prêt d'avance par société** — créé et installé en fond, à vide. L'embauche le réclame instantanément puis déclenche la préparation du suivant. Le coût de 37 s existe toujours, mais il est payé pendant que l'utilisateur ne regarde pas.

- Réclamation d'un workspace chaud : renommage de branche sur un arbre déjà installé, de l'ordre de la seconde.
- Si le pool est vide (deux embauches coup sur coup), le manager naît en état `preparing` : le personnage apparaît immédiatement, en train de s'installer à son bureau, et commence sa mission à la fin de l'installation. Jamais d'attente devant un écran figé.
- Taille du pool configurable par société, défaut 1.

**3. La suppression ne peut pas être synchrone.** Si la simple traversée de `node_modules` dépasse cinq minutes, `git worktree remove` en prendra autant. Elle est donc mise en file et exécutée en fond ; le personnage quitte le village immédiatement, le disque se libère ensuite. Une suppression en cours est un état affiché, pas un blocage.

**4. `MAX_PATH` est une contrainte de premier ordre, pas un détail.** La mesure L0 s'est terminée par un échec net : `git worktree remove` a renvoyé `failed to delete … Filename too long`. Les chemins profonds de `node_modules` ajoutés à un chemin de base long dépassent la limite de 260 caractères de l'API Win32 — **git ne peut alors plus supprimer l'arbre qu'il vient lui-même de créer**, et l'utilisateur se retrouve avec un workspace fantôme non nettoyable.

Trois règles en découlent, toutes obligatoires :

- **Racine des workspaces courte et fixe** : `C:\av\<societyId>\<managerId>`, identifiants sur 8 caractères. Pas de nom de mission dans le chemin — il va dans le nom de branche, qui n'a pas cette limite. C'est la raison pour laquelle la racine n'est **pas** sous `~/.agent-village/` comme le reste de l'état : `C:\Users\<nom>\.agent-village\societies\…` consomme déjà 40 à 60 caractères avant même le premier fichier du dépôt.
- **Vérification au démarrage** : longueur de la racine, et lecture de la clé `LongPathsEnabled`. Si les chemins longs ne sont pas activés et que la racine est trop longue, le daemon refuse de démarrer avec un message actionnable, plutôt que d'échouer plus tard à la suppression.
- **Suppression robuste, en trois temps.** `git worktree remove` ne suffit pas, et `robocopy /MIR` depuis un dossier vide — la parade Windows habituelle — a également échoué sur la sonde L0 (`rc=16`). La séquence qui fonctionne :
  1. `git worktree prune` d'abord, pour déréférencer l'arbre côté dépôt. C'est la seule étape qui touche au dépôt de l'utilisateur, elle est instantanée et ne dépend pas de la suppression physique. **Le dépôt est donc propre même si l'effacement disque échoue.**
  2. Renommer l'arbre vers une racine très courte (`C:\av-gc\<id>`). L'opération est instantanée — elle ne traverse rien — et raccourcit d'un coup tous les chemins internes, ce qui redonne la marge nécessaire sous `MAX_PATH`.
  3. Effacer depuis cette racine courte, en fond.

  L'ordre est ce qui compte : déréférencer avant d'effacer garantit qu'un échec disque laisse au pire des octets à récupérer, jamais un dépôt incohérent.

Repli conservé si le pool s'avère insuffisant sur un dépôt encore plus lourd : proposer le partage du workspace (mode « même dossier ») en option par manager, au prix de l'isolation.

**Suppression.** Jamais automatique. Refusée si l'arbre est sale ou la branche non fusionnée, sauf confirmation explicite portant le décompte des fichiers perdus.

**Diff de fin de mission.** `git -C <worktree> diff --stat <defaultBranch>...HEAD` pour le récapitulatif, `git log --oneline` pour les commits, diff complet à la demande. Trois-points, pas deux : on veut ce que le manager a fait, pas ce que la base a bougé entre-temps.

### 3.8 Persistance — `src/store/db.mjs`

`node:sqlite`, module intégré — **vérifié fonctionnel sur Node 24.14** (émet un `ExperimentalWarning`, à faire taire explicitement). Zéro dépendance de plus. Fichier unique dans `~/.agent-village/village.db`.

```sql
CREATE TABLE societies (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, repo_path TEXT NOT NULL UNIQUE,
  origin TEXT, default_branch TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE managers (
  id TEXT PRIMARY KEY, society_id TEXT NOT NULL REFERENCES societies(id),
  mission TEXT NOT NULL, session_id TEXT NOT NULL UNIQUE,
  worktree_path TEXT NOT NULL, branch TEXT NOT NULL,
  pid INTEGER, state TEXT NOT NULL,
  created_at INTEGER NOT NULL, ended_at INTEGER
);
```

Les sous-agents **ne sont pas persistés** : ils sont entièrement dérivés des fichiers sur disque, qui sont la source de vérité. Persister une copie créerait une seconde vérité à réconcilier.

### 3.9 Protocole temps réel — `src/daemon/http.mjs`

**Amendé à l'implémentation : SSE + POST plutôt que WebSocket.** Le canal serveur → client est un flux `text/event-stream`, le canal client → serveur un `POST /api/send`. Trois raisons, par ordre de poids : aucun code de trame à écrire et à rater, reconnexion automatique prise en charge par le navigateur, et pas de dépendance supplémentaire. Le coût est un aller-retour HTTP par message client, négligeable sur la boucle locale — y compris pour la frappe clavier du terminal en M7.

Serveur → client :

| Message | Charge |
|---|---|
| `world` | instantané complet, à la connexion |
| `patch` | diff d'état, à chaque tick où quelque chose a changé |
| `pty:data` | `{ managerId, chunk }` |
| `alert` | `{ managerId, blocker }` — déclenche la notification |

Client → serveur : `society:add`, `manager:hire`, `manager:stop`, `pty:attach`, `pty:detach`, `pty:input`, `pty:resize`, `workspace:diff`, `workspace:remove`.

**Cadence.** Le watcher tourne à 1 Hz sur les mtimes. Un `patch` n'est émis que si l'état sérialisé diffère du précédent. Les `pty:data` sont hors de ce cycle, poussés au fil de l'eau.

**Charge utile.** Le `world` ne contient que des libellés courts. Aucun prompt, aucun contenu de message : le volume passe par le terminal, pas par l'état.

### 3.10 Rendu du village — `public/`

- `village.js` — boucle de rendu, réconciliation par `id`. Les éléments DOM sont réutilisés, jamais reconstruits, sinon les animations CSS redémarrent à chaque tick.
- `character.js` — le personnage en SVG inline. Un composant, une prop `state`, une prop `color`.
- `terminal.js` — attachement `xterm.js`.

**Densité.** Contrainte du PRD : trente agents lisibles simultanément. Un personnage occupe une case de 72 px. Une société est un panneau ; à l'intérieur, un manager et sa grappe de sous-agents forment un groupe visuellement solidaire.

**Encodage de l'état par le mouvement**, pas par le texte : `working` bouge en continu, `thinking` respire, `idle` grisé et immobile, `blocked` lève la main avec une bulle `?` et fait pulser le contour de sa société, `done` s'assoit. On doit pouvoir lire la flotte depuis l'autre bout du bureau.

### 3.11 Notifications — `src/notify/alerts.mjs` + `public/`

Web Notifications API depuis la page — sur Windows, Chrome et Edge affichent un toast système natif, ce qui couvre le besoin sans Electron. La permission navigateur est demandée au premier clic de l'utilisateur.

**Dédoublonnage** : un `blocker` porte un `hash` (`managerId` + nature + libellé). Une alerte n'est émise qu'à la transition vers un hash inédit. Sans cela, un agent bloqué dix minutes émettrait six cents notifications.

Le son est joué par la page, distinct selon `question` ou `permission`.

**Cas de la page fermée** : aucune notification. Le daemon accumule les alertes et la page les rejoue en résumé à la reconnexion (« 3 agents t'attendent »).

### 3.12 Cycle de vie du daemon — `src/daemon/daemon.mjs`

`agent-village start | stop | status`. Verrou par fichier PID dans `~/.agent-village/`, refus de démarrage si un daemon est déjà vivant.

**Réconciliation au démarrage.** Les PTY sont morts avec l'ancien daemon, mais les transcripts et les worktrees ont survécu. Chaque manager en base sans processus vivant passe en état `orphan` : le personnage apparaît assis, avec un bouton **Réveiller** qui relance `claude --resume <sessionId>` dans le même worktree. La session reprend là où elle s'était arrêtée — c'est ce qui rend le redémarrage du daemon non destructeur.

---

## 4. Alternatives écartées

| Alternative | Pourquoi non |
|---|---|
| Electron / Tauri | Le daemon doit survivre à la fermeture de la fenêtre. Avec une app de bureau, il faudrait *quand même* un service séparé — donc les deux au lieu d'un. Le navigateur donne en prime les notifications système natives et `xterm.js` sans emballage. |
| Claude Agent SDK au lieu du PTY | Le SDK pilote des sessions programmatiques, pas des sessions interactives. « Reprendre la main au clavier » deviendrait impossible, or c'est une exigence dure du PRD. |
| Deviner le `sessionId` (fichier `.jsonl` le plus récent après le lancement) | Course garantie dès que deux managers démarrent en même temps. `--session-id` existe, on l'utilise. |
| Dériver le dossier projet depuis le `cwd` | Dépend d'une règle d'encodage non documentée, dont l'observation montre déjà des subtilités de casse. La recherche par nom d'uuid ne dépend de rien. |
| `fs.watch` récursif au lieu du sondage des mtimes | `fs.watch` récursif est notoirement instable sous Windows sur des arborescences profondes, et rate les créations de sous-dossiers. Un sondage à 1 Hz sur quelques dizaines de fichiers est négligeable et déterministe. |
| Lancer avec `--dangerously-skip-permissions` | Supprimerait les invites de permission, donc la moitié des bulles `?`. On détruirait la fonctionnalité centrale pour gagner du confort. |
| `claude --bg` / `claude agents` pour la gestion de fond | Déporte la propriété des sessions vers Claude Code, alors que le daemon a besoin du PTY pour détecter les permissions (§3.5) et pour rendre le clavier. |
| Un worktree par sous-agent | Un manager et son équipe travaillent sur la même feature ; les isoler obligerait le manager à fusionner en interne avant de livrer. Tranché dans l'interview. |
| JSON à plat au lieu de `node:sqlite` | `node:sqlite` est intégré, donc à coût de dépendance nul, et évite la réécriture intégrale du fichier à chaque changement d'état. |
| Reconstruire l'affichage de la conversation dans l'UI | Un second client de rendu à maintenir en phase avec Claude Code. Le terminal fait foi. |

### Amendement — le frontend passe à Angular (2026-07-31)

Le jeu de dépendances validé était `@lydell/node-pty`, `xterm.js`, `node:sqlite`, et le frontend était du DOM écrit à la main, servi tel quel depuis le disque. **Décision prise : le frontend devient une application Angular en TypeScript.** Cette section existe parce que la règle de ce RFC est que toute dépendance ajoutée est une décision consignée, pas un accident.

**Ce que le code à la main faisait déjà.** `app.js` tenait trois `Map` indexées par id, ne reconstruisait jamais le SVG d'un personnage, et testait `if (textContent !== next)` avant chaque écriture. Autrement dit : de la réactivité fine, implémentée à la main, pour une seule raison — reconstruire le DOM redémarre les animations CSS, et un agent au travail saccaderait une fois par seconde au lieu de bouger.

Ce n'était pas un détail d'implémentation mais l'invariant central de l'UI, et il reposait entièrement sur la discipline du développeur. **Il est désormais garanti par `@for (… ; track id)`**, et surtout il est *testé* : `ui/src/app/village.spec.ts` compare l'identité des nœuds SVG à travers trois ticks porteurs d'un graphe d'objets entièrement neuf. Le critère d'acceptation M3 « aucune animation réinitialisée sur trois ticks » cesse d'être une inspection visuelle.

**Ce que ça coûte, et qui n'est pas nul :**

1. **Le zéro-build est perdu.** `public/` était servi tel quel ; il faut maintenant `npm run build:ui` avant que la page existe. Le daemon répond 503 avec la commande à lancer, et `server.mjs` le dit au démarrage, parce qu'une page blanche sans explication est le pire des échecs.
2. **Quelques centaines de paquets transitifs**, confinés à `ui/`. Le daemon garde exactement une dépendance de production : `@lydell/node-pty`. `xterm.js` a migré vers `ui/`, où il est empaqueté au lieu d'être recopié à la main dans `public/vendor`.
3. **Deux `package.json`.** C'est ce qui permet au point 2 d'être vrai : la frontière est réelle, pas déclarative.

**Ce qui ne change pas :** aucun CDN — Angular et xterm sont empaquetés depuis `node_modules` et servis par le daemon ; le transport reste SSE + POST ; le daemon reste en `.mjs` et n'a pas été touché, hors le service des fichiers statiques.

**Angular plutôt que Solid ou Svelte.** Pour cet invariant précis, SolidJS était l'ajustement le plus direct — son modèle *est* celui que le code tenait à la main. Angular a été retenu par choix explicite du propriétaire du projet. Le surcoût est réel (runtime plus lourd, plus de cérémonie pour 740 lignes d'UI) et il est assumé ; en contrepartie, la détection de changement est *zoneless* par défaut en Angular 21, donc pilotée par signaux, ce qui rend l'invariant tenable sans lutter contre le framework.

---

## 5. Plan de test

**Le format `.jsonl` comme cible figée.** On copie de vrais transcripts en fixtures (une session à dix sous-agents, une session sans aucun sous-agent, une session interrompue en plein appel d'outil), et on teste `transcripts.mjs` contre ces fichiers. Le parseur ne doit jamais lever : ligne tronquée, JSON invalide, champ absent, `type` inconnu.

Les fixtures sont anonymisées à la copie — chemins et contenus de messages remplacés — pour qu'un dépôt de tests ne transporte pas de code tiers.

Tests unitaires, sans processus :

- appariement `tool_use` / `tool_result`, y compris avec une fenêtre de queue qui coupe au milieu d'un tour ;
- dérivation d'état pour chaque ligne de la table §3.3 ;
- libellés d'action pour chaque outil connu, et repli pour un outil inconnu ;
- détection d'`AskUserQuestion` en attente, et non-détection une fois le résultat présent ;
- dédoublonnage des alertes sur hash identique.

Tests d'intégration, avec processus :

- **PTY** : spawn, écriture en deux temps avec conservation d'état, rejeu du buffer à l'attachement, survie au détachement. *(Le socle est déjà validé manuellement sur la machine cible.)*
- **Détection de permission** : lancer un agent sur une commande nécessitant une autorisation, vérifier le passage en `blocked` sous 2 s et le retour en `working` après réponse.
- **Worktree** : création, mesure du temps total d'embauche sur le dépôt cobaye (§3.7), refus de suppression sur arbre sale, suppression forcée.
- **Réconciliation** : tuer le daemon, le relancer, vérifier l'état `orphan` puis le réveil par `--resume`.

Test de rendu : générer 40 agents synthétiques et vérifier que la boucle tient 60 fps et que les animations ne redémarrent pas à chaque tick.

---

## 6. Découpage

La livraison est en un bloc (décision du PRD), mais l'ordre de construction reste contraint par les dépendances.

| Lot | Contenu | Dépend de |
|---|---|---|
| **L0** | Mesures de risque, sur un dépôt cobaye quelconque : coût réel d'un worktree + `pnpm install` sur un monorepo pnpm ; capture d'une vraie invite de permission dans un PTY pour figer les motifs de §3.5 | — |
| **L1** | `transcripts.mjs` + fixtures + tests. Aucun processus, aucun serveur. | L0 |
| **L2** | Daemon : store, watcher, http/ws, protocole. CLI `start/stop/status`. | L1 |
| **L3** | Village en lecture : personnages, états, densité, sur les sessions existantes. | L2 |
| **L4** | Sociétés : ajout par dossier local et par clone. | L2 |
| **L5** | Worktrees + embauche par mission + lancement de session. | L4, L0 |
| **L6** | PTY : rejeu, attachement, clavier, `xterm.js`. Détection des permissions. | L5 |
| **L7** | Blocages, notifications, dédoublonnage. Fin de mission : diff, suppression gardée. Réconciliation et réveil. | L6 |

L0 est bloquant : ses deux mesures peuvent invalider des choix de §3.5 et §3.7.

---

## 7. Sécurité

**Rebinding DNS et CSRF sur localhost.** C'est le risque réel du produit, et il est facile à sous-estimer : n'importe quelle page web ouverte dans le navigateur peut émettre des requêtes vers `127.0.0.1`. Or ce daemon exécute des commandes arbitraires et expose le contenu de dépôts privés.

Trois défenses cumulées :

1. Écoute sur `127.0.0.1` exclusivement, jamais `0.0.0.0`.
2. **Validation des en-têtes `Origin` et `Host`** sur toute requête HTTP et sur la poignée de main WebSocket. Tout `Host` qui n'est pas `127.0.0.1:<port>` est rejeté — c'est ce qui bloque le rebinding DNS.
3. ~~**Jeton de session** généré au démarrage du daemon, écrit dans `~/.agent-village/token` (permissions restreintes) et injecté dans l'URL affichée au lancement.~~ **Retiré — voir l'amendement ci-dessous.**

### Amendement — le jeton de session est retiré (2026-07-31)

**Décision du propriétaire du projet.** Le jeton a été supprimé : plus de `~/.agent-village/token`, plus de `?token=` dans l'URL, plus de mur d'authentification.

**Contexte, parce qu'il change la lecture.** Le jeton a été mis en cause à la suite d'un `HTTP 404` en ajoutant un dossier local. Ce n'était pas lui : la page tournait sur `ng serve` (port 4200), dont le serveur de développement ne connaissait aucune route `/api`. Un refus de jeton aurait donné 401 ou 403 ; 404 signifiait que la requête n'atteignait jamais le daemon. La vraie correction est le proxy de développement (`ui/proxy.conf.json`), ajouté au même moment. Le retrait du jeton est donc une décision distincte, prise en connaissance de cause.

**Ce qui remplace le jeton.** `Origin` devient **obligatoire sur toute requête qui modifie l'état**, et reste facultatif en lecture. C'est exact et sans friction : la spécification Fetch impose `Origin` à toute méthode autre que `GET` et `HEAD`, donc la page réelle le fournit toujours sur un POST — alors qu'elle ne le fournit jamais sur un GET de même origine, ce qui était le piège de la régression précédente.

Sont donc toujours couverts, et testés : le rebinding DNS (allowlist `Host`), le `fetch`/XHR d'une page hostile (le navigateur attache `Origin`, refusé), et le POST de formulaire forgé — qui ne peut pas lire la réponse mais dont l'effet de bord seul suffirait à déclencher une embauche ou une suppression.

**Ce qui n'est plus couvert, et c'est réel.** N'importe quel **autre processus de la machine** peut désormais piloter le daemon intégralement : embaucher des agents, lire les transcripts, supprimer des workspaces. Un `postinstall` npm malveillant suffit. Les en-têtes se forgent trivialement hors d'un navigateur, et le jeton était la seule chose qui s'y opposait. C'est le prix assumé de la décision, consigné ici pour qu'il ne resurgisse pas comme une surprise.

**Chemins.** Les points d'entrée qui acceptent un chemin (lecture d'un transcript, diff d'un worktree) résolvent le chemin et vérifient qu'il est bien sous `~/.claude/projects` ou sous la racine des worktrees. Aucune concaténation directe.

**Exécution.** L'embauche construit ses commandes git par tableau d'arguments, jamais par interpolation de chaîne : une mission est du texte utilisateur qui finit à proximité d'un nom de branche.

**Confidentialité.** Les transcripts contiennent du code, des chemins et potentiellement des secrets. Rien ne quitte la machine : pas de télémétrie, pas d'appel sortant, pas de CDN — `xterm.js` est servi depuis le disque.

**Suppression de workspace.** La seule opération réellement destructrice. Garde-fou en §3.7 : jamais automatique, refusée sur arbre sale, confirmation chiffrée.

---

## 8. Questions tranchées

Arbitrées lors de l'interview de cadrage du 2026-07-31, consignées avec leur raison :

1. **Cockpit complet, pas miroir en lecture seule.** L'app devient le terminal de travail. Conséquence directe : le PTY est central, pas accessoire.
2. **Un workspace par manager**, partagé avec ses sous-agents. Une équipe, une feature, une branche.
3. **Branche locale uniquement.** Pas de `push`, pas de PR. L'app ne peut donc rien casser sur le remote.
4. **Embauche par mission écrite.** Pas de terminal brut à ouvrir soi-même comme mode d'entrée principal.
5. **Terminal complet au clic**, pas un chat simplifié — c'est ce qui interdit le SDK au profit du PTY (§4).
6. **Daemon en fond.** L'interface est jetable ; le travail ne l'est pas.
7. **Diff en fin de mission, suppression manuelle.** Aucun nettoyage automatique.
8. **Localhost strict**, d'où la section 7 plutôt qu'un modèle d'authentification.
9. **Livraison en un bloc**, sans jalon intermédiaire utilisable. Décidé après discussion explicite du compromis : la partie lecture représente environ 15 % de l'effort et aurait été utilisable en quelques jours. Le risque associé est acté au PRD.

Décisions techniques prises à la rédaction du RFC :

10. **Pas d'Electron** (§4) — le daemon rend l'app de bureau redondante.
11. **`node:sqlite`** plutôt qu'une dépendance ou du JSON à plat — vérifié fonctionnel sur la machine cible.
12. **`--session-id` imposé** plutôt que découverte du transcript par heuristique.
13. **Mode permissions normal**, jamais `--dangerously-skip-permissions` : bypasser supprimerait la moitié des blocages à afficher.

## 9. Questions ouvertes

- Faut-il signaler qu'un fichier a été modifié par deux managers de la même société avant que l'utilisateur ne merge ? Détectable par intersection des `--name-only`, mais l'ergonomie du signalement n'est pas tranchée.
- Sort d'un manager `done` depuis plusieurs jours : archivage automatique du personnage, ou accumulation dans le village ?
- Relance du daemon au démarrage de la machine, et reprise automatique ou non des managers interrompus.
- Les motifs d'invite de §3.5 sont un couplage à l'affichage de Claude Code, plus fragile que le reste. Un canal plus stable existe-t-il ?
- Le seuil de silence de 1 500 ms n'a pas produit de faux positif sur une génération de 14 s, mais ce n'est pas une preuve. À surveiller sur des tours longs avec pauses de réflexion ; le repli serait d'exiger deux échantillons consécutifs plutôt que d'allonger le seuil.
