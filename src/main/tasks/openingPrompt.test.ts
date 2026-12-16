import { it, expect } from 'vitest';
import { cardBrief, openingPrompt } from './openingPrompt';

const tail =
  "Mainframe started you in this task's own worktree, on branch worktree-fix-login, so don't call EnterWorktree. " +
  'From inside a worktree, Claude Code refuses git commands aimed at the main checkout: when you need the main ' +
  'checkout, for example to merge, call ExitWorktree with action "keep" first.';

const brief = "This task is your brief: read it, plan, then start. Follow this repo's CLAUDE.md, and ask me when you need me.\n\n";
const t = {
  title: 'Fix login',
  branch: 'worktree-fix-login',
  noQuestions: false,
  agent: 'claude' as const,
  projectDir: '/p',
  worktreePath: '/p/.claude/worktrees/fix-login',
};

it('gives the brief, the description and the worktree note', () => {
  expect(openingPrompt({ ...t, description: 'The button does nothing.\nOnly on iOS.' })).toBe(
    brief + 'Task: Fix login\n\nThe button does nothing.\nOnly on iOS.\n\n' + tail,
  );
});

it('a continuing prompt says the earlier conversation is gone', () => {
  expect(openingPrompt({ ...t, description: 'Only on iOS.', continuing: true })).toBe(
    brief +
      'Task: Fix login\n\n' +
      'This continues an earlier task of the same name. Its conversation is gone; any of its work that was merged is in the default branch.\n\n' +
      'Only on iOS.\n\n' +
      tail,
  );
});

it('names the attached files and their folder, after the description', () => {
  const attachments = { dir: '/data/tasks/1/brief/files', names: ['shot.png', 'crash.log'] };
  const prompt = openingPrompt({ ...t, description: 'Only on iOS.', attachments });
  expect(prompt).toContain('/data/tasks/1/brief/files: shot.png, crash.log.');
  expect(prompt.indexOf('shot.png')).toBeGreaterThan(prompt.indexOf('Only on iOS.'));
});

it('leaves out an empty description', () => {
  expect(openingPrompt({ ...t, description: '  \n' })).toBe(brief + 'Task: Fix login\n\n' + tail);
});

it("a card's prompt names it, asks the session to read the live card first and mark it in progress, and puts the owner's words after it", () => {
  const card = { sourceKind: 'Tracker', number: '#128', url: 'https://tracker.example/c/128', labels: ['UI', 'Backend'] };
  expect(openingPrompt({ ...t, description: 'web only', card })).toBe(
    brief +
      'Task: #128 Fix login\n\n' +
      "This task is a card on the owner's to-do list in Tracker, labelled UI, Backend: https://tracker.example/c/128\n\n" +
      'Before you plan, read the live card with your Tracker connector: it is your brief, and it may have changed since Mainframe last synced it. ' +
      "If you can't read it, ask me. Then mark the card as in progress the way this repo's CLAUDE.md says, or else by moving it to its board's " +
      'in-progress list or status, if it has one.\n\n' +
      'From the owner: web only\n\n' +
      tail,
  );
});

it('a card without a number, a URL or labels reads cleanly', () => {
  const card = { sourceKind: 'Tracker', number: null, url: null, labels: [] };
  const prompt = openingPrompt({ ...t, description: '', card });
  expect(prompt).toContain('\n\nTask: Fix login\n\n');
  expect(prompt).toContain("\n\nThis task is a card on the owner's to-do list in Tracker.\n\n");
  expect(prompt).not.toContain('From the owner');
  expect(prompt.endsWith('\n\n' + tail)).toBe(true);
});

const FILE = 'D:\\data\\tasks\\t1\\brief\\description.md';

it("with a description file, the prompt points at it in the description's place and holds none of the description", () => {
  const prompt = openingPrompt({ ...t, description: 'The button does nothing.', descriptionFile: FILE });
  expect(prompt).toBe(
    brief +
      'Task: Fix login\n\n' +
      `This task's description is in ${FILE}: it is too long to pass on the command line. Read that file before you plan.\n\n` +
      tail,
  );
  expect(prompt).not.toContain('The button does nothing.');
});

it("with a description file and a card, the file is called the owner's note", () => {
  const card = { sourceKind: 'Tracker', number: null, url: null, labels: [] };
  const prompt = openingPrompt({ ...t, description: 'web only', descriptionFile: FILE, card });
  expect(prompt).toContain(
    `\n\nThe owner's note on this task is in ${FILE}: it is too long to pass on the command line. Read that file before you plan.\n\n`,
  );
  expect(prompt).not.toContain('web only');
  expect(prompt).not.toContain('From the owner');
});

const READ_CARD = { sourceKind: 'Trello', number: '#30', url: 'https://trello.com/c/30', labels: ['UI'] };
const CARD_TEXT = 'Show the list.\n\nChecklist: Steps\n- [x] Read it\n- [ ] Show it';

it("a card Mainframe read itself carries its text as the brief, then the owner's words, and asks for no connector", () => {
  expect(openingPrompt({ ...t, description: 'web only', card: READ_CARD, cardText: CARD_TEXT })).toBe(
    brief +
      'Task: #30 Fix login\n\n' +
      "This task is a card on the owner's to-do list in Trello, labelled UI: https://trello.com/c/30\n\n" +
      'Here is the card as Mainframe read it from Trello when the task started; it is your brief. ' +
      'If you have a Trello connector, you may read the live card for later changes. ' +
      "Then mark the card as in progress the way this repo's CLAUDE.md says, if it says how.\n\n" +
      CARD_TEXT + '\n\n' +
      'From the owner: web only\n\n' +
      tail,
  );
});

it('a card Mainframe moved itself is said to be in progress, rather than asked for', () => {
  const prompt = openingPrompt({ ...t, description: '', card: { ...READ_CARD, inProgress: true }, cardText: CARD_TEXT });
  expect(prompt).toContain('for later changes. Mainframe has moved the card to the in-progress list.\n\n' + CARD_TEXT);
  expect(prompt).not.toContain('mark the card as in progress');
});

it.each([false, true])("with Mainframe's card tools, a card Mainframe read points at them, names no connector, and asks them for in progress unless it moved the card (moved %s)", (inProgress) => {
  const prompt = openingPrompt({ ...t, description: '', card: { ...READ_CARD, inProgress }, cardText: CARD_TEXT, cardTools: true });
  expect(prompt).toContain(
    'Here is the card as Mainframe read it from Trello when the task started; it is your brief. ' +
      "Mainframe's card tools (mainframe) read and update this card; card_get reads it as it is now. Use them as set out in this repo's CLAUDE.md. " +
      (inProgress
        ? 'Mainframe has moved the card to the in-progress list.'
        : "If marking the card as in progress is part of this repo's CLAUDE.md, do it with those tools.") +
      '\n\n' + CARD_TEXT,
  );
  expect(prompt).not.toContain('connector');
});

it("a card Mainframe read with no text says it has no description, and has no owner's words when there are none", () => {
  const prompt = openingPrompt({ ...t, description: ' ', card: READ_CARD, cardText: '' });
  expect(prompt).toContain('if it says how.\n\nThe card has no description.\n\n' + tail);
  expect(prompt).not.toContain('From the owner');
  expect(prompt).not.toContain('read the live card with your');
  expect(prompt).not.toContain("If you can't read it, ask me");
});

it("with a description file, a card Mainframe read points at the file for its text and any note from the owner", () => {
  const prompt = openingPrompt({ ...t, description: 'web only', card: READ_CARD, cardText: CARD_TEXT, descriptionFile: FILE });
  expect(prompt).toContain(
    `if it says how.\n\nThe card's text, and any note from the owner, is in ${FILE}: it is too long to pass on the command line. Read that file before you plan.\n\n` + tail,
  );
  expect(prompt).not.toContain('Show the list.');
  expect(prompt).not.toContain('web only');
});

it("cardBrief gives the card's text, or the line for none, then the owner's words", () => {
  expect(cardBrief(CARD_TEXT, ' web only\n')).toBe(CARD_TEXT + '\n\nFrom the owner: web only');
  expect(cardBrief(' \n', '')).toBe('The card has no description.');
});

it('with no description, a description file is not mentioned', () => {
  expect(openingPrompt({ ...t, description: ' ', descriptionFile: FILE })).toBe(brief + 'Task: Fix login\n\n' + tail);
});

it('passes on no-questions mode', () => {
  expect(openingPrompt({ ...t, description: '', noQuestions: true })).toBe(
    brief + 'Task: Fix login\n\n' + tail + '\n\n' +
      "No questions on this task: don't ask me clarifying questions; make reasonable choices and note them. " +
      "When the work is done and reviewed as this repo's CLAUDE.md requires, finish the branch without asking me, even where your workflow would ask how: " +
      'merge it, unless this CLAUDE.md integrates work another way, such as a pull request.',
  );
});

it('an OpenCode prompt names AGENTS.md and the main checkout, and no Claude Code worktree tools', () => {
  const card = { sourceKind: 'Tracker', number: '#1', url: null, labels: [] };
  const prompt = openingPrompt({ ...t, agent: 'opencode', description: 'x', card, noQuestions: true });
  expect(prompt).toContain(
    "Mainframe started you in this task's own worktree, /p/.claude/worktrees/fix-login, on branch worktree-fix-login. " +
      'The main checkout is /p: when you need it, for example to merge, run git there with git -C /p.',
  );
  expect(prompt).toContain("Follow this repo's instructions (its AGENTS.md, or its CLAUDE.md when it has no AGENTS.md), and ask me");
  expect(prompt).toContain('as those instructions require');
  expect(prompt).toContain('unless those instructions integrate work another way');
  expect(prompt).toContain('the way those instructions say');
  expect(prompt).not.toContain('CLAUDE.md,');
  expect(prompt.match(/CLAUDE\.md/g)).toHaveLength(1);
  expect(prompt).not.toContain('EnterWorktree');
  expect(prompt).not.toContain('ExitWorktree');
});

it("a Codex prompt names its Mainframe worktree and this repo's instructions", () => {
  const prompt = openingPrompt({ ...t, agent: 'codex', branch: 'worktree-s', worktreePath: '/p/.mainframe/worktrees/s', description: 'x' });
  expect(prompt).toContain("Mainframe started you in this task's own worktree, /p/.mainframe/worktrees/s, on branch worktree-s.");
  expect(prompt).toContain("this repo's instructions (its AGENTS.md, or its CLAUDE.md when it has no AGENTS.md)");
  expect(prompt).not.toContain('EnterWorktree');
});
