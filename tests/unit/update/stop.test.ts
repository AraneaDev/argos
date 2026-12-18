import type { Session } from '../../../src/service/protocol.js';
import { stoppable } from '../../../src/service/stop.js';

const session = {} as Session;

test('never stops under a running call, and takes nothing new once it stops', async () => {
  let finish = () => {};
  const stop = jest.fn();
  const route = stoppable(
    (_session, op) =>
      op === 'tool' ? new Promise<void>((done) => (finish = done)) : Promise.resolve(op),
    stop
  );
  const call = route(session, 'tool', {});
  expect(await route(session, 'service.busy', null)).toBe(true);
  expect(await route(session, 'service.stop', null)).toBe(false);
  expect(await route(session, 'changes', null)).toBe('changes');
  finish();
  await call;
  expect(await route(session, 'service.busy', null)).toBe(false);
  expect(stop).not.toHaveBeenCalled();
  expect(await route(session, 'service.stop', null)).toBe(true);
  await expect(route(session, 'tool', {})).rejects.toThrow();
  await new Promise((done) => setTimeout(done, 80));
  expect(stop).toHaveBeenCalledTimes(1);
});

test('a failed call no longer counts', async () => {
  const route = stoppable(() => Promise.reject(Error('no')), jest.fn());
  await expect(route(session, 'tool', {})).rejects.toThrow('no');
  expect(await route(session, 'service.busy', null)).toBe(false);
});
