import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

/** Serves a CSV file of 400,000 rows, whose second half waits for `sendRest`. */
export async function serveHalves() {
  let sendRest = () => undefined as void;
  const half = Array.from({ length: 200_000 }, (_, row) => `${row},${row % 97},${['a', 'b'][row % 2]}\n`).join('');
  const server = createServer(({ url }, response) => {
    const headers = { 'access-control-allow-origin': '*', 'cross-origin-resource-policy': 'cross-origin' };
    if (url === '/private.csv') response.writeHead(200).end('a,b\n1,2\n');
    else if (url !== '/my%20rides.csv') response.writeHead(404, headers).end();
    else {
      response.writeHead(200, { ...headers, 'content-length': 13 + 2 * half.length });
      response.write(`id,tip,place\n${half}`);
      sendRest = () => void response.end(half);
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
