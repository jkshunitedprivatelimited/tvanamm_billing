export function receiptPdfFilename(receiptNumber: string): string {
  const safeNumber = receiptNumber.replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  return `Receipt-${safeNumber || 'bill'}.pdf`;
}

/** Keep receipt blocks (especially an item and its add-ons) together. An
 * unusually tall block gets its own longer page instead of clipped text. */
export function receiptPdfPages(
  height: number,
  blockEnds: number[],
  maxHeight = 1050,
): { top: number; height: number }[] {
  const ends = [...new Set([...blockEnds, height])]
    .filter((end) => end > 0 && end <= height)
    .sort((a, b) => a - b);
  const pages: { top: number; height: number }[] = [];
  let top = 0;
  while (top < height) {
    const remaining = ends.filter((end) => end > top);
    const fitting = remaining.filter((end) => end - top <= maxHeight);
    const bottom = fitting.at(-1) ?? remaining[0] ?? height;
    pages.push({ top, height: bottom - top });
    top = bottom;
  }
  return pages;
}
