type On<E extends Event> = E & { currentTarget: HTMLElement };

const items = (menu: HTMLElement) => [...menu.querySelectorAll<HTMLElement>('[role^=menuitem]')];

/**
 * For a popover menu. Open, it takes the focus, so Esc closes it rather than reaching the terminal's agent; closed, the
 * browser hands the focus back to where it was.
 */
export function focusFirstItem(e: On<ToggleEvent>): void {
  if (e.newState === 'open') items(e.currentTarget)[0]?.focus();
}

/**
 * Up and Down move between a menu's items. Its Esc goes no further, so it doesn't also close an open ticket: a native
 * listener (`on:keydown`), as Solid's own wait at the document, where the ticket's listener is too.
 */
export function moveInMenu(e: On<KeyboardEvent>): void {
  if (e.key === 'Escape') e.stopPropagation();
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  e.preventDefault();
  const all = items(e.currentTarget);
  const at = all.indexOf(document.activeElement as HTMLElement);
  all[(at + (e.key === 'ArrowDown' ? 1 : all.length - 1)) % all.length]?.focus();
}
