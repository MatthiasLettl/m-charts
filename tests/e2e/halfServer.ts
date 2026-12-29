import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

const createCells = (row: number) => `${row % 200_000},${row % 97},${['a', 'b'][row % 2]}`;

/** Serves a CSV file of 400,000 rows, whose second half waits for `sendRest`. */
export async function serveHalves(header = 'id,tip,place', create = createCells) {
  let sendRest = () => undefined as void;
  const [half, rest] = [0, 200_000].map((first) => Array.from({ length: 200_000 }, (_, row) => `${create(first + row)}\n`).join('')) as [string, string];
  const server = createServer(({ url }, response) => {
    const headers = { 'access-control-allow-origin': '*', 'cross-origin-resource-policy': 'cross-origin' };
    if (url === '/private.csv') response.writeHead(200).end('a,b\n1,2\n');
    else if (url !== '/my%20rides.csv') response.writeHead(404, headers).end();
    else {
      response.writeHead(200, { ...headers, 'content-length': header.length + 1 + half.length + rest.length });
      response.write(`${header}\n${half}`);
      sendRest = () => void response.end(rest);
    }
  });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  return {
    close() {
      server.closeAllConnections();
      server.close();
    },
    host: `127.0.0.1:${(server.address() as AddressInfo).port}`,
    sendRest: () => sendRest(),
  };
}
