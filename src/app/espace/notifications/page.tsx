import type { Metadata } from "next";
import { NotificationList } from "@/components/espace";
import { RpcForm } from "@/components/rpc";
import { Glass, PageHeader } from "@/components/ui";
import { requireViewer } from "@/lib/data";
import { createClient } from "@/lib/supabase/server";
import { NOTIF_CATEGORIES, type Notification } from "@/lib/types";

export const metadata: Metadata = { title: "Notifications" };

export default async function NotificationsPage() {
  const v = await requireViewer("/espace/notifications");
  const supabase = await createClient();
  const [{ data }, { data: prefs }] = await Promise.all([
    supabase.from("notifications").select("*").eq("user_id", v.userId).order("created_at", { ascending: false }).limit(100),
    supabase.from("notification_prefs").select("email_off").eq("user_id", v.userId).maybeSingle(),
  ]);
  const off: string[] = prefs?.email_off ?? [];
  return (
    <>
      <PageHeader eyebrow="Mon espace" title="Notifications" />
      <NotificationList items={(data ?? []) as Notification[]} />
      <Glass className="mt-6 p-6 md:p-8">
        <h2 className="mb-2 text-lg font-semibold">Recevoir aussi par e-mail</h2>
        <p className="mb-5 text-sm text-dim">
          Toutes les notifications restent visibles ici. Les décisions disciplinaires vous sont toujours envoyées par e-mail ;
          l&apos;administration peut couper une catégorie pour tout le site.
        </p>
        <RpcForm fn="set_my_notification_prefs" submit="Enregistrer" success="Préférences enregistrées."
          fields={[{ name: "p_email_on", label: "Catégories envoyées par e-mail", type: "multi", options: NOTIF_CATEGORIES,
            defaultValue: NOTIF_CATEGORIES.map((c) => c.value).filter((c) => !off.includes(c)), wide: true }]} />
      </Glass>
    </>
  );
}
