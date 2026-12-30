"use client";

import { useEffect, useState, type FormEvent } from "react";
import { backend, hasBackend } from "@/lib/backend";
import { MAX_NAME } from "@/lib/groups";
import { Field, PanelDialog, SubmitButton, explain, linkStyle, titleStyle } from "./auth-ui";

type Status = "checking" | "signed-out" | "signed-in" | "offline" | "not-configured";

// Without a backend, only `npm run dev` opens the game. A production build stays shut.
const initialStatus: Status = hasBackend
  ? "checking"
  : process.env.NODE_ENV === "development" ? "offline" : "not-configured";

/** Whether someone is signed in. "offline" means playing without a backend. */
export function usePlayer() {
  const [status, setStatus] = useState(initialStatus);

  useEffect(() => {
    if (!hasBackend) return;
    let current = true;
    backend().auth.getSession().then(({ data }) => {
      if (current) setStatus(data?.session ? "signed-in" : "signed-out");
    });
    return () => {
      current = false;
    };
  }, []);

  return {
    status,
    signedIn: () => setStatus("signed-in"),
    signOut: async () => {
      await backend().auth.signOut();
      setStatus("signed-out");
    },
  };
}

type View = "sign-in" | "register" | "set-password";

const TITLES: Record<View, string> = {
  "sign-in": "Sign in to race",
  register: "Create your account",
  "set-password": "Set your password",
};

/** Signing in and registering. With an invite, it names the group the invite is for. */
export function SignInDialog({ invitedTo, onSignedIn, onClose }: {
  invitedTo: string | null;
  onSignedIn: () => void;
  onClose: () => void;
}) {
  return (
    <PanelDialog label="Sign in" closeLabel="Keep watching" onClose={onClose}>
      {invitedTo && (
        <p className="mb-5 break-words border-b border-[#41527d] pb-4">
          You&apos;re invited to <strong className="text-[#c9a4ff]">{invitedTo}</strong>. Register or
          sign in to join.
        </p>
      )}
      <SignInForm onSignedIn={onSignedIn} />
    </PanelDialog>
  );
}

function SignInForm({ onSignedIn }: { onSignedIn: () => void }) {
  const [view, setView] = useState<View>("sign-in");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [sent, setSent] = useState(false);

  const show = (next: View) => {
    setView(next);
    setProblem("");
    setSent(false);
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const text = (field: string) => String(form.get(field) ?? "");
    const email = text("email").trim();
    const password = text("password");
    const name = text("name").trim();
    if (view === "register" && !name) {
      setProblem("Choose a driver name.");
      return;
    }
    setBusy(true);
    setProblem("");
    const { auth } = backend();
    if (view === "sign-in") {
      const { error } = await auth.signIn.email({ email, password });
      if (error) setProblem(explain(error));
      else onSignedIn();
    } else if (view === "register") {
      // The emailed link comes back to this address, so an invite in it isn't lost.
      const { data, error } = await auth.signUp.email({
        email, password, name, callbackURL: window.location.href,
      });
      if (error) setProblem(explain(error));
      else if (data?.session) onSignedIn();
      else setSent(true);
    } else {
      const { error } = await auth.requestPasswordReset({
        email,
        redirectTo: `${window.location.origin}/reset-password`,
      });
      if (error) setProblem(explain(error));
      else setSent(true);
    }
    setBusy(false);
  };

  const link = (to: View, text: string) => (
    <button type="button" className={linkStyle} onClick={() => show(to)}>{text}</button>
  );

  if (sent) {
    return (
      <>
        <h2 className={titleStyle}>Check your email</h2>
        {view === "register" ? (
          <>
            <p className="mb-4">Open the link we&apos;ve sent you to confirm your address, then race.</p>
            <p className="mb-5">
              Nothing there? Check your spam folder. If you already have an account, sign in instead.
            </p>
          </>
        ) : (
          <p className="mb-5">
            If that address has an account, a “Reset your password” link is on its way. Open it to
            choose your password.
          </p>
        )}
        {link("sign-in", "Back to sign in")}
      </>
    );
  }

  return (
    <>
      <h2 className={titleStyle}>{TITLES[view]}</h2>
      <form key={view} onSubmit={submit}>
        {view === "set-password" && (
          <p className="mb-4">We&apos;ll email you a link to choose a password.</p>
        )}
        {view === "register" && (
          <Field
            id="name" name="name" label="Driver name (everyone can see it)"
            autoComplete="nickname" maxLength={MAX_NAME}
          />
        )}
        <Field id="email" name="email" type="email" label="Email" autoComplete="username" />
        {view === "sign-in" && (
          <Field
            id="password" name="password" type="password" label="Password"
            autoComplete="current-password"
          />
        )}
        {view === "register" && (
          <Field
            id="password" name="password" type="password" label="Password (8 characters or more)"
            autoComplete="new-password" minLength={8} maxLength={128}
          />
        )}
        {problem && <p role="alert" className="mb-4 text-[#ff9aa8]">{problem}</p>}
        <SubmitButton busy={busy}>
          {view === "sign-in" ? "Sign in" : view === "register" ? "Register" : "Email me a link"}
        </SubmitButton>
      </form>
      <div className="mt-5 flex flex-col items-start gap-3">
        {view === "sign-in" ? (
          <>
            {link("register", "New here? Create an account")}
            {link("set-password", "Forgot your password?")}
          </>
        ) : (
          link("sign-in", "Back to sign in")
        )}
      </div>
    </>
  );
}
