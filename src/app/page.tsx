import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import RootHomeRedirect from "@/features/session/RootHomeRedirect";
import {
  bffSessionCookieName,
  hasValidBffSessionCookieValue,
} from "@/features/session/routeAccess";

export const dynamic = "force-dynamic";

/**
 * Smart root `/` dispatcher:
 * - Without a valid BFF session cookie, redirects straight to public `/discover`.
 * - With a session cookie, waits for client `useSession()` to settle and routes
 *   each role to its proper landing workspace without 403 flashes.
 */
export default async function Home() {
  const cookieStore = await cookies();
  const rawSessionCookie = cookieStore.get(bffSessionCookieName())?.value;
  if (!hasValidBffSessionCookieValue(rawSessionCookie)) {
    redirect("/discover");
  }
  return <RootHomeRedirect />;
}
