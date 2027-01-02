import { backend } from "./backend";

export type Group = {
  id: string;
  name: string;
  invite_code: string;
  is_owner: boolean;
  members: number;
};

export const MAX_NAME = 40; // for groups and players, as in the database

export const inviteLink = (group: Group) =>
  `${window.location.origin}/?join=${group.invite_code}`;

type Failure = { code?: string; message: string } | null;

function failed(what: string, error: Failure) {
  if (error) console.error(`Could not ${what}:`, error.code, error.message);
  return Boolean(error);
}

/** The groups the signed-in player is in, or null if they couldn't be loaded. */
export async function loadGroups(): Promise<Group[] | null> {
  const { data, error } = await backend().rpc("my_groups");
  return failed("load your groups", error) ? null : data;
}

/** Starts a group. A null id means the player owns too many already. */
export async function createGroup(name: string): Promise<{ id: string | null } | "failed"> {
  const { data, error } = await backend().rpc("create_group", { group_name: name });
  return failed("create the group", error) ? "failed" : { id: data };
}

/** The name of the group an invite is for. A null name means it doesn't work. Works signed out. */
export async function loadInvite(code: string): Promise<{ name: string | null } | "failed"> {
  const { data, error } = await backend().rpc("invited_group", { code });
  return failed("look up the invite", error) ? "failed" : { name: data };
}

/** Joins the group an invite is for. Returns its id, or null if that didn't work. */
export async function joinGroup(code: string): Promise<string | null> {
  const { data, error } = await backend().rpc("join_group", { code });
  return failed("join the group", error) ? null : data;
}

/** Leaves a group, or deletes it if the player owns it. Returns false if that didn't work. */
export async function leaveGroup(id: string): Promise<boolean> {
  const { error } = await backend().rpc("leave_group", { from_group: id });
  return !failed("leave the group", error);
}
