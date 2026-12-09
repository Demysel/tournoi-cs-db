import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";
import type { Tone } from "@/lib/format";

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

export function Glass({ className, children, ...rest }: ComponentProps<"div">) {
  return (
    <div className={cx("glass sheen", className)} {...rest}>
      {children}
    </div>
  );
}

const BTN = {
  primary:
    "bg-charge text-[#1b1203] font-semibold shadow-[0_0_0_1px_rgb(255_176_32/0.4),0_10px_30px_-10px_rgb(255_176_32/0.7)] hover:bg-[#ffc04d] hover:shadow-[0_0_0_1px_rgb(255_176_32/0.6),0_14px_40px_-10px_rgb(255_176_32/0.9)]",
  glass: "glass text-ink hover:bg-white/10 !rounded-full",
  ghost: "text-dim hover:text-ink hover:bg-white/5",
  danger: "bg-bad/15 text-bad ring-1 ring-bad/40 hover:bg-bad/25",
} as const;
export type BtnVariant = keyof typeof BTN;
const btnBase =
  "inline-flex items-center justify-center gap-2 rounded-full px-5 h-11 text-sm transition-all duration-200 ease-out-soft active:scale-[0.98] disabled:opacity-50 disabled:pointer-events-none whitespace-nowrap";

/** Classes d'un bouton, pour un lien qui ne passe pas par next/link (steam://…). */
export const buttonClass = (variant: BtnVariant = "primary") => cx(btnBase, BTN[variant]);

export function Button({ variant = "primary", className, ...rest }: ComponentProps<"button"> & { variant?: BtnVariant }) {
  return <button className={cx(btnBase, BTN[variant], className)} {...rest} />;
}

export function LinkButton({ variant = "primary", className, ...rest }: ComponentProps<typeof Link> & { variant?: BtnVariant }) {
  return <Link className={cx(btnBase, BTN[variant], className)} {...rest} />;
}

const TONE: Record<Tone, string> = {
  accent: "bg-charge/12 text-charge ring-charge/30",
  steel: "bg-steel/12 text-steel ring-steel/30",
  good: "bg-good/12 text-good ring-good/30",
  bad: "bg-bad/12 text-bad ring-bad/35",
  muted: "bg-white/5 text-dim ring-white/10",
};
export function Badge({ tone = "muted", children, className }: { tone?: Tone; children: ReactNode; className?: string }) {
  return (
    <span className={cx("inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset", TONE[tone], className)}>
      {children}
    </span>
  );
}

export function PageHeader({ eyebrow, title, children }: { eyebrow?: string; title: string; children?: ReactNode }) {
  return (
    <header className="mb-8 md:mb-12">
      {eyebrow && <p className="eyebrow mb-3">{eyebrow}</p>}
      <h1 className="display text-5xl md:text-7xl">{title}</h1>
      {children && <div className="mt-4 max-w-2xl text-dim">{children}</div>}
    </header>
  );
}

export function SectionTitle({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="mb-4 flex items-end justify-between gap-4">
      <h2 className="display text-3xl md:text-4xl">{children}</h2>
      {action}
    </div>
  );
}

export function Empty({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <Glass className="flex flex-col items-center gap-3 px-6 py-12 text-center">
      {icon && <div className="text-faint">{icon}</div>}
      <p className="text-lg font-medium">{title}</p>
      {children && <div className="max-w-md text-sm text-dim">{children}</div>}
      {action && <div className="mt-2">{action}</div>}
    </Glass>
  );
}

/** Avatar d'un joueur : image de profil Steam (compte vérifié) s'il y en a une, sinon ses initiales. */
export function PlayerAvatar({ name, url, size = 32, className }: { name: string; url?: string | null; size?: number; className?: string }) {
  const box = cx("grid shrink-0 place-items-center overflow-hidden rounded-full bg-gradient-to-br from-charge/40 to-steel/40 font-semibold ring-1 ring-white/20", className);
  return url ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={url} alt="" width={size} height={size} referrerPolicy="no-referrer" className={cx(box, "object-cover")} style={{ width: size, height: size }} />
  ) : (
    <span aria-hidden className={box} style={{ width: size, height: size, fontSize: size * 0.36 }}>{name.slice(0, 2).toUpperCase()}</span>
  );
}

/** Pastille d'équipe : logo s'il existe, sinon initiales sur fond de son côté. */
export function TeamMark({ name, logo, side, size = 36 }: { name?: string | null; logo?: string | null; side?: "a" | "b"; size?: number }) {
  const initials = (name ?? "?").split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
  const ring = side === "a" ? "ring-charge/50" : side === "b" ? "ring-steel/50" : "ring-white/15";
  if (logo) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={logo} alt="" width={size} height={size} className={cx("shrink-0 rounded-xl object-cover ring-1", ring)} style={{ width: size, height: size }} />;
  }
  return (
    <span
      aria-hidden
      className={cx("display grid shrink-0 place-items-center rounded-xl bg-white/5 text-dim ring-1", ring)}
      style={{ width: size, height: size, fontSize: size * 0.42 }}
    >
      {initials}
    </span>
  );
}

export function Field({ label, hint, children, className }: { label: string; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <label className={cx("block", className)}>
      <span className="mb-1.5 block text-sm text-dim">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-faint">{hint}</span>}
    </label>
  );
}

export const inputClass =
  "w-full rounded-xl bg-black/30 px-3.5 h-11 text-ink ring-1 ring-inset ring-white/10 placeholder:text-faint transition focus:outline-none focus:ring-2 focus:ring-charge/70";

export function Input(props: ComponentProps<"input">) {
  return <input {...props} className={cx(inputClass, props.className)} />;
}
export function Select(props: ComponentProps<"select">) {
  return <select {...props} className={cx(inputClass, "appearance-none bg-[length:12px] pr-8", props.className)} />;
}
export function Textarea(props: ComponentProps<"textarea">) {
  return <textarea {...props} className={cx(inputClass, "h-auto min-h-24 py-3", props.className)} />;
}

export function Notice({ tone = "muted", children }: { tone?: Tone; children: ReactNode }) {
  const c = { accent: "border-charge/40 bg-charge/8", steel: "border-steel/40 bg-steel/8", good: "border-good/40 bg-good/8", bad: "border-bad/50 bg-bad/10", muted: "border-white/10 bg-white/5" }[tone];
  return <div role={tone === "bad" ? "alert" : "status"} className={cx("rounded-xl border px-4 py-3 text-sm", c)}>{children}</div>;
}

export function Stat({ value, label }: { value: ReactNode; label: string }) {
  return (
    <div>
      <div className="display text-4xl text-ink md:text-5xl tabular">{value}</div>
      <div className="eyebrow mt-1">{label}</div>
    </div>
  );
}
