-- =============================================================================
-- Textes selon le mode de jeu (signalé par l'utilisateur : le veto parlait de partie privée alors que les serveurs
-- automatiques sont actifs). Notification « Veto validé » : serveur de jeu si le site attribue les serveurs ou si un
-- serveur est déjà attribué, sinon partie privée. Modèle de règlement des nouvelles éditions : les deux modes.
-- Le règlement déjà publié d'une édition n'est pas modifié (document de l'organisation, versionné).
-- =============================================================================
create or replace function public.veto_validate(p_veto uuid, p_note text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user(); v_v public.vetoes; v_m public.matches; v_team uuid;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  select * into v_v from public.vetoes where id = p_veto for update;
  if not found then raise exception 'Veto introuvable.'; end if;
  select * into v_m from public.matches where id = v_v.match_id;
  perform private.require_open_edition(v_m.tournament_id);
  if v_v.status = 'validated' then raise exception 'Ce veto est déjà validé.'; end if;
  if v_v.status <> 'done' then raise exception 'Le veto n''est pas terminé.'; end if;
  select id into v_team from public.teams where id in (v_v.team_a, v_v.team_b) and captain_id = v_uid;
  if v_team is not null then
    if exists (select 1 from public.veto_actions where veto_id = p_veto and kind = 'validate' and team_id = v_team) then
      raise exception 'Vous avez déjà validé ce veto.';
    end if;
    insert into public.veto_actions (veto_id, kind, team_id, actor) values (p_veto, 'validate', v_team, v_uid);
  elsif private.arbiter(v_m) then
    if char_length(coalesce(v_note, '')) < 5 then
      raise exception 'Validation par l''administration à la place des capitaines : justifiez-la (5 caractères minimum).';
    end if;
    insert into public.veto_actions (veto_id, kind, team_id, actor, by_admin, note)
    select p_veto, 'validate', t, v_uid, true, v_note from unnest(array[v_v.team_a, v_v.team_b]) t
    where not exists (select 1 from public.veto_actions where veto_id = p_veto and kind = 'validate' and team_id = t);
    perform private.audit('veto.admin_validate', 'match', v_v.match_id, v_m.tournament_id, jsonb_build_object('veto', p_veto, 'comment', v_note));
  else
    raise exception 'Seuls les capitaines des deux équipes valident le veto.';
  end if;
  if (select count(distinct team_id) from public.veto_actions where veto_id = p_veto and kind = 'validate') = 2 then
    update public.vetoes set status = 'validated', closed_at = now() where id = p_veto;
    perform private.veto_notify(p_veto, 'Veto validé', 'cartes ' || private.veto_maps(p_veto)
      || case when public.servers_auto() or exists (select 1 from private.match_servers where match_id = v_v.match_id)
           then '. Le serveur de jeu chargera ces cartes et ces côtés : rien à configurer.'
           else '. Créez la partie privée dans CS2 avec ces cartes ; tout écart sera signalé à la déclaration du résultat.' end);
  end if;
end $$;


-- Modèle de règlement des nouvelles éditions (à adapter puis publier).
create or replace function private.default_rules() returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_build_array(
    jsonb_build_object('key', 'general', 'title', 'Règles générales', 'body',
      'Le tournoi est organisé par les représentants du personnel. Il est ouvert aux salariés des agences participantes.' || chr(10) || chr(10) ||
      'Fair-play et respect sont exigés en toutes circonstances, en jeu comme sur la plateforme.'),
    jsonb_build_object('key', 'participation', 'title', 'Conditions de participation', 'body',
      '- Être salarié d''une agence participante.' || chr(10) || '- Créer un compte personnel avec son identité réelle, son pseudonyme Steam, son SteamID64 et le lien de son profil Steam.' || chr(10) || '- Disposer d''un compte Steam et de Counter-Strike 2.'),
    jsonb_build_object('key', 'teams', 'title', 'Règles d''équipe', 'body',
      '- Nombre de titulaires et de remplaçants : voir les paramètres de l''édition ci-dessus.' || chr(10) || '- Un joueur ne peut appartenir qu''à une seule équipe par édition.' || chr(10) || '- Le capitaine représente l''équipe auprès de l''organisation. Après la date limite des effectifs, tout changement passe par une demande validée par l''administration.'),
    jsonb_build_object('key', 'matches', 'title', 'Règles de match', 'body',
      '- Les parties se jouent sur un serveur de jeu du site quand l''organisation en a branché : le bouton pour le rejoindre apparaît sur la page du match ; le serveur charge les cartes et les côtés du veto et transmet le score.' || chr(10) || '- Sinon, ou en secours, en match privé Valve dans Counter-Strike 2 : un capitaine crée la partie dans le jeu et partage son code dans le salon du match.' || chr(10) || '- Match nul : la rencontre reste ouverte, une partie de départage est planifiée et jouée jusqu''à un vainqueur. Seule la partie décisive compte ; les scores ne s''additionnent pas.'),
    jsonb_build_object('key', 'scheduling', 'title', 'Règles de planification', 'body',
      'Les capitaines conviennent librement de la date et de l''heure de chaque partie sur la plateforme, avant la date limite de la phase. Un report doit être accepté par l''adversaire ou validé par l''administration.'),
    jsonb_build_object('key', 'results', 'title', 'Résultats et contestations', 'body',
      'Partie jouée sur un serveur du site : le score est transmis par le serveur, rien à déclarer ; l''administration peut le corriger. Partie jouée en match privé : un capitaine saisit le score final et la carte jouée ; le capitaine adverse confirme ou conteste. Le résultat n''est officiel qu''après ces deux étapes. En cas de contestation, l''administration examine le dossier (captures, messages, historique) et rend une décision motivée.'),
    jsonb_build_object('key', 'forfeits', 'title', 'Absences et forfaits', 'body',
      'Une absence, une équipe qui ne répond pas ou une demande de forfait se signalent sur la page du match. Aucun forfait n''est automatique : l''administration examine chaque demande et décide.'),
    jsonb_build_object('key', 'sanctions', 'title', 'Sanctions', 'body',
      'Tout comportement antisportif, triche ou propos déplacé peut entraîner un avertissement, un retrait de points, la perte d''un match ou l''exclusion du tournoi. Chaque sanction est motivée.'),
    jsonb_build_object('key', 'technical', 'title', 'Règles techniques CS2', 'body',
      '- Cartes : pool de l''édition (voir ci-dessus).' || chr(10) || '- Logiciels de triche, scripts et exploitations de bugs interdits.')
  );
$$;

-- Droits (identique aux migrations précédentes).
revoke execute on all functions in schema public from public, anon;
grant execute on all functions in schema public to authenticated;
grant execute on function public.is_admin(), public.site_notice(), public.suspended_players(uuid[]), public.team_stats(),
  public.public_matches(), public.public_registrations(), public.server_match_config(int, text),
  public.server_event(int, text, jsonb), public.server_load(int, text), public.server_load_result(int, text, text),
  public.servers_auto(), public.discord_sync_state(text), public.discord_sync_save(text, jsonb, jsonb, timestamptz, text),
  public.discord_ticket_info() to anon;
revoke execute on function public.send_auth_email(jsonb) from authenticated;
grant execute on function public.send_auth_email(jsonb) to supabase_auth_admin;
revoke execute on all functions in schema private from public, anon, authenticated;
grant execute on function private.team_of(uuid), private.is_team_member(uuid), private.shares_team_with(uuid),
  private.is_match_participant(uuid), private.is_match_captain(uuid), private.try_uuid(text),
  private.match_completed(uuid) to anon, authenticated;
