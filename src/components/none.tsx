import { CalendarOff } from "lucide-react";
import { Empty, LinkButton } from "./ui";

/** État vide commun quand aucun tournoi n'existe encore. */
export function NoTournament() {
  return (
    <Empty icon={<CalendarOff className="size-8" />} title="Aucun tournoi programmé" action={<LinkButton href="/" variant="glass">Retour à l&apos;accueil</LinkButton>}>
      L&apos;organisation n&apos;a pas encore créé d&apos;édition. Revenez bientôt.
    </Empty>
  );
}
