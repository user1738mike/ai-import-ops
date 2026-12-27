import { Loader2, LogIn } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";

import { Alert } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { signIn } from "../../lib/api";
import type { Session } from "../../lib/types";
import { AuthLayout } from "./auth-layout";

export function LoginPage({ onAuthenticated }: { onAuthenticated: (session: Session) => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      onAuthenticated(await signIn(username.trim(), password));
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not sign in.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthLayout
      footer={
        <>
          New to the department?{" "}
          <Link className="font-medium text-indigo-700 hover:underline" to="/register">
            Create a workspace
          </Link>
        </>
      }
      subtitle="Access your organisation's shipment register."
      title="Sign in"
    >
      <form className="space-y-3" onSubmit={submit}>
        <div className="space-y-1">
          <Label htmlFor="username">Email or username</Label>
          <Input
            autoComplete="username"
            id="username"
            onChange={(event) => setUsername(event.currentTarget.value)}
            required
            value={username}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="password">Password</Label>
          <Input
            autoComplete="current-password"
            id="password"
            onChange={(event) => setPassword(event.currentTarget.value)}
            required
            type="password"
            value={password}
          />
        </div>
        {error ? <Alert tone="error">{error}</Alert> : null}
        <Button className="w-full" disabled={submitting} type="submit">
          {submitting ? (
            <>
              <Loader2 aria-hidden="true" className="animate-spin" />
              Signing in…
            </>
          ) : (
            <>
              <LogIn aria-hidden="true" />
              Sign in
            </>
          )}
        </Button>
      </form>
    </AuthLayout>
  );
}
