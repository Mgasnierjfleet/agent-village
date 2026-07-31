# Agent Village

## Problem

Claude Code sait déjà lancer plusieurs sessions en parallèle, et chaque session sait déléguer à des sous-agents. Mais tout cela vit dans des terminaux séparés et des fichiers de transcript invisibles. Conséquences concrètes :

- **Les blocages passent inaperçus.** Un agent qui pose une question ou attend une permission reste immobile aussi longtemps que personne ne regarde son terminal. Le coût réel n'est pas la question, c'est les 40 minutes pendant lesquelles personne ne l'a vue.
- **Paralléliser coûte de l'attention.** Faire tourner trois chantiers sur deux projets veut dire jongler entre cinq fenêtres, se souvenir de qui fait quoi, et vérifier une par une lesquelles ont avancé.
- **Sur un même repo, les agents se marchent dessus.** Deux sessions dans le même dossier écrivent dans les mêmes fichiers. La parallélisation sur un projet unique est aujourd'hui pratiquement impossible sans discipline manuelle de worktrees.

Aucun outil existant (Vibe Kanban, Omnara, Claude Squad, parallel-code) ne montre la **hiérarchie** manager → sous-agents, ni ne rend l'état d'une flotte lisible d'un seul coup d'œil. Ce sont tous des listes ou des cartes.

## Solution

Un cockpit local qui affiche la flotte d'agents comme un **village** :

- **Village** — tout ce qui tourne sur la machine.
- **Société** = un projet = un repo GitHub. Un bâtiment dans le village.
- **Manager** = une session Claude Code, avec **son propre worktree git et sa propre branche**. Plusieurs managers par société, qui bossent donc en parallèle sur le même repo sans collision.
- **Sous-agents** = ceux que le manager crée lui-même. Ils partagent son workspace : c'est son équipe sur la même feature.

Chaque agent est un petit personnage dont la posture encode l'état : au travail, en attente, terminé, bloqué. Un agent bloqué lève la main avec une bulle `?` et déclenche une notification Windows.

**Le pari** : une métaphore spatiale rend l'état de trente agents lisible en une seconde, là où trente onglets de terminal ne le sont jamais. Et l'isolation par worktree, rendue automatique et invisible, transforme la parallélisation sur un repo unique d'exploit manuel en comportement par défaut.

**Le cadre technique décidé** : le daemon lit les transcripts que Claude Code écrit déjà dans `~/.claude/projects/`, et pilote les sessions qu'il a lui-même lancées via de vrais pseudo-terminaux. L'app devient le terminal de travail.

## Scope

Livraison en un seul bloc, sans jalon intermédiaire utilisable — décision explicite de l'utilisateur, actée après discussion du compromis.

### Lecture d'état

- Scanner `~/.claude/projects/<slug>/<session>.jsonl` (managers) et `<session>/subagents/agent-*.jsonl` + `.meta.json` (sous-agents).
- Dériver l'état d'un agent depuis la queue de son transcript : un `tool_use` sans `tool_result` correspondant = action en cours. Le nom et les paramètres de l'outil donnent le libellé affiché (« Edit types.ts », « Bash: pnpm test »).
- États : `au travail`, `réfléchit`, `bloqué` (question ou permission en attente), `terminé`, `inactif`.
- Reprendre `name`, `description`, `customAgentType`, `model` et `color` depuis les `.meta.json` des sous-agents — la couleur du personnage vient de là.
- Lecture par la queue du fichier uniquement (les transcripts atteignent plusieurs Mo), avec cache sur mtime + taille.
- Les sessions lancées hors de l'app apparaissent aussi, en lecture seule.

### Sociétés

- Ajouter par dossier local (le repo est déjà cloné) **ou** par URL GitHub (l'app clone).
- Lire `origin`, la branche par défaut et l'état du repo pour l'affichage.
- Une société persiste entre les redémarrages.

### Managers et workspaces

- « Embaucher un manager » : un champ où l'utilisateur écrit une mission en langage naturel.
- L'app crée un `git worktree` dédié + une branche, lance une session Claude Code dedans avec la mission en prompt initial, et le personnage apparaît au travail.
- Les sous-agents créés par le manager apparaissent automatiquement autour de lui, dans son workspace.
- Plusieurs managers par société tournent simultanément, chacun sur sa branche.

### Terminal

- Cliquer un personnage ouvre **son vrai terminal**, interactif, avec historique complet et frappe clavier.
- L'utilisateur peut reprendre la main à tout moment : répondre à une question, valider une permission, taper n'importe quelle commande.
- Le terminal reste attaché à la session tant que celle-ci vit.

### Blocages et notifications

- Un agent bloqué lève la main : bulle `?`, personnage mis en évidence, société signalée.
- Notification Windows + son, même quand l'onglet n'est pas au premier plan.
- Les demandes de permission sont traitées exactement comme les questions.

### Fin de mission

- Un manager qui a fini passe en état `terminé`, son workspace et sa branche restent intacts.
- Panneau récapitulatif : fichiers modifiés, diff, commits de la branche.
- Bouton explicite pour supprimer le worktree, jamais automatique.

### Service en arrière-plan

- Un daemon indépendant de l'interface. Fermer la fenêtre n'arrête rien ; la rouvrir retrouve tout, avancé.
- Écoute sur `127.0.0.1` uniquement.
- L'interface est une page web servie en local, ouverte dans Chrome ou Edge. Pas d'Electron.

### Rendu

- Personnages compacts : trente agents et plus doivent rester lisibles simultanément.
- Animations liées à l'état, pas décoratives — on doit pouvoir lire la flotte sans lire un mot.

## Out of scope (for now)

- **Push et Pull Requests.** L'app crée la branche locale, rien de plus. Décision assumée : elle ne touche pas à ce qui est publié, donc elle ne peut pas casser le remote.
- **Merge et résolution de conflits.** L'utilisateur merge à la main quand il a regardé le diff.
- **Un chef d'orchestre global** qui recevrait une mission et la répartirait entre plusieurs projets. Le manager reste une session Claude Code, pas une abstraction ajoutée.
- **Embaucher un sous-agent à la main.** Les sous-agents sont créés par leur manager ; l'app les révèle, elle ne les commande pas.
- **Accès réseau, mobile, multi-postes.** Localhost strict.
- **Support d'autres agents CLI** (Codex, Gemini, Aider). Claude Code uniquement.

## Success criteria

1. Un agent bloqué est repéré en **moins de 30 secondes** au lieu de plusieurs dizaines de minutes.
2. Trois managers tournent en parallèle sur le même repo, sur trois branches, **sans un seul conflit de fichier**.
3. L'état complet de la flotte est compréhensible en **une seconde**, sans lire de texte.
4. Lancer un nouveau chantier prend **moins de 15 secondes** — écrire la mission, valider — contre l'ouverture manuelle d'un terminal, la création d'un worktree et le lancement d'une session aujourd'hui.
5. La fenêtre peut être fermée une demi-journée : à la réouverture, le travail a avancé.
6. Sur une semaine d'usage réel, l'auteur ne rouvre plus un terminal en dehors de l'app pour son travail d'agent.

## Constraints

- **Machine cible** : Windows 11, Node ≥ 18. Aucune dépendance à WSL.
- **Localhost strict** : les transcripts contiennent du code et des chemins privés, ils ne sortent pas de la machine.
- **Pas de framework UI lourd imposé**, mais un vrai émulateur de terminal côté navigateur est nécessaire.
- **Un seul développeur**, sur son temps disponible, en parallèle d'un autre projet actif.
- **Dépendance à un format non documenté** : la structure des `.jsonl` de Claude Code est un détail d'implémentation, pas une API publique.
- **Un seul compte Claude** : le parallélisme réel est plafonné par les limites de débit du compte, pas par l'app.

## Risks & mitigations

| Risque | Impact | Mitigation |
|---|---|---|
| Le format des transcripts change à une mise à jour de Claude Code | La lecture d'état casse, le village se vide | Isoler tout le parsing derrière un seul module, tolérer les champs inconnus, ne jamais planter sur une ligne illisible |
| Compilation native du pseudo-terminal sous Windows | Bloquant : sans terminal, pas de cockpit | Choisir une implémentation avec binaires précompilés Windows ; valider ce point **avant** tout le reste |
| Worktrees et `node_modules` sur un monorepo pnpm | Chaque manager réinstalle des Go de dépendances, création de workspace très lente | Store pnpm partagé ; mesurer le coût réel d'un worktree sur un gros monorepo dès le départ |
| Un manager laisse du travail non commité et le worktree est supprimé | Perte de travail | Suppression toujours manuelle, refusée si l'arbre est sale sans confirmation explicite |
| Plusieurs sessions en parallèle saturent les limites de débit | Les agents ralentissent ou échouent | Afficher l'état des limites ; plafond configurable de managers actifs |
| Le daemon laisse des processus orphelines | Sessions fantômes, ressources consommées | Registre persistant des processus lancés, réconciliation au démarrage du daemon |
| « Tout d'un bloc » : plusieurs semaines avant le premier usage | La cible bouge, ou le produit ne sert jamais | Risque accepté explicitement. Atténuation : construire dans l'ordre lecture → rendu → pilotage, pour que chaque couche soit vérifiable même si elle n'est pas encore livrée |

## Open questions

- Convention de nommage des branches créées par l'app.
- Faut-il détecter et signaler que deux managers de la même société ont modifié le même fichier, avant le merge ?
- Que devient un manager dont la session est terminée depuis plusieurs jours — archivage automatique du personnage, ou accumulation dans le village ?
- Le son des notifications doit-il différer selon la nature du blocage (question vs permission) ?
- Comportement au redémarrage de la machine : le daemon se relance-t-il seul, et les managers interrompus reprennent-ils leur mission ?
