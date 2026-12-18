import { failureNotice } from '../../../src/terminal/notice.js';

test.each([
  ['Review expired. Start it again.', true, 'Review expired · start again'],
  ['Password not accepted.', true, 'Wrong password · try again'],
  ['Authentication busy. Try again.', true, 'Busy · try again'],
  ['Request cancelled. Outcome unknown.', true, 'Cancelled'],
  ['Cancelled', true, 'Cancelled'],
  ['Stale revision. Refresh the snapshot.', true, 'Changed elsewhere · review again'],
  [
    'Security audit unavailable. Check storage and permissions.',
    true,
    'Audit unavailable · check storage',
  ],
  ['Service operation failed', true, 'Rejected · check fields, vault and access'],
  ['Service operation failed', false, 'Sign-in failed · try again'],
  ['Password not accepted.', false, 'Wrong password · try again'],
])('%s (signed in: %s) reads %s', (message, authenticated, notice) => {
  expect(failureNotice(new Error(message), authenticated)).toBe(notice);
});
