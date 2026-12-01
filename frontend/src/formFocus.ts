export function focusFormField(form: HTMLFormElement | null, name: string) {
  const control = Array.from(form?.querySelectorAll<HTMLElement>('[data-field-name]') || []).find(element => element.dataset.fieldName === name);
  const checkbox = control instanceof HTMLFieldSetElement
    ? control.querySelector<HTMLInputElement>('input[type="checkbox"]:checked:enabled')
      ?? control.querySelector<HTMLInputElement>('input[type="checkbox"]:enabled')
    : null;
  const target = checkbox || control?.querySelector<HTMLElement>('[role="spinbutton"][data-placeholder]') || control?.querySelector<HTMLElement>('[role="spinbutton"], button') || form?.elements.namedItem(name);
  if (target instanceof HTMLElement) target.focus();
}
