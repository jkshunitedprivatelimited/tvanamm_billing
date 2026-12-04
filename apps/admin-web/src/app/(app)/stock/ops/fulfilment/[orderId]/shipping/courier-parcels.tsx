'use client';
import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { CourierBookingView } from '@jksh/stock';

export function CourierParcels({
  dispatches,
  enabled,
}: {
  dispatches: { id: string; number: string; status: string; booking: CourierBookingView | null }[];
  enabled: boolean;
}) {
  const router = useRouter();
  const busy = useRef(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  async function act(dispatchId: string, action: 'book' | 'refresh') {
    if (busy.current) return;
    if (
      action === 'book' &&
      !window.confirm(
        'Book this prepaid parcel using the saved pickup, receiver and packed measurements? Your courier account may be charged.',
      )
    )
      return;
    busy.current = true;
    setSaving(true);
    setMessage('');
    try {
      const response = await fetch(`/api/v1/stock/dispatches/${dispatchId}/courier`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const body = (await response.json()) as { message?: string };
      if (!response.ok) throw new Error(body.message ?? 'Courier action was not confirmed.');
      setMessage(
        action === 'book'
          ? 'Courier booking, pickup, label and manifest confirmed.'
          : 'Tracking refreshed.',
      );
      router.refresh();
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : 'Connection interrupted. Refresh before retrying.',
      );
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }
  return (
    <section className="card">
      <h2>Courier parcels</h2>
      {!enabled ? (
        <p>Courier booking awaits the business account and approved pickup and product setup.</p>
      ) : null}
      {!dispatches.length ? (
        <p>
          Prepare and dispatch the parcel from Outlet deliveries first. Each dispatch gets its own
          courier booking.
        </p>
      ) : null}
      <p>
        Review the saved packed measurements before each new parcel. Delivery tracking does not
        replace the outlet’s quantity check. Returns and damaged parcels require Central review
        before any stock or refund adjustment.
      </p>
      {dispatches.map((d) => (
        <div key={d.id} style={{ marginBottom: 16 }}>
          <h3>{d.number}</h3>
          <p>
            {d.booking?.trackingStatus ??
              (d.booking?.complete ? 'Pickup booked' : 'Booking not complete')}
          </p>
          {d.booking?.awb ? (
            <p>
              {d.booking.courier} · AWB {d.booking.awb}
            </p>
          ) : null}
          {d.booking?.needsReview ? (
            <p role="alert">
              Central review needed. Check the courier status before retrying or adjusting stock.
            </p>
          ) : null}
          <div className="row" style={{ gap: 12 }}>
            {!d.booking?.complete && d.status === 'dispatched' ? (
              <button disabled={!enabled || saving} onClick={() => void act(d.id, 'book')}>
                {d.booking ? 'Recover booking' : 'Book courier & pickup'}
              </button>
            ) : null}
            {d.booking?.awb ? (
              <button disabled={saving} onClick={() => void act(d.id, 'refresh')}>
                Refresh tracking
              </button>
            ) : null}
            {d.booking?.labelUrl ? (
              <a href={d.booking.labelUrl} target="_blank" rel="noreferrer">
                Shipping label
              </a>
            ) : null}
            {d.booking?.manifestUrl ? (
              <a href={d.booking.manifestUrl} target="_blank" rel="noreferrer">
                Pickup manifest
              </a>
            ) : null}
            {d.booking?.trackingUrl ? (
              <a href={d.booking.trackingUrl} target="_blank" rel="noreferrer">
                Track parcel
              </a>
            ) : null}
          </div>
        </div>
      ))}
      {message ? <p role="status">{message}</p> : null}
    </section>
  );
}
