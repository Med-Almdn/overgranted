<p align="center"><img src="docs/logo.svg" width="264" alt="Une clé avec deux dents vertes et trois dents orange en trop"></p>

<h1 align="center">overgranted</h1>

<p align="center">Voyez ce que Claude Code peut faire sur votre ordinateur, ce qu'il a vraiment fait, et ce qu'il faut verrouiller.</p>

<p align="center"><b>Fonctionne hors ligne · Aucune dépendance à l'exécution · Ne modifie rien sans votre choix</b></p>

<p align="center"><a href="#obtenir-votre-premier-rapport">Commencer</a> · <a href="#ce-que-montre-le-rapport">Le rapport</a> · <a href="#comment-la-note-est-calculée">La note</a> · <a href="#comment-fix-et-undo-vous-protègent">Corriger et annuler</a> · <a href="#limites">Limites</a></p>

<p align="center"><a href="README.md">English</a> | <a href="README.zh-CN.md">简体中文</a> | <b>Français</b></p>

<p align="center"><img src="docs/demo.svg" width="744" alt="Un rapport dans le terminal avec la note F, 28 sur 100. Il signale une règle qui autorise n'importe quelle commande Bash, une clé enregistrée dans une règle, et une règle inutilisée qui peut supprimer des dépôts GitHub."></p>

<p align="center"><i>Vrai résultat sur des données inventées.</i></p>

> L'outil et ses rapports sont en anglais pour l'instant. Ce texte est une traduction du [README anglais](README.md), qui fait foi en cas de différence.

## Pourquoi

Cliquer sur « toujours autoriser » est rapide, et Claude Code peut enregistrer une règle à chaque fois. Au fil des mois, ces règles s'accumulent, et on oublie facilement ce qu'on a autorisé. Certaines permettent à Claude de supprimer des fichiers, d'envoyer des données à n'importe quel site ou de lancer n'importe quelle commande.

overgranted compare ce que vous avez **autorisé** à ce que Claude a **vraiment utilisé**, et signale les accès que vous pouvez retirer.

Dans le logo, les dents vertes sont les accès que Claude utilise. Les dents orange sont ceux en trop.

## Obtenir votre premier rapport

Il vous faut [Node.js](https://nodejs.org) 22 ou une version plus récente. Ouvrez un terminal dans le dossier principal de votre projet et lancez :

```sh
npx overgranted
```

Cette commande affiche un rapport et ne modifie rien.

<!-- Owner: delete the next paragraph after the first npm release. -->
La version 0.1.0 n'est pas encore sur npm. En attendant, [lancez l'outil depuis le code source](#lancer-depuis-le-code-source).

Ensuite, si vous le souhaitez :

```sh
npx overgranted fix      # voir des réglages plus sûrs, puis choisir lesquels appliquer
npx overgranted undo     # voir ce qui sera rétabli, puis accepter ou refuser
```

## Ce que montre le rapport

Chaque fois que vous choisissez « toujours autoriser », Claude Code peut enregistrer une règle. overgranted compare ces règles aux appels d'outils de votre historique de sessions. Le rapport contient :

- **Une note** de A à F et un score sur 100.
- **L'usage des règles :** combien de règles d'autorisation ont été utilisées, ne l'ont pas été, ou portent la mention « could not tell » (impossible à dire).
- **Les problèmes,** du plus grave au moins grave, sur une ligne chacun. Ajoutez `--problems` pour voir la raison et, si possible, une correction proposée.
- **Les serveurs MCP :** combien vous en avez et combien ont servi. Ajoutez `--servers` pour les lister. Un serveur ajouté récemment peut n'afficher aucun appel.
- **L'historique vérifié,** avec les dates, et ce que le rapport ne peut pas voir.

Une règle n'est dite inutilisée que si au moins 20 actions enregistrées, sur 7 jours ou plus, auraient pu l'utiliser, et si aucune action enregistrée n'a été perdue dans un fichier abîmé. Un seul usage certain suffit pour qu'elle compte comme utilisée. Dans les autres cas, le rapport indique qu'il ne peut pas le dire.

## Comment la note est calculée

Le score part de 100 et ne descend pas sous 0. Le premier problème de chaque type coûte le plus.

| Note | A | B | C | D | F |
|---|---|---|---|---|---|
| Score | 90 ou plus | 80 à 89 | 70 à 79 | 60 à 69 | moins de 60 |

| Problème | Points perdus | Chaque suivant | Au maximum | Note si c'est le seul problème |
|---|---|---|---|---|
| Les contrôles d'autorisation sont désactivés (`bypassPermissions` est le mode par défaut) | 45 | | 45 | F |
| N'importe quelle commande shell est autorisée, comme `Bash(*)` | 35 | | 35 | D |
| Un mot de passe ou une clé est enregistré dans une règle d'autorisation | 25 | | 25 | C |
| Une règle permet presque toutes les commandes, comme `Bash(python *)`, ou la modification de n'importe quel fichier | 21 | 2 | 25 | C |
| Une autre règle risquée et large n'a pas été utilisée, comme `Bash(rm *)` | 11 | 10 | 31 | B |
| Une autre règle risquée et large a été utilisée, ou son usage est incertain | 11 | 3 | 20 | B |
| Une session des 30 derniers jours a tourné sans contrôles d'autorisation | 11 | | 11 | B |
| Claude a lu un fichier sensible, comme `.env` (compté par type de fichier) | 5 | 5 | 15 | A |
| Une commande risquée précise n'a pas été utilisée, comme `Bash(rm -rf dist)` | 2 | 2 | 10 | A |
| Une autre règle d'autorisation n'a pas été utilisée | 1 | 1 | 10 | A |

Les lectures passées ne coûtent plus de points une fois que vos réglages utilisateur bloquent ces fichiers. Si un fichier de réglages est illisible, le rapport affiche `?` à la place d'une note.

Une règle est risquée si elle permet à Claude, sans demander, de :

- lancer presque n'importe quelle commande, comme `Bash(python *)` ou `Bash(docker *)`
- supprimer des fichiers, forcer un push ou modifier les données d'une base
- fusionner du code, publier, déployer, envoyer des messages, faire des paiements ou changer qui a accès
- lire des mots de passe, ou lire ou modifier n'importe quel fichier de l'ordinateur
- envoyer des données à n'importe quel site, comme `Bash(curl *)` ou `WebFetch` sans domaine
- modifier les réglages de Claude ou les fichiers de démarrage de votre shell

Ces valeurs relèvent d'un jugement. Lisez d'abord les problèmes et prenez la note comme un résumé.

## Commandes et options

| Commande | Effet |
|---|---|
| `overgranted` | Affiche le rapport. Ne modifie rien. |
| `overgranted --json` | Affiche le rapport en JSON. |
| `overgranted fix` | Montre des réglages plus sûrs, puis vous laisse choisir lesquels appliquer. |
| `overgranted undo` | Montre ce que la dernière correction a changé, puis demande avant de rétablir. |

| Option | Effet |
|---|---|
| `--all` | Inclut tous les projets trouvés dans l'historique. |
| `--problems` | Explique chaque problème : la raison, les règles, où il s'est produit et la correction. Sans cette option, chaque problème tient sur une ligne, pour les 10 premiers. |
| `--servers` | Liste tous les serveurs MCP et leur nombre d'utilisations. Sans cette option, le rapport ne fait que les compter. |
| `--check` | Quitte avec le code 3 si une règle pose un problème élevé ou moyen, si les contrôles d'autorisation sont désactivés par défaut, ou s'il n'y a pas de note. Pour les scripts et la CI. |
| `--force` | Avec `undo` : rétablit les fichiers même s'ils ont changé depuis la correction. |
| `--help`, `-h` | Affiche l'aide. |
| `--version`, `-v` | Affiche la version. |

Par défaut, le rapport couvre vos réglages utilisateur, le projet où vous êtes et, s'il existe, le fichier de réglages géré par votre organisation.

Le code de sortie est 0 si la commande a fonctionné, 1 si elle a échoué et 2 si elle est mal utilisée. Une mauvaise note donne quand même 0. Avec `--check`, il peut aussi être 3.

Pour les fichiers sensibles, `--problems` et `--json` indiquent les projets où ils ont été lus et les dates, mais pas les dossiers. Les règles « deny » proposées contiennent des noms de fichiers. Vérifiez les deux avant de partager un rapport.

Dans le JSON, `history.incomplete` vaut true si certaines actions enregistrées sont illisibles. Pour une règle, `since` est la date de la plus ancienne action qui aurait pu l'utiliser.

## Comment fix et undo vous protègent

Ce que `fix` change :

- Il retire les règles qui autorisent n'importe quelle commande, contiennent un mot de passe ou une clé, sont risquées ou n'ont pas été utilisées. Claude demande alors avant de faire ces choses, et vos règles plus précises, comme `Bash(git status)`, restent valables.
- Il déplace une règle risquée vers `ask` seulement si la retirer ne suffit pas pour que Claude demande, par exemple `Read(./.env*)` ou une règle encore couverte par une autorisation plus large.
- Si Claude a lu des fichiers qui contiennent souvent des mots de passe, comme `.env`, il propose de les bloquer dans vos réglages utilisateur. Les nouvelles règles « deny » reprennent les noms des fichiers lus par Claude et s'appliquent à tous les projets. Si vous n'avez pas de fichier de réglages utilisateur, il en crée un.
- Il ne touche pas à vos autres réglages et ne modifie jamais ceux que gère votre organisation.

Comment vous gardez le contrôle :

- `fix` affiche une liste numérotée. Tapez les numéros voulus, comme `1,3` ou `2-4`, ou `all`. Appuyez sur Entrée pour ne rien changer.
- `undo` montre ce qu'il va rétablir et attend votre accord. Sans terminal interactif, aucune des deux commandes ne modifie quoi que ce soit.
- `fix` enregistre d'abord une sauvegarde dans `~/.overgranted/backups`. Il s'arrête si un fichier de réglages a changé après l'aperçu.
- `undo` rétablit les fichiers d'origine à l'octet près. Il ignore un fichier que vous avez modifié après la correction, sauf avec `--force`. Vous perdez alors ces modifications.

À savoir avant de choisir :

- Le fichier `.claude/settings.json` du projet peut être partagé avec votre équipe. L'aperçu le signale si `fix` doit le modifier.
- Retirer une règle qui contient une clé n'annule pas la clé. Remplacez-la par une nouvelle.
- Bloquer les fichiers `.env` empêche aussi Claude de les modifier. Un script lancé par Claude peut encore les lire. Si vous utilisez le bac à sable de Claude Code, ses commandes peuvent aussi perdre l'accès à ces fichiers.
- `fix` ne désactive pas `bypassPermissions`. Changez ce réglage à la main.
- Sous Windows, les fichiers sont écrits sur place pour garder leurs droits d'accès. Un plantage pendant l'écriture peut laisser un fichier incomplet. `npx overgranted undo --force` le rétablit depuis la sauvegarde. Sous macOS et Linux, le fichier est remplacé en une seule étape.

## Confidentialité

L'outil ne contient aucun code réseau, et un test le vérifie dans le code source. Il n'utilise aucun modèle d'IA et n'a aucune dépendance à l'exécution. npx, lui, contacte npm pour télécharger le paquet.

Il lit ces fichiers sur votre ordinateur :

| Fichier | Utilisé pour |
|---|---|
| `~/.claude/settings.json` | Vos règles et votre mode par défaut |
| `.claude/settings.json` et `.claude/settings.local.json` dans le projet | Les règles du projet |
| Les réglages gérés par votre organisation, s'il y en a | Les règles de l'organisation |
| `~/.claude.json` et `.mcp.json` dans le projet | Les noms des serveurs MCP |
| `~/.claude/projects/**/*.jsonl` | Les anciens appels d'outils, tous projets confondus |

Les fichiers de session contiennent aussi vos messages et les réponses de Claude. L'outil passe dessus et ne garde que les noms des outils, leurs paramètres, les dates et les dossiers de projet.

Il n'écrit un fichier que si vous utilisez `fix` ou `undo`.

## Limites

**« Utilisée » et « inutilisée » peuvent être faux**

- « Inutilisée » veut dire inutilisée dans l'historique encore présent sur cet ordinateur. D'anciennes sessions ont pu être supprimées.
- Des scripts peuvent agir sans laisser de trace.
- Les appels d'outils que vous avez refusés comptent quand même comme utilisés.
- Les commandes du bac à sable peuvent utiliser une règle WebFetch sans laisser de trace.

**Des risques peuvent passer inaperçus**

- Les outils risqués sont reconnus à leur nom. Un outil rare peut être oublié, et un outil sans danger peut être signalé.
- Les règles qui lancent les scripts de votre projet, comme `Bash(npm run *)` ou `Bash(make *)`, ne sont pas dites risquées. Leur effet dépend de ces scripts.
- Les lectures de fichiers sensibles sont repérées dans la commande. Un fichier lu par un script transmis à un shell par heredoc n'est pas vu.

**Les rapports et les sauvegardes peuvent contenir des secrets**

- Les secrets sont masqués d'après leur forme : vérifiez un rapport avant de le partager. Il montre aussi vos règles et des chemins de fichiers.
- Certains textes masqués ne sont pas signalés comme secrets enregistrés. L'outil masque tout ce qui y ressemble et ne signale que les cas clairs.
- Les sauvegardes dans `~/.overgranted` restent après undo et peuvent contenir des secrets. Sous Windows, elles reçoivent les droits du dossier. Supprimez-les quand vous n'en avez plus besoin.

**Où il fonctionne**

- Lancez-le dans le dossier principal du projet. Claude Code ne charge pas tous les réglages du projet s'il démarre dans un sous-dossier, et le rapport suit les mêmes règles. Un avertissement s'affiche, mais la note peut paraître meilleure que dans le dossier principal.
- `CLAUDE_CONFIG_DIR` n'est pas pris en charge. S'il est défini, les rapports et `fix` s'arrêtent avec un message.
- Les tests automatiques tournent sous Windows, macOS et Linux. Pour l'instant, l'outil n'a servi sur un vrai historique que sous Windows.
- Dans un dossier qui a sa propre copie d'`overgranted` dans `node_modules`, npx peut lancer cette copie. Pour un projet auquel vous ne faites pas confiance, installez l'outil avec `npm install -g overgranted`, puis lancez `overgranted`.

## Autres outils

Ces projets couvrent un domaine proche et peuvent mieux vous convenir. D'après leurs README en décembre 2026.

| Outil | Ce qu'il propose | À choisir si |
|---|---|---|
| [AI Access Auditor](https://github.com/dirmedmr-alt/ai-access-auditor) | Application de bureau et ligne de commande pour Claude Code, Codex, Gemini CLI, Cursor et d'autres. Montre les accès inutilisés, les retire avec annulation possible, et peut demander avant qu'un agent agisse. | Vous utilisez plusieurs agents, ou voulez une application de bureau ou une approbation en direct. |
| [downscope](https://github.com/bogdancolceriu/downscope) | Ligne de commande Python pour Claude Code. Compare les règles à l'historique, propose les règles manquantes, écrit une politique minimale et vérifie un dépôt en CI. | Vous voulez un contrôle en CI, un fichier de politique ou une comparaison dans le temps. |
| [GrantGuard](https://github.com/OpenVanta/GrantGuard) | Page web locale pour Claude Code. Regroupe les règles d'autorisation par risque et retire celles que vous choisissez. | Vous voulez revoir les règles dans un navigateur et les choisir une par une. |

overgranted sert à vérifier rapidement Claude Code : une commande, une note, des raisons claires et une correction que vous pouvez annuler.

## Lancer depuis le code source

```sh
git clone https://github.com/Med-Almdn/overgranted.git
cd overgranted
npm install
npm run build
```

Allez ensuite dans le dossier principal du projet à vérifier :

```sh
node /path/to/overgranted/dist/cli.js
```

## Développement

```sh
npm test            # tests, sur des données inventées
npm run typecheck
npm run lint
npm run build
```

Lisez [CONTRIBUTING.md](CONTRIBUTING.md) avant d'ouvrir une pull request. Signalez les problèmes de sécurité comme indiqué dans [SECURITY.md](SECURITY.md).

Des agents d'IA ont aidé à construire ce projet.

## Licence

[MIT](LICENSE)
