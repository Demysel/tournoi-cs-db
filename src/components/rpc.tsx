"use client";
// Actions : appel d'une fonction sécurisée de la base (RPC) avec la session de l'utilisateur.
// Les droits et la validation sont vérifiés par la base ; l'interface affiche ses messages tels quels.
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { supabaseBrowser } from "@/lib/supabase/client";
import { Button, Field, Input, Notice, Select, Textarea, cx, type BtnVariant } from "./ui";

type Args = Record<string, unknown>;
export type RpcState = { error?: string; success?: string };

export function useRpc() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [state, setState] = useState<RpcState>({});
  async function run<T = unknown>(fn: string, args: Args, success?: string): Promise<T | undefined> {
    setState({});
    const { data, error } = await supabaseBrowser().rpc(fn, args);
    if (error) {
      setState({ error: friendly(error.message) });
      return undefined;
    }
    setState({ success });
    if (success) toast(success);
    startTransition(() => router.refresh());
    return (data ?? true) as T;
  }
  return { run, pending, state, setState };
}

/** Message de la base (déjà en français) ; repli pour les erreurs techniques. */
export function friendly(message: string) {
  if (/JWT|session|not authenticated/i.test(message)) return "Votre session a expiré : reconnectez-vous.";
  if (/Failed to fetch|NetworkError/i.test(message)) return "Connexion impossible : vérifiez votre réseau puis réessayez.";
  if (/permission denied/i.test(message)) return "Action non autorisée.";
  return message;
}

/** Erreur affichée à côté du formulaire ; les succès passent par un toast (le bouton peut disparaître après l'action). */
export function Feedback({ state }: { state: RpcState }) {
  return state.error ? <Notice tone="bad">{state.error}</Notice> : null;
}

/** Message de confirmation visible quelques secondes, quel que soit l'endroit de la page. */
export function toast(message: string) {
  window.dispatchEvent(new CustomEvent("app-toast", { detail: message }));
}

export function Toaster() {
  const [items, setItems] = useState<{ id: number; text: string }[]>([]);
  useEffect(() => {
    const on = (e: Event) => {
      const id = Date.now() + Math.random();
      setItems((x) => [...x, { id, text: (e as CustomEvent<string>).detail }]);
      setTimeout(() => setItems((x) => x.filter((i) => i.id !== id)), 4500);
    };
    window.addEventListener("app-toast", on);
    return () => window.removeEventListener("app-toast", on);
  }, []);
  return (
    <div role="status" aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-6 z-[70] flex flex-col items-center gap-2 px-4">
      {items.map((i) => (
        <p key={i.id} className="glass pointer-events-auto flex items-center gap-2 !rounded-full border-good/40 px-5 py-3 text-sm shadow-2xl">
          <span className="size-2 rounded-full bg-good" aria-hidden />{i.text}
        </p>
      ))}
    </div>
  );
}

/** Boîte de confirmation native (accessible, fermable avec Échap). */
export function Confirm({ text, onConfirm, children, danger }: { text: string; onConfirm: () => void; children: (open: () => void) => ReactNode; danger?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const d = ref.current;
    if (open && d && !d.open) d.showModal();
    if (!open && d?.open) d.close();
  }, [open]);
  return (
    <>
      {children(() => setOpen(true))}
      <dialog ref={ref} onClose={() => setOpen(false)} className="glass m-auto w-[min(92vw,28rem)] p-6 text-ink" onClick={(e) => e.target === e.currentTarget && setOpen(false)}>
        <p className="mb-6 text-base">{text}</p>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => setOpen(false)}>Annuler</Button>
          <Button variant={danger ? "danger" : "primary"} onClick={() => { setOpen(false); onConfirm(); }}>Confirmer</Button>
        </div>
      </dialog>
    </>
  );
}

/** Bouton qui appelle une fonction de la base, avec confirmation facultative. */
export function RpcButton({ fn, args, label, confirm, variant = "glass", success, className, icon }: {
  fn: string; args: Args; label: string; confirm?: string; variant?: BtnVariant; success?: string; className?: string; icon?: ReactNode;
}) {
  const { run, pending, state } = useRpc();
  const go = () => run(fn, args, success);
  const btn = (onClick: () => void) => (
    <Button type="button" variant={variant} onClick={onClick} disabled={pending} className={className} aria-busy={pending}>
      {icon}{pending ? "…" : label}
    </Button>
  );
  return (
    <span className="inline-flex flex-col gap-2">
      {confirm ? <Confirm text={confirm} onConfirm={go} danger={variant === "danger"}>{(open) => btn(open)}</Confirm> : btn(go)}
      {state.error && <span role="alert" className="max-w-xs text-xs text-bad">{state.error}</span>}
    </span>
  );
}

export type FieldSpec = {
  name: string; label: string; type?: "text" | "textarea" | "number" | "select" | "checkbox" | "datetime-local" | "email" | "password" | "order" | "multi";
  options?: { value: string; label: string }[]; defaultValue?: string | number | boolean | string[] | null; required?: boolean;
  placeholder?: string; hint?: string; min?: number; max?: number; wide?: boolean;
};

/** Formulaire déclaratif : chaque champ porte le nom du paramètre de la fonction. Vide = null. */
export function RpcForm({ fn, fields, fixed = {}, submit, success, confirm, className, resetOnSuccess, asJson }: {
  fn: string; fields: FieldSpec[]; fixed?: Args; submit: string; success?: string; confirm?: string; className?: string;
  resetOnSuccess?: boolean; asJson?: string; // asJson : regroupe les champs dans un seul paramètre JSON
}) {
  const { run, pending, state } = useRpc();
  const formRef = useRef<HTMLFormElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);

  async function send() {
    const fd = new FormData(formRef.current!);
    const values: Args = {};
    for (const f of fields) {
      const raw = fd.get(f.name);
      if (f.type === "checkbox") values[f.name] = raw === "on";
      else if (f.type === "order" || f.type === "multi") values[f.name] = fd.getAll(f.name).filter(Boolean).map(String); // liste (ordonnée ou cochée)
      else if (raw === null || raw === "") values[f.name] = null;
      else if (f.type === "number") values[f.name] = Number(raw);
      else values[f.name] = String(raw);
    }
    const args = asJson ? { ...fixed, [asJson]: values } : { ...fixed, ...values };
    const out = await run(fn, args, success);
    if (out !== undefined && resetOnSuccess) formRef.current?.reset();
  }

  return (
    <form
      ref={formRef}
      className={cx("grid gap-4", className ?? "sm:grid-cols-2")}
      onSubmit={(e) => { e.preventDefault(); if (confirm) dialogRef.current?.showModal(); else send(); }}
    >
      {fields.map((f) => <FieldInput key={f.name} f={f} />)}
      <div className="flex flex-col gap-3 sm:col-span-full">
        <Feedback state={state} />
        <div><Button type="submit" disabled={pending} aria-busy={pending}>{pending ? "Enregistrement…" : submit}</Button></div>
      </div>
      {confirm && (
        <dialog ref={dialogRef} className="glass m-auto w-[min(92vw,28rem)] p-6 text-ink">
          <p className="mb-6">{confirm}</p>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => dialogRef.current?.close()}>Annuler</Button>
            <Button type="button" onClick={() => { dialogRef.current?.close(); send(); }}>Confirmer</Button>
          </div>
        </dialog>
      )}
    </form>
  );
}

function FieldInput({ f }: { f: FieldSpec }) {
  const common = { name: f.name, required: f.required, placeholder: f.placeholder };
  const wide = f.wide || f.type === "textarea" ? "sm:col-span-full" : "";
  if (f.type === "order") {
    // Une liste déroulante par rang (1er, 2e…) ; « — » termine la liste.
    const current = (f.defaultValue as string[] | null) ?? [];
    return (
      <fieldset className={cx("grid gap-2 sm:col-span-full sm:grid-cols-3", wide)}>
        <legend className="mb-1.5 text-sm text-dim">{f.label}</legend>
        {f.options?.map((_, i) => (
          <Select key={i} name={f.name} defaultValue={current[i] ?? ""} aria-label={`${f.label} : rang ${i + 1}`}>
            <option value="">{i + 1}. —</option>
            {f.options?.map((o) => <option key={o.value} value={o.value}>{i + 1}. {o.label}</option>)}
          </Select>
        ))}
        {f.hint && <span className="text-xs text-faint sm:col-span-full">{f.hint}</span>}
      </fieldset>
    );
  }
  if (f.type === "multi") {
    const current = (f.defaultValue as string[] | null) ?? [];
    return (
      <fieldset className="sm:col-span-full">
        <legend className="mb-1.5 text-sm text-dim">{f.label}</legend>
        <div className="flex flex-wrap gap-2">
          {f.options?.map((o) => (
            <label key={o.value} className="glass flex cursor-pointer items-center gap-2 !rounded-full px-3 py-1.5 text-sm has-[:checked]:ring-1 has-[:checked]:ring-charge/60">
              <input type="checkbox" name={f.name} value={o.value} defaultChecked={current.includes(o.value)} className="size-4 accent-[var(--color-charge)]" />
              {o.label}
            </label>
          ))}
        </div>
        {f.hint && <span className="mt-1.5 block text-xs text-faint">{f.hint}</span>}
      </fieldset>
    );
  }
  if (f.type === "checkbox") {
    return (
      <label className={cx("flex items-center gap-3 text-sm", wide)}>
        <input type="checkbox" name={f.name} defaultChecked={Boolean(f.defaultValue)} className="size-5 accent-[var(--color-charge)]" />
        <span>{f.label}{f.hint && <span className="block text-xs text-faint">{f.hint}</span>}</span>
      </label>
    );
  }
  return (
    <Field label={f.label} hint={f.hint} className={wide}>
      {f.type === "textarea" ? (
        <Textarea {...common} defaultValue={(f.defaultValue as string) ?? ""} rows={4} />
      ) : f.type === "select" ? (
        <Select {...common} defaultValue={(f.defaultValue as string) ?? ""}>
          {!f.required && <option value="">—</option>}
          {f.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </Select>
      ) : (
        <Input {...common} type={f.type ?? "text"} min={f.min} max={f.max} defaultValue={(f.defaultValue as string | number) ?? ""} />
      )}
    </Field>
  );
}
