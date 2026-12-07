-- =============================================================================
-- E-mails par un modèle Brevo (modifiable dans l'éditeur de Brevo) :
-- - la clé API est saisie dans Administration → Site (super-administrateur) et rangée dans le
--   coffre Supabase (Vault, « brevo_api_key ») ; elle n'est jamais relue ni affichée ;
-- - le modèle par défaut est créé dans le compte Brevo par l'API (POST /v3/smtp/templates) ;
-- - chaque e-mail (compte, notifications, rappels) envoie titre, texte, bouton et lien au modèle
--   (POST /v3/smtp/email avec templateId et params ; l'objet et l'expéditeur envoyés priment) ;
--   sans modèle, ou sur la pile locale (Mailpit), la mise en page private.email_html sert de secours.
-- Le modèle n'insère que du texte (pas de HTML dans les paramètres, pas de condition).
-- =============================================================================

alter table private.app_config
  add column brevo_template_id int check (brevo_template_id > 0),
  add column brevo_template_request bigint; -- requête pg_net de création du modèle, en attente de réponse

-- Modèle par défaut : identité du site (nuit, ambre), texte avec retours à la ligne, un bouton.
create function private.brevo_template_html() returns text
language sql immutable set search_path = '' as $$
  select '<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    || '<title>{{ params.title }}</title></head><body style="margin:0;padding:0;background:#07080b;">'
    || '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#07080b;"><tr><td align="center" style="padding:32px 16px;">'
    || '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;">'
    || '<tr><td style="padding:0 0 20px;"><img src="{{ params.logo }}" width="40" height="40" alt="" style="vertical-align:middle;border:0;">'
    || '<span style="font-family:Arial,Helvetica,sans-serif;font-size:13px;font-weight:bold;letter-spacing:2px;text-transform:uppercase;color:#f3f4f6;vertical-align:middle;padding-left:12px;">Tournoi CS2 inter-agences</span></td></tr>'
    || '<tr><td style="background:#101217;border:1px solid #23262e;border-top:3px solid #ffb020;border-radius:12px;padding:28px;">'
    || '<h1 style="margin:0 0 16px;font-family:Arial,Helvetica,sans-serif;font-size:22px;line-height:1.3;color:#f3f4f6;">{{ params.title }}</h1>'
    || '<p style="margin:0 0 24px;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.6;color:#c9ced6;white-space:pre-line;">{{ params.body }}</p>'
    || '<a href="{{ params.link }}" style="display:inline-block;background:#ffb020;color:#1b1203;font-family:Arial,Helvetica,sans-serif;font-size:15px;font-weight:bold;text-decoration:none;padding:12px 22px;border-radius:10px;">{{ params.button }}</a>'
    || '</td></tr><tr><td style="padding:20px 4px 0;font-family:Arial,Helvetica,sans-serif;font-size:12px;line-height:1.5;color:#6b7280;">'
    || 'Message automatique du tournoi CS2 inter-agences, ne pas répondre. Vos choix d''e-mails : Mon espace → Notifications.'
    || '</td></tr></table></td></tr></table></body></html>';
$$;

-- Numéro du modèle ; résout la création en attente (réponse 201 {"id": n} de Brevo).
create function private.brevo_template() returns int
language plpgsql security definer set search_path = '' as $$
declare c private.app_config; r record;
begin
  select * into c from private.app_config;
  if c.brevo_template_id is not null or c.brevo_template_request is null then return c.brevo_template_id; end if;
  select status_code, content into r from net._http_response where id = c.brevo_template_request;
  if r.status_code = 201 then
    update private.app_config set brevo_template_id = (r.content::jsonb ->> 'id')::int, brevo_template_request = null, updated_at = now() where id;
    return (r.content::jsonb ->> 'id')::int;
  end if;
  return null;
end $$;

-- Corps de la requête Brevo : modèle si disponible et paramètres fournis, sinon HTML de secours.
create function private.brevo_payload(p_to text, p_subject text, p_html text, p_params jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare c private.app_config; v_tpl int := private.brevo_template();
  v jsonb;
begin
  select * into c from private.app_config;
  v := jsonb_build_object('sender', jsonb_build_object('email', c.mail_from, 'name', c.mail_from_name),
    'to', jsonb_build_array(jsonb_build_object('email', p_to)), 'subject', p_subject);
  if v_tpl is not null and p_params is not null then
    return v || jsonb_build_object('templateId', v_tpl, 'params',
      jsonb_build_object('title', p_subject, 'body', '', 'button', 'Ouvrir le site', 'link', coalesce(c.site_url, ''),
                         'logo', coalesce(c.site_url, '') || '/logo-email.png')
      || jsonb_strip_nulls(p_params));
  end if;
  return v || jsonb_build_object('htmlContent', p_html);
end $$;

-- Envoi (pg_net, asynchrone). Faux si l'envoi n'est pas configuré.
drop function private.send_email(text, text, text);
create function private.send_email(p_to text, p_subject text, p_html text, p_params jsonb default null) returns boolean
language plpgsql security definer set search_path = '' as $$
declare c private.app_config; v_key text;
begin
  select * into c from private.app_config;
  if p_to is null or c.mail_transport = 'off' then return false; end if;
  if c.mail_transport = 'mailpit' then
    perform net.http_post('http://mail:8025/api/v1/send', jsonb_build_object(
      'From', jsonb_build_object('Email', coalesce(c.mail_from, 'tournoi@example.test'), 'Name', c.mail_from_name),
      'To', jsonb_build_array(jsonb_build_object('Email', p_to)), 'Subject', p_subject, 'HTML', p_html));
    return true;
  end if;
  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'brevo_api_key';
  if v_key is null or c.mail_from is null then return false; end if;
  perform net.http_post('https://api.brevo.com/v3/smtp/email', private.brevo_payload(p_to, p_subject, p_html, p_params),
    headers := jsonb_build_object('api-key', v_key, 'Content-Type', 'application/json', 'Accept', 'application/json'));
  return true;
end $$;

-- Notifications : mêmes règles qu'avant (catégories coupées), avec les paramètres du modèle.
create or replace function private.email_notification() returns trigger
language plpgsql security definer set search_path = '' as $$
declare c private.app_config; v_cat text := private.notif_category(new.kind);
begin
  select * into c from private.app_config;
  if v_cat is not null and (v_cat = any (c.email_off)
     or exists (select 1 from public.notification_prefs p where p.user_id = new.user_id and v_cat = any (p.email_off))) then
    return null;
  end if;
  perform private.send_email((select email from auth.users where id = new.user_id), new.title,
    private.email_html(new.title, replace(private.html(new.body), chr(10), '<br>'),
      case when new.link is not null and c.site_url is not null then 'Voir sur le site' end, c.site_url || new.link),
    jsonb_build_object('title', new.title, 'body', coalesce(new.body, ''),
      'button', case when new.link is not null then 'Voir sur le site' end, 'link', c.site_url || new.link));
  return null;
end $$;

-- E-mails de compte (crochet « Send Email » de Supabase Auth) : mêmes textes, avec le modèle.
create or replace function public.send_auth_email(event jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  d jsonb := event -> 'email_data';
  v_type text := d ->> 'email_action_type';
  v_site text := coalesce((select site_url from private.app_config), rtrim(d ->> 'site_url', '/'));
  v_link text := v_site || '/auth/confirm?token_hash=' || coalesce(d ->> 'token_hash', '');
  v_subject text; v_body text; v_button text;
begin
  if v_type = 'signup' then
    v_subject := 'Confirmez votre adresse e-mail';
    v_body := 'Bienvenue dans le tournoi CS2 inter-agences. Confirmez votre adresse e-mail pour activer votre compte.';
    v_button := 'Confirmer mon adresse';
    v_link := v_link || '&type=email&next=/espace';
  elsif v_type = 'recovery' then
    v_subject := 'Réinitialisez votre mot de passe';
    v_body := 'Cliquez sur le bouton pour choisir un nouveau mot de passe (lien valable 1 heure). '
           || 'Si vous n''avez rien demandé, ignorez ce message : votre mot de passe reste inchangé.';
    v_button := 'Choisir un nouveau mot de passe';
    v_link := v_link || '&type=recovery&next=/reinitialiser';
  else -- cas non proposés par le site (changement d'adresse, invitation…) : lien générique + code
    v_subject := 'Tournoi CS2 : vérification';
    v_body := 'Code de vérification : ' || coalesce(d ->> 'token', '') || '.';
    v_button := 'Valider';
    v_link := v_link || '&type=' || coalesce(v_type, 'email');
  end if;
  if not private.send_email(event -> 'user' ->> 'email', v_subject, private.email_html(v_subject, private.html(v_body), v_button, v_link),
      jsonb_build_object('title', v_subject, 'body', v_body, 'button', v_button, 'link', v_link)) then
    return jsonb_build_object('error', jsonb_build_object('http_code', 500,
      'message', 'L''envoi des e-mails n''est pas encore configuré : contactez l''organisation.'));
  end if;
  return '{}'::jsonb;
end $$;

-- ---------------------------------------------------------------------------
-- Administration (super-administrateur) : clé, modèle, e-mail d'essai.
-- ---------------------------------------------------------------------------
create function public.admin_set_brevo_key(p_key text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_key text := btrim(coalesce(p_key, '')); v_id uuid;
begin
  perform private.require_superadmin();
  if v_key !~ '^xkeysib-[A-Za-z0-9-]{20,}$' then
    raise exception 'Clé non reconnue : collez la clé API Brevo (elle commence par « xkeysib- »), pas la clé SMTP.';
  end if;
  select id into v_id from vault.secrets where name = 'brevo_api_key';
  if v_id is null then
    perform vault.create_secret(v_key, 'brevo_api_key', 'Clé API Brevo (envoi des e-mails du tournoi)');
  else
    perform vault.update_secret(v_id, v_key);
  end if;
  perform private.audit('site.brevo_key', 'site', null, null, jsonb_build_object('replaced', v_id is not null)); -- jamais la clé
end $$;

create function public.admin_create_brevo_template() returns void
language plpgsql security definer set search_path = '' as $$
declare c private.app_config; v_key text; v_req bigint;
begin
  perform private.require_superadmin();
  select * into c from private.app_config;
  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'brevo_api_key';
  if v_key is null or c.mail_from is null then
    raise exception 'Enregistrez d''abord la clé API Brevo et l''adresse d''expédition (validée dans Brevo).';
  end if;
  v_req := net.http_post('https://api.brevo.com/v3/smtp/templates',
    jsonb_build_object('sender', jsonb_build_object('name', c.mail_from_name, 'email', c.mail_from),
      'templateName', 'Tournoi CS2 — e-mails du site', 'subject', '{{ params.title }}',
      'htmlContent', private.brevo_template_html(), 'isActive', true),
    headers := jsonb_build_object('api-key', v_key, 'Content-Type', 'application/json', 'Accept', 'application/json'));
  update private.app_config set brevo_template_id = null, brevo_template_request = v_req, updated_at = now() where id;
  perform private.audit('site.brevo_template', 'site', null, null, jsonb_build_object('request', v_req));
end $$;

-- Autre modèle de son compte Brevo (numéro affiché dans Brevo), ou aucun (null : mise en page de secours).
create function public.admin_set_brevo_template(p_id int) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_superadmin();
  if p_id is not null and p_id <= 0 then raise exception 'Numéro de modèle invalide.'; end if;
  update private.app_config set brevo_template_id = p_id, brevo_template_request = null, updated_at = now() where id;
  perform private.audit('site.brevo_template', 'site', null, null, jsonb_build_object('template_id', p_id));
end $$;

-- E-mail d'essai à sa propre adresse.
create function public.admin_send_test_email() returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_admin(); v_site text := (select site_url from private.app_config);
begin
  if not private.send_email((select email from auth.users where id = v_uid), 'E-mail d''essai du tournoi',
      private.email_html('E-mail d''essai du tournoi', 'Si vous lisez ce message, l''envoi des e-mails fonctionne.', 'Ouvrir le site', v_site),
      jsonb_build_object('title', 'E-mail d''essai du tournoi', 'body', 'Si vous lisez ce message, l''envoi des e-mails fonctionne.' || chr(10)
        || 'Les notifications, rappels et e-mails de compte utilisent cette mise en page.')) then
    raise exception 'Envoi non configuré : clé API Brevo ou adresse d''expédition manquante.';
  end if;
end $$;

-- Réglages lus par l'administration : état de la clé et du modèle (jamais la clé).
create or replace function public.admin_site_config() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_tpl int; r record;
begin
  perform private.require_admin();
  v_tpl := private.brevo_template();
  select status_code, content into r from net._http_response
    where id = (select brevo_template_request from private.app_config);
  return (select to_jsonb(c) - 'id' from private.app_config c)
    || jsonb_build_object('brevo_key', exists (select 1 from vault.secrets where name = 'brevo_api_key'),
         'brevo_template_error', case when v_tpl is null and r.status_code is not null and r.status_code <> 201
           then 'Brevo a refusé la création du modèle (' || r.status_code || ') : ' || left(coalesce(r.content, ''), 300) end);
end $$;

-- ---------------------------------------------------------------------------
-- Droits (identique aux migrations précédentes).
-- ---------------------------------------------------------------------------
revoke execute on all functions in schema public from public, anon;
grant execute on all functions in schema public to authenticated;
grant execute on function public.is_admin(), public.site_notice(), public.suspended_players(uuid[]), public.team_stats(),
  public.public_matches(), public.public_registrations() to anon;
revoke execute on function public.send_auth_email(jsonb) from authenticated;
grant execute on function public.send_auth_email(jsonb) to supabase_auth_admin;
revoke execute on all functions in schema private from public, anon, authenticated;
grant execute on function private.team_of(uuid), private.is_team_member(uuid), private.shares_team_with(uuid),
  private.is_match_participant(uuid), private.is_match_captain(uuid), private.try_uuid(text) to anon, authenticated;
