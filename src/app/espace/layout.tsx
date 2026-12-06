import { SubNav } from "@/components/subnav";
import { requireViewer } from "@/lib/data";

export default async function EspaceLayout({ children }: LayoutProps<"/espace">) {
  const v = await requireViewer();
  return (
    <>
      <SubNav label="Mon espace" items={[
        { href: "/espace", label: "Tableau de bord" },
        { href: "/espace/equipe", label: "Mon équipe" },
        { href: "/espace/notifications", label: "Notifications", badge: v.unread },
        { href: "/espace/profil", label: "Profil" },
      ]} />
      {children}
    </>
  );
}
