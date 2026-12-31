/** Sets a field the way typing does, so both plain and React-controlled fields notice. */
export function setField(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement : el instanceof HTMLSelectElement ? HTMLSelectElement : HTMLInputElement;
  Object.getOwnPropertyDescriptor(proto.prototype, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
}

/** Fills one form field by name. Several checkboxes under one name take a comma-separated list. */
export function fillField(form: HTMLFormElement, name: string, value: string): boolean {
  const all = [...form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(`[name="${CSS.escape(name)}"]`)];
  const boxes = all.filter((x): x is HTMLInputElement => x instanceof HTMLInputElement && x.type === "checkbox");
  if (boxes.length) {
    const want = value.split(/[\s,]+/);
    if (!boxes.some((b) => want.includes(b.value))) return false;
    for (const b of boxes) if (b.checked !== want.includes(b.value)) b.click();
    return true;
  }
  const el = all[0];
  if (!el || (el instanceof HTMLSelectElement && ![...el.options].some((o) => o.value === value))) return false;
  setField(el, value);
  const more = el.closest("details");
  if (more) more.open = true;
  return el.value === value;
}
