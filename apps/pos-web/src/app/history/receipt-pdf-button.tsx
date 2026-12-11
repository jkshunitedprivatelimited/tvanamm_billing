'use client';

import { useState } from 'react';
import { receiptSnapshotSchema } from '@jksh/contracts';
import { terminalPaperWidthMm } from '../terminal-prefs';

export function ReceiptPdfButton({
  billId,
  receiptNumber,
}: {
  billId: string;
  receiptNumber: string;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setSaving(true);
    setError(null);
    try {
      // Use the authorized receipt endpoint, including its outlet settings and
      // customer masking, instead of rebuilding a receipt from bill details.
      const response = await fetch(`/api/v1/bills/${billId}/receipt`, { cache: 'no-store' });
      if (!response.ok) {
        throw new Error(
          response.status === 401
            ? 'Please sign in again to save this receipt.'
            : 'Could not load this receipt. Please try again.',
        );
      }
      const receipt = receiptSnapshotSchema.parse(await response.json());
      const { downloadReceiptPdf } = await import('./receipt-pdf');
      await downloadReceiptPdf(receipt, terminalPaperWidthMm());
    } catch (cause) {
      setError(
        cause instanceof Error && cause.message.startsWith('Please sign in')
          ? cause.message
          : 'Could not save the PDF. Please try again.',
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <div>
      <button
        type="button"
        className="ghost"
        disabled={saving}
        aria-label={`Save ${receiptNumber} as PDF`}
        aria-busy={saving}
        onClick={() => void save()}
      >
        {saving ? 'Saving PDF…' : 'Save as PDF'}
      </button>
      {error ? (
        <p className="error" role="alert" style={{ margin: '6px 0 0' }}>
          {error}
        </p>
      ) : null}
    </div>
  );
}
