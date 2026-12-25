import { createEarth } from './earth.ts';
import { createStars } from './galaxy.ts';
import { createHomes } from './homes.ts';
import type { LabReply, LabRequest } from './loadLabRows.ts';
import { createRides } from './rides.ts';
import { createSwarm } from './swarm.ts';

const scope = self as unknown as {
  onmessage: (event: MessageEvent<LabRequest>) => void;
  postMessage(message: LabReply, transfer?: Transferable[]): void;
};

scope.onmessage = ({ data: request }) => {
  const report = (share: number) => scope.postMessage({ share });
  const rows = createRows(request, report);
  scope.postMessage({ rows }, Object.values(rows).filter(ArrayBuffer.isView).map(({ buffer }) => buffer as ArrayBuffer));
};

function createRows(request: LabRequest, report: (share: number) => void) {
  switch (request.kind) {
    case 'earth': return createEarth(request.count, report);
    case 'homes': return createHomes(request.homes, request.steps, report);
    case 'rides': return createRides(request.count);
    case 'stars': return createStars(request.count, report);
    case 'swarm': return createSwarm(request.count, request.isDark, report);
  }
}
