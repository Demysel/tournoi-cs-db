import { RpcButton, RpcForm } from "@/components/rpc";
import { Glass, PageHeader } from "@/components/ui";
import { getAgencies } from "@/lib/data";

export const metadata = { title: "Agences" };

export default async function AdminAgencesPage() {
  const agencies = await getAgencies();
  return (
    <>
      <PageHeader eyebrow="Administration" title="Agences">Liste proposée aux joueurs à l&apos;inscription et aux équipes.</PageHeader>
      <div className="grid gap-6 lg:grid-cols-[1.4fr_1fr]">
        <Glass className="p-6">
          {agencies.length === 0 && <p className="text-dim">Aucune agence : ajoutez-en avant d&apos;ouvrir les inscriptions.</p>}
          <ul className="grid gap-4">
            {agencies.map((a) => (
              <li key={a.id} className="rounded-xl bg-white/[0.03] p-4">
                <RpcForm fn="admin_upsert_agency" fixed={{ p_id: a.id }} submit="Enregistrer" success="Agence mise à jour." className="sm:grid-cols-2"
                  fields={[{ name: "p_name", label: "Nom", required: true, defaultValue: a.name }, { name: "p_city", label: "Ville", defaultValue: a.city }]} />
                <div className="mt-3">
                  <RpcButton fn="admin_delete_agency" args={{ p_id: a.id }} label="Supprimer" variant="ghost" className="h-9 px-3 text-bad"
                    confirm={`Supprimer l'agence « ${a.name} » ? Impossible si des joueurs ou des équipes y sont rattachés.`} />
                </div>
              </li>
            ))}
          </ul>
        </Glass>
        <Glass className="h-fit p-6">
          <h2 className="mb-5 text-lg font-semibold">Ajouter une agence</h2>
          <RpcForm fn="admin_upsert_agency" fixed={{ p_id: null }} submit="Ajouter" success="Agence ajoutée." resetOnSuccess className="sm:grid-cols-1"
            fields={[{ name: "p_name", label: "Nom", required: true }, { name: "p_city", label: "Ville (facultatif)" }]} />
        </Glass>
      </div>
    </>
  );
}
