import React, { useEffect, useState } from 'react';
import { AlertTriangle, Clock, Minus, Plus, ShoppingBag, Trash2, Users } from 'lucide-react';
import type { CartView, GroupInfo, OrderPreview } from '../types';
import { DietBadge } from './DietBadge';

export const CartPanel: React.FC<{
  cart: CartView | null;
  preview: OrderPreview | null;
  group: GroupInfo | null;
  busy: boolean;
  onUpdateQty: (dishId: string, qty: number) => void;
  onClearCart: () => void;
  onShareCart: () => void;
  onPreviewOrder: () => void;
  onConfirmOrder: (confirmationId: string) => void;
  onCancelPreview: () => void;
}> = ({
  cart,
  preview,
  group,
  busy,
  onUpdateQty,
  onClearCart,
  onShareCart,
  onPreviewOrder,
  onConfirmOrder,
  onCancelPreview,
}) => {
  const [secondsLeft, setSecondsLeft] = useState<number>(0);
  const [announcement, setAnnouncement] = useState<string>('');

  useEffect(() => {
    if (!preview?.expires_at) {
      setSecondsLeft(0);
      return;
    }
    const update = () => {
      const diff = Math.max(0, Math.floor((new Date(preview.expires_at).getTime() - Date.now()) / 1000));
      setSecondsLeft(diff);
      if (diff === 120) setAnnouncement('Order confirmation expires in 2 minutes.');
      if (diff === 60) setAnnouncement('Order confirmation expires in 1 minute.');
      if (diff === 30) setAnnouncement('Order confirmation expires in 30 seconds.');
      if (diff === 0) setAnnouncement('Order preview has expired. Please preview again.');
    };
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [preview?.expires_at]);

  const items = cart?.items ?? [];
  const totalInr = cart?.total_inr ?? 0;
  const budgetInr = cart?.budget_inr ?? 500;
  const overBudget = totalInr > budgetInr;
  const budgetPercent = Math.min(100, Math.round((totalInr / Math.max(1, budgetInr)) * 100));

  const formatTimer = (secs: number) => {
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <h2 className="text-heading" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <ShoppingBag size={18} />
          Live Cart
        </h2>
        {items.length > 0 && (
          <button
            type="button"
            className="btn btn-secondary"
            style={{ minHeight: 36, padding: '0 10px', fontSize: 12 }}
            onClick={onClearCart}
            disabled={busy}
            aria-label="Clear cart"
          >
            <Trash2 size={14} /> Clear
          </button>
        )}
      </div>

      {/* Budget meter */}
      <div className="card" style={{ padding: 12 }}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: 6,
          }}
        >
          <span className="text-small" style={{ color: 'var(--color-text-muted)' }}>
            Budget meter
          </span>
          <span
            className="text-small tabular-nums"
            style={{
              fontWeight: 600,
              color: overBudget ? 'var(--color-danger)' : 'var(--color-text)',
            }}
          >
            ₹{totalInr} / ₹{budgetInr}
          </span>
        </div>
        <div
          style={{
            height: 8,
            borderRadius: 999,
            backgroundColor: 'var(--color-border)',
            overflow: 'hidden',
          }}
        >
          <div
            style={{
              height: '100%',
              width: `${budgetPercent}%`,
              backgroundColor: overBudget ? 'var(--color-danger)' : 'var(--color-primary)',
              transition: 'width 180ms ease-out',
            }}
          />
        </div>
        {overBudget && (
          <p
            className="text-caption"
            style={{ color: 'var(--color-danger)', margin: '6px 0 0 0' }}
          >
            This comes to ₹{totalInr}, above your ₹{budgetInr} budget.
          </p>
        )}
      </div>

      {/* Empty cart */}
      {items.length === 0 ? (
        <div
          className="card"
          style={{ textAlign: 'center', color: 'var(--color-text-muted)', padding: '24px 16px' }}
        >
          <p className="text-small" style={{ margin: 0 }}>
            Your cart is empty. Ask Genie for something.
          </p>
        </div>
      ) : (
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {cart?.restaurant && (
            <div style={{ borderBottom: '1px solid var(--color-border)', paddingBottom: 8 }}>
              <div style={{ fontWeight: 600 }}>{cart.restaurant.name}</div>
              <div
                className="text-caption"
                style={{ color: 'var(--color-text-muted)', display: 'flex', gap: 8, marginTop: 2 }}
              >
                {cart.eta_minutes !== null && (
                  <span className="tabular-nums">~{cart.eta_minutes} min ETA</span>
                )}
                <span>•</span>
                <span>{cart.restaurant.is_open ? 'Open now' : 'Closed'}</span>
              </div>
            </div>
          )}

          {items.map((item) => (
            <div
              key={item.dish_id}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
              }}
            >
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <DietBadge
                    veg={item.veg}
                    containsEgg={item.contains_egg}
                    jainFriendly={item.jain_friendly}
                  />
                  <span style={{ fontWeight: 500, fontSize: 14 }}>{item.name}</span>
                </div>
                <div className="text-caption tabular-nums" style={{ color: 'var(--color-text-muted)', marginTop: 2 }}>
                  ₹{item.unit_price_inr} × {item.quantity} = ₹{item.line_total_inr}
                  {group?.added_by[item.dish_id] && ` • with ${group.added_by[item.dish_id]}`}
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <button
                  type="button"
                  className="btn btn-secondary btn-icon"
                  style={{ minWidth: 36, minHeight: 36, padding: 0 }}
                  onClick={() => onUpdateQty(item.dish_id, item.quantity - 1)}
                  disabled={busy}
                  aria-label={`Decrease quantity of ${item.name}`}
                >
                  <Minus size={14} />
                </button>
                <span className="tabular-nums" style={{ minWidth: 24, textAlign: 'center', fontWeight: 600 }}>
                  {item.quantity}
                </span>
                <button
                  type="button"
                  className="btn btn-secondary btn-icon"
                  style={{ minWidth: 36, minHeight: 36, padding: 0 }}
                  onClick={() => onUpdateQty(item.dish_id, item.quantity + 1)}
                  disabled={busy}
                  aria-label={`Increase quantity of ${item.name}`}
                >
                  <Plus size={14} />
                </button>
              </div>
            </div>
          ))}

          {cart?.warnings && cart.warnings.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {cart.warnings.map((w, idx) => (
                <div
                  key={idx}
                  className="chip chip-warning"
                  style={{ borderRadius: 8, padding: '8px 10px', width: '100%' }}
                >
                  <AlertTriangle size={14} />
                  <span>{w}</span>
                </div>
              ))}
            </div>
          )}

          <div
            style={{
              borderTop: '1px solid var(--color-border)',
              paddingTop: 10,
              display: 'flex',
              justifyContent: 'space-between',
              fontWeight: 700,
            }}
          >
            <span>Total</span>
            <span className="tabular-nums">₹{totalInr}</span>
          </div>

          {group ? (
            <label className="text-caption" style={{ color: 'var(--color-text-muted)' }}>
              Group link: friends can add dishes, only you can order
              <input
                className="input"
                style={{ marginTop: 4 }}
                readOnly
                value={`${window.location.origin}/?group=${group.code}`}
                onFocus={(e) => e.target.select()}
              />
            </label>
          ) : (
            <button type="button" className="btn btn-secondary" onClick={onShareCart} disabled={busy}>
              <Users size={16} /> Order with friends
            </button>
          )}

          {!preview && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={onPreviewOrder}
              disabled={busy}
            >
              Preview Order
            </button>
          )}
        </div>
      )}

      {/* Order Preview & Confirm Gate */}
      {preview && (
        <div
          className="card"
          style={{
            borderColor: preview.requires_second_confirmation ? 'var(--color-warning)' : 'var(--color-primary)',
            borderWidth: 2,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <h3 className="text-heading">
              {preview.stage === 2 ? 'Second Confirmation' : 'Order Preview'}
            </h3>
            <span
              className={`chip tabular-nums ${secondsLeft === 0 ? 'chip-danger' : 'chip-warning'}`}
            >
              <Clock size={12} />
              {secondsLeft === 0 ? 'Expired' : formatTimer(secondsLeft)}
            </span>
          </div>

          <div className="sr-only" aria-live="polite" style={{ position: 'absolute', left: -9999 }}>
            {announcement}
          </div>

          {preview.requires_second_confirmation && (
            <div
              className="chip chip-warning"
              style={{ width: '100%', borderRadius: 8, padding: '8px 10px', marginBottom: 10 }}
            >
              <AlertTriangle size={16} />
              <span>
                This order is ₹{preview.total_inr} (above ₹2,000). Please confirm once more.
              </span>
            </div>
          )}

          {preview.items && (
            <ul style={{ margin: '0 0 10px 0', paddingLeft: 18, fontSize: 14 }}>
              {preview.items.map((it) => (
                <li key={it.dish_id} className="tabular-nums">
                  {it.quantity} × {it.name} — ₹{it.line_total_inr}
                </li>
              ))}
            </ul>
          )}

          <div className="text-small tabular-nums" style={{ color: 'var(--color-text-muted)', marginBottom: 12 }}>
            <div>
              <strong>Total:</strong> ₹{preview.total_inr}
              {preview.eta_minutes ? ` • About ${preview.eta_minutes} min` : ''}
            </div>
            {preview.address && (
              <div>
                <strong>Deliver to:</strong> {preview.address}
              </div>
            )}
          </div>

          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className="btn btn-primary"
              style={{ flex: 1 }}
              disabled={busy || secondsLeft === 0}
              onClick={() => onConfirmOrder(preview.confirmation_id)}
            >
              {preview.stage === 2 ? 'Confirm High-Value Order' : 'Confirm Order'}
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={busy}
              onClick={onCancelPreview}
            >
              Change
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
