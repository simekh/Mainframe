import { createHash } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

/** A card as a test writes it: its number, and its labels by name. */
export interface FakeCard {
  number: number;
  name: string;
  desc?: string;
  labels?: string[];
  checklists?: { name: string; items: { name: string; done: boolean }[] }[];
}

export interface FakeBoard {
  name: string;
  /** A label with no name is told apart by its colour. */
  labels?: { name: string; color: string | null }[];
  lists: { name: string; cards: FakeCard[] }[];
}

export interface FakeTrello {
  url: string;
  /** Every request, oldest first, as `METHOD path?query`. */
  requests: string[];
  /** Replaces the boards: what the next read sees. */
  set(state: FakeBoard[]): void;
  /** The next API request (not the sign-in's) answers `status` with `headers`, once. */
  respondNext(status: number, headers?: Record<string, string>): void;
  /** The next write sent with `method` is refused with `status` and `message`, once; every other request goes on. */
  refuseNext(method: 'POST' | 'PUT' | 'DELETE', status: number, message?: string): void;
  /** The next write waits, made and answered only once the returned function is called. */
  holdNext(): () => void;
  /** The numbers of a list's cards, in order, after the app's writes. */
  list(name: string): number[];
  /** A card as it is now, archived or not. */
  card(number: number): FakeCard & { comments: string[] };
  close(): Promise<void>;
}

const ACCESS_TOKEN = 'fake-access-token';
export const FAKE_USERNAME = 'ada';

/**
 * Trello's ids are 24 hex digits; the fake's come from the names, so a board, list, label or card keeps its id
 * across `set` and loses it with its name. A card's comes from its board and number, as Trello numbers per board.
 */
export const fakeId = (...names: (string | number)[]) => createHash('sha256').update(names.join('/')).digest('hex').slice(0, 24);

export const fakeCardId = (board: string, number: number) => fakeId(board, '#', number);

/** A card as the fake keeps it: what it was set to, changed by the app's writes. */
interface Kept {
  id: string;
  number: number;
  name: string;
  desc: string;
  labels: string[];
  closed: boolean;
  checklists: { id: string; name: string; items: { id: string; name: string; done: boolean }[] }[];
  /** The newest first. */
  comments: string[];
}
interface KeptBoard {
  name: string;
  labels: { name: string; color: string | null }[];
  lists: { name: string; cards: Kept[] }[];
}

/** A copy of a test's boards, so the app's writes change no other test's. */
const keep = (boards: FakeBoard[]): KeptBoard[] =>
  boards.map((b) => ({
    name: b.name,
    labels: b.labels ?? [],
    lists: b.lists.map((l) => ({
      name: l.name,
      cards: l.cards.map((c) => {
        const id = fakeCardId(b.name, c.number);
        return {
          id,
          number: c.number,
          name: c.name,
          desc: c.desc ?? '',
          labels: [...(c.labels ?? [])],
          closed: false,
          checklists: (c.checklists ?? []).map((list, j) => ({
            id: fakeId(id, 'checklist', j),
            name: list.name,
            items: list.items.map((item, k) => ({ id: fakeId(id, 'checklist', j, k), ...item })),
          })),
          comments: [],
        };
      }),
    })),
  }));

const running = new Set<FakeTrello>();

/** Closes every fake a test started, passed or failed: `test.afterEach(closeFakeTrellos)`. */
export async function closeFakeTrellos(): Promise<void> {
  await Promise.all([...running].map((fake) => fake.close()));
}

/**
 * A stand-in for Trello's sign-in and REST API on 127.0.0.1, at one address, for `MAINFRAME_E2E_TRELLO_URL`. The
 * sign-in signs in at once: `/authorize` sends the browser straight back to the app's loopback with a code.
 */
export async function startFakeTrello(state: FakeBoard[]): Promise<FakeTrello> {
  let boards = keep(state);
  let refuse: { method: string; status: number; message: string } | null = null;
  let held: Promise<void> | null = null;
  let made = 0;
  let next: { status: number; headers: Record<string, string> } | null = null;
  const requests: string[] = [];

  const json = (res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
    res.writeHead(status, { 'content-type': 'application/json', ...headers });
    res.end(JSON.stringify(body));
  };

  const labelsOf = (board: KeptBoard) =>
    board.labels.map((l) => ({ id: fakeId(board.name, 'label', l.name || (l.color ?? '')), name: l.name, color: l.color }));

  // Sent with every API answer: a budget well over the 30% that slows the polls.
  const RATE = { 'x-rate-limit-oauth2-client-id-remaining': '299', 'x-rate-limit-oauth2-client-id-max': '300' };

  /** A card as a read answers it, whatever fields were asked for. */
  const cardOf = (c: Kept, board: KeptBoard, list: KeptBoard['lists'][number]) => ({
    id: c.id,
    idBoard: fakeId(board.name),
    idList: fakeId(board.name, 'list', list.name),
    closed: c.closed,
    idShort: c.number,
    name: c.name,
    desc: c.desc,
    labels: c.labels.map((name) => labelsOf(board).find((l) => (l.name || l.color) === name)!),
    pos: (list.cards.indexOf(c) + 1) * 1024,
    shortUrl: `https://trello.example/c/${c.id.slice(0, 8)}`,
    checklists: c.checklists.map((checklist, j) => ({
      id: checklist.id,
      name: checklist.name,
      pos: (j + 1) * 1024,
      checkItems: checklist.items.map((item, k) => ({
        id: item.id,
        name: item.name,
        state: item.done ? 'complete' : 'incomplete',
        pos: (k + 1) * 1024,
      })),
    })),
    actions: c.comments.map((text, i) => ({
      id: fakeId(c.id, 'comment', c.comments.length - i),
      date: new Date(Date.UTC(2026, 0, 1, 0, c.comments.length - i)).toISOString(),
      data: { text },
      memberCreator: { fullName: 'Ada Example', username: FAKE_USERNAME },
    })),
    attachments: [],
  });

  /** Where the card is, by its id or number, archived or not. */
  function find(is: (c: Kept) => boolean) {
    for (const board of boards) {
      for (const list of board.lists) {
        const card = list.cards.find(is);
        if (card) return { board, list, card };
      }
    }
    return null;
  }

  /** Puts a card in a list at `pos`, as Trello takes it: top, bottom, or a number between its neighbours'. */
  function place(card: Kept, list: KeptBoard['lists'][number], pos: unknown): void {
    const at = list.cards.filter((c, i) => c !== card && (pos === 'bottom' || (typeof pos === 'number' && (i + 1) * 1024 < pos))).length;
    for (const l of boards.flatMap((b) => b.lists)) l.cards = l.cards.filter((c) => c !== card);
    list.cards.splice(at, 0, card);
  }

  /** Makes the write, and answers as Trello does, or null for a path or a card it doesn't have. */
  function write(method: string, path: string, body: Record<string, unknown>): unknown {
    const [, , kind, id, part, partId] = path.split('/');
    const listOf = (listId: unknown) =>
      boards.flatMap((b) => b.lists.map((list) => ({ board: b, list }))).find((l) => fakeId(l.board.name, 'list', l.list.name) === listId);
    if (method === 'POST' && kind === 'cards' && !id) {
      const to = listOf(body.idList);
      if (!to) return null;
      const number = Math.max(0, ...to.board.lists.flatMap((l) => l.cards.map((c) => c.number))) + 1;
      const card: Kept = {
        id: fakeCardId(to.board.name, number), number, name: String(body.name), desc: String(body.desc ?? ''), labels: [], closed: false, checklists: [], comments: [],
      };
      place(card, to.list, body.pos);
      return cardOf(card, to.board, to.list);
    }
    if (method === 'POST' && kind === 'checklists' && part === 'checkItems') {
      const checklist = boards.flatMap((b) => b.lists.flatMap((l) => l.cards.flatMap((c) => c.checklists))).find((c) => c.id === id);
      checklist?.items.push({ id: fakeId('made', ++made), name: String(body.name), done: false });
      return checklist ? {} : null;
    }
    const at = find((c) => c.id === id);
    if (kind !== 'cards' || !at) return null;
    const { board, card } = at;
    if (method === 'PUT' && !part) {
      if (typeof body.name === 'string') card.name = body.name;
      if (typeof body.desc === 'string') card.desc = body.desc;
      if (typeof body.closed === 'boolean') card.closed = body.closed;
      const to = body.idList === undefined ? at : listOf(body.idList);
      if (!to) return null;
      if (body.pos !== undefined) place(card, to.list, body.pos);
      return {};
    }
    const label = labelsOf(board).find((l) => l.id === (partId ?? body.value));
    const item = card.checklists.flatMap((c) => c.items).find((i) => i.id === partId);
    switch (`${method} ${part}${partId ? '/' : ''}`) {
      case 'POST idLabels':
        card.labels = [...new Set([...card.labels, label!.name || label!.color!])];
        return {};
      case 'DELETE idLabels/':
        card.labels = card.labels.filter((name) => name !== (label!.name || label!.color));
        return {};
      case 'POST checklists':
        card.checklists.push({ id: fakeId('made', ++made), name: String(body.name), items: [] });
        return {};
      case 'PUT checkItem/':
        if (!item) return null;
        if (typeof body.name === 'string') item.name = body.name;
        if (body.state !== undefined) item.done = body.state === 'complete';
        return {};
      case 'DELETE checkItem/':
        for (const checklist of card.checklists) checklist.items = checklist.items.filter((i) => i !== item);
        return {};
      case 'POST actions/':
        card.comments.unshift(String(body.text));
        return {};
      default:
        return null;
    }
  }

  /** The API's answer to a read, or null for a path it doesn't have. */
  function api(path: string): unknown {
    const card = /^\/1\/cards\/([^/]+)$/.exec(path);
    if (card) {
      const at = find((c) => c.id === card[1]);
      return at && cardOf(at.card, at.board, at.list);
    }
    if (path === '/1/members/me') return { id: fakeId('member'), username: FAKE_USERNAME, fullName: 'Ada Example' };
    if (path === '/1/members/me/boards') {
      return boards.map((b) => ({ id: fakeId(b.name), name: b.name, url: `https://trello.example/b/${fakeId(b.name).slice(0, 8)}` }));
    }
    const onBoard = /^\/1\/boards\/([^/]+)\/(lists|labels)$/.exec(path);
    if (onBoard) {
      const board = boards.find((b) => fakeId(b.name) === onBoard[1]);
      if (!board) return null;
      if (onBoard[2] === 'labels') return labelsOf(board);
      return board.lists.map((l, i) => ({ id: fakeId(board.name, 'list', l.name), name: l.name, pos: (i + 1) * 1024 }));
    }
    const cardsOf = /^\/1\/lists\/([^/]+)\/cards$/.exec(path);
    if (cardsOf) {
      for (const board of boards) {
        const list = board.lists.find((l) => fakeId(board.name, 'list', l.name) === cardsOf[1]);
        if (!list) continue;
        const cards = list.cards.filter((c) => !c.closed).map((c) => cardOf(c, board, list));
        // Out of order, as Trello doesn't promise one: the app sorts by pos.
        return cards.reverse();
      }
    }
    return null;
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    requests.push(`${req.method} ${url.pathname}${url.search}`);

    if (req.method === 'GET' && url.pathname === '/authorize') {
      const back = new URL(url.searchParams.get('redirect_uri') ?? '');
      back.search = new URLSearchParams({ code: 'fake', state: url.searchParams.get('state') ?? '' }).toString();
      res.writeHead(302, { location: back.toString() }).end();
      return;
    }
    if (req.method === 'POST' && url.pathname === '/oauth/token') {
      // The body is read, so the connection is free for the next request.
      req.resume();
      req.on('end', () => json(res, 200, { access_token: ACCESS_TOKEN, refresh_token: 'fake-refresh-token', expires_in: 3600 }));
      return;
    }
    if (!url.pathname.startsWith('/1/')) {
      res.writeHead(404).end();
      return;
    }
    if (next) {
      const { status, headers } = next;
      next = null;
      json(res, status, { message: `answered ${status} by the test` }, headers);
      return;
    }
    if (req.headers.authorization !== `Bearer ${ACCESS_TOKEN}`) {
      json(res, 401, { message: 'invalid token' });
      return;
    }
    const answer = (body: unknown) => (body === null ? json(res, 404, { message: 'not found' }, RATE) : json(res, 200, body, RATE));
    if (req.method === 'GET') {
      answer(api(url.pathname));
      return;
    }
    let sent = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => (sent += chunk));
    req.on('end', async () => {
      const wait = held;
      held = null;
      await wait;
      const refused = refuse;
      if (refused && refused.method === req.method) {
        refuse = null;
        json(res, refused.status, { message: refused.message }, RATE);
        return;
      }
      answer(write(req.method!, url.pathname, sent ? (JSON.parse(sent) as Record<string, unknown>) : {}));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const fake: FakeTrello = {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    set: (state) => void (boards = keep(state)),
    respondNext: (status, headers = {}) => void (next = { status, headers }),
    refuseNext: (method, status, message = `answered ${status} by the test`) => void (refuse = { method, status, message }),
    holdNext: () => {
      let release!: () => void;
      held = new Promise((resolve) => (release = resolve));
      return release;
    },
    list: (name) => boards.flatMap((b) => b.lists).find((l) => l.name === name)!.cards.filter((c) => !c.closed).map((c) => c.number),
    card: (number) => find((c) => c.number === number)!.card,
    close: () => {
      running.delete(fake);
      // The app's keep-alive sockets would hold close() open.
      server.closeAllConnections();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
  running.add(fake);
  return fake;
}
