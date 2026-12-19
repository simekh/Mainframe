import type { MainframeApi } from '../../shared/ipc';

declare global {
  interface Window {
    mainframe: MainframeApi;
    /** Test hooks; installed only when the app runs with MAINFRAME_E2E=1. */
    __mainframeE2E: {
      taskIds(): string[];
      /** The task's terminal buffer, its running session's or the last one's. */
      screenText(taskId: string): string;
      termSize(taskId: string): { cols: number; rows: number } | null;
      /** The task's terminal's font size, line height and font family. */
      termText(taskId: string): { fontSize: number | undefined; lineHeight: number | undefined; font: string | undefined } | null;
      /** The task's terminal's background colour, from its theme. */
      termTheme(taskId: string): string | null;
      /** The manager's terminal buffer, its running session's or the last one's: the project's, or the first open one's. */
      managerScreen(dir?: string): string;
      managerTermSize(): { cols: number; rows: number } | null;
      /** Selects `length` cells of the task's terminal from `column` of the row screenText gives its line, as a drag would. */
      select(taskId: string, column: number, row: number, length: number): void;
      /**
       * A cell of the task's terminal buffer, at the row screenText gives its line: its
       * foreground (`#rrggbb`, `default` or `palette n`), and whether xterm draws it bold and underlined.
       */
      cell(taskId: string, row: number, col: number): { fg: string; bold: boolean; underline: boolean } | null;
      /** The size a fit of the task's terminal would give now, with the renderer it has. */
      fitSize(taskId: string): { cols: number; rows: number } | null;
      /** The size the task's session was first spawned at. */
      firstSpawn(taskId: string): { cols: number; rows: number } | null;
      /** The bridge's spawn, recording each session's first size; terminals spawn through it. */
      spawn: MainframeApi['spawn'];
    };
  }
}

export {};
