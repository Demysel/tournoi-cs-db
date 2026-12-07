"use client";
// Actions de l'espace joueur qui demandent plus qu'un simple bouton.
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { Check, Copy, ImageUp, Search, Trash2 } from "lucide-react";
import { supabaseBrowser } from "@/lib/supabase/client";
import type { Notification } from "@/lib/types";
import { formatDateTime } from "@/lib/format";
import { Feedback, useRpc, friendly } from "./rpc";
import { Button, Input, Notice, cx } from "./ui";

export function CopyCode({ code, label }: { code: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => { await navigator.clipboard.writeText(code); setCopied(true); setTimeout(() => setCopied(false), 1500); };
  if (label) {
    return <Button type="button" onClick={copy}>{copied ? <Check className="size-4" /> : <Copy className="size-4" />}{copied ? "Copiée" : label}</Button>;
  }
  return (
    <button
      type="button"
      onClick={copy}
      className="tabular inline-flex items-center gap-2 rounded-xl bg-black/30 px-4 py-2.5 text-lg tracking-[0.25em] ring-1 ring-white/10 hover:ring-charge/50"
      aria-label={`Copier le code ${code}`}
    >
      {code}{copied ? <Check className="size-4 text-good" /> : <Copy className="size-4 text-dim" />}
    </button>
  );
}

/** Recherche d'un joueur sans équipe par pseudo Steam, puis invitation. */
export function InviteSearch({ teamId }: { teamId: string }) {
  const [q, setQ] = useState("");
  const [found, setFound] = useState<{ id: string; steam_name: string }[]>([]);
  const { run, state, pending } = useRpc();
  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) return;
    const t = setTimeout(async () => {
      const db = supabaseBrowser();
      const { data: taken } = await db.from("team_members").select("profile_id");
      const { data } = await db.from("profiles").select("id, steam_name").ilike("steam_name", `%${term.replace(/[%_\\]/g, "\\$&")}%`).eq("is_active", true).limit(20);
      const busy = new Set((taken ?? []).map((x: { profile_id: string }) => x.profile_id));
      setFound(((data ?? []) as { id: string; steam_name: string }[]).filter((p) => !busy.has(p.id)).slice(0, 8));
    }, 250);
    return () => clearTimeout(t);
  }, [q]);
  return (
    <div className="grid gap-3">
      <label className="relative block">
        <span className="sr-only">Pseudo Steam du joueur à inviter</span>
        <Search className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-faint" />
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Pseudo Steam (2 lettres au moins)" className="pl-10" />
      </label>
      {q.trim().length >= 2 && (
        <ul className="grid gap-1">
          {found.length === 0 && <li className="text-sm text-dim">Aucun joueur libre trouvé.</li>}
          {found.map((p) => (
            <li key={p.id} className="flex items-center justify-between gap-3 rounded-xl bg-white/[0.03] px-3 py-2">
              <span className="truncate">{p.steam_name}</span>
              <Button variant="glass" className="h-9 px-4" disabled={pending}
                onClick={async () => { if (await run("invite_player", { p_team: teamId, p_profile: p.id }, `Invitation envoyée à ${p.steam_name}.`)) setQ(""); }}>
                Inviter
              </Button>
            </li>
          ))}
        </ul>
      )}
      <Feedback state={state} />
    </div>
  );
}

/** Dépôt du logo dans le stockage public, puis enregistrement de son adresse sur l'équipe. */
export function LogoUpload({ team }: { team: { id: string; name: string; tag: string | null; agency_id: string | null; logo_url: string | null } }) {
  const { run, state, setState, pending } = useRpc();
  const [busy, setBusy] = useState(false);
  const save = (url: string | null, msg: string) => run("update_team", { p_team: team.id, p_name: team.name, p_tag: team.tag, p_agency_id: team.agency_id, p_logo_url: url }, msg);
  async function upload(file: File) {
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) return setState({ error: "Format accepté : PNG, JPEG ou WebP." });
    if (file.size > 1024 * 1024) return setState({ error: "Image trop lourde : 1 Mo au maximum." });
    setBusy(true);
    const db = supabaseBrowser();
    const path = `${team.id}/logo-${Date.now()}.${file.type.split("/")[1]}`;
    const { error } = await db.storage.from("team-logos").upload(path, file, { contentType: file.type });
    if (error) { setBusy(false); return setState({ error: friendly(error.message) }); }
    const { data } = db.storage.from("team-logos").getPublicUrl(path);
    await save(data.publicUrl, "Logo mis à jour.");
    setBusy(false);
  }
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap gap-2">
        <label className={cx("glass inline-flex h-11 cursor-pointer items-center gap-2 !rounded-full px-5 text-sm hover:bg-white/10", (busy || pending) && "pointer-events-none opacity-50")}>
          <ImageUp className="size-4" /> {busy ? "Envoi…" : team.logo_url ? "Changer le logo" : "Ajouter un logo"}
          <input type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
        </label>
        {team.logo_url && <Button variant="ghost" disabled={pending} onClick={() => save(null, "Logo retiré.")}><Trash2 className="size-4" /> Retirer</Button>}
      </div>
      <p className="text-xs text-faint">PNG, JPEG ou WebP carré, 1 Mo au maximum.</p>
      <Feedback state={state} />
    </div>
  );
}

/** Inscription de l'équipe : acceptation explicite de la version publiée du règlement. */
export function RegisterTeam({ tournamentId, teamId, rulesId, rulesVersion }: { tournamentId: string; teamId: string; rulesId: string; rulesVersion: number }) {
  const [accepted, setAccepted] = useState(false);
  const { run, state, pending } = useRpc();
  return (
    <div className="grid gap-4">
      <label className="flex items-start gap-3 text-sm">
        <input type="checkbox" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} className="mt-0.5 size-5 accent-[var(--color-charge)]" />
        <span>J&apos;ai lu et j&apos;accepte, au nom de mon équipe, le <Link href="/reglement" target="_blank" className="text-charge underline">règlement (version {rulesVersion})</Link>.</span>
      </label>
      <div>
        <Button disabled={!accepted || pending} aria-busy={pending}
          onClick={() => run("register_team", { p_tournament: tournamentId, p_team: teamId, p_rules_id: rulesId }, "Inscription envoyée : l'organisation va la valider.")}>
          Inscrire l&apos;équipe
        </Button>
      </div>
      <Feedback state={state} />
    </div>
  );
}

export function SignOutButtons() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const out = (scope: "local" | "global") => start(async () => {
    await supabaseBrowser().auth.signOut({ scope });
    router.replace("/");
    router.refresh();
  });
  return (
    <div className="flex flex-wrap gap-2">
      <Button variant="glass" disabled={pending} onClick={() => out("local")}>Se déconnecter</Button>
      <Button variant="ghost" disabled={pending} onClick={() => out("global")}>Se déconnecter de tous les appareils</Button>
    </div>
  );
}

export function DeleteAccount() {
  const router = useRouter();
  const { run, state, pending } = useRpc();
  const [typed, setTyped] = useState("");
  return (
    <div className="grid gap-3">
      <p className="text-sm text-dim">La suppression est définitive : votre compte et vos données personnelles sont effacés. Les résultats restent attachés aux équipes. Tapez <strong className="text-ink">SUPPRIMER</strong> pour confirmer.</p>
      <div className="flex flex-wrap gap-2">
        <Input value={typed} onChange={(e) => setTyped(e.target.value)} className="max-w-48" aria-label="Tapez SUPPRIMER pour confirmer" />
        <Button variant="danger" disabled={typed !== "SUPPRIMER" || pending}
          onClick={async () => {
            if (await run("delete_my_account", {})) {
              await supabaseBrowser().auth.signOut({ scope: "local" });
              router.replace("/");
              router.refresh();
            }
          }}>
          Supprimer mon compte
        </Button>
      </div>
      <Feedback state={state} />
    </div>
  );
}

export function NotificationList({ items }: { items: Notification[] }) {
  const router = useRouter();
  const { run, state, pending } = useRpc();
  const unread = items.filter((n) => !n.read_at);
  return (
    <div className="grid gap-4">
      {unread.length > 0 && (
        <div><Button variant="glass" disabled={pending} onClick={() => run("mark_notifications_read", { p_ids: null })}>Tout marquer comme lu</Button></div>
      )}
      <Feedback state={state} />
      <ul className="grid gap-2">
        {items.map((n) => (
          <li key={n.id}>
            <button
              type="button"
              onClick={async () => {
                if (!n.read_at) await run("mark_notifications_read", { p_ids: [n.id] });
                if (n.link) router.push(n.link);
              }}
              className={cx("glass flex w-full items-start gap-4 p-4 text-left transition hover:border-white/20", n.read_at && "opacity-60")}
            >
              <span className={cx("mt-1.5 size-2 shrink-0 rounded-full", n.read_at ? "bg-transparent" : "bg-charge")} aria-hidden />
              <span className="min-w-0 flex-1">
                <span className="block font-medium">{n.title}{!n.read_at && <span className="sr-only"> (non lue)</span>}</span>
                {n.body && <span className="mt-1 block whitespace-pre-line text-sm text-dim">{n.body}</span>}
                <span className="mt-2 block text-xs text-faint">{formatDateTime(n.created_at)}{n.link && " · Ouvrir →"}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      {items.length === 0 && <Notice>Aucune notification pour l&apos;instant.</Notice>}
    </div>
  );
}
