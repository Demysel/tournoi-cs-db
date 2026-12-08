# Tournoi CS2 inter-agences

Plateforme du tournoi Counter-Strike 2 organisé par les représentants du personnel :
comptes, équipes, inscriptions, poules, playoffs, planification des matchs, résultats,
litiges, règlement versionné, notifications et administration complète.

- **Next.js 16** (App Router, TypeScript strict), **Tailwind 4**, **Motion**, **Lucide**.
- **Supabase** : PostgreSQL (RLS sur toutes les tables, logique métier dans des fonctions
  sécurisées), Auth (e-mail + mot de passe), Storage (captures privées, logos publics).
- **Render** : un service web Node, redéployé à chaque commit.

Les choix et leurs raisons sont dans [DECISIONS.md](DECISIONS.md), l'avancement dans
[PROJECT_STATUS.md](PROJECT_STATUS.md).

## Démarrer en local

Prérequis : Node 22 et Docker (avec `docker compose`).

```bash
npm install
npm run db:start   # pile Supabase locale : Postgres, Auth, API, Storage, e-mails (mailpit)
npm run db:seed    # données de démonstration fictives (facultatif)
npm run dev        # http://localhost:3000
```

- `db:start` crée `.env.local` (adresse et clé publique de la pile locale) et applique
  toutes les migrations. `npm run db:reset` repart d'une base vide.
- E-mails envoyés en local : <http://localhost:54324>.
- Comptes de démonstration (`db:seed`) : `admin@demo.test`, `capitaine1@demo.test` …
  `capitaine10@demo.test`, mot de passe `MotDePasse-123`. Le script refuse toute base
  autre que `localhost`.

## Tests

```bash
npm test           # tests unitaires
npm run test:db    # intégration base : droits, RLS, moteur du tournoi (pile locale démarrée)
npm run build && npm run test:e2e   # parcours complets dans Chromium (bureau + mobile)
```

Les tests de la base créent leurs propres comptes et tournois ; pour retrouver la
démonstration propre ensuite : `npm run db:reset && npm run db:seed`.
Aucune donnée personnelle réelle n'est utilisée (adresses en `@demo.test` / `@test.local`).

## Mise en production

À faire une seule fois, dans cet ordre. Rien de secret ne va dans le dépôt : les valeurs
se saisissent dans Supabase et Render.

### 1. Supabase

1. **Projet** : l'offre gratuite autorise 2 projets actifs par organisation. Choisir
   l'organisation, puis créer le projet (région Europe, par exemple Paris ou Francfort).
   Noter le mot de passe de la base dans un gestionnaire de mots de passe.
2. **Migrations** : dans *SQL Editor*, exécuter un par un, dans l'ordre, les fichiers de
   `supabase/migrations/` (de `…0001_schema.sql` à `…0006_storage_grants.sql`).
   Avec la CLI Supabase, `supabase link` puis `supabase db push` fait la même chose.
3. **Adresses** (*Authentication → URL Configuration*) :
   - *Site URL* : l'adresse Render du site, par exemple `https://tournoi-cs2.onrender.com`.
   - *Redirect URLs* : la même adresse suivie de `/**`.
4. **E-mails (Brevo)** : tous les e-mails (confirmation, mot de passe oublié,
   notifications, rappels) partent par l'API Brevo, depuis la base, avec un modèle Brevo
   modifiable dans l'éditeur de Brevo (aucun modèle ni SMTP Supabase).
   1. Dans Brevo : *Senders & IP → Senders*, ajouter et valider l'adresse d'expédition ;
      *SMTP & API → API Keys*, créer une clé API (elle commence par `xkeysib-`).
   2. Sur le site, *Administration → Site* (super-administrateur) : renseigner l'adresse
      d'expédition, puis coller la clé dans « Clé API Brevo » (rangée chiffrée dans le
      coffre Supabase, jamais réaffichée ni écrite dans le dépôt).
   3. Même page : « Créer le modèle dans Brevo », recharger la page (numéro du modèle
      affiché), puis « M'envoyer un e-mail d'essai ». Sans modèle, la mise en page intégrée
      au site sert de secours. Le modèle reçoit `params.title`, `params.body`,
      `params.button`, `params.link` et `params.logo` (texte seulement).
   4. *Authentication → Hooks* : *Add hook* → *Send Email hook*, type *Postgres*,
      schéma `public`, fonction `send_auth_email`, puis enregistrer.
   Les liens passent par `/auth/confirm` (vérification côté serveur, fonctionne sur un
   autre appareil). Offre gratuite Brevo : 300 e-mails par jour.
5. **Mot de passe** (*Authentication → Sign In / Providers → Email*) : longueur minimale
   **8** (la même règle que les formulaires du site). Laisser *Confirm email* activé.
6. **Limite d'envoi** : si une inscription répond « email rate limit exceeded », relever
   la limite dans *Authentication → Rate Limits*.
7. **Clés** (*Project Settings → API Keys*) : relever l'adresse du projet et la clé
   publique (*publishable*, `sb_publishable_…`). **Ne jamais utiliser la clé secrète ou
   `service_role`** : l'application n'en a pas besoin.

### 2. Render

*New → Web Service*, dépôt GitHub du projet, puis :

| Réglage | Valeur |
|---|---|
| Branche | celle à mettre en production (par exemple `main`) |
| Région | Frankfurt |
| Runtime | Node |
| Build Command | `npm ci && npm run build` |
| Start Command | `npm start` |
| Offre | Free |
| Auto-Deploy | activé (redéploiement à chaque commit) |

Variables d'environnement (onglet *Environment*, aussi lues pendant la compilation) :

| Variable | Valeur |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | adresse du projet Supabase |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | clé publique (`sb_publishable_…`) |

Le projet demande Node 20.9 ou plus (`engines` de `package.json`) : vérifier la version
affichée dans le journal de compilation. Si Render en prend une plus ancienne, ajouter la
variable `NODE_VERSION=22`.
Les variables `NEXT_PUBLIC_…` sont figées à la compilation : après les avoir changées,
relancer un déploiement.

### 3. Premier administrateur

1. S'inscrire sur le site et confirmer son adresse.
2. Dans Supabase, *SQL Editor*, en remplaçant l'adresse :

```sql
update public.profiles set role = 'superadmin'
where id = (select id from auth.users where email = 'votre.adresse@exemple.fr');
```

Seul le super-administrateur nomme ou retire les administrateurs (*Administration → Joueurs*) ;
le rôle de super-administrateur ne se donne ou ne se retire que par cette requête. Une session
d'administration dure 12 h : au-delà, se déconnecter et se reconnecter. (À la mise à jour de
l'addendum, l'administrateur déjà en place devient super-administrateur.)
Cette requête n'est jamais enregistrée dans le dépôt.

### 4. Vérifications après mise en ligne

- Inscription d'un compte de test : l'e-mail arrive, le lien confirme le compte.
- Mot de passe oublié : le lien ouvre la page de nouveau mot de passe.
- Administration : créer le tournoi, ajouter les agences, publier le règlement.

### 5. Sauvegardes

Chaque nuit, GitHub Actions ([sauvegarde.yml](.github/workflows/sauvegarde.yml)) copie la base
(comptes, éditions, équipes, matchs, journal… : une table = un fichier) et les fichiers du stockage
(captures, logos) dans une archive **chiffrée** (AES-256), gardée 30 jours dans l'onglet *Actions*.
Puis il **restaure cette archive** dans une pile Supabase jetable et recompte chaque table :
une sauvegarde qui ne se restaure pas fait échouer le travail (e-mail de GitHub).

**Mise en place (une fois)** — dans GitHub, *Settings → Secrets and variables → Actions →
New repository secret*, créer :

| Secret | Où le trouver |
|---|---|
| `BACKUP_PASSPHRASE` | Une longue phrase inventée (par exemple `openssl rand -base64 32`). **À garder dans un gestionnaire de mots de passe : sans elle, aucune sauvegarde ne peut être relue.** |
| `SUPABASE_DB_URL` | Supabase, bouton *Connect* en haut → *Session pooler* → *URI* ; remplacer `[YOUR-PASSWORD]` par le mot de passe de la base (oublié : *Project Settings → Database → Reset database password*, le site ne s'en sert pas). |
| `SUPABASE_SECRET_KEY` | *Project Settings → API Keys* → clé secrète (`sb_secret_…`) ou ancienne clé `service_role`. |

Puis *Actions → Sauvegarde → Run workflow* : le travail doit finir en vert.

À savoir : le dépôt étant public, les archives (chiffrées) et les journaux du travail (noms de
tables et nombres de lignes seulement) sont visibles de tous. GitHub suspend les tâches planifiées
d'un dépôt public sans commit pendant 60 jours (il prévient par e-mail ; les réactiver dans *Actions*).

**Restaurer** (base abîmée, données effacées par erreur, changement de projet) :

1. *Actions → Sauvegarde* → choisir la nuit voulue → *Artifacts* → télécharger et dézipper :
   on obtient `sauvegarde-AAAA-MM-JJ-HHMM.tar.gz.gpg`.
2. Sur un ordinateur avec `bash`, `psql` (16 ou plus), `gpg` et `curl` (Linux, macOS, ou WSL sous
   Windows), dans le dossier du dépôt :
   ```bash
   export DB_URL='<chaîne Session pooler>' SUPABASE_URL='https://<projet>.supabase.co'
   export SUPABASE_SECRET_KEY='<clé secrète>' BACKUP_PASSPHRASE='<phrase>'
   scripts/restauration.sh sauvegarde-AAAA-MM-JJ-HHMM.tar.gz.gpg
   ```
   Le script demande de taper `RESTAURER`, **remplace toutes les données** de la base visée,
   redépose les fichiers, puis recompte chaque table (« ok » partout = restauration complète).
   Les comptes gardent leur mot de passe ; tout le monde doit se reconnecter.
3. Dans un **nouveau** projet Supabase : faire d'abord l'étape 1 ci-dessus (migrations, adresses,
   crochet e-mail…), puis la restauration, puis changer l'adresse et la clé dans Render et dans
   [sauvegarde.yml](.github/workflows/sauvegarde.yml) et les secrets GitHub.
4. Non sauvegardé, à refaire à la main : la clé API Brevo (*Administration → Site*), les réglages
   de Supabase (*Authentication*) et les variables de Render.

### 6. Serveurs de jeu CS2 (facultatif)

Le site sait piloter des serveurs CS2 équipés du plugin [MatchZy](https://shobhit-pathak.github.io/MatchZy/) : le serveur
lit le match sur le site (joueurs inscrits par SteamID, cartes et côtés du veto, prolongations jusqu'au vainqueur), puis renvoie le score de chaque carte, les statistiques des joueurs et le résultat. Sans serveur, rien ne change
(parties privées Valve, résultats déclarés par les capitaines).

1. **Le serveur** (n'importe quel hébergeur, une machine par match ou une machine à plusieurs ports) : serveur dédié CS2
   (SteamCMD, application 730) avec Metamod:Source, CounterStrikeSharp et MatchZy (voir leur documentation).
   Chaque serveur a besoin d'un **jeton GSLT** gratuit (<https://steamcommunity.com/dev/managegameservers>, App ID 730)
   et d'un mot de passe RCON. Dans sa configuration permanente (`cfg/server.cfg`) : `tv_enable 1` et `tv_delay 90`
   pour la CSTV (retransmission) ; `matchzy_kick_when_no_match_loaded true` conseillé.
   Le serveur doit pouvoir joindre le site en HTTPS (sortie seulement ; le site n'appelle jamais le serveur).
2. **Le site** : *Administration → Site* : l'adresse du site doit être renseignée (le serveur l'utilise).
   *Administration → Phase de jeu → Serveurs* : ajouter le serveur (adresse, port du jeu, port CSTV). Vérifier le nom des
   cartes sur le serveur (proposé : `de_` + nom ; à corriger pour une carte qui ne suit pas cette règle).
3. **Serveur DatHost (automatique)** : dans Render → service → *Environment*, ajouter `DATHOST_EMAIL` et
   `DATHOST_PASSWORD` (identifiants du compte DatHost : leur API s'authentifie ainsi), puis cocher « Piloter par
   DatHost » sur le serveur. Le site lui attribue alors seul le prochain match **15 minutes avant son heure** (veto
   terminé, heure fixée), y charge le match par l'API DatHost (l'allume s'il est éteint) et prévient les joueurs dès que
   MatchZy a lu le match. Sans serveur libre, le match attend le premier qui se libère (*Serveurs* → « En attente »).
   Cinq essais de chargement ratés : l'administration est prévenue et colle la commande à la main.
4. **Serveur manuel, ou match sans heure** : *Matchs → Gérer → Serveur de jeu → Attribuer le serveur*, puis coller la
   commande `matchzy_loadmatch_url …` affichée dans la console du serveur (RCON).
   Dans les deux cas, les équipes voient sur la page du match « Rejoindre la partie » (`steam://run/730//+connect%20IP:port`, jeu ouvert ou fermé,
   sans mot de passe : MatchZy expulse quiconque n'est pas inscrit) et, en secours, `connect adresse:port` pour la
   console de CS2 ; les administrateurs ayant un SteamID entrent en spectateurs et voient l'adresse CSTV. Les joueurs
   tapent `.ready` ; pauses `.pause` / `.tech` (réglages MatchZy).
   **Essai seul** : depuis la console DatHost, `css_start` lance le match sans attendre les `.ready`, et
   `css_endmatch team1` (ou `team2`) le termine avec ce vainqueur : le score de la carte en cours est envoyé puis la fin
   de série. Il faut un score non nul à la fin (au moins une manche d'écart), sinon le site refuse un match nul.
5. **À la fin**, le résultat est enregistré comme une décision confirmée (corrigeable dans *Matchs*), les statistiques
   s'affichent sur la page du match. Rien n'est appliqué si le match est en litige ou déjà terminé : l'administration est
   prévenue et garde les scores reçus. MatchZy n'envoie chaque événement qu'une fois : si le site était injoignable, saisir
   le résultat à la main. Une nouvelle attribution change le mot de passe et la commande ; « Libérer » rend le serveur.

Chaque appel du serveur porte un jeton propre au match (64 caractères), vérifié par la base ; il ne donne accès qu'à ce
match. Rien d'autre n'est à configurer côté Render ou Supabase.

### 7. Discord (facultatif)

Le robot du site construit et tient à jour le serveur Discord : rôles (Organisation, Caster, Capitaine, Joueur, un par
équipe), accueil et règlement, annonces / matchs / résultats publiés par le site, communauté, diffusion, aide avec
tickets privés, salons texte et vocal privés par équipe. Les joueurs lient leur compte dans leur profil : ils rejoignent
le serveur avec leurs rôles et le pseudo « Pseudo [Équipe] ». Étapes détaillées dans *Administration → Réglages →
Discord* : créer le serveur ; sur <https://discord.com/developers/applications>, créer l'application, son robot
(*Bot* → « Reset Token » → `DISCORD_BOT_TOKEN` dans Render ; même onglet : activer « Message Content Intent », sans quoi les tickets ne peuvent pas être archivés) et son secret (*OAuth2* → « Reset Secret » →
`DISCORD_CLIENT_SECRET` dans Render), déclarer l'adresse de retour `https://<site>/api/discord/retour` (*OAuth2* →
*Redirects*) ; ajouter le robot au serveur avec le lien de la page, puis « Configurer le serveur » (superadmin).

### Bon à savoir (offres gratuites)

- Render gratuit s'endort après environ 15 minutes sans visite (réveil en 30 à 60 s).
  Deux tâches `pg_cron` tournent dans Supabase : `tournoi-reveil` (appel de `/api/ping`
  toutes les 10 min, de 8 h à 22 h heure de Paris, si `app_config.keep_awake` est vrai) et
  `tournoi-relances` (relances des capitaines, une par match et par jour au plus). Arrêter :
  `select cron.unschedule('tournoi-reveil');`.
- Supabase gratuit met en pause un projet sans activité pendant une semaine.

## Variables d'environnement

Documentées dans [.env.example](.env.example). En local, `npm run db:start` les génère ;
en production, elles se règlent dans Render.

## Organisation du dépôt

```
src/app/           pages (publiques, /espace joueur et capitaine, /admin)
src/components/    composants (interface « verre », formulaires d'action, tableaux)
src/lib/           accès aux données, formats (heure de Paris), calculs de série
supabase/migrations/  schéma, sécurité (RLS), moteur du tournoi, API joueurs et admin, stockage
supabase/local/       pile Supabase locale pour le développement et les tests
tests/db/          tests d'intégration de la base
tests/e2e/         parcours Playwright
scripts/           pile locale et données de démonstration
```

## Polices

Saira, Instrument Sans et JetBrains Mono, hébergées dans `src/app/fonts`, sous licence
SIL Open Font License 1.1 (aucun appel à Google Fonts).
