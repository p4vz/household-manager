/** Sets a field the way typing does, so both plain and React-controlled fields notice. */
export function setField(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement : el instanceof HTMLSelectElement ? HTMLSelectElement : HTMLInputElement;
  Object.getOwnPropertyDescriptor(proto.prototype, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
}

type AnyField = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
const fieldsOf = (form: HTMLFormElement, name: string) => {
  const all = [...form.querySelectorAll<AnyField>(`[name="${CSS.escape(name)}"]`)];
  return { all, boxes: all.filter((x): x is HTMLInputElement => x instanceof HTMLInputElement && x.type === "checkbox") };
};
const list = (value: string) => value.split(/[\s,]+/).filter(Boolean);

/** Whether a field already says this. */
export function alreadySays(form: HTMLFormElement, name: string, value: string): boolean {
  const { all, boxes } = fieldsOf(form, name);
  if (boxes.length) return [...new Set(list(value))].sort().join() === boxes.filter((b) => b.checked).map((b) => b.value).sort().join();
  const now = all[0]?.value.trim() ?? "";
  // A shorter version of what is there would only lose something.
  const shorter = all[0] instanceof HTMLTextAreaElement && now.toLowerCase().includes(value.trim().toLowerCase().replace(/\.$/, ""));
  return shorter || now === value.trim() || (now !== "" && Number(now) === Number(value));
}

/** The value in the words the form uses, such as an option's text. */
export function inFormWords(form: HTMLFormElement, name: string, value: string): string {
  const { all, boxes } = fieldsOf(form, name);
  if (boxes.length) return boxes.filter((b) => list(value).includes(b.value)).map((b) => b.closest("label")?.textContent?.trim() || b.value).join(", ") || value;
  const el = all[0];
  return (el instanceof HTMLSelectElement && [...el.options].find((o) => o.value === value)?.text) || value;
}

/** Fills one form field by name. Several checkboxes under one name take a comma-separated list. */
export function fillField(form: HTMLFormElement, name: string, value: string): boolean {
  const { all, boxes } = fieldsOf(form, name);
  if (boxes.length) {
    const want = list(value);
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
