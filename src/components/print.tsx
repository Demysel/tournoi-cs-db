import { Logo } from "@/components/nav";
import { PrintButton } from "@/components/print-button";
import { formatShort } from "@/lib/format";

/** Bouton « Télécharger en PDF » (impression du navigateur) et en-tête visible seulement sur le document imprimé. */
export function PrintBar({ edition, document }: { edition: string; document: string }) {
  return (
    <>
      <div className="mb-6 flex justify-end print:hidden"><PrintButton /></div>
      <div className="mb-6 hidden items-center justify-between gap-4 border-b-2 border-charge pb-3 print:flex">
        <div className="flex items-center gap-3">
          <Logo className="size-8 text-charge" />
          <div>
            <p className="font-display text-lg font-bold uppercase leading-tight">Tournoi CS2 inter-agences</p>
            <p className="text-sm">{edition} — {document}</p>
          </div>
        </div>
        <p className="text-right text-xs text-dim">Document généré le {formatShort(new Date().toISOString())}<br />(heure de Paris)</p>
      </div>
    </>
  );
}
