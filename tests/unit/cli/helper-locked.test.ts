jest.mock('../../../src/service/lifecycle.js', () => ({
  connectLocal: jest.fn(async () => ({ close: jest.fn() })),
}));
jest.mock('../../../src/service/router.js', () => ({
  request: jest.fn(async () => {
    throw new Error(
      'Storage locked. Open argos tui for local unlock or restore a complete backup.'
    );
  }),
}));
import { PaneLocked, paneHelper } from '../../../src/cli/helper.js';
import { request } from '../../../src/service/router.js';

test.each([['changes'], ['overview']])(
  '%s reports a locked store as locked, not as a failure',
  async (op) => {
    await expect(paneHelper([op, '/tmp/home'])).rejects.toBeInstanceOf(PaneLocked);
  }
);

test('any other failure still fails', async () => {
  jest.mocked(request).mockRejectedValueOnce(new Error('Service operation failed'));
  await expect(paneHelper(['changes', '/tmp/home'])).rejects.toThrow('Service operation failed');
});
