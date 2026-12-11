import { describe, expect, it } from 'vitest';
import { receiptPdfFilename, receiptPdfPages } from './receipt-pdf-layout';

describe('receipt PDF layout', () => {
  it('uses a safe, recognizable receipt filename', () => {
    expect(receiptPdfFilename('TV/PUNE/2026-12/001')).toBe('Receipt-TV-PUNE-2026-12-001.pdf');
    expect(receiptPdfFilename('../../')).toBe('Receipt-bill.pdf');
  });

  it('keeps a short receipt on one page', () => {
    expect(receiptPdfPages(520, [100, 140, 260, 480])).toEqual([{ top: 0, height: 520 }]);
  });

  it('splits a long receipt between complete item blocks without losing pixels', () => {
    const pages = receiptPdfPages(2350, [200, 400, 800, 1100, 1500, 1800, 2100, 2300]);
    expect(pages).toEqual([
      { top: 0, height: 800 },
      { top: 800, height: 1000 },
      { top: 1800, height: 550 },
    ]);
    expect(pages.reduce((total, page) => total + page.height, 0)).toBe(2350);
  });

  it('keeps a tall wrapped item together and continues on the next page', () => {
    expect(receiptPdfPages(2000, [200, 1700, 1900])).toEqual([
      { top: 0, height: 200 },
      { top: 200, height: 1500 },
      { top: 1700, height: 300 },
    ]);
  });
});
