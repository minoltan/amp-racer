"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { backend, hasBackend } from "@/lib/backend";
import { AuthCard, Field, SubmitButton, explain, linkStyle } from "../auth-ui";

// The emailed link opens this page with ?token=... in the address.
export default function ResetPassword() {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [done, setDone] = useState(false);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const newPassword = String(form.get("password"));
    if (newPassword !== form.get("repeat")) {
      setProblem("Those passwords don't match.");
      return;
    }
    const token = new URLSearchParams(window.location.search).get("token");
    if (!token || !hasBackend) {
      setProblem(explain({ code: "INVALID_TOKEN" }));
      return;
    }
    setBusy(true);
    setProblem("");
    const { error } = await backend().auth.resetPassword({ token, newPassword });
    setBusy(false);
    if (error) setProblem(explain(error));
    else setDone(true);
  };

  if (done) {
    return (
      <AuthCard title="Password saved">
        <p>
          <Link href="/?sign-in" className={linkStyle}>Sign in to race</Link>
        </p>
      </AuthCard>
    );
  }
  return (
    <AuthCard title="Choose your password">
      <form onSubmit={submit}>
        <Field
          id="password" name="password" type="password" label="New password (8 characters or more)"
          autoComplete="new-password" minLength={8} maxLength={128}
        />
        <Field
          id="repeat" name="repeat" type="password" label="Same password again"
          autoComplete="new-password" minLength={8} maxLength={128}
        />
        {problem && <p role="alert" className="mb-4 text-[#ff9aa8]">{problem}</p>}
        <SubmitButton busy={busy}>Save password</SubmitButton>
      </form>
      <p className="mt-5">
        <Link href="/?sign-in" className={linkStyle}>Back to sign in</Link>
      </p>
    </AuthCard>
  );
}
