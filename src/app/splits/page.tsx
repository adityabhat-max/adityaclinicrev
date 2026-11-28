import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import SplitsPage from "@/components/SplitsPage";
import { SESSION_COOKIE, verifySession } from "@/lib/auth";
import { getLiveRoster } from "@/lib/liveRoster";

export const dynamic = "force-dynamic";

export default async function Splits() {
  const session = await verifySession((await cookies()).get(SESSION_COOKIE)?.value);
  if (!session) redirect("/login");
  const { people } = await getLiveRoster();
  return <SplitsPage user={{ name: session.name, role: session.role }} people={people} />;
}
