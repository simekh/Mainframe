type On<E extends Event> = E & { currentTarget: HTMLElement };

const items = (menu: HTMLElement) => [...menu.querySelectorAll<HTMLElement>('[role^=menuitem]')];

/**
 * For a popover menu. Open, it takes the focus, so Esc closes it rather than reaching the terminal's agent; closed, the
 * browser hands the focus back to where it was. One still reading its items holds the focus itself (`tabindex="-1"`).
 */
export function focusFirstItem(e: On<ToggleEvent>): void {
  if (e.newState === 'open') (items(e.currentTarget)[0] ?? e.currentTarget).focus();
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
  // -1 while the menu itself holds the focus: Down then goes to the first and Up to the last.
  const at = all.indexOf(document.activeElement as HTMLElement);
  all.at(e.key === 'ArrowDown' ? (at + 1) % all.length : Math.max(at, 0) - 1)?.focus();
}
