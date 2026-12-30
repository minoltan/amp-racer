import { cookies } from "next/headers";
import { createServerAuth } from "@aws-amplifygen3/auth-js/server";
import { hasBackend } from "@/lib/backend";

// For the API routes only: who is asking, from the session cookie.

/** The signed-in player's id, or null. Without a backend, only `npm run dev` gets one. */
export async function playerId() {
  if (!hasBackend) return process.env.NODE_ENV === "development" ? "local" : null;
  const auth = createServerAuth({
    baseUrl: `${process.env.AMPLIFY_BACKEND_URL}/auth`,
    publishableKey: process.env.AMPLIFY_BACKEND_PUBLISHABLE_KEY!,
    cookies: await cookies(),
  });
  const { data } = await auth.getUser();
  return data?.user?.id ?? null;
}
