import { requireUserOrRedirect } from "@/core/auth/guard";
import { shoppingBoard } from "@/modules/family/api";
import { householdToday, longDate } from "@/modules/family/ui/dates";
import { LiveRefresh } from "@/modules/family/ui/live-refresh";
import { ShoppingPanel } from "@/modules/family/ui/shopping-panel";
import { currentPulseData } from "../../kiosk/pulse";
import { hubPulseAction } from "../../kiosk/pulse-actions";
import { shoppingActions } from "../../kiosk/shopping-actions-map";
import { deleteShoppingItemAction, deleteShoppingListAction, deleteShoppingTemplateAction, removeShoppingStoreAction } from "../family/actions";

export const metadata = { title: "Shopping" };

/** The shopping lists on their own page: the same lists as the kitchen screen and the Family hub. */
export default async function ShoppingPage() {
  await requireUserOrRedirect();
  const now = new Date();
  const today = householdToday(now);
  // Read before the board, so a change made in between is caught by the first check-in.
  const pulseData = await currentPulseData();
  const board = await shoppingBoard(now);
  return (
    <section className="-mx-2 flex h-[calc(100dvh-8.5rem)] min-h-96 max-w-3xl flex-col gap-3 text-slate-900 sm:mx-0">
      <h1 className="text-xl font-semibold">Shopping</h1>
      <div className="min-h-0 flex-1">
        <ShoppingPanel
          board={board}
          today={today}
          dateLabel={longDate(today)}
          actions={shoppingActions}
          member={{
            deleteItem: deleteShoppingItemAction,
            removeStore: removeShoppingStoreAction,
            deleteList: deleteShoppingListAction,
            deleteTemplate: deleteShoppingTemplateAction,
          }}
          printing={process.env.KIOSK_PRINTING === "on"}
        />
      </div>
      <LiveRefresh pulse={hubPulseAction} pulseData={pulseData} />
    </section>
  );
}
