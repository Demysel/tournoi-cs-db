import type { Metadata } from "next";
import Link from "next/link";
import { Crown, LogOut, UserMinus } from "lucide-react";
import { CopyCode, InviteSearch, LogoUpload, RegisterTeam } from "@/components/espace";
import { RpcButton, RpcForm } from "@/components/rpc";
import { Badge, Glass, Notice, PageHeader, TeamMark } from "@/components/ui";
import { getAgencies, getBoard, getMyInvitations, getPublishedRules, getRosters, getTeamBackstage, getTeams, getTournament, requireViewer } from "@/lib/data";
import { formatDateTime } from "@/lib/format";

export const metadata: Metadata = { title: "Mon équipe" };

export default async function MonEquipePage() {
  const v = await requireViewer("/espace/equipe");
  const [agencies, teams, rosters, current, invitations] = await Promise.all([getAgencies(), getTeams(), getRosters(), getTournament(), getMyInvitations(v.userId)]);
  const agencyOptions = agencies.map((a) => ({ value: a.id, label: a.name }));

  if (!v.teamId) {
    return (
      <>
        <PageHeader eyebrow="Mon espace" title="Mon équipe">Vous n&apos;êtes dans aucune équipe. Créez la vôtre (vous en serez le capitaine) ou rejoignez-en une.</PageHeader>
        {invitations.length > 0 && (
          <Glass className="mb-6 p-6">
            <h2 className="mb-4 text-lg font-semibold">Invitations reçues</h2>
            <ul className="grid gap-2">
              {invitations.map((i) => (
                <li key={i.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-white/[0.03] px-4 py-3">
                  <span><strong>{i.team_name}</strong> <span className="text-sm text-dim">· {formatDateTime(i.created_at)}</span></span>
                  <span className="flex gap-2">
                    <RpcButton fn="respond_invitation" args={{ p_invitation: i.id, p_accept: true }} label="Rejoindre" variant="primary" />
                    <RpcButton fn="respond_invitation" args={{ p_invitation: i.id, p_accept: false }} label="Refuser" variant="ghost" />
                  </span>
                </li>
              ))}
            </ul>
          </Glass>
        )}
        <div className="grid gap-6 lg:grid-cols-2">
          <Glass className="p-6 md:p-8">
            <h2 className="mb-6 text-lg font-semibold">Créer une équipe</h2>
            <RpcForm fn="create_team" submit="Créer l'équipe" success="Équipe créée : invitez vos coéquipiers." className="sm:grid-cols-1"
              fields={[
                { name: "p_name", label: "Nom de l'équipe", required: true, placeholder: "2 à 40 caractères" },
                { name: "p_tag", label: "Tag (facultatif)", placeholder: "2 à 6 lettres ou chiffres", hint: "Affiché à côté du nom, ex. [DEF]." },
                { name: "p_agency_id", label: "Agence de rattachement", type: "select", required: true, defaultValue: v.profile.agency_id, options: agencyOptions },
              ]} />
          </Glass>
          <Glass className="p-6 md:p-8">
            <h2 className="mb-2 text-lg font-semibold">Rejoindre avec un code</h2>
            <p className="mb-6 text-sm text-dim">Demandez le code d&apos;invitation à votre capitaine.</p>
            <RpcForm fn="join_team_by_code" submit="Rejoindre l'équipe" success="Bienvenue dans l'équipe !" className="sm:grid-cols-1"
              fields={[{ name: "p_code", label: "Code d'invitation", required: true, placeholder: "10 caractères" }]} />
          </Glass>
        </div>
      </>
    );
  }

  const team = teams.get(v.teamId)!;
  const roster = rosters.get(team.id) ?? [];
  const back = await getTeamBackstage(team.id);
  const board = current ? await getBoard(current.tournament.id) : null;
  const reg = board?.registrations.find((r) => r.team_id === team.id && r.status !== "withdrawn");
  const rules = current ? await getPublishedRules(current.tournament.id) : null;
  const captain = v.isCaptain;
  const starters = roster.filter((r) => r.role === "starter").length;
  const subs = roster.length - starters;
  const maxSubs = current?.settings.max_substitutes ?? 2;
  const locked = !!reg && ["pending", "approved"].includes(reg.status) && current && ["registration_closed", "preparation", "in_progress"].includes(current.tournament.status);

  return (
    <>
      <div className="mb-10 flex flex-col gap-6 sm:flex-row sm:items-center [&>header]:mb-0">
        <TeamMark name={team.name} logo={team.logo_url} side="a" size={96} />
        <PageHeader eyebrow={captain ? "Vous êtes capitaine" : "Mon équipe"} title={team.name}>
          <div className="flex flex-wrap gap-2">
            {team.tag && <Badge>{team.tag}</Badge>}
            <Badge tone={starters === 5 ? "good" : "accent"}>{starters}/5 titulaires</Badge>
            <Badge tone={subs <= maxSubs ? "muted" : "bad"}>{subs}/{maxSubs} remplaçants</Badge>
            {locked && <Badge tone="steel">Composition figée</Badge>}
            <Link href={`/equipes/${team.id}`} className="text-sm text-dim hover:text-ink">Page publique →</Link>
          </div>
        </PageHeader>
      </div>

      <div className="grid gap-6 lg:grid-cols-[1.3fr_1fr]">
        <div className="grid content-start gap-6">
          {/* Effectif : seuls les membres de l'équipe voient les noms réels */}
          <Glass className="p-6 md:p-8">
            <h2 className="mb-4 text-lg font-semibold">Effectif</h2>
            <ul className="divide-y divide-line">
              {roster.map((p) => {
                const id = back.identities.get(p.profile_id);
                const isCap = team.captain_id === p.profile_id;
                return (
                  <li key={p.profile_id} className="flex flex-wrap items-center gap-3 py-3">
                    <div className="min-w-0 flex-1">
                      <p className="flex items-center gap-2 font-medium">{p.steam_name}{isCap && <Crown className="size-4 text-charge" aria-label="Capitaine" />}{p.profile_id === v.userId && <span className="text-xs text-dim">(vous)</span>}</p>
                      <p className="text-sm text-dim">{id ? `${id.first_name} ${id.last_name}` : ""}{id?.steam_id64 ? ` · ${id.steam_id64}` : ""}</p>
                    </div>
                    <Badge tone={p.role === "starter" ? "steel" : "muted"}>{p.role === "starter" ? "Titulaire" : "Remplaçant"}</Badge>
                    {captain && (
                      <span className="flex flex-wrap gap-1">
                        <RpcButton fn="set_member_role" args={{ p_team: team.id, p_profile: p.profile_id, p_role: p.role === "starter" ? "substitute" : "starter" }}
                          label={p.role === "starter" ? "→ Remplaçant" : "→ Titulaire"} variant="ghost" className="h-9 px-3" />
                        {!isCap && (
                          <>
                            <RpcButton fn="transfer_captaincy" args={{ p_team: team.id, p_profile: p.profile_id }} label="Nommer capitaine" variant="ghost" className="h-9 px-3"
                              confirm={`Transférer le capitanat à ${p.steam_name} ? Vous ne pourrez plus gérer l'équipe.`} success="Capitanat transféré." />
                            {!locked && (
                              <RpcButton fn="remove_member" args={{ p_team: team.id, p_profile: p.profile_id }} label="Retirer" variant="ghost" className="h-9 px-3 text-bad"
                                icon={<UserMinus className="size-4" />} confirm={`Retirer ${p.steam_name} de l'équipe ?`} />
                            )}
                          </>
                        )}
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
            {locked && <p className="mt-4 text-sm text-dim">Inscriptions closes : seul un administrateur peut désormais ajouter ou retirer un joueur.</p>}
          </Glass>

          {captain && !locked && (
            <Glass className="p-6 md:p-8">
              <h2 className="mb-2 text-lg font-semibold">Inviter des joueurs</h2>
              <p className="mb-5 text-sm text-dim">Partagez le code ci-dessous, ou invitez directement un joueur inscrit qui n&apos;a pas encore d&apos;équipe.</p>
              {back.code && (
                <div className="mb-6 flex flex-wrap items-center gap-3">
                  <CopyCode code={back.code} />
                  <RpcButton fn="regenerate_invite_code" args={{ p_team: team.id }} label="Nouveau code" variant="ghost"
                    confirm="L'ancien code ne fonctionnera plus. Continuer ?" success="Nouveau code créé." />
                </div>
              )}
              <InviteSearch teamId={team.id} />
              {back.invitations.length > 0 && (
                <div className="mt-6">
                  <p className="eyebrow mb-2">Invitations en attente</p>
                  <ul className="grid gap-1">
                    {back.invitations.map((i) => (
                      <li key={i.id} className="flex items-center justify-between gap-3 rounded-xl bg-white/[0.03] px-3 py-2">
                        <span>{i.steam_name}</span>
                        <RpcButton fn="cancel_invitation" args={{ p_invitation: i.id }} label="Annuler" variant="ghost" className="h-9 px-3" />
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </Glass>
          )}
          {!captain && back.code && !locked && (
            <Glass className="p-6">
              <p className="mb-3 text-sm text-dim">Code d&apos;invitation de l&apos;équipe, à partager avec vos coéquipiers :</p>
              <CopyCode code={back.code} />
            </Glass>
          )}
        </div>

        <div className="grid content-start gap-6">
          {current && (
            <Glass className="p-6 md:p-8">
              <h2 className="mb-1 text-lg font-semibold">Inscription au tournoi</h2>
              <p className="mb-5 text-sm text-dim">{current.tournament.name}</p>
              {reg?.status === "approved" && <Notice tone="good">Équipe inscrite et validée.</Notice>}
              {reg?.status === "pending" && <Notice tone="accent">Inscription envoyée, en attente de validation par l&apos;organisation.</Notice>}
              {reg?.status === "rejected" && <Notice tone="bad">Inscription refusée{reg.note ? ` : ${reg.note}` : ""}.</Notice>}
              {!reg && current.tournament.status !== "registration_open" && <Notice>Les inscriptions ne sont pas ouvertes.</Notice>}
              {!reg && current.tournament.status === "registration_open" && (
                captain ? (
                  rules ? (
                    <RegisterTeam tournamentId={current.tournament.id} teamId={team.id} rulesId={rules.id} rulesVersion={rules.version} />
                  ) : <Notice>Le règlement n&apos;est pas encore publié.</Notice>
                ) : <Notice>Votre capitaine peut inscrire l&apos;équipe : 5 titulaires sont nécessaires.</Notice>
              )}
              {captain && reg?.status === "pending" && current.tournament.status === "registration_open" && (
                <div className="mt-4">
                  <RpcButton fn="withdraw_registration" args={{ p_tournament: current.tournament.id, p_team: team.id }} label="Retirer l'inscription" variant="ghost"
                    confirm="Retirer l'inscription de l'équipe ? Vous pourrez la renvoyer tant que les inscriptions sont ouvertes." />
                </div>
              )}
            </Glass>
          )}

          {captain && (
            <Glass className="p-6 md:p-8">
              <h2 className="mb-5 text-lg font-semibold">Identité de l&apos;équipe</h2>
              <div className="mb-6"><LogoUpload team={team} /></div>
              <RpcForm fn="update_team" submit="Enregistrer" success="Équipe mise à jour." className="sm:grid-cols-1"
                fixed={{ p_team: team.id, p_logo_url: team.logo_url }}
                fields={[
                  { name: "p_name", label: "Nom", required: true, defaultValue: team.name, hint: locked ? "Figé après la clôture des inscriptions." : undefined },
                  { name: "p_tag", label: "Tag", defaultValue: team.tag },
                  { name: "p_agency_id", label: "Agence", type: "select", required: true, defaultValue: team.agency_id, options: agencyOptions },
                ]} />
            </Glass>
          )}

          <Glass className="p-6">
            <h2 className="mb-2 text-lg font-semibold">Quitter l&apos;équipe</h2>
            <p className="mb-4 text-sm text-dim">
              {captain && roster.length > 1 ? "Capitaine : transférez d'abord le capitanat à un coéquipier." : locked ? "Impossible pendant le tournoi : contactez l'organisation." : "Vous pourrez rejoindre ou créer une autre équipe."}
            </p>
            <RpcButton fn="leave_team" args={{}} label="Quitter l'équipe" variant="danger" icon={<LogOut className="size-4" />}
              confirm={roster.length === 1 ? "Vous êtes le dernier membre : l'équipe sera dissoute. Continuer ?" : "Quitter l'équipe ?"} />
          </Glass>
        </div>
      </div>
    </>
  );
}
