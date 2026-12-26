import { useState, type FormEvent } from "react";
import { ArrowRight, LockKeyhole } from "lucide-react";

import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { createAccount, signIn } from "../../lib/api";
import type { Session } from "../../lib/types";

export function LoginPage({ onAuthenticated }: { onAuthenticated: (session: Session) => void }) {
  const [creating, setCreating] = useState(false);
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [company, setCompany] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const session = creating
        ? await createAccount({ username: username.trim(), email: email.trim(), password, company_name: company.trim() })
        : await signIn(username.trim(), password);
      onAuthenticated(session);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not sign in.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="flex min-h-screen bg-[#F4F6FA]">
      <aside className="hidden w-[36%] flex-col justify-between bg-[#1E2E68] p-10 text-white lg:flex">
        <img alt="METIS" className="h-10 w-auto self-start object-contain" src="/metis-logo.png" />
        <div className="max-w-md pb-10">
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-blue-200">AI Import Operations Department</p>
          <h1 className="mt-4 text-4xl font-semibold leading-tight">A clear view of every shipment packet.</h1>
          <p className="mt-4 text-sm leading-6 text-blue-100">Review source documents, compare extracted fields, and keep every decision tied to its evidence.</p>
        </div>
        <p className="text-xs text-blue-200">Kenya · ACD document workflow</p>
      </aside>
      <section className="flex flex-1 items-center justify-center px-5 py-12">
        <div className="w-full max-w-md rounded-2xl border border-slate-200/80 bg-white p-8 shadow-[0_1px_3px_rgba(15,23,42,0.04)]">
          <img alt="METIS" className="mb-8 h-9 w-auto object-contain lg:hidden" src="/metis-logo.png" />
          <div className="mb-7">
            <div className="mb-4 grid h-10 w-10 place-items-center rounded-xl bg-blue-50 text-[#1E2E68]"><LockKeyhole aria-hidden="true" className="h-5 w-5" /></div>
            <h2 className="text-2xl font-semibold tracking-tight text-slate-900">{creating ? "Create your workspace" : "Sign in to METIS"}</h2>
            <p className="mt-1 text-sm text-slate-500">{creating ? "Start a private workspace for your team." : "Access your organization’s shipment register."}</p>
          </div>
          <form className="space-y-4" onSubmit={submit}>
            <div className="space-y-1.5">
              <label className="field-label" htmlFor="username">Email or username</label>
              <Input autoComplete="username" id="username" onChange={(event) => setUsername(event.currentTarget.value)} required value={username} />
            </div>
            {creating && <>
              <div className="space-y-1.5"><label className="field-label" htmlFor="email">Email</label><Input autoComplete="email" id="email" onChange={(event) => setEmail(event.currentTarget.value)} required type="email" value={email} /></div>
              <div className="space-y-1.5"><label className="field-label" htmlFor="company">Organization</label><Input autoComplete="organization" id="company" onChange={(event) => setCompany(event.currentTarget.value)} required value={company} /></div>
            </>}
            <div className="space-y-1.5">
              <label className="field-label" htmlFor="password">Password</label>
              <Input autoComplete={creating ? "new-password" : "current-password"} id="password" onChange={(event) => setPassword(event.currentTarget.value)} required type="password" value={password} />
            </div>
            {error && <div className="error-banner" role="alert">{error}</div>}
            <Button className="w-full" disabled={submitting} type="submit">
              {submitting ? "Working…" : creating ? "Create workspace" : "Sign in"}
              {!submitting && <ArrowRight aria-hidden="true" className="h-4 w-4" />}
            </Button>
          </form>
          <p className="mt-6 text-center text-sm text-slate-500">
            {creating ? "Already have an account?" : "New to METIS?"}{" "}
            <Button className="h-auto px-0 py-0 text-sm font-semibold text-[#1E2E68] hover:underline" onClick={() => { setCreating((value) => !value); setError(null); }} type="button" variant="ghost">
              {creating ? "Sign in" : "Create a workspace"}
            </Button>
          </p>
        </div>
      </section>
    </main>
  );
}
