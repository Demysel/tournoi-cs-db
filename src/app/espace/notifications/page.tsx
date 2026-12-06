import type { Metadata } from "next";
import { NotificationList } from "@/components/espace";
import { PageHeader } from "@/components/ui";
import { requireViewer } from "@/lib/data";
import { createClient } from "@/lib/supabase/server";
import type { Notification } from "@/lib/types";

export const metadata: Metadata = { title: "Notifications" };

export default async function NotificationsPage() {
  const v = await requireViewer("/espace/notifications");
  const supabase = await createClient();
  const { data } = await supabase.from("notifications").select("*").eq("user_id", v.userId).order("created_at", { ascending: false }).limit(100);
  return (
    <>
      <PageHeader eyebrow="Mon espace" title="Notifications" />
      <NotificationList items={(data ?? []) as Notification[]} />
    </>
  );
}
