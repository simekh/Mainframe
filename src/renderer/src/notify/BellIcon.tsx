import { Show } from 'solid-js';

/** The icon of a task's or a project's bell; struck through while it is off. */
export default function BellIcon(props: { off: boolean }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width="1.4"
      stroke-linejoin="round"
      stroke-linecap="round"
      aria-hidden="true"
    >
      <path d="M4 11.5V7.25a4 4 0 0 1 8 0v4.25l1.25 1.25H2.75Z" />
      <path d="M6.6 14.25a1.5 1.5 0 0 0 2.8 0" />
      <Show when={props.off}>
        <path d="M2.25 2.25l11.5 11.5" />
      </Show>
    </svg>
  );
}
