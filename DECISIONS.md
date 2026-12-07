# Décisions techniques et fonctionnelles

Chaque décision indique sa raison. Celles marquées **[À VALIDER]** sont des choix métier
pris par défaut pour avancer : elles se changent facilement (souvent un réglage) si les
représentants du personnel en décident autrement.

## Architecture

| # | Décision | Raison |
|---|----------|--------|
| A1 | **Next.js 16 (App Router) + TypeScript strict**, un seul service Render (`next start`). | Front et back dans le même dépôt, rendu serveur, Server Actions pour les mutations. |
| A2 | **Toute la logique métier sensible est dans PostgreSQL** (fonctions `SECURITY DEFINER`, schéma `private` non exposé). Le navigateur et les Server Actions appellent ces fonctions par RPC avec la session de l'utilisateur. | Les droits sont vérifiés au plus près des données, de façon atomique (une fonction = une transaction). Impossible de contourner une règle en appelant l'API directement. |
| A3 | **RLS activée sur toutes les tables ; aucune écriture directe** (`insert/update/delete` révoqués pour `anon` et `authenticated`). Les lectures sont filtrées par des politiques. | Un joueur ne peut modifier ni un résultat, ni un classement, ni son rôle, même avec un client modifié. |
| A4 | **Aucune clé `service_role` dans l'application.** Même la suppression de compte passe par une fonction SQL. | Rien de secret à fuir côté serveur web ; la clé publique (anon / publishable) suffit. |
| A5 | **Le classement est une table recalculée entièrement** (`private.refresh_group_standings`) à chaque résultat validé, à partir des seuls matchs terminés. | Pas de valeur « incrémentée » qui pourrait dériver ; recalcul idempotent. |
| A6 | Connexion, inscription et mot de passe oublié sont faits **depuis le navigateur** (client Supabase), la session est stockée en cookies (`@supabase/ssr`) et lue par le serveur. | Les limites anti-force-brute de Supabase Auth s'appliquent par adresse IP de l'utilisateur, et non par l'IP unique du serveur Render. |
| A7 | Lien de confirmation et de réinitialisation : modèle d'e-mail **`token_hash` → `/auth/confirm`** (vérification côté serveur). | Fonctionne même si le lien est ouvert sur un autre appareil que celui de l'inscription. |
| A8 | **Heure de Paris** : les dates saisies sont envoyées en heure locale sans fuseau et converties par PostgreSQL (`at time zone 'Europe/Paris'`), affichage avec `Intl` en `Europe/Paris`. | Changements d'heure gérés par la base de fuseaux de PostgreSQL, pas par du code maison. |
| A9 | `cacheComponents` (nouveau modèle de cache Next 16) **désactivé** : rendu dynamique. | Presque toutes les pages dépendent de la session ou de données qui changent à chaque résultat. Simplicité et données toujours fraîches. |
| A10 | **Polices auto-hébergées** dans `src/app/fonts` et chargées par `next/font/local` : Saira (titres, largeur condensée), Instrument Sans (texte), JetBrains Mono (chiffres, étiquettes). Licence SIL OFL 1.1. Aucune requête vers Google Fonts. | RGPD (pas de transfert d'IP à un tiers) et build sans réseau. |
| A11 | Composants maison sur Tailwind 4 plutôt que shadcn/ui. | Quelques composants suffisent (verre, boutons, champs, dialogues natifs `<dialog>`) ; moins de dépendances. |
| A12 | **Captures d'écran dans un bucket Supabase Storage privé** (`match-evidence`, 5 Mo, PNG/JPEG/WebP), chemin `<match>/<fichier>`. Dépôt : capitaines du match ; lecture : membres des deux équipes et administration (liens signés temporaires). | Preuves jamais publiques. |
| A13 | Tests : **Vitest** (unitaires + intégration contre une vraie pile Supabase locale : Postgres, Auth, PostgREST, Storage via `supabase/local/docker-compose.yml`) et **Playwright** (parcours). | Les règles de sécurité (RLS, fonctions) sont testées dans les conditions réelles. |
| A15 | **Jeu de démonstration local** (`npm run db:seed`, données fictives) réservé à la pile locale : le script refuse toute autre adresse que `localhost`. Le site de production ne contient jamais de données inventées. | Vérifier l'affichage et les parcours sans toucher à la production. |
| A16 | **Pas de fichier Blueprint Render** (`render.yaml`) : le service se crée une fois dans le tableau de bord (réglages dans le README). | Un seul service, aucun gain à le décrire en fichier ; le redéploiement à chaque commit est le comportement par défaut de Render. |
| A17 | **Logos d'équipe dans un bucket public** (`team-logos`, 1 Mo, PNG/JPEG/WebP), chemin `<équipe>/…` ; dépôt et suppression : capitaine de l'équipe ou administration. | Un logo est public par nature ; les captures de match restent privées (A12). |
| A18 | **Confirmation des actions par un message flottant** (toast) ; les erreurs restent affichées à côté du bouton ou du formulaire. | Après une action, le bouton disparaît souvent (inscription validée, match planifié) : le message doit survivre à la mise à jour de la page. |
| A19 | La pile locale passe par une passerelle nginx avec en-têtes CORS (comme la passerelle de Supabase hébergé). | Le navigateur appelle l'API Supabase depuis une autre origine (`localhost:3000` → `localhost:54321`). |
| A14 | Migrations SQL versionnées dans `supabase/migrations/` (format compatible Supabase CLI). | Rejouables à l'identique en local et en production. |

## Fonctionnel

| # | Décision | Raison / incohérence levée |
|---|----------|------------------|
| F1 | **Deux rôles globaux : joueur et administrateur.** « Capitaine » n'est pas un rôle global mais une fonction dans une équipe (`teams.captain_id`). | Le cahier des charges liste trois rôles, mais un capitaine l'est *d'une équipe* : il peut changer en cours de route. Les droits de capitaine sont vérifiés équipe par équipe. |
| F2 | Les **équipes sont durables** (réutilisables d'une édition à l'autre) et s'inscrivent à un tournoi. **Un joueur appartient à une seule équipe à la fois.** | Règle plus simple et plus stricte que « une seule équipe inscrite par tournoi » ; elle la garantit par une contrainte d'unicité. |
| F3 | **Composition et nom figés à la clôture des inscriptions** pour une équipe inscrite ; seule l'administration peut ensuite ajouter/retirer un joueur. Le capitaine garde la main sur titulaires / remplaçants. | Évite les changements d'effectif en cours de compétition sans contrôle. |
| F4 | Inscription au tournoi : **5 titulaires exactement**, remplaçants ≤ réglage (2 par défaut), agence de l'équipe renseignée, **acceptation de la dernière version publiée du règlement par le capitaine**, puis **validation par l'administration**. | Conforme au cahier des charges ; l'acceptation est horodatée (`rule_acceptances`). |
| F5 | **[VALIDÉ] Équipes multi-agences autorisées par défaut** (réglage « Tous les joueurs de la même agence » désactivé). | Les petites agences n'ont pas toujours 5 joueurs. Réglage par tournoi : `require_same_agency`, et `max_teams_per_agency`. |
| F6 | **Le vainqueur est déduit des scores**, il n'est pas saisi séparément. | Évite une déclaration contradictoire (« vainqueur A » avec un score favorable à B). Le formulaire affiche le vainqueur calculé avant validation. |
| F7 | **Score saisi carte par carte** (nom de carte facultatif). BO1 : le score affiché est en manches (13–9) ; BO3/BO5 : en cartes gagnées (2–1). La différence de manches utilise toujours le total des manches. | Rend la « différence de manches » calculable quel que soit le format. |
| F8 | Égalité interdite sur une carte (prolongations). Pas de contrôle strict du format MR12 (13 manches) pour laisser l'organisation libre de ses réglages serveur. | — |
| F9 | **Forfait = victoire 13–0 sur chaque carte nécessaire** (score réglable). Une équipe retirée en cours de tournoi perd ses matchs restants par forfait. | — |
| F10 | Départage en poule : **points → confrontations directes** (mini-classement entre équipes à égalité de points) **→ différence de manches → manches gagnées → départage manuel** fixé par l'administration (ex. après un match d'appui). | Le cahier des charges ne dit pas quoi faire en cas d'égalité parfaite. |
| F11 | **Répartition des poules** : proposition automatique (taille cible réglable, 4 par défaut ; tailles qui diffèrent d'au plus 1 ; équipes d'une même agence réparties dans des poules différentes quand c'est possible), bouton « mélanger », modification manuelle, puis lancement. Après lancement, déplacement possible tant qu'aucun résultat n'existe dans les poules concernées (matchs régénérés). | — |
| F12 | Poules en **aller simple** (chaque équipe rencontre une fois chaque autre), regroupées en « journées » (méthode du cercle ; une équipe exemptée par journée si nombre impair). | — |
| F13 | **Phase finale** : qualifiés = `qualifiers_per_group` par poule (2 par défaut). Têtes de série : 1ers de poule, puis 2es…, classés entre eux par points, différence, manches ; appariement classique (1 contre dernier). L'administration peut réordonner avant de générer. | — |
| F14 | **Nombre de qualifiés non puissance de 2 : exemptions (BYE) pour les meilleures têtes de série.** Le premier tour avec exemptions joue le rôle de la « phase de qualification complémentaire ». | Les deux options du cahier des charges reviennent au même tableau ; l'exemption est automatique. |
| F15 | L'arbre ne se génère qu'une fois **tous les matchs de poule terminés** (option « forcer » pour l'administration). | — |
| F16 | **Planification symétrique** : les deux capitaines peuvent proposer jusqu'à 5 créneaux en attente ; le créneau doit être futur et avant la date limite (du tour, sinon de la phase). L'acceptation rend les autres propositions caduques. Un report (avec ou sans nouvelle date) s'accepte par le capitaine adverse **ou par un administrateur**. | Le cahier des charges décrit A qui propose et B qui répond, puis « B peut proposer une autre date » : la symétrie couvre les deux. |
| F17 | Statut « En cours » : affiché automatiquement quand l'heure du match confirmé est passée et qu'aucun résultat n'est déclaré ; l'administration peut aussi le fixer. | Pas de serveur de jeu connecté pour savoir qu'un match a démarré. |
| F18 | Tout **signalement** à l'administration met le match en « Litige » jusqu'à sa décision ; un résultat contesté n'est jamais appliqué au classement. | — |
| F19 | **Données personnelles** : public = pseudonyme Steam, agence, équipe. Nom, prénom et SteamID64 : visibles par la personne, ses coéquipiers et l'administration. E-mail : personne et administration. **[VALIDÉ]** Le capitaine adverse ne voit pas les noms réels. | Minimisation (RGPD). |
| F20 | **Suppression de compte en libre-service**, refusée tant que l'équipe est engagée dans un tournoi en cours (sinon l'effectif deviendrait incomplet) ; les résultats restent attachés aux équipes, jamais aux personnes. Désactivation par l'administration = blocage de toute action. | Droit à l'effacement sans casser l'historique sportif. |
| F21 | **[VALIDÉ] Durée de conservation** affichée : jusqu'à la fin de l'édition + 12 mois, puis suppression des comptes inactifs. | À confirmer par le CSE / le DPO. |
| F22 | Notifications **dans le site uniquement** pour l'instant (cloche + page). Envoi d'e-mails de notification : phase ultérieure. | Cahier des charges. |
| F23 | Règlement : sections modifiables, brouillon puis **publication versionnée** (date de publication affichée) ; chaque publication notifie tous les joueurs. Modèle de règlement fourni à adapter. | — |
| F24 | Le premier administrateur est nommé **par SQL dans Supabase** (procédure dans le README) ; ensuite, les administrateurs se nomment entre eux. Il reste toujours au moins un administrateur. | Aucune route ne permet de devenir administrateur sans l'être déjà. |

## Addendum 1 (éditions, tirage, parties nulles, délais)

Ces décisions remplacent F2, F3, F7, F8, F11, F18 et F24 là où elles diffèrent.

| # | Décision | Raison |
|---|----------|--------|
| A1-1 | **Équipes par édition** : une équipe appartient à une édition ; un joueur a au plus une équipe par édition. Les comptes restent d'une édition à l'autre. Éditions : créer, modifier avant lancement, dupliquer, ouvrir, clôturer, archiver ; anciennes éditions consultables (`?edition=`). | Addendum §5. |
| A1-2 | **Super-administrateur** (rôle donné par SQL uniquement) : seul à nommer ou retirer les administrateurs. **Session d'administration limitée à 12 h** (MFA refusée par l'utilisateur). | Addendum §1 et §12. |
| A1-3 | **Plus de poules automatiques** : clôture des inscriptions → tirage (aperçu, relance, modification) → validation (poules et matchs créés) → lancement par l'administration. | Addendum §1. |
| A1-4 | **Parties privées Valve uniquement** : le site partage le code de partie dans le « Salon du match » et ne prétend jamais créer la partie. **Carte jouée obligatoire.** | Addendum §2. |
| A1-5 | **Match nul en BO1** : statut « Match nul — départage nécessaire », nouvelle partie à planifier jusqu'à un vainqueur ; les scores des parties nulles ne s'additionnent jamais. BO3/BO5 : une carte nulle ne compte pas et se rejoue. **Seules les parties gagnées comptent** (choix de l'utilisateur). | Addendum §2 et §9. |
| A1-6 | **Décision de l'administration toujours justifiée** (≥ 3 caractères) : score officiel, forfait, prolongation, sanction, modification du règlement après lancement (annoncée). Tout est au journal, avec avant / après. | Addendum §3, §4, §14. |
| A1-7 | **Composition** : nombre de titulaires, remplaçants max, minimum de joueurs, date limite de composition réglables ; après la date limite ou la clôture, le capitaine **demande** un changement que l'administration accepte ou refuse (motif obligatoire au refus). | Addendum §6. |
| A1-8 | **Rien d'automatique côté sanctions** : relances (une par match et par jour) et vue « À surveiller » (retard, proposition sans réponse, résultat non confirmé, départage, inactivité, litige) ; forfait et sanction seulement après examen. | Addendum §7 et §8. |
| A1-9 | **Critères de classement ordonnables par édition** ; un match nul n'est ni une victoire ni une défaite. | Addendum §9. |
| A1-10 | **Steam** : SteamID64 et lien de profil exigés pour inscrire l'équipe, **vérifiés à la main** par l'administration ; le site ne prétend jamais utiliser la connexion Steam (OpenID). | Addendum §11. |

## Addendum 2 (décisions de l'utilisateur et choix pris)

| # | Décision | Raison |
|---|----------|--------|
| A2-1 | **PDF = impression du navigateur** (pages mises en forme pour l'impression, bouton « Télécharger en PDF » qui ouvre « Enregistrer en PDF »), sans dépendance. | Choix de l'utilisateur. |
| A2-2 | **Veto : l'équipe A (qui commence) = meilleure tête de série** en phase finale ; en poule, la première équipe du calendrier. Réglable par édition. | Choix de l'utilisateur. |
| A2-3 | **Côté en BO1 : l'équipe qui n'a pas fait le dernier ban choisit** son côté sur le site ; l'écart avec le côté obtenu dans CS2 est signalé. | Choix de l'utilisateur. |
| A2-4 | **Suspension = joueur bloqué** : ni rejoindre ni changer d'équipe, ni agir comme capitaine (créneaux, résultats, veto) ; affiché « suspendu » dans l'effectif. | Choix de l'utilisateur. |
| A2-5 | **Pas d'illustrations Valve** des cartes (droits d'auteur) : tuiles stylisées générées. | Propriété intellectuelle. |
| A2-6 | **Veto désactivé par défaut** pour chaque édition tant que le test réel à 10 joueurs en partie privée n'est pas fait. | Addendum §9.11 : ne rien activer qui dépend d'une capacité CS2 non vérifiée. |
| A2-7 | **Suppression d'une édition de test** : super-administrateur seulement, avec confirmation tapée. | Addendum §7 ; action irréversible. |
| A2-8 | **Maintenance = gel pour tous, administration comprise** : inscriptions des équipes (et création d'équipe), saisie et confirmation des résultats (forfaits compris), création de matchs ; vérifié par des déclencheurs en base, quel que soit le chemin. Lecture, salons et réglages restent possibles ; relances arrêtées ; rien n'est supprimé. | Addendum §7 ; pour agir, l'administration lève la maintenance. |
| A2-9 | **Suspension d'une phase = gel des capitaines seulement** (créneaux, résultats) pour les matchs de la phase ; l'administration garde la main ; salon du match et signalements restent ouverts ; équipes prévenues ; relances arrêtées ; les dates limites ne sont pas décalées automatiquement (prolongation manuelle à la reprise). | Addendum §7 : une pause sportive se règle par l'organisation ; ne rien décaler sans décision. |
| A2-10 | **Suppression d'une édition** : tout ce qui lui appartient (équipes, inscriptions, matchs, résultats, annonces, captures, logos) ; les comptes restent ; le journal garde une ligne avec le nom et les volumes. Une édition archivée se supprime aussi. | Addendum §7 : nettoyer les éditions d'essai. |
| A2-11 | **Partie de départage = nouveau veto complet** sur tout le pool de la phase ; **l'autre équipe commence** (par défaut) ou la même, réglable par édition. | Choix de l'utilisateur. |
| A2-12 | **Catalogue des cartes commun**, vide au départ (aucune liste codée) ; **disponibilité en partie privée Valve saisie à la main et datée**, au journal. Une carte indisponible ne peut pas entrer dans un pool et bloque l'ouverture des nouveaux vetos qui l'utilisent ; un veto ouvert garde son pool figé. | Addendum §9.11 : aucune synchronisation simulée avec Valve. |
| A2-13 | **Cohérence vérifiée à l'activation et à l'ouverture** : la dernière carte restante est jouée, donc pool = étapes + 1 et choix = cartes du format − 1. Séquences par défaut : BO1 6 bans ; BO3 ban, ban, choix, choix, ban, ban ; BO5 ban, ban, choix × 4. | Addendum §9 ; pools et séquences réglables par édition et par phase. |
| A2-14 | **Côtés** : règle « choix sur le site » (l'adversaire de l'équipe qui choisit une carte choisit son côté ; sur la carte restante, l'équipe qui n'a pas fait le dernier ban) ou « round au couteau » (rien à choisir). | A2-3 étendu au BO3 / BO5. |
| A2-15 | **Capitaine absent** : l'administration peut jouer une étape, valider ou annuler, **toujours avec justification** (au journal) ; elle seule peut changer l'équipe qui commence. Annulation par les capitaines = demande d'un capitaine acceptée par l'autre ; impossible une fois un résultat déclaré pour la partie. | Addendum §9. |
| A2-16 | **Écarts signalés, jamais corrigés** : carte jouée ≠ carte prévue, côté obtenu (saisi à la déclaration, facultatif) ≠ côté prévu, partie déclarée sans veto terminé. **Le veto n'est pas exigé pour déclarer un résultat** (le résultat joué dans CS2 fait foi ; l'organisation tranche). | Addendum §9 : ne jamais modifier silencieusement ; le site ne contrôle pas CS2. |

## Points d'infrastructure à connaître

- **Supabase gratuit = 2 projets actifs par organisation.** Choix validé : le projet « radar-prospection » est mis en pause pour héberger le tournoi.
- **E-mails (Brevo)** [ADDENDUM] : l'offre gratuite de Supabase ne permet pas d'utiliser ses modèles d'e-mail sans SMTP personnalisé. Tous les e-mails partent donc de la base, par l'API Brevo (`pg_net`) : e-mails de compte par le crochet « Send Email » de Supabase Auth (fonction SQL `public.send_auth_email`, modèles versionnés dans les migrations), notifications par un déclencheur sur `notifications`. Une seule clé Brevo, rangée dans le coffre Supabase (Vault). En local, même chemin vers Mailpit, ce qui fait tester l'envoi réel par les parcours Playwright.
- **Render gratuit** : le service s'endort après 15 min sans visite (réveil 30 à 60 s). La tâche `pg_cron` `tournoi-reveil` le garde éveillé de 8 h à 22 h (heure de Paris), réglage `app_config.keep_awake`.
