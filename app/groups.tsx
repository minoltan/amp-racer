"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  MAX_NAME, createGroup, inviteLink, joinGroup, leaveGroup, loadGroups, loadInvite, type Group,
} from "@/lib/groups";
import { Field, PanelDialog, SubmitButton, linkStyle, titleStyle } from "./auth-ui";

const CHOICE_KEY = "amp-racer:group"; // the group whose laps are shown, kept between visits
const NO_GROUPS: Group[] = [];

function savedChoice() {
  try {
    return localStorage.getItem(CHOICE_KEY);
  } catch {
    return null;
  }
}

/** The player's groups, and the one whose laps are shown (null for everyone's). */
export function useGroups(signedIn: boolean) {
  const [groups, setGroups] = useState<Group[]>(NO_GROUPS);
  const [chosen, setChosen] = useState<string | null>(null);

  useEffect(() => {
    if (!signedIn) return;
    let current = true;
    loadGroups().then((loaded) => {
      if (!current || !loaded) return;
      setGroups(loaded);
      setChosen((now) => now ?? savedChoice());
    });
    return () => {
      current = false;
      setGroups(NO_GROUPS);
      setChosen(null);
    };
  }, [signedIn]);

  const refresh = useCallback(async () => {
    const loaded = await loadGroups();
    if (loaded) setGroups(loaded);
  }, []);

  const choose = useCallback((id: string | null) => {
    setChosen(id);
    try {
      if (id) localStorage.setItem(CHOICE_KEY, id);
      else localStorage.removeItem(CHOICE_KEY);
    } catch {
      // Without storage, the choice only lasts for this visit.
    }
  }, []);

  return { groups, group: groups.find((g) => g.id === chosen) ?? null, choose, refresh };
}

export type Groups = ReturnType<typeof useGroups>;

const problemStyle = "mb-4 text-[#ff9aa8]";

export function GroupsDialog({ groups: { groups, group: shown, choose, refresh }, onClose }: {
  groups: Groups;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [invite, setInvite] = useState<{ id: string; copied: boolean } | null>(null);
  const [leaving, setLeaving] = useState<string | null>(null);

  // Someone may have joined since the list was loaded.
  useEffect(() => {
    refresh();
  }, [refresh]);

  const create = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const name = String(new FormData(form).get("group")).trim();
    if (!name) {
      setProblem("Give the group a name.");
      return;
    }
    setBusy(true);
    setProblem("");
    const made = await createGroup(name);
    if (made === "failed") {
      setProblem("The group couldn't be created. Please try again.");
    } else if (!made.id) {
      setProblem("You already own 20 groups. Delete one first.");
    } else {
      form.reset();
      await refresh();
      choose(made.id);
      setInvite({ id: made.id, copied: false });
    }
    setBusy(false);
  };

  const copyInvite = async (group: Group) => {
    let copied = true;
    try {
      await navigator.clipboard.writeText(inviteLink(group));
    } catch {
      copied = false; // the link is shown, so it can still be copied by hand
    }
    setInvite({ id: group.id, copied });
  };

  const leave = async (group: Group) => {
    if (leaving !== group.id) {
      setLeaving(group.id); // the button now asks to confirm
      return;
    }
    setBusy(true);
    setProblem("");
    if (await leaveGroup(group.id)) {
      if (shown?.id === group.id) choose(null);
      await refresh();
    } else {
      setProblem("That didn't work. Please try again.");
    }
    setLeaving(null);
    setBusy(false);
  };

  const option = (id: string | null, label: string, note: string) => (
    <label className="flex cursor-pointer items-baseline gap-3 py-1.5">
      <input
        type="radio" name="shown" className="accent-[#4fe0ff]"
        checked={(shown?.id ?? null) === id} onChange={() => choose(id)}
      />
      <span className="min-w-0 flex-1 break-words">{label}</span>
      <span className="shrink-0 text-[#a3b3d6]">{note}</span>
    </label>
  );

  return (
    <PanelDialog label="Groups" closeLabel="Back to the track" onClose={onClose}>
      <h2 className={titleStyle}>Groups</h2>
      <fieldset className="mb-6">
        <legend className="mb-1 text-[#a3b3d6]">Show lap times and ghosts from</legend>
        {option(null, "Everyone", "")}
        {groups.map((group) => (
          <div key={group.id} className="border-t border-[#41527d]/60 pb-2">
            {option(group.id, group.name, group.members === 1 ? "1 player" : `${group.members} players`)}
            <p className="flex flex-wrap gap-x-5 gap-y-1 pl-7">
              <button type="button" className={linkStyle} onClick={() => copyInvite(group)}>
                Copy invite link
              </button>
              <button type="button" disabled={busy} className={linkStyle} onClick={() => leave(group)}>
                {leaving === group.id
                  ? group.is_owner ? "Yes, delete it for everyone" : "Yes, leave"
                  : group.is_owner ? "Delete" : "Leave"}
              </button>
            </p>
            {invite?.id === group.id && (
              <div className="mt-2 pl-7">
                <p role="status" className="mb-1.5">
                  {invite.copied && "Copied. "}Send this link to friends. Anyone who has it can join.
                </p>
                <input
                  readOnly
                  aria-label={`Invite link for ${group.name}`}
                  value={inviteLink(group)}
                  onFocus={(e) => e.currentTarget.select()}
                  className="h-9 w-full border border-[#6478a8] bg-[#0c1022] px-2 text-xs outline-none focus:border-[#4fe0ff]"
                />
              </div>
            )}
          </div>
        ))}
      </fieldset>
      <form onSubmit={create}>
        <Field id="group" name="group" label="New group" maxLength={MAX_NAME} autoComplete="off" />
        {problem && <p role="alert" className={problemStyle}>{problem}</p>}
        <SubmitButton busy={busy}>Create group</SubmitButton>
      </form>
    </PanelDialog>
  );
}

export type Invite = { code: string; result: { name: string | null } | "failed" };

/** The invite with this code, once it has been looked up. */
export function useInvite(code: string | null): Invite | null {
  const [invite, setInvite] = useState<Invite | null>(null);
  useEffect(() => {
    if (!code) return;
    let current = true;
    loadInvite(code).then((result) => {
      if (current) setInvite({ code, result });
    });
    return () => {
      current = false;
    };
  }, [code]);
  return invite?.code === code ? invite : null;
}

/** The name of the group an invite is for, if the invite works. */
export const invitedTo = (invite: Invite | null) =>
  invite && invite.result !== "failed" ? invite.result.name : null;

export function InviteDialog({ invite, groups, onClose }: {
  invite: Invite;
  groups: Groups;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const name = invitedTo(invite);

  const join = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setProblem("");
    const id = await joinGroup(invite.code);
    if (!id) {
      setBusy(false);
      setProblem("You couldn't be added to the group. Please try again.");
      return;
    }
    await groups.refresh();
    groups.choose(id);
    onClose();
  };

  return (
    <PanelDialog label="Invite" closeLabel={name ? "Not now" : "Back to the track"} onClose={onClose}>
      {name ? (
        <form onSubmit={join}>
          <h2 className={`${titleStyle} break-words`}>Join {name}?</h2>
          <p className="mb-5">The group&apos;s players will see your name, lap times and ghost.</p>
          {problem && <p role="alert" className={problemStyle}>{problem}</p>}
          <SubmitButton busy={busy}>Join group</SubmitButton>
        </form>
      ) : (
        <>
          <h2 className={titleStyle}>Invite not found</h2>
          <p>
            {invite.result === "failed"
              ? "The invite couldn't be checked. Reload the page to try again."
              : "This invite link doesn't work. The group may have been deleted."}
          </p>
        </>
      )}
    </PanelDialog>
  );
}
