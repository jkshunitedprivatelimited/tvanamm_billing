import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import html2canvas from 'html2canvas';
import { PDFDocument } from 'pdf-lib';
import type { ReceiptSnapshot } from '@jksh/contracts';
import { ReceiptView } from '../receipt-view';
import { receiptPdfFilename, receiptPdfPages } from './receipt-pdf-layout';
import styles from './receipt-pdf.module.css';

/** Loaded only on demand. Render the same customer copy as the receipt preview
 * so Unicode names, rupee symbols and outlet visibility settings are preserved. */
export async function downloadReceiptPdf(receipt: ReceiptSnapshot, paperWidthMm: 58 | 80) {
  const host = document.createElement('div');
  host.className = styles.export ?? '';
  host.style.width = paperWidthMm === 58 ? '219px' : '302px';
  host.setAttribute('aria-hidden', 'true');
  document.body.appendChild(host);
  const root = createRoot(host);

  try {
    flushSync(() => root.render(<ReceiptView receipt={receipt} paperWidthMm={paperWidthMm} />));
    await document.fonts.ready;
    const element = host.firstElementChild as HTMLElement;
    const bounds = element.getBoundingClientRect();
    const height = Math.ceil(bounds.height);
    const blockEnds = Array.from(element.children)
      .slice(0, -1)
      .map((child) => Math.ceil(child.getBoundingClientRect().bottom - bounds.top));
    const pdf = await PDFDocument.create();
    pdf.setTitle(`Receipt ${receipt.receiptNumber}`);
    pdf.setCreator('T-VANAMM Billing');
    const pageWidth = (paperWidthMm * 72) / 25.4;
    const verticalMargin = 12;

    // Capture one page at a time to avoid oversized canvases on mobile devices.
    for (const section of receiptPdfPages(height, blockEnds)) {
      const canvas = await html2canvas(element, {
        backgroundColor: '#ffffff',
        scale: 3,
        logging: false,
        y: section.top,
        height: section.height,
      });
      const png = await pdf.embedPng(canvas.toDataURL('image/png'));
      const imageHeight = (canvas.height / canvas.width) * pageWidth;
      const page = pdf.addPage([pageWidth, imageHeight + verticalMargin * 2]);
      page.drawImage(png, { x: 0, y: verticalMargin, width: pageWidth, height: imageHeight });
      canvas.width = 0;
      canvas.height = 0;
    }

    const bytes = await pdf.save();
    const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'application/pdf' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = receiptPdfFilename(receipt.receiptNumber);
    document.body.appendChild(link);
    link.click();
    link.remove();
    // Keep the URL alive briefly so slower browsers can finish the download.
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } finally {
    root.unmount();
    host.remove();
  }
}
