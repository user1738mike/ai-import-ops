import { PackageCheck } from "lucide-react";
import type { ReactNode } from "react";

/** The signed-out frame: one indigo panel of facts, one white form card. */
export function AuthLayout({
  title,
  subtitle,
  children,
  footer,
}: {
  title: string;
  subtitle: string;
  children: ReactNode;
  footer: ReactNode;
}) {
  return (
    <main className="flex min-h-screen bg-stone-50">
      <aside className="hidden w-[38%] flex-col justify-between border-r border-stone-200 bg-white p-10 lg:flex">
        <div className="flex items-center gap-2">
          <span className="grid h-8 w-8 place-items-center rounded-md bg-indigo-600 text-[11px] font-bold text-white">
            AI
          </span>
          <span className="text-[13px] font-semibold tracking-tight text-stone-900">
            Import Operations
          </span>
        </div>
        <div className="max-w-sm">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-indigo-600">
            AI Import Operations Department
          </p>
          <h2 className="mt-3 text-2xl font-semibold leading-snug tracking-tight text-stone-900">
            Every packet audited before it reaches customs.
          </h2>
          <ul className="mt-5 space-y-2.5 text-[13px] text-stone-600">
            <li className="flex gap-2">
              <PackageCheck aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-indigo-500" />
              Invoice, packing list, and transport document compared field by field.
            </li>
            <li className="flex gap-2">
              <PackageCheck aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-indigo-500" />
              Free storage days counted from the actual arrival date.
            </li>
            <li className="flex gap-2">
              <PackageCheck aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-indigo-500" />
              Every decision recorded against the evidence that justified it.
            </li>
          </ul>
        </div>
        <p className="font-mono text-[10px] uppercase tracking-wider text-stone-400">
          Kenya · ACD document workflow
        </p>
      </aside>
      <section className="flex flex-1 items-center justify-center px-4 py-12">
        <div className="w-full max-w-sm">
          <h1 className="text-[20px] font-semibold tracking-tight text-stone-900">{title}</h1>
          <p className="mt-1 text-[13px] text-stone-500">{subtitle}</p>
          <div className="mt-5 rounded-lg border border-stone-200 bg-white p-4 shadow-[0_1px_2px_rgba(28,25,23,0.04)]">
            {children}
          </div>
          <div className="mt-4 text-center text-[13px] text-stone-500">{footer}</div>
        </div>
      </section>
    </main>
  );
}
