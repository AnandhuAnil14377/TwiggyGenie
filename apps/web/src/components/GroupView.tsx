import React, { useEffect, useState } from 'react';
import { Users } from 'lucide-react';
import { api, ApiClientError } from '../api';
import type { GroupOrder } from '../types';
import { DietBadge, SpiceBadge } from './DietBadge';

export const GroupView: React.FC<{ code: string }> = ({ code }) => {
  const [group, setGroup] = useState<GroupOrder | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const load = () =>
      api
        .getGroupOrder(code)
        .then(setGroup)
        .catch((err) => {
          if (err instanceof ApiClientError && err.status === 404) {
            setGroup(null);
            setError(err.message);
          }
        });
    void load();
    const timer = setInterval(load, 5000);
    return () => clearInterval(timer);
  }, [code]);

  const add = async (dishId: string) => {
    setBusy(true);
    setError(null);
    try {
      setGroup(await api.addGroupItem(code, name.trim(), dishId));
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Could not add that dish. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <main style={{ maxWidth: 640, margin: '0 auto', padding: 16, display: 'grid', gap: 16 }}>
      <h1 className="text-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <Users size={22} /> {group ? `${group.host_name}'s group order` : 'Group order'}
      </h1>

      {error && (
        <div role="alert" className="card" style={{ color: 'var(--color-danger)' }}>
          {error}
        </div>
      )}
      {!group && !error && <div className="skeleton" style={{ height: 160 }} />}

      {group && (
        <>
          <section className="card" aria-label="Shared cart">
            <h2 className="text-heading">{group.restaurant.name}</h2>
            <ul style={{ margin: '10px 0', paddingLeft: 18, fontSize: 14 }}>
              {group.items.map((i) => (
                <li key={i.dish_id} className="tabular-nums">
                  {i.quantity} × {i.name} — ₹{i.line_total_inr}
                  {i.added_by && ` • with ${i.added_by}`}
                </li>
              ))}
            </ul>
            <strong className="tabular-nums">Total ₹{group.total_inr}</strong>
            <p className="text-small" style={{ color: 'var(--color-text-muted)', margin: '6px 0 0 0' }}>
              {group.host_name} reviews and places the order.
            </p>
          </section>

          <label className="text-small" style={{ fontWeight: 600 }}>
            Your name
            <input
              className="input"
              style={{ marginTop: 4 }}
              maxLength={30}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="So everyone knows whose dish it is"
            />
          </label>

          <section aria-label="Menu" style={{ display: 'grid', gap: 12 }}>
            <p className="text-small" style={{ color: 'var(--color-text-muted)', margin: 0 }}>
              This menu follows {group.host_name}'s diet and allergies, not yours. Check the allergens on each dish.
            </p>
            {group.menu.map((d) => (
              <div
                key={d.id}
                className="card"
                style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <DietBadge veg={d.veg} containsEgg={d.contains_egg} jainFriendly={d.jain_friendly} />
                    <SpiceBadge spice={d.spice_level} />
                    {d.allergens.map((a) => (
                      <span key={a} className="chip chip-warning">
                        Contains {a.replace('_', ' ')}
                      </span>
                    ))}
                  </div>
                  <div style={{ fontWeight: 600 }}>{d.name}</div>
                  <div className="text-small tabular-nums">₹{d.price_inr}</div>
                </div>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy || !name.trim()}
                  onClick={() => void add(d.id)}
                  aria-label={`Add ${d.name}`}
                >
                  Add
                </button>
              </div>
            ))}
          </section>
        </>
      )}
    </main>
  );
};
