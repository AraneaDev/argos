/**
 * What the management screen says after a failed action. The service names
 * only a few failures (see RequestCode); anything else stays generic, so no
 * error text from deeper code reaches the screen.
 */
export function failureNotice(error: Error, authenticated: boolean): string {
  const { message } = error;
  if (message === 'Cancelled' || message.startsWith('Request cancelled')) return 'Cancelled';
  if (message.startsWith('Review expired')) return 'Review expired · start again';
  if (message.startsWith('Password not accepted')) return 'Wrong password · try again';
  if (message.startsWith('Authentication busy')) return 'Busy · try again';
  if (message.includes('Stale')) return 'Changed elsewhere · review again';
  if (message.includes('audit')) return 'Audit unavailable · check storage';
  return authenticated ? 'Rejected · check fields, vault and access' : 'Sign-in failed · try again';
}
