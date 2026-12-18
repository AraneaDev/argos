/** Use the full terminal with the same small margin on every screen. */
export function terminalLayout(columns: number) {
  const inset = columns >= 46 ? '  ' : '';
  const width = columns - 2 * inset.length;
  return { inset, width };
}
