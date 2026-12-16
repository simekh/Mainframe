/** The card tools of a task of a Trello card: all on its own card, so its agent may call them without asking. */
export const TASK_CARD_TOOLS = ['card_get', 'card_comment', 'card_update', 'card_check_item', 'card_add_checklist_item', 'board_lists', 'card_move'];

/** The manager's card tools that only read: its agent may call them without asking. */
export const MANAGER_CARD_READS = ['cards_list', 'card_get', 'board_lists'];

/** The manager's card tools that change the board: each asks the owner first, as start_task does. */
export const MANAGER_CARD_WRITES = ['card_create', 'card_update', 'card_move', 'card_comment', 'card_check_item', 'card_add_checklist_item', 'card_archive'];
