"use client";
// Éditeur du règlement : sections (titre + texte Markdown), brouillon puis publication versionnée.
import { useState } from "react";
import Markdown from "react-markdown";
import { ArrowDown, ArrowUp, Eye, Pencil, Plus, Trash2 } from "lucide-react";
import type { RuleSection } from "@/lib/types";
import { Confirm, Feedback, useRpc } from "./rpc";
import { Button, Input, Textarea } from "./ui";

export function RulesEditor({ tournamentId, initial, hasDraft }: { tournamentId: string; initial: RuleSection[]; hasDraft: boolean }) {
  const [sections, setSections] = useState(initial.length ? initial : [{ title: "", body: "" }]);
  const [preview, setPreview] = useState(false);
  const [dirty, setDirty] = useState(false);
  const save = useRpc();
  const publish = useRpc();
  const edit = (i: number, k: "title" | "body", v: string) => { setDirty(true); setSections((s) => s.map((x, j) => (j === i ? { ...x, [k]: v } : x))); };
  const move = (i: number, d: number) => { setDirty(true); setSections((s) => { const c = [...s]; [c[i], c[i + d]] = [c[i + d], c[i]]; return c; }); };

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap gap-2">
        <Button variant="glass" onClick={() => setPreview((p) => !p)}>{preview ? <><Pencil className="size-4" /> Modifier</> : <><Eye className="size-4" /> Aperçu</>}</Button>
      </div>
      {sections.map((s, i) => (
        <div key={i} className="rounded-2xl bg-white/[0.03] p-4 ring-1 ring-white/10">
          {preview ? (
            <>
              <h3 className="display mb-2 text-2xl"><span className="mr-2 text-charge">{i + 1}</span>{s.title}</h3>
              <div className="prose-rules"><Markdown>{s.body}</Markdown></div>
            </>
          ) : (
            <div className="grid gap-3">
              <div className="flex gap-2">
                <Input aria-label={`Titre de la section ${i + 1}`} value={s.title} onChange={(e) => edit(i, "title", e.target.value)} placeholder={`Titre de la section ${i + 1}`} maxLength={120} />
                <Button variant="ghost" className="w-11 px-0" aria-label="Monter" disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp className="size-4" /></Button>
                <Button variant="ghost" className="w-11 px-0" aria-label="Descendre" disabled={i === sections.length - 1} onClick={() => move(i, 1)}><ArrowDown className="size-4" /></Button>
                <Button variant="ghost" className="w-11 px-0 text-bad" aria-label="Supprimer la section" disabled={sections.length === 1}
                  onClick={() => { setDirty(true); setSections((x) => x.filter((_, j) => j !== i)); }}><Trash2 className="size-4" /></Button>
              </div>
              <Textarea aria-label={`Texte de la section ${i + 1}`} value={s.body} onChange={(e) => edit(i, "body", e.target.value)} rows={6}
                placeholder="Texte (Markdown : **gras**, listes avec « - », liens [texte](https://…))" />
            </div>
          )}
        </div>
      ))}
      {!preview && <div><Button variant="ghost" onClick={() => { setDirty(true); setSections((s) => [...s, { title: "", body: "" }]); }}><Plus className="size-4" /> Ajouter une section</Button></div>}
      <Feedback state={save.state} />
      <Feedback state={publish.state} />
      <div className="flex flex-wrap gap-2">
        <Button variant="glass" disabled={save.pending}
          onClick={async () => { if (await save.run("admin_save_rules", { p_tournament: tournamentId, p_sections: sections }, "Brouillon enregistré.")) setDirty(false); }}>
          Enregistrer le brouillon
        </Button>
        <Confirm text="Publier cette version ? Tous les joueurs seront notifiés et les prochaines inscriptions devront accepter cette version." onConfirm={() => publish.run("admin_publish_rules", { p_tournament: tournamentId }, "Règlement publié.")}>
          {(open) => <Button disabled={dirty || !hasDraft || publish.pending} onClick={open}>Publier</Button>}
        </Confirm>
        {dirty && <span className="self-center text-sm text-charge">Modifications non enregistrées : enregistrez le brouillon avant de publier.</span>}
      </div>
    </div>
  );
}
