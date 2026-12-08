# État du projet

_Mis à jour à chaque étape importante._

## Terminé et testé

- **Phase 1 : architecture.**
  - Modèle de données, RLS sur toutes les tables, fonctions sécurisées.
  - Moteur du tournoi en SQL : poules, classements et départages, arbre avec exemptions, forfaits.
  - Stockage des preuves et des logos, migrations versionnées.
- **Phase 2 : interface.**
  - Design « Charge » (verre liquide, ambre et acier), navigation bureau et mobile.
  - Pages publiques : accueil, présentation, équipes, poules, classements, calendrier,
    playoffs, résultats, règlement, palmarès, confidentialité.
- **Phases 3 à 5 : comptes et matchs.**
  - Comptes : inscription, confirmation par e-mail, connexion, déconnexion, mot de passe
    oublié, profil, suppression du compte.
  - Équipes : création, code d'invitation, invitations, titulaires et remplaçants,
    pouvoirs du capitaine, logo, inscription au tournoi.
  - Matchs : propositions de créneaux en heure de Paris, reports, déclaration du résultat
    carte par carte, confirmation ou contestation, captures privées, litiges.
- **Phase 6 : administration.**
  - Tournoi et réglages, agences, inscriptions, joueurs, équipes, poules, playoffs.
  - Matchs, litiges, règlement versionné, notifications, journal d'audit.
  - Confirmation des actions par un message visible.
- **Tests.**
  - 11 tests unitaires.
  - 31 tests d'intégration de la base : droits, escalade de rôle, identité protégée,
    moteur.
  - 5 parcours Playwright :
    - comptes et e-mails ;
    - parcours complet, de la création d'équipe au palmarès (contestation, litige et
      finale compris) ;
    - affichage mobile.

- **Addendum 1 (testé, en production depuis le 7 décembre 2026).**
  - Éditions (créer, dupliquer, ouvrir, clôturer, archiver, consulter les anciennes), équipes par édition.
  - Super-administrateur, sessions d'administration de 12 h.
  - Clôture des inscriptions, tirage au sort (aperçu, relance, modification, validation), lancement.
  - Parties privées Valve : salon du match et code de partie, carte obligatoire, matchs nuls et départage.
  - Déclaration / confirmation / contestation, décisions justifiées, dossier complet des litiges.
  - Délais par match, prolongations, vue « À surveiller », relances quotidiennes, réveil 8 h–22 h (`pg_cron`).
  - Demandes de changement d'effectif, compte Steam lié par connexion Steam (OpenID) ou saisi à la main et vérifié par l'organisation, annonces publiques, réglages du site.
  - Journal filtrable (équipe, joueur, match, auteur, action) avec avant / après.
  - Tests : 12 unitaires, 33 d'intégration de la base, 5 parcours Playwright.

- **Addendum 2 — maintenance (testé, en production depuis le 7 décembre 2026).**
  - Mode maintenance (Administration → Site) : message, bandeau sur toutes les pages, inscriptions, résultats et création
    de matchs bloqués pour tous, relances arrêtées, journalisé.
  - Suspension / reprise d'une phase (Administration → Éditions) : motif obligatoire, équipes prévenues, journalisée.
  - Suppression d'une édition de test (super-administrateur, nom tapé), fichiers compris.
  - Correctif : un capitaine ne pouvait pas déposer le logo de son équipe (règle d'accès du stockage).
  - Tests : 12 unitaires, 36 d'intégration de la base, 6 parcours Playwright.

- **Addendum 2 — veto des cartes (pick & ban) (testé, en production depuis le 7 décembre 2026, désactivé par défaut).**
  - Catalogue des cartes (Administration → Cartes et veto) : pool Premier coché à la main, daté et journalisé ; alerte (notification et bandeau) quand Valve annonce un changement du pool (annonces Steam lues chaque heure).
  - Par édition : pool des poules et de la phase finale, séquences BO1 / BO3 / BO5, équipe qui commence, règle des côtés,
    règle de la partie de départage ; cohérence vérifiée ; **désactivé par défaut** (test réel à 10 joueurs à faire avant).
  - Page du match : tuiles stylisées, tour de jeu, bans et choix des capitaines à tour de rôle, carte restante automatique,
    côtés, validation par les deux capitaines, annulation (deux capitaines ou administration justifiée), historique inaltérable.
  - Déclaration du résultat : carte du veto proposée, côté de départ obtenu ; écarts signalés sans rien modifier.
  - Tests : 15 unitaires, 45 d'intégration de la base, 7 parcours Playwright.

- **Addendum 2 — discipline (en production depuis le 7 décembre 2026).**
  - Administration → Discipline : avertissement, sanction sportive (retrait de points ou autre), forfait, disqualification,
    suspension (date de fin ou jusqu'à levée), exclusion du tournoi ; motif obligatoire, effet immédiat, notification,
    journal ; modification (statut, points, durée) toujours justifiée ; historique de chaque décision.
  - Suspension bloquante vérifiée en base : ni rejoindre ni changer d'équipe, ni agir comme capitaine (créneaux, résultats,
    veto) ; transfert du capitanat possible ; « Suspendu » dans l'effectif, y compris en public.
  - Mon espace : décisions qui me visent, moi ou mon équipe ; recours motivé (7 jours, joueur visé ou capitaine) ;
    réponse motivée de l'administration (maintenue, modifiée, annulée), compteur des recours dans le menu.
  - Tests : 17 unitaires, 51 d'intégration de la base, 8 parcours Playwright.
- **Addendum 2 — agences et statistiques (en production depuis le 7 décembre 2026).**
  - Administration → Agences : nom, ville, informations complémentaires ; désactivation / réactivation (plus proposée,
    rattachements conservés, vérifié en base) ; joueurs rattachés, équipes par édition, statistiques de chaque agence.
  - Équipes mono-agence ou multi-agences par édition (réglage existant, affiché dans « Le tournoi » et le règlement),
    désormais couvert par les tests.
  - Page publique « Statistiques et Hall of Fame » : champions et finalistes, joueurs les plus titrés, agences les plus
    titrées et les plus représentées ; tableaux par agence, par équipe et par édition, par joueur. Données validées seulement.
  - Tests : 18 unitaires, 55 d'intégration de la base, 10 parcours Playwright.
- **Addendum 2 — notifications (en production depuis le 7 décembre 2026).**
  - « Mon espace → Notifications » : historique, non lues, « tout marquer comme lu » (existants) et choix des catégories
    envoyées par e-mail ; la discipline part toujours par e-mail.
  - Administration → Notifications : catégories d'e-mails coupées pour tout le site, délai du rappel avant une rencontre.
  - Rappel automatique avant chaque rencontre programmée ; annonce de la publication du tirage au sort.
  - Tests : 18 unitaires, 60 d'intégration de la base, 11 parcours Playwright.
- **Addendum 2 — espace public (en production depuis le 7 décembre 2026).**
  - Pages consultables sans compte : accueil, tournoi et édition, règlement, équipes et effectifs (pseudonymes Steam),
    agences, poules et classements, calendrier, résultats validés, arbre, palmarès, statistiques, annonces, fiches de match.
  - Ni litige, ni résultat non confirmé, ni motif ou refus d'inscription, ni nom réel, ni coordonnée : vérifié en base
    et par un parcours sans connexion sur toutes ces pages.
  - Tests : 18 unitaires, 61 d'intégration de la base, 12 parcours Playwright.
- **Addendum 2 — documents PDF (en production depuis le 7 décembre 2026).**
  - « Télécharger en PDF » (impression du navigateur, « Enregistrer en PDF ») : règlement, équipes et effectifs, poules et
    classements, calendrier, résultats, arbre, palmarès, présentation de l'édition, feuilles de match ; joueurs avec noms
    réels depuis l'administration seulement.
  - En-tête du document : identité du tournoi, édition, titre, date de génération ; mise en page A4 claire.
  - Règlement : versions publiées archivées et consultables, date et numéro affichés.
  - Tests : 18 unitaires, 61 d'intégration de la base, 13 parcours Playwright (PDF réellement produit par Chromium).
- **E-mails Brevo par modèle et icône du site (en production depuis le 7 décembre 2026).**
  - Administration → Site : clé API Brevo (super-administrateur, coffre chiffré), création du modèle dans Brevo,
    choix d'un autre modèle, e-mail d'essai. Tous les e-mails utilisent le modèle ; mise en page intégrée en secours.
  - Icône du tournoi dans l'onglet, en favori et sur l'écran d'accueil.
  - Tests : 18 unitaires, 65 d'intégration de la base, 15 parcours Playwright.
- **Serveurs de jeu CS2 (MatchZy) : un serveur DatHost branché (connexion vérifiée), aucun match réel joué.**
  - Administration → Phase de jeu → Serveurs : déclaration (adresse, port, CSTV, « piloté par DatHost »), file des matchs
    en attente d'un serveur, nom des cartes sur le serveur.
  - Attribution automatique 15 min avant l'heure du match (veto terminé) aux serveurs pilotés par DatHost, file d'attente,
    chargement par l'API DatHost (route `/api/cs2/charger`, identifiants `DATHOST_EMAIL` / `DATHOST_PASSWORD` dans
    Render), joueurs prévenus quand MatchZy a lu le match. Testé contre un faux DatHost local, pas encore contre DatHost.
  - Matchs → Gérer : attribution à la main, état du chargement, commande de chargement (secours), scores reçus, erreurs,
    libération.
  - Page du match : « Rejoindre la partie » (`steam://run/730//+connect%20IP:port`, sans mot de passe, jeu ouvert ou fermé ; nom d'hôte résolu en IP) et `connect …` en
    secours ; CSTV pour l'administration ; statistiques des joueurs par carte, publiques une fois le match terminé.
    Le lien sans mot de passe reste à essayer sur le vrai serveur (avec mot de passe, CS2 s'ouvrait sans rejoindre).
  - API pour le serveur : `GET /api/cs2/matchs/<n>` (configuration) et `POST /api/cs2/evenements` (événements),
    jeton par match vérifié par la base. Chargement réel vérifié sur DatHost (refus attendu d'un faux jeton).

- **Discord : publications du site (décision A2-39).**
  - Administration → Réglages → Discord : mise en place guidée (serveur, robot, jeton dans Render, invitation), puis
    « Configurer le serveur » crée la catégorie « Tournoi CS2 », #annonces, #matchs, #résultats (lecture seule) et
    #organisation (privé) avec un webhook chacun. Essai, délier, derniers messages et leur état.
  - Publications : annonces et étapes, date et début des matchs (tâche `tournoi-discord` chaque minute), résultats
    confirmés, alertes de l'administration dans #organisation. Testé contre un faux Discord local, pas encore contre Discord.
  - Serveur complet (décision A2-40) : rôles, accueil, règlement, communauté, diffusion, aide avec tickets, salons privés
    par équipe, archives ; « Lier mon compte Discord » dans le profil (secret `DISCORD_CLIENT_SECRET` dans Render),
    rôles et pseudo « Pseudo [Équipe] » ; synchronisation automatique après chaque changement (route `/api/discord/sync`)
    ou « Synchroniser maintenant » ; boutons signés (`/api/discord/interactions`).

## Mise en production

- **Supabase** : projet `tournoi-cs2` créé (région Paris), les 39 migrations appliquées ;
  tâches `pg_cron` `tournoi-relances` (toutes les heures) et `tournoi-reveil` (toutes les 10 min, 8 h–22 h).
  Votre compte est super-administrateur.
  Contrôle de sécurité Supabase : aucune table sans RLS ; seuls avertissements, voulus,
  les fonctions sécurisées appelables par les connectés (chaque fonction vérifie les droits)
  et `is_admin()` par les visiteurs (utilisée par les règles de lecture).
- **Render** : service gratuit `tournoi-cs2` (Francfort), branche `main`, redéployé à
  chaque commit : <https://tournoi-cs2.onrender.com>.
- **Sauvegardes** : chaque nuit par GitHub Actions, archive chiffrée gardée 30 jours, restauration essayée à chaque fois
  dans une pile jetable (`scripts/sauvegarde.sh`, `scripts/restauration.sh`). Essai local : base vidée puis restaurée,
  toutes les tables et les fichiers identiques, comptes reconnectés avec leur mot de passe ; mauvaise phrase et refus
  de confirmation arrêtent sans rien toucher.

## Reste à faire (de votre côté)

- Sauvegardes : créer les 3 secrets GitHub (`BACKUP_PASSPHRASE`, `SUPABASE_DB_URL`, `SUPABASE_SECRET_KEY`) puis lancer
  *Actions → Sauvegarde → Run workflow* (README, étape 5).

- Serveurs de jeu (quand vous le souhaitez) : un serveur CS2 avec MatchZy et un jeton GSLT, puis README, étape 6 ;
  premier essai réel conseillé sur un match amical d'une édition de test.

- Régler *Authentication* dans Supabase (README, étapes 3 à 6).
- Activer la protection contre les mots de passe divulgués (Supabase → *Authentication* →
  *Sign In / Providers* → *Email* → « Prevent use of leaked passwords »).
- Brevo : adresse d'expédition et clé API à saisir dans Administration → Site, puis « Créer le modèle dans Brevo » et e-mail d'essai ; crochet « Send Email » (README, étape 4).
- Ajouter dans `src/app/fonts` le texte de la licence OFL de chaque police, avec sa
  mention de copyright (à télécharger depuis le dépôt officiel de chaque police).

- Avant d'activer le veto d'une édition : cocher le pool Premier dans le catalogue des cartes (Administration →
  Cartes et veto, d'après CS2 → Jouer → Premier), puis faire un test réel à 10 joueurs avec le pool choisi.

## Décisions métier en attente

F5 (équipes multi-agences), F19 (noms réels cachés au capitaine adverse) et F21 (conservation
12 mois après l'édition) sont validées. Reste :

- **Confidentialité** : nom et contact du responsable du traitement, à afficher sur la
  page Confidentialité.
