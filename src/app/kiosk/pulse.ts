import "server-only";
import { hubRevision } from "@/core/kiosk/pulse";
import { shoppingRevision } from "@/modules/family/api";

/** The `data` indicator (core/kiosk/pulse.ts): the hub token plus the shopping revision. */
export async function currentPulseData(): Promise<string> {
  const [hub, shopping] = await Promise.all([hubRevision(), shoppingRevision()]);
  return `${hub}.${shopping}`;
}
