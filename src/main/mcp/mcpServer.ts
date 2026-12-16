import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { localhostHostValidation, localhostOriginValidation, toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler, McpServer, type AuthInfo } from '@modelcontextprotocol/server';

const MCP_PATH = '/mcp';

/** Whose token a request carries: the manager's, or that of a task whose Trello card is `cardId`. */
export type McpScope = { kind: 'manager' } | { kind: 'task'; cardId: string };

const newToken = () => randomBytes(32).toString('hex');

/**
 * Serves MCP over Streamable HTTP on this machine only, for the manager session and the task sessions. Each request
 * gets a fresh server, which `register` fills with the tools of the request's scope. A request needs a token, as
 * `Authorization: Bearer <token>`: `token` is the manager's, `tokenFor` a task's, the same for the task all run. All are
 * made anew each run.
 */
export async function startMcpServer(
  register: (server: McpServer, scope: McpScope) => void,
): Promise<{ url: string; token: string; tokenFor(taskId: string, cardId: string): string; close(): Promise<void> }> {
  const token = newToken();
  const scopes = new Map<string, McpScope>([[token, { kind: 'manager' }]]);
  const taskTokens = new Map<string, string>();
  const scopeOf = (header: string): string | undefined => {
    const given = Buffer.from(header);
    for (const known of scopes.keys()) {
      const expected = Buffer.from(`Bearer ${known}`);
      if (given.length === expected.length && timingSafeEqual(given, expected)) return known;
    }
    return undefined;
  };
  const handler = createMcpHandler(({ authInfo }) => {
    const server = new McpServer({ name: 'mainframe', version: '1.0.0' });
    const scope = authInfo && scopes.get(authInfo.token);
    if (scope) register(server, scope);
    return server;
  });
  const serveMcp = toNodeHandler(handler);
  // The handler checks no token, Host or Origin: these keep out other local processes and, by Host,
  // a web page whose domain has been pointed at 127.0.0.1 (DNS rebinding).
  const validateHost = localhostHostValidation();
  const validateOrigin = localhostOriginValidation();

  const http = createServer((req, res) => {
    const known = scopeOf(req.headers.authorization ?? '');
    if (known === undefined) {
      res.writeHead(401).end();
    } else if (validateHost(req, res) && validateOrigin(req, res)) {
      // Handed to the factory as `authInfo`, which picks the request's tools by it.
      (req as { auth?: AuthInfo }).auth = { token: known, clientId: 'mainframe', scopes: [] };
      if (req.url?.split('?')[0] === MCP_PATH) void serveMcp(req, res);
      else res.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    http.once('error', reject);
    http.listen(0, '127.0.0.1', resolve);
  });

  const { address, port } = http.address() as AddressInfo;
  return {
    url: `http://${address}:${port}${MCP_PATH}`,
    token,
    tokenFor: (taskId, cardId) => {
      let made = taskTokens.get(taskId);
      if (made === undefined) {
        made = newToken();
        taskTokens.set(taskId, made);
      }
      scopes.set(made, { kind: 'task', cardId });
      return made;
    },
    close: async () => {
      await handler.close();
      await new Promise<void>((resolve) => {
        http.close(() => resolve());
        // A client's open connection would keep the port until it hangs up.
        http.closeAllConnections();
      });
    },
  };
}
