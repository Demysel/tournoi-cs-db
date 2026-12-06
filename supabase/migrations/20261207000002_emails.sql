-- =============================================================================
-- E-mails : API Brevo en production, Mailpit sur la pile locale, envoyés par pg_net.
-- - E-mails de compte (confirmation, mot de passe oublié) : crochet « Send Email » de
--   Supabase Auth (fonction public.send_auth_email), sans les modèles ni le SMTP de Supabase.
-- - Chaque notification du site part aussi par e-mail.
-- La clé API Brevo est dans le coffre Supabase (Vault, secret « brevo_api_key »), jamais ici.
-- =============================================================================
create extension if not exists pg_net;

-- Réglages du site (une seule ligne), modifiables par l'administration.
create table private.app_config (
  id boolean primary key default true check (id),
  site_url text check (site_url is null or site_url ~ '^https?://[^/\s]+$'),
  mail_from text check (mail_from is null or mail_from ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  mail_from_name text not null default 'Tournoi CS2 inter-agences' check (char_length(mail_from_name) between 2 and 60),
  mail_transport text not null default 'brevo' check (mail_transport in ('brevo', 'mailpit', 'off')),
  keep_awake boolean not null default true, -- réveil du site de 8 h à 22 h (voir migration du réveil)
  updated_at timestamptz not null default now()
);
insert into private.app_config default values;

create function private.html(p text) returns text
language sql immutable set search_path = '' as $$
  select replace(replace(replace(replace(replace(coalesce(p, ''), '&', '&amp;'), '<', '&lt;'), '>', '&gt;'), '"', '&quot;'), '''', '&#39;');
$$;

-- Mise en page commune. p_body est déjà du HTML sûr (texte échappé par private.html).
create function private.email_html(p_title text, p_body text, p_button text default null, p_url text default null)
returns text language sql immutable set search_path = '' as $$
  select '<div style="font-family:Arial,sans-serif;background:#07080b;color:#f5f5f7;padding:32px">'
    || '<h2 style="margin:0 0 16px">' || private.html(p_title) || '</h2>'
    || '<p style="line-height:1.5">' || p_body || '</p>'
    || case when p_button is not null and p_url is not null then
         '<p><a href="' || private.html(p_url) || '" style="display:inline-block;background:#ffb020;color:#1b1203;'
         || 'padding:12px 20px;border-radius:10px;text-decoration:none;font-weight:bold">' || private.html(p_button) || '</a></p>'
       else '' end
    || '<p style="color:#9a9aa5;font-size:13px">Tournoi CS2 inter-agences — message automatique, ne pas répondre.</p></div>';
$$;

-- Met l'e-mail en file d'envoi (pg_net, asynchrone). Faux si l'envoi n'est pas configuré.
create function private.send_email(p_to text, p_subject text, p_html text) returns boolean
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
  perform net.http_post('https://api.brevo.com/v3/smtp/email',
    jsonb_build_object('sender', jsonb_build_object('email', c.mail_from, 'name', c.mail_from_name),
      'to', jsonb_build_array(jsonb_build_object('email', p_to)), 'subject', p_subject, 'htmlContent', p_html),
    headers := jsonb_build_object('api-key', v_key, 'Content-Type', 'application/json', 'Accept', 'application/json'));
  return true;
end $$;

-- Crochet « Send Email » de Supabase Auth (Authentication → Hooks).
create function public.send_auth_email(event jsonb) returns jsonb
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
    v_body := 'Code de vérification : ' || private.html(coalesce(d ->> 'token', '')) || '.';
    v_button := 'Valider';
    v_link := v_link || '&type=' || coalesce(v_type, 'email');
  end if;
  if not private.send_email(event -> 'user' ->> 'email', v_subject, private.email_html(v_subject, v_body, v_button, v_link)) then
    return jsonb_build_object('error', jsonb_build_object('http_code', 500,
      'message', 'L''envoi des e-mails n''est pas encore configuré : contactez l''organisation.'));
  end if;
  return '{}'::jsonb;
end $$;
revoke execute on function public.send_auth_email(jsonb) from public, anon, authenticated;
grant usage on schema public to supabase_auth_admin;
grant execute on function public.send_auth_email(jsonb) to supabase_auth_admin;

-- Chaque notification part aussi par e-mail (sans bloquer l'action si l'envoi n'est pas configuré).
create function private.email_notification() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_site text := (select site_url from private.app_config);
begin
  perform private.send_email((select email from auth.users where id = new.user_id), new.title,
    private.email_html(new.title, replace(private.html(new.body), chr(10), '<br>'),
      case when new.link is not null and v_site is not null then 'Voir sur le site' end, v_site || new.link));
  return null;
end $$;
create trigger notifications_email after insert on public.notifications
  for each row execute function private.email_notification();

-- Réglages du site, côté administration.
create function public.admin_site_config() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_admin();
  return (select to_jsonb(c) - 'id' from private.app_config c)
    || jsonb_build_object('brevo_key', exists (select 1 from vault.secrets where name = 'brevo_api_key'));
end $$;

create function public.admin_update_site_config(p jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare v_old private.app_config;
begin
  perform private.require_admin();
  select * into v_old from private.app_config;
  update private.app_config set
    site_url = case when p ? 'site_url' then nullif(rtrim(btrim(p ->> 'site_url'), '/'), '') else site_url end,
    mail_from = case when p ? 'mail_from' then nullif(btrim(p ->> 'mail_from'), '') else mail_from end,
    mail_from_name = coalesce(nullif(btrim(p ->> 'mail_from_name'), ''), mail_from_name),
    keep_awake = coalesce((p ->> 'keep_awake')::boolean, keep_awake),
    updated_at = now();
  perform private.audit('site.config', 'site', null, null,
    jsonb_build_object('before', to_jsonb(v_old) - 'id', 'after', (select to_jsonb(c) - 'id' from private.app_config c)));
end $$;

revoke execute on function public.admin_site_config(), public.admin_update_site_config(jsonb) from public, anon;
grant execute on function public.admin_site_config(), public.admin_update_site_config(jsonb) to authenticated;
