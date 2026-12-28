/** Makes `total` calls, at most `size` of them unanswered. Resolves once all are answered. */
export async function inWindow(
  total: number,
  size: number,
  call: (seq: number) => Promise<unknown>,
): Promise<void> {
  let next = 0;
  const lane = async (): Promise<void> => {
    while (next < total) {
      // oxlint-disable-next-line no-await-in-loop -- one unanswered call per lane
      await call(next++);
    }
  };
  await Promise.all(Array.from({ length: size }, lane));
}
