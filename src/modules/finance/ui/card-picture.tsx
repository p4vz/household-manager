"use client";

import { startTransition, useActionState, useState } from "react";
import { CardRedactor, type RedactedCard } from "./card-redactor";
import type { RedactNames } from "./redact-card";

type State = null | { ok: true } | { ok: false; error: string };

const MAX_SIDE = 900;

/**
 * Shrinks the photo in the browser and re-encodes it as JPEG. Re-encoding
 * drops the photo's metadata (location, camera), and the smaller file keeps
 * the Accounts page light.
 */
export async function shrink(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not read the picture"))), "image/jpeg", 0.85),
  );
}

export function CardPictureUpload({
  accountId,
  hasPicture,
  upload,
  disabled,
  last4,
  names,
}: {
  accountId: string;
  hasPicture: boolean;
  upload: (prev: State, form: FormData) => Promise<State>;
  disabled?: boolean;
  last4: string | null;
  names: RedactNames;
}) {
  const [state, run, pending] = useActionState(upload, null);
  const [open, setOpen] = useState(false);

  function save(card: RedactedCard) {
    const form = new FormData();
    form.set("accountId", accountId);
    form.set("file", new File([card.picture], "card.jpg", { type: "image/jpeg" }));
    setOpen(false);
    startTransition(() => run(form));
  }

  const error = state && !state.ok ? state.error : null;
  return (
    <div className="space-y-1 text-xs">
      <button
        type="button"
        className={`rounded border px-2 py-1 ${disabled || pending ? "pointer-events-none opacity-50" : ""}`}
        disabled={disabled || pending}
        onClick={() => setOpen(!open)}
      >
        {pending ? "Saving…" : open ? "Cancel" : hasPicture ? "Replace picture" : "Add picture"}
      </button>
      {open ? (
        <div className="w-[min(36rem,85vw)] rounded-lg border bg-background p-3">
          <CardRedactor last4={last4} names={names} busy={pending} actionLabel="Save picture" onDone={save} />
        </div>
      ) : null}
      {error ? <p className="text-destructive">{error}</p> : null}
    </div>
  );
}
