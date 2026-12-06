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

## Reste à faire (de votre côté)

- Créer le projet Supabase et le service Render, puis nommer le premier administrateur
  (README, « Mise en production »). Je peux le faire avec vous une fois l'organisation
  Supabase choisie.
- Configurer un SMTP avant d'ouvrir les inscriptions aux salariés.
- Ajouter dans `src/app/fonts` le texte de la licence OFL de chaque police, avec sa
  mention de copyright (à télécharger depuis le dépôt officiel de chaque police).

## Décisions métier en attente

Elles sont marquées **[À VALIDER]** dans [DECISIONS.md](DECISIONS.md) :

- **F5** : équipes multi-agences autorisées par défaut (un réglage par tournoi).
- **F19** : le capitaine adverse ne voit pas les noms réels.
- **F21** : durée de conservation des données.
- **Confidentialité** : nom et contact du responsable du traitement, à afficher sur la
  page Confidentialité.
