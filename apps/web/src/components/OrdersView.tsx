import React, { useEffect, useState } from 'react';
import { CheckCircle2, Clock, Package, XCircle } from 'lucide-react';
import { api, ApiClientError } from '../api';
import type { OrderDetail, OrderStatus } from '../types';

const STAGES: Array<{ key: OrderStatus; label: string }> = [
  { key: 'PLACED', label: 'Placed' },
  { key: 'ACCEPTED', label: 'Accepted' },
  { key: 'PREPARING', label: 'Preparing' },
  { key: 'OUT_FOR_DELIVERY', label: 'Out for delivery' },
  { key: 'DELIVERED', label: 'Delivered' },
];

export const OrderStatusStepper: React.FC<{ order: OrderDetail }> = ({ order }) => {
  if (order.status === 'CANCELLED') {
    return (
      <div className="chip chip-danger" style={{ borderRadius: 8, padding: '8px 12px' }}>
        <XCircle size={16} /> Order Cancelled
      </div>
    );
  }

  const activeIdx = STAGES.findIndex((s) => s.key === order.status);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }} aria-live="polite">
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(5, 1fr)',
          gap: 6,
        }}
      >
        {STAGES.map((stage, idx) => {
          const done = idx < activeIdx || order.status === 'DELIVERED';
          const current = idx === activeIdx && order.status !== 'DELIVERED';
          return (
            <div
              key={stage.key}
              style={{
                padding: '8px 6px',
                borderRadius: 8,
                textAlign: 'center',
                border: '1px solid',
                borderColor: current
                  ? 'var(--color-primary)'
                  : done
                  ? 'var(--color-success)'
                  : 'var(--color-border)',
                backgroundColor: current
                  ? 'var(--color-warning-bg)'
                  : done
                  ? 'var(--color-success-bg)'
                  : 'var(--color-bg)',
                fontSize: 12,
                fontWeight: current || done ? 600 : 400,
              }}
            >
              <div>{done ? '✓ ' : current ? '● ' : ''}{stage.label}</div>
            </div>
          );
        })}
      </div>
      <div className="text-small tabular-nums" style={{ color: 'var(--color-text-muted)' }}>
        {order.status === 'DELIVERED'
          ? 'Delivered!'
          : `Estimated remaining time: ~${order.remaining_minutes} min (${order.progress_percent}%)`}
      </div>
    </div>
  );
};

export const OrdersView: React.FC<{
  orders: OrderDetail[];
  loading: boolean;
  onRefresh: () => void;
  onOrderUpdated: (updated: OrderDetail) => void;
  onError: (msg: string) => void;
  onSuccess: (msg: string) => void;
}> = ({ orders, loading, onOrderUpdated, onError, onSuccess }) => {
  const [cancellingId, setCancellingId] = useState<string | null>(null);

  // Subscribe to live SSE updates for the latest active order
  const activeOrder = orders.find(
    (o) => o.status !== 'DELIVERED' && o.status !== 'CANCELLED'
  );

  useEffect(() => {
    if (!activeOrder) return;
    const es = new EventSource(`/api/orders/${encodeURIComponent(activeOrder.order_id)}/events`, {
      withCredentials: true,
    });
    es.onmessage = (ev) => {
      try {
        const updated = JSON.parse(ev.data) as OrderDetail;
        onOrderUpdated(updated);
      } catch {
        // ignore parse error
      }
    };
    return () => {
      es.close();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeOrder?.order_id]);

  const handleCancel = async (orderId: string) => {
    setCancellingId(orderId);
    try {
      await api.cancelOrder(orderId);
      const updated = await api.trackOrder(orderId);
      onOrderUpdated(updated.order);
      onSuccess('Order cancelled.');
    } catch (err) {
      onError(err instanceof ApiClientError ? err.message : 'Could not cancel order.');
    } finally {
      setCancellingId(null);
    }
  };

  return (
    <div style={{ flex: 1, overflowY: 'auto', padding: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
        <h2 className="text-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Package size={22} /> Orders & Live Tracking
        </h2>
      </div>

      {loading ? (
        <div style={{ display: 'grid', gap: 12 }}>
          {[1, 2].map((n) => (
            <div key={n} className="skeleton" style={{ height: 140 }} />
          ))}
        </div>
      ) : orders.length === 0 ? (
        <div className="card" style={{ textAlign: 'center', color: 'var(--color-text-muted)', padding: 32 }}>
          No orders yet. Ask Genie to build your first meal!
        </div>
      ) : (
        <div style={{ display: 'grid', gap: 16 }}>
          {orders.map((o) => {
            const canCancel = o.status === 'PLACED' || o.status === 'ACCEPTED';
            return (
              <div key={o.order_id} className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                  <div>
                    <h3 className="text-heading">{o.restaurant_name}</h3>
                    <div className="text-caption tabular-nums" style={{ color: 'var(--color-text-muted)' }}>
                      Order #{o.order_id.slice(0, 8)} • Placed {new Date(o.placed_at).toLocaleTimeString()}
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span className="text-heading tabular-nums">₹{o.total_inr}</span>
                    {o.status === 'DELIVERED' ? (
                      <CheckCircle2 size={18} style={{ color: 'var(--color-success)' }} />
                    ) : o.status !== 'CANCELLED' ? (
                      <Clock size={18} style={{ color: 'var(--color-primary)' }} />
                    ) : null}
                  </div>
                </div>

                <ul style={{ margin: 0, paddingLeft: 18, fontSize: 14 }}>
                  {o.items.map((it) => (
                    <li key={it.dish_id} className="tabular-nums">
                      {it.quantity} × {it.name} (₹{it.unit_price_inr})
                    </li>
                  ))}
                </ul>

                <OrderStatusStepper order={o} />

                {canCancel && (
                  <div>
                    <button
                      type="button"
                      className="btn btn-danger"
                      disabled={cancellingId === o.order_id}
                      onClick={() => void handleCancel(o.order_id)}
                    >
                      {cancellingId === o.order_id ? 'Cancelling...' : 'Cancel Order'}
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
