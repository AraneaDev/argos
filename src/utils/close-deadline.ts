/** All stages of one shutdown share the same five-second budget. */
export function closeDeadline(): number {
  return performance.now() + 5000;
}

/** Bound only the driver call so its caller can still finish resource cleanup. */
export async function closeBy(deadline: number, pending: Promise<void>): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      pending,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(Error('Close timed out')),
          Math.max(0, deadline - performance.now())
        );
        timer.unref();
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
