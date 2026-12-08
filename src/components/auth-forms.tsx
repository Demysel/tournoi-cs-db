"use client";
// Formulaires d'authentification : appels directs à Supabase Auth depuis le navigateur (session en cookies).
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent, type ReactNode } from "react";
import type { AuthError } from "@supabase/supabase-js";
import { supabaseBrowser } from "@/lib/supabase/client";
import type { Agency } from "@/lib/types";
import { Button, Field, Input, Notice, Select } from "./ui";

const STEAM_ID = /^7656119\d{10}$/;
const STEAM_URL = /^https:\/\/steamcommunity\.com\/(id|profiles)\/[A-Za-z0-9_-]{2,64}\/?$/;

export function authMessage(e: Pick<AuthError, "code" | "message" | "status">) {
  switch (e.code) {
    case "invalid_credentials": return "E-mail ou mot de passe incorrect.";
    case "email_not_confirmed": return "Confirmez d'abord votre adresse e-mail grâce au lien reçu par e-mail.";
    case "over_request_rate_limit": return "Trop de tentatives depuis votre connexion : patientez quelques minutes avant de réessayer.";
    case "over_email_send_rate_limit": return "Trop d'e-mails envoyés : patientez quelques minutes avant de réessayer.";
    case "weak_password": return "Mot de passe trop faible : 8 caractères au moins, mélangez lettres, chiffres et symboles.";
    case "same_password": return "Le nouveau mot de passe doit être différent de l'ancien.";
    case "email_address_invalid": return "Adresse e-mail invalide.";
    case "signup_disabled": return "Les inscriptions sont fermées pour le moment.";
    case "user_banned": return "Ce compte est bloqué. Contactez l'organisation.";
    case "session_not_found": case "session_expired": return "Votre lien a expiré : recommencez la procédure.";
  }
  if (e.status === 429) return "Trop de tentatives : patientez quelques minutes avant de réessayer.";
  if (/fetch/i.test(e.message)) return "Connexion impossible : vérifiez votre réseau puis réessayez.";
  return "Une erreur est survenue. Réessayez dans un instant.";
}

/** Champs + bouton + message d'erreur ; `onSubmit` renvoie une erreur à afficher ou rien. */
function AuthForm({ submit, onSubmit, children, footer }: {
  submit: string; onSubmit: (fd: FormData) => Promise<string | void>; children: ReactNode; footer?: ReactNode;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  async function handle(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setPending(true);
    setError(undefined);
    const err = await onSubmit(new FormData(e.currentTarget)).catch(() => "Une erreur est survenue. Réessayez dans un instant.");
    if (err) setError(err);
    setPending(false);
  }
  return (
    <form onSubmit={handle} className="grid gap-4" noValidate={false}>
      {children}
      {error && <Notice tone="bad">{error}</Notice>}
      <Button type="submit" disabled={pending} aria-busy={pending} className="mt-2 w-full">{pending ? "Patientez…" : submit}</Button>
      {footer}
    </form>
  );
}

const safeNext = (s: string | null | undefined) => (s && s.startsWith("/") && !s.startsWith("//") ? s : "/espace");

export function LoginForm({ next }: { next?: string }) {
  const router = useRouter();
  return (
    <AuthForm
      submit="Se connecter"
      onSubmit={async (fd) => {
        const { error } = await supabaseBrowser().auth.signInWithPassword({ email: String(fd.get("email")).trim(), password: String(fd.get("password")) });
        if (error) return authMessage(error);
        router.replace(safeNext(next));
        router.refresh();
      }}
      footer={
        <div className="flex flex-wrap justify-between gap-2 text-sm text-dim">
          <Link href="/mot-de-passe-oublie" className="hover:text-ink">Mot de passe oublié ?</Link>
          <Link href="/inscription" className="hover:text-ink">Créer un compte</Link>
        </div>
      }
    >
      <Field label="Adresse e-mail"><Input name="email" type="email" autoComplete="email" required /></Field>
      <Field label="Mot de passe"><Input name="password" type="password" autoComplete="current-password" required /></Field>
    </AuthForm>
  );
}

export function SignupForm({ agencies }: { agencies: Agency[] }) {
  const [sentTo, setSentTo] = useState<string>();
  if (sentTo) {
    return (
      <Notice tone="good">
        Compte créé. Un e-mail de confirmation vient d&apos;être envoyé à <strong>{sentTo}</strong> : cliquez sur le lien qu&apos;il contient pour activer votre compte.
        Pensez à vérifier les courriers indésirables.
      </Notice>
    );
  }
  return (
    <AuthForm
      submit="Créer mon compte"
      onSubmit={async (fd) => {
        const v = (k: string) => String(fd.get(k) ?? "").trim();
        if (v("password").length < 8) return "Le mot de passe doit contenir au moins 8 caractères.";
        if (v("password") !== v("password2")) return "Les deux mots de passe ne sont pas identiques.";
        if (v("steam_name").length < 2) return "Le pseudo Steam doit contenir au moins 2 caractères.";
        if (v("steam_id64") && !STEAM_ID.test(v("steam_id64"))) return "Le SteamID64 compte 17 chiffres et commence par 7656119.";
        if (v("steam_profile_url") && !STEAM_URL.test(v("steam_profile_url"))) return "Le lien Steam a la forme https://steamcommunity.com/profiles/… ou https://steamcommunity.com/id/…";
        if (!fd.get("privacy")) return "Vous devez accepter la politique de confidentialité.";
        const { error } = await supabaseBrowser().auth.signUp({
          email: v("email"),
          password: v("password"),
          options: {
            data: { first_name: v("first_name"), last_name: v("last_name"), steam_name: v("steam_name"), steam_id64: v("steam_id64") || null, steam_profile_url: v("steam_profile_url") || null, agency_id: v("agency_id") || null },
          },
        });
        if (error) return authMessage(error);
        setSentTo(v("email"));
      }}
      footer={<p className="text-center text-sm text-dim">Déjà inscrit ? <Link href="/connexion" className="text-ink hover:text-charge">Se connecter</Link></p>}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Prénom"><Input name="first_name" autoComplete="given-name" required maxLength={60} /></Field>
        <Field label="Nom"><Input name="last_name" autoComplete="family-name" required maxLength={60} /></Field>
      </div>
      <Field label="Adresse e-mail" hint="Professionnelle ou personnelle. Elle n'est jamais affichée publiquement."><Input name="email" type="email" autoComplete="email" required /></Field>
      <Field label="Agence">
        <Select name="agency_id" required defaultValue="">
          <option value="" disabled>Choisissez votre agence</option>
          {agencies.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </Select>
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Pseudo Steam" hint="Affiché publiquement."><Input name="steam_name" required minLength={2} maxLength={32} /></Field>
        <Field label="SteamID64 (facultatif)" hint="Plus simple : laissez vide et liez votre compte Steam en un clic depuis votre profil, une fois connecté."><Input name="steam_id64" inputMode="numeric" pattern="7656119[0-9]{10}" /></Field>
      </div>
      <Field label="Lien du profil Steam (facultatif)" hint="Nécessaire avec le SteamID64 pour inscrire une équipe ; saisi à la main, il est vérifié par l'organisation.">
        <Input name="steam_profile_url" type="url" placeholder="https://steamcommunity.com/profiles/…" />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Mot de passe" hint="8 caractères au moins."><Input name="password" type="password" autoComplete="new-password" required minLength={8} /></Field>
        <Field label="Confirmation"><Input name="password2" type="password" autoComplete="new-password" required minLength={8} /></Field>
      </div>
      <label className="flex items-start gap-3 text-sm text-dim">
        <input type="checkbox" name="privacy" required className="mt-0.5 size-5 accent-[var(--color-charge)]" />
        <span>J&apos;ai lu la <Link href="/confidentialite" target="_blank" className="text-ink underline">politique de confidentialité</Link> : mon nom n&apos;est visible que par mes coéquipiers et l&apos;organisation.</span>
      </label>
    </AuthForm>
  );
}

export function ForgotForm() {
  const [sent, setSent] = useState(false);
  if (sent) return <Notice tone="good">Si un compte existe pour cette adresse, un e-mail avec un lien de réinitialisation vient d&apos;être envoyé. Le lien est valable une heure.</Notice>;
  return (
    <AuthForm
      submit="Recevoir le lien"
      onSubmit={async (fd) => {
        const { error } = await supabaseBrowser().auth.resetPasswordForEmail(String(fd.get("email")).trim());
        if (error && error.status === 429) return authMessage(error);
        setSent(true); // même réponse que l'adresse existe ou non
      }}
      footer={<p className="text-center text-sm text-dim"><Link href="/connexion" className="hover:text-ink">Retour à la connexion</Link></p>}
    >
      <Field label="Adresse e-mail du compte"><Input name="email" type="email" autoComplete="email" required /></Field>
    </AuthForm>
  );
}

export function NewPasswordForm({ redirectTo = "/espace" }: { redirectTo?: string }) {
  const router = useRouter();
  const [done, setDone] = useState(false);
  if (done) return <Notice tone="good">Mot de passe modifié.</Notice>;
  return (
    <AuthForm
      submit="Enregistrer le mot de passe"
      onSubmit={async (fd) => {
        const p = String(fd.get("password"));
        if (p.length < 8) return "Le mot de passe doit contenir au moins 8 caractères.";
        if (p !== String(fd.get("password2"))) return "Les deux mots de passe ne sont pas identiques.";
        const { error } = await supabaseBrowser().auth.updateUser({ password: p });
        if (error) return authMessage(error);
        setDone(true);
        router.replace(redirectTo);
        router.refresh();
      }}
    >
      <Field label="Nouveau mot de passe" hint="8 caractères au moins."><Input name="password" type="password" autoComplete="new-password" required minLength={8} /></Field>
      <Field label="Confirmation"><Input name="password2" type="password" autoComplete="new-password" required minLength={8} /></Field>
    </AuthForm>
  );
}
