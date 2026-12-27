<p align="center"><img src="docs/logo.svg" width="140" alt="Une lettre O avec un trou de serrure. Un quart de l'anneau est vert."></p>

<h1 align="center">overgranted</h1>

<p align="center">Voyez ce que Claude Code peut faire sur votre ordinateur, ce qu'il a vraiment fait, et ce qu'il faut verrouiller.</p>

<p align="center"><b>Fonctionne hors ligne · Aucune dépendance à l'exécution · Ne change que ce que vous choisissez</b></p>

<p align="center"><a href="#obtenir-votre-premier-rapport">Commencer</a> · <a href="#comment-ça-marche">Comment ça marche</a> · <a href="#ce-que-montre-le-rapport">Le rapport</a> · <a href="#comment-la-note-est-calculée">La note</a> · <a href="#comment-fix-et-undo-vous-protègent">Corriger et annuler</a> · <a href="#aider-à-laméliorer">Aider</a></p>

<p align="center"><a href="README.md">English</a> | <a href="README.zh-CN.md">简体中文</a> | <b>Français</b></p>

<p align="center"><img src="docs/demo.svg" width="744" alt="Un rapport dans le terminal avec la note F, 28 sur 100. Il signale une règle qui autorise n'importe quelle commande Bash, une clé enregistrée dans une règle, et une règle inutilisée qui peut supprimer des dépôts GitHub."></p>

<p align="center"><i>Vrai résultat sur des données inventées.</i></p>

> L'outil et ses rapports sont en anglais pour l'instant. Ce texte est une traduction du [README anglais](README.md), qui fait foi en cas de différence.

## Pourquoi

Cliquer sur « toujours autoriser » est rapide, et Claude Code peut enregistrer une règle à chaque fois. Au fil des mois, ces règles s'accumulent, et on oublie facilement ce qu'on a autorisé. Certaines permettent à Claude de supprimer des fichiers, d'envoyer des données à n'importe quel site ou de lancer n'importe quelle commande.

overgranted compare ce que vous avez **autorisé** à ce que Claude a **vraiment utilisé**, et signale les accès que vous pouvez retirer.

Dans le logo, l'anneau représente les accès que Claude possède. La partie verte est ce qu'il utilise.

## Comment ça marche

1. **Lire** vos réglages Claude Code et vos sessions passées, sur votre ordinateur.
2. **Comparer** chaque règle à ce que Claude a vraiment fait.
3. **Noter** le résultat de A à F et lister les problèmes, du plus grave au moins grave.
4. **Corriger** ce que vous choisissez, après une sauvegarde. Vous pouvez annuler.

Pour l'instant, l'outil ne prend en charge que Claude Code, sous Windows, macOS et Linux.

## Obtenir votre premier rapport

Il vous faut [Node.js](https://nodejs.org) 22 ou une version plus récente. Ouvrez un terminal dans le dossier principal de votre projet et lancez :

```sh
npx overgranted
```

Cette commande affiche un rapport et ne modifie pas vos réglages.

<!-- Owner: delete the next paragraph after the first npm release. -->
La version 0.1.0 n'est pas encore sur npm. En attendant, [lancez l'outil depuis le code source](#lancer-depuis-le-code-source).

Ensuite, si vous le souhaitez :

```sh
npx overgranted fix      # voir des réglages plus sûrs, puis choisir lesquels appliquer
npx overgranted undo     # voir ce qui sera rétabli, puis accepter ou refuser
```

## Ce que montre le rapport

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

<details>
<summary><b>Voir tous les problèmes et leurs points</b></summary>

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

</details>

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
| `overgranted feedback` | Affiche un court résumé et vous laisse choisir de l'envoyer ou non à l'auteur. |

| Option | Effet |
|---|---|
| `--all` | Inclut tous les projets trouvés dans l'historique. |
| `--problems` | Explique chaque problème : la raison, les règles, où il s'est produit et la correction. Sans cette option, chaque problème tient sur une ligne, pour les 10 premiers. |
| `--servers` | Liste tous les serveurs MCP et leur nombre d'utilisations. Sans cette option, le rapport ne fait que les compter. |
| `--check` | Quitte avec le code 3 si une règle pose un problème élevé ou moyen, si les contrôles d'autorisation sont désactivés par défaut, ou s'il n'y a pas de note. Pour les scripts et la CI. |
| `--force` | Avec `undo` : rétablit les fichiers même s'ils ont changé depuis la correction. |
| `--help`, `-h` | Affiche l'aide. |
| `--version`, `-v` | Affiche la version. |

<details>
<summary><b>En savoir plus : dossiers, npx, codes de sortie et JSON</b></summary>

Par défaut, le rapport couvre vos réglages utilisateur, le projet où vous êtes et, s'il existe, le fichier de réglages géré par votre organisation.

Lancez l'outil dans le dossier principal du projet. Claude Code ne charge pas tous les réglages du projet s'il démarre dans un sous-dossier, et la note peut alors paraître meilleure qu'elle ne devrait. Si `CLAUDE_CONFIG_DIR` est défini, les rapports et `fix` s'arrêtent avec un message.

Dans un dossier qui a sa propre copie d'`overgranted` dans `node_modules`, npx peut lancer cette copie. Pour un projet auquel vous ne faites pas confiance, installez l'outil avec `npm install -g overgranted`, puis lancez `overgranted`.

Le code de sortie est 0 si la commande a fonctionné, 1 si elle a échoué et 2 si elle est mal utilisée. Une mauvaise note donne quand même 0. Avec `--check`, il peut aussi être 3.

Pour les fichiers sensibles, `--problems` et `--json` indiquent les projets où ils ont été lus et les dates, mais pas les dossiers. Les règles « deny » proposées contiennent des noms de fichiers. Les secrets sont masqués d'après leur forme et l'un d'eux peut échapper à l'outil : relisez un rapport avant de le partager. Pour partager vos résultats sans risque, utilisez `overgranted feedback`.

Dans le JSON, `history.incomplete` vaut true si certaines actions enregistrées sont illisibles. Pour une règle, `since` est la date de la plus ancienne action qui aurait pu l'utiliser.

</details>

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

<details>
<summary><b>À savoir avant de choisir</b></summary>

- Le fichier `.claude/settings.json` du projet peut être partagé avec votre équipe. L'aperçu le signale si `fix` doit le modifier.
- Retirer une règle qui contient une clé n'annule pas la clé. Remplacez-la par une nouvelle.
- Bloquer les fichiers `.env` empêche aussi Claude de les modifier. Un script lancé par Claude peut encore les lire. Si vous utilisez le bac à sable de Claude Code, ses commandes peuvent aussi perdre l'accès à ces fichiers.
- `fix` ne désactive pas `bypassPermissions`. Changez ce réglage à la main.
- Les sauvegardes dans `~/.overgranted` restent après `undo` et peuvent contenir des secrets. Sous Windows, elles reçoivent les droits du dossier. Supprimez-les quand vous n'en avez plus besoin.
- Sous Windows, les fichiers sont écrits sur place pour garder leurs droits d'accès. Un plantage pendant l'écriture peut laisser un fichier incomplet. `npx overgranted undo --force` le rétablit depuis la sauvegarde. Sous macOS et Linux, le fichier est remplacé en une seule étape.

</details>

## Confidentialité

L'analyse se fait hors ligne, sans modèle d'IA. L'outil n'a aucune dépendance à l'exécution. npx, lui, contacte npm pour télécharger le paquet.

Rien ne quitte votre ordinateur, sauf si vous choisissez de [partager votre résultat](#aider-à-laméliorer).

Il lit ces fichiers sur votre ordinateur :

| Fichier | Utilisé pour |
|---|---|
| `~/.claude/settings.json` | Vos règles et votre mode par défaut |
| `.claude/settings.json` et `.claude/settings.local.json` dans le projet | Les règles du projet |
| Les réglages gérés par votre organisation, s'il y en a | Les règles de l'organisation |
| `~/.claude.json` et `.mcp.json` dans le projet | Les noms des serveurs MCP |
| `~/.claude/projects/**/*.jsonl` | Les anciens appels d'outils, tous projets confondus |

Les fichiers de session contiennent aussi vos messages et les réponses de Claude. L'outil passe dessus et ne garde que les noms des outils, leurs paramètres, les dates et les dossiers de projet.

Sauf si vous répondez à la question sur le partage, il n'écrit des fichiers que si vous utilisez `fix` ou `undo`.

## Aider à l'améliorer

overgranted est tout nouveau, et chaque configuration testée aide à l'améliorer. Vous pouvez aider de deux façons.

**1. Partager votre résultat**

```sh
npx overgranted feedback
```

La commande affiche un résumé avec votre note, quelques nombres et les types de problèmes trouvés, puis demande si vous voulez l'envoyer. Si votre réseau bloque l'adresse, copiez le texte et envoyez-le vous-même, ou [ouvrez une issue](https://github.com/Med-Almdn/overgranted/issues/new). Les issues sont publiques.

**Le partage est votre choix.** Après votre premier rapport dans un terminal, l'outil demande une seule fois s'il peut envoyer un résumé à l'auteur. Appuyez sur Entrée pour refuser, ou tapez `s` pour voir d'abord le texte exact. Il ne le demande jamais dans un script, ni avec `--json` ou `--check`. Un petit fichier dans `~/.overgranted` retient que la question a été posée.

| Partage | Détails |
|---|---|
| Envoyé après un oui | Version de l'outil, système, version de Node.js, note, score, quelques nombres et types de problèmes |
| Jamais envoyé | Règles, commandes, noms de fichiers, de projets et de serveurs, messages, clés |
| Destination | Une petite boîte de réception chez Cloudflare, que seul l'auteur peut lire. [Son code est ici](https://github.com/Med-Almdn/overgranted/tree/main/inbox). Elle garde le résumé et l'heure, pas votre adresse internet. Cloudflare traite cette adresse pour établir la connexion. |

Seul [`src/send.ts`](src/send.ts) peut utiliser le réseau, et un test vérifie qu'aucun autre fichier ne le fait.

**2. Aider à résoudre un problème ouvert**

| Problème ouvert | Ce qui aiderait |
|---|---|
| Les actions dans des scripts, et certaines dans le bac à sable, ne laissent pas de trace. Les sessions supprimées ne peuvent pas être vérifiées. Une règle « inutilisée » a donc pu servir. | Des idées d'autres traces locales à lire |
| Les appels d'outils que vous avez refusés comptent quand même comme utilisés. | Une correction dans `src/match`, avec des tests |
| Les outils risqués sont reconnus à leur nom : certains sont oubliés, et d'autres, sans danger, sont signalés. | Des noms d'outils oubliés ou signalés par erreur |
| Les règles qui lancent les scripts de votre projet, comme `Bash(npm run *)`, ne sont pas dites risquées. | Un moyen de regarder ce que font ces scripts |
| Un fichier sensible lu par un script dans un heredoc n'est pas vu. | Des exemples, ou une correction dans `src/assess` |
| Les secrets sont repérés d'après leur forme : certains sont oubliés, et d'autres sont masqués sans être signalés. | Des exemples inventés de formats de clés oubliés. N'envoyez jamais une vraie clé. |
| Un vrai historique n'a été vérifié que sous Windows. | Des avis d'utilisateurs de macOS et de Linux |
| `CLAUDE_CONFIG_DIR` n'est pas pris en charge. | Une correction dans `src/collect`, avec des tests |

[CONTRIBUTING.md](CONTRIBUTING.md) explique comment commencer (en anglais). Les premières contributions sont les bienvenues.

## Autres outils

Ces projets couvrent un domaine proche et peuvent mieux vous convenir. D'après leurs propres pages en décembre 2026.

| Outil | Ce qu'il propose | À choisir si |
|---|---|---|
| [AI Access Auditor](https://github.com/dirmedmr-alt/ai-access-auditor) | Application de bureau et ligne de commande pour Claude Code, Codex, Gemini CLI, Cursor et d'autres. Montre les accès inutilisés, les retire avec annulation possible, et peut demander avant qu'un agent agisse. | Vous utilisez plusieurs agents, ou voulez une application de bureau ou une approbation en direct. |
| [downscope](https://github.com/bogdancolceriu/downscope) | Ligne de commande Python pour Claude Code. Compare les règles à l'historique, propose les règles manquantes, écrit une politique minimale et vérifie un dépôt en CI. | Vous voulez un contrôle en CI, un fichier de politique ou une comparaison dans le temps. |
| [GrantGuard](https://github.com/OpenVanta/GrantGuard) | Page web locale pour Claude Code. Regroupe les règles d'autorisation par risque et retire celles que vous choisissez. | Vous voulez revoir les règles dans un navigateur et les choisir une par une. |
| [PermitLint](https://dev.to/nekoautomata/permitlint-audit-claude-code-and-codex-permissions-locally-43em) | Ligne de commande qui vérifie les autorisations risquées dans les réglages de Claude Code et de Codex. Ne modifie aucun fichier. | Vous utilisez aussi Codex, ou voulez seulement vérifier les réglages. |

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

## Contribuer et sécurité

Lisez [CONTRIBUTING.md](CONTRIBUTING.md) avant d'ouvrir une pull request. Signalez les problèmes de sécurité comme indiqué dans [SECURITY.md](SECURITY.md).

Des agents d'IA ont aidé à construire ce projet.

## Licence

[MIT](LICENSE)
