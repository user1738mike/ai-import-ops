import { Loader2, UserPlus } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";

import { Alert } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { createAccount } from "../../lib/api";
import type { Session } from "../../lib/types";
import { AuthLayout } from "./auth-layout";

export function RegisterPage({
  onAuthenticated,
}: {
  onAuthenticated: (session: Session) => void;
}) {
  const [form, setForm] = useState({ username: "", email: "", company: "", password: "" });
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      onAuthenticated(
        await createAccount({
          username: form.username.trim(),
          email: form.email.trim(),
          company_name: form.company.trim(),
          password: form.password,
        }),
      );
    } catch (requestError) {
      setError(
        requestError instanceof Error ? requestError.message : "Could not create the workspace.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthLayout
      footer={
        <>
          Already have an account?{" "}
          <Link className="font-medium text-indigo-700 hover:underline" to="/login">
            Sign in
          </Link>
        </>
      }
      subtitle="Start a private workspace for your clearing team."
      title="Create your workspace"
    >
      <form className="space-y-3" onSubmit={submit}>
        <div className="space-y-1">
          <Label htmlFor="register-username">Username</Label>
          <Input
            autoComplete="username"
            id="register-username"
            onChange={(event) => setForm({ ...form, username: event.currentTarget.value })}
            required
            value={form.username}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="register-email">Email</Label>
          <Input
            autoComplete="email"
            id="register-email"
            onChange={(event) => setForm({ ...form, email: event.currentTarget.value })}
            required
            type="email"
            value={form.email}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="register-company">Organisation</Label>
          <Input
            autoComplete="organization"
            id="register-company"
            onChange={(event) => setForm({ ...form, company: event.currentTarget.value })}
            required
            value={form.company}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="register-password">Password</Label>
          <Input
            autoComplete="new-password"
            id="register-password"
            onChange={(event) => setForm({ ...form, password: event.currentTarget.value })}
            required
            type="password"
            value={form.password}
          />
        </div>
        {error ? <Alert tone="error">{error}</Alert> : null}
        <Button className="w-full" disabled={submitting} type="submit">
          {submitting ? (
            <>
              <Loader2 aria-hidden="true" className="animate-spin" />
              Creating workspace…
            </>
          ) : (
            <>
              <UserPlus aria-hidden="true" />
              Create workspace
            </>
          )}
        </Button>
      </form>
    </AuthLayout>
  );
}
