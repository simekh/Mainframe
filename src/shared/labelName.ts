import type { TrelloLabel } from './types';

/** What a Trello label goes by: its name, else its colour. Empty for one with neither, which can't be told apart and isn't shown. */
export const labelName = (label: TrelloLabel): string => label.name || label.color || '';
