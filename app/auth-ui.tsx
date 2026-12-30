"use client";

import { useEffect, useRef, type ComponentProps, type ReactNode } from "react";

/** The look shared by every panel: dark, with a thin border. */
export const panelStyle = "border border-[#41527d] bg-[#070a14]/90";

export const buttonStyle = `${panelStyle} h-11 cursor-pointer px-4 text-left text-sm outline-offset-2 hover:border-[#4fe0ff] focus-visible:outline-2 focus-visible:outline-[#4fe0ff]`;

/** A radio button or checkbox drawn as a box around its label. The input itself is hidden. */
export const optionStyle =
  "cursor-pointer border border-[#41527d] hover:border-[#4fe0ff] has-checked:border-[#ffd21a] has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-[#4fe0ff]";

export const titleStyle = "mb-5 text-xl font-bold";

export function AuthCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-[#0c1022] px-4 py-10 font-mono text-sm text-[#e3eaff]">
      <div className={`${panelStyle} w-full max-w-sm p-6 sm:p-8`}>
        <h1 className={titleStyle}>{title}</h1>
        {children}
      </div>
    </main>
  );
}

/** A dialog over the track. Escape and the link at the bottom close it. */
export function PanelDialog({ label, closeLabel, beside, stay, onClose, children }: {
  label: string;
  closeLabel: string;
  beside?: boolean; // keeps to the side, with the track in full view
  stay?: boolean; // Escape doesn't close it
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current!.showModal();
    // Start the keyboard at the current choice, not at the first one.
    ref.current!.querySelector<HTMLInputElement>("input:checked")?.focus();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={label}
      onCancel={(event) => stay && event.preventDefault()}
      onClose={() => {
        // Focus returns to the button that opened this, where Space would press it again.
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        onClose();
      }}
      className={`${panelStyle} w-[calc(100%-2rem)] font-mono text-sm text-[#e3eaff] ${
        beside
          ? "mx-auto mb-4 mt-auto max-h-[60dvh] max-w-72 p-5 backdrop:bg-transparent sm:my-auto sm:ml-4 sm:mr-auto sm:max-h-[calc(100dvh-2rem)]"
          : "m-auto max-w-sm p-6 backdrop:bg-black/50 sm:p-8"
      }`}
    >
      {children}
      <p className="mt-6 border-t border-[#41527d] pt-4">
        <button type="button" className={linkStyle} onClick={() => ref.current!.close()}>
          {closeLabel}
        </button>
      </p>
    </dialog>
  );
}

export function Field({ label, ...input }: { label: string; id: string } & ComponentProps<"input">) {
  return (
    <div className="mb-4">
      <label htmlFor={input.id} className="mb-1.5 block text-sm">{label}</label>
      <input
        {...input}
        required
        className="h-11 w-full border border-[#6478a8] bg-[#0c1022] px-3 text-base outline-none focus:border-[#4fe0ff] focus:ring-2 focus:ring-[#4fe0ff]/50"
      />
    </div>
  );
}

export function SubmitButton({ busy, children }: { busy: boolean; children: ReactNode }) {
  return (
    <button
      type="submit"
      disabled={busy}
      className="h-11 w-full cursor-pointer bg-[#ffd21a] font-semibold text-[#0b0d1c] outline-offset-2 hover:bg-[#ffe066] focus-visible:outline-2 focus-visible:outline-[#4fe0ff] disabled:cursor-default disabled:opacity-60"
    >
      {busy ? "One moment…" : children}
    </button>
  );
}

export const linkStyle =
  "cursor-pointer text-left text-[#4fe0ff] underline underline-offset-4 hover:text-white";

/** A plain sentence for an auth error. */
export function explain(error: { code?: string; status?: number }) {
  if (error.status === 0) return "Can't reach the server. Check your connection and try again.";
  if (error.status === 429) return "Too many tries. Wait a minute, then try again.";
  switch (error.code) {
    case "INVALID_EMAIL_OR_PASSWORD":
      return "That email and password don't match an account.";
    case "EMAIL_NOT_VERIFIED":
      return "Confirm your email first. We've just sent you the link again.";
    case "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL":
      return "That email already has an account. Sign in instead.";
    case "INVALID_EMAIL":
      return "That email address doesn't look right.";
    case "INVALID_TOKEN":
      return "This link has expired or was already used. Ask for a new one.";
    case "PASSWORD_TOO_SHORT":
      return "That password is too short. Use at least 8 characters.";
    case "PASSWORD_TOO_LONG":
      return "That password is too long.";
    default:
      return "Something went wrong. Please try again.";
  }
}
