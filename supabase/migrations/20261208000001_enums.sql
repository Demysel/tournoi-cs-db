-- Valeurs d'énumération de l'addendum (migration séparée : une valeur ajoutée ne peut servir
-- que dans une transaction suivante).
alter type public.app_role add value if not exists 'superadmin';
alter type public.match_status add value if not exists 'replay_needed'; -- match nul : partie de départage à jouer
alter type public.dispute_kind add value if not exists 'unresponsive';  -- équipe qui ne répond pas
alter type public.dispute_kind add value if not exists 'forfeit_request';
