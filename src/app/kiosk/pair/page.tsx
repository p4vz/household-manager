import { redirect } from "next/navigation";
import { getKioskAccount } from "@/core/kiosk/account";
import { currentKioskDevice } from "@/core/kiosk/devices";
import { ForgetScreenData } from "@/modules/family/ui/forget-screen-data";
import { signInKitchenAccountAction } from "./actions";
import { OpenKitchenScreen } from "./open-kitchen-screen";
import { PairForm } from "./pair-form";

export const metadata = { title: "Pair kitchen screen" };

/**
 * Public: shows a code box and, when a kitchen Google account is set, a
 * sign-in button. A screen that is already paired goes straight to the kiosk.
 * `?opening=1` is where a sign-in with the kitchen account lands: the device
 * cookie is SameSite=Strict, so this page has to open /kiosk itself.
 */
export default async function PairPage({ searchParams }: PageProps<"/kiosk/pair">) {
  if (await currentKioskDevice()) redirect("/kiosk");
  if ((await searchParams).opening) return <OpenKitchenScreen />;
  const hasAccount = (await getKioskAccount()) !== null;
  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <ForgetScreenData />
      <div className="w-full max-w-md space-y-6 rounded-2xl border p-8">
        <h1 className="text-3xl font-semibold">Pair this screen</h1>
        {hasAccount ? (
          <form action={signInKitchenAccountAction} className="space-y-4 border-b pb-6">
            <p className="opacity-80">Use the family&apos;s kitchen Google account. It opens the kitchen screen only.</p>
            <button type="submit" className="h-14 w-full rounded-xl bg-foreground text-lg text-background">
              Sign in with Google
            </button>
          </form>
        ) : null}
        <p className="opacity-80">
          {hasAccount ? "Or use a code: on" : "On"} your phone, open Aprelev Household → Settings → Kitchen kiosk and tap <b>Make pairing code</b>. Type the code here.
        </p>
        <PairForm />
      </div>
    </main>
  );
}
