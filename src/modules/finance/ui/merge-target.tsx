"use client";

import { useState } from "react";
import type { AccountFacts } from "../review/account-facts";
import { AccountFactsView, accountOption } from "./account-facts";

/** "Belongs to": pick the linked account, and see that account's details before merging. */
export function MergeTarget({
  candidates,
  suggestedId,
  fromOwner,
  selectClassName,
  children,
}: {
  candidates: AccountFacts[];
  suggestedId: string | null;
  fromOwner: string;
  selectClassName: string;
  /** The Merge button, beside the dropdown. */
  children: React.ReactNode;
}) {
  const [id, setId] = useState(suggestedId ?? "");
  const picked = candidates.find((c) => c.accountId === id);
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <label className="contents">
          <span className="text-sm text-muted-foreground">Belongs to</span>
          <select name="intoId" value={id} onChange={(e) => setId(e.target.value)} required className={selectClassName}>
            <option value="" disabled>
              Pick the linked account
            </option>
            {candidates.map((c) => (
              <option key={c.accountId} value={c.accountId}>
                {c.accountId === suggestedId ? "Likely match: " : ""}
                {accountOption(c)}
              </option>
            ))}
          </select>
        </label>
        {children}
      </div>
      {picked && (
        <div className="rounded-md border border-dashed p-2">
          <p className="mb-1 text-sm font-medium">{picked.name}</p>
          <AccountFactsView facts={picked} />
        </div>
      )}
      {picked && picked.ownerLabel !== fromOwner && (
        <p className="text-xs text-muted-foreground">
          Heads up: this account&apos;s owner is {picked.ownerLabel}, so this history becomes visible to whoever can see that account.
        </p>
      )}
    </>
  );
}
