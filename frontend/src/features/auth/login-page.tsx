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
    <main className="grid min-h-screen place-items-center bg-[#FAFAF9] px-5 py-12">
      <section className="w-full max-w-[400px]">
        <div className="mb-5 flex items-center gap-3 px-1"><span className="grid h-9 w-9 place-items-center rounded-lg bg-indigo-600 text-base font-bold text-white">M</span><div><p className="text-sm font-semibold tracking-tight text-stone-900">METIS</p><p className="text-[11px] text-stone-500">AI Import Operations</p></div></div>
        <div className="rounded-lg border border-stone-200 bg-white p-6 shadow-[0_1px_2px_rgba(28,25,23,0.04)]">
          <div className="mb-7">
            <div className="mb-4 grid h-9 w-9 place-items-center rounded-lg bg-indigo-50 text-indigo-700"><LockKeyhole aria-hidden="true" className="h-4 w-4" /></div>
            <h2 className="text-xl font-semibold tracking-tight text-stone-900">{creating ? "Create your workspace" : "Sign in to METIS"}</h2>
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
            <Button className="h-auto px-0 py-0 text-sm font-semibold text-indigo-700 hover:underline" onClick={() => { setCreating((value) => !value); setError(null); }} type="button" variant="ghost">
              {creating ? "Sign in" : "Create a workspace"}
            </Button>
          </p>
        </div>
      </section>
    </main>
  );
}
