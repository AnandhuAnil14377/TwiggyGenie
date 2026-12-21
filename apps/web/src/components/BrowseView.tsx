import React, { useEffect, useState } from 'react';
import { ArrowLeft, Clock, Search, Star } from 'lucide-react';
import { api, ApiClientError } from '../api';
import type { CartView, Dish, Restaurant } from '../types';
import { DietBadge, SpiceBadge } from './DietBadge';

export const BrowseView: React.FC<{
  cart: CartView | null;
  onAddToCart: (dishId: string, quantity: number) => Promise<void>;
  onError: (msg: string) => void;
}> = ({ cart, onAddToCart, onError }) => {
  const [query, setQuery] = useState('');
  const [cuisine, setCuisine] = useState('');
  const [vegOnly, setVegOnly] = useState(false);
  const [maxPrice, setMaxPrice] = useState('');
  const [restaurants, setRestaurants] = useState<Restaurant[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedRest, setSelectedRest] = useState<Restaurant | null>(null);
  const [menuDishes, setMenuDishes] = useState<Dish[]>([]);
  const [excludedCount, setExcludedCount] = useState(0);
  const [menuLoading, setMenuLoading] = useState(false);

  const loadRestaurants = async () => {
    setLoading(true);
    try {
      const res = await api.searchRestaurants({
        query: query.trim() || undefined,
        cuisine: cuisine || undefined,
        veg_only: vegOnly || undefined,
        max_price: maxPrice ? Number(maxPrice) : undefined,
      });
      setRestaurants(res.restaurants);
    } catch (err) {
      onError(err instanceof ApiClientError ? err.message : 'Could not load restaurants.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadRestaurants();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cuisine, vegOnly]);

  const openMenu = async (r: Restaurant) => {
    if (!r.is_open) return;
    setSelectedRest(r);
    setMenuLoading(true);
    try {
      const res = await api.getMenu(r.id);
      setMenuDishes(res.dishes);
      setExcludedCount(res.excluded_count);
    } catch (err) {
      onError(err instanceof ApiClientError ? err.message : 'I couldn’t reach the menu. Try again.');
    } finally {
      setMenuLoading(false);
    }
  };

  const getCartQty = (dishId: string) =>
    cart?.items.find((i) => i.dish_id === dishId)?.quantity ?? 0;

  if (selectedRest) {
    return (
      <div style={{ flex: 1, overflowY: 'auto', padding: 16 }}>
        <button
          type="button"
          className="btn btn-secondary"
          style={{ marginBottom: 14 }}
          onClick={() => setSelectedRest(null)}
        >
          <ArrowLeft size={16} /> Back to restaurants
        </button>

        <div className="card" style={{ marginBottom: 16 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
            <div>
              <h2 className="text-title">{selectedRest.name}</h2>
              <p className="text-small" style={{ color: 'var(--color-text-muted)', margin: '4px 0 0 0' }}>
                {selectedRest.area} • {selectedRest.cuisines.join(', ')}
              </p>
            </div>
            <span className="chip chip-success tabular-nums">
              <Star size={12} /> {selectedRest.rating.toFixed(1)}
            </span>
          </div>
          {excludedCount > 0 && (
            <p className="text-caption" style={{ color: 'var(--color-text-muted)', margin: '10px 0 0 0' }}>
              {excludedCount} unsafe dishes hidden based on your diet & allergen profile.
            </p>
          )}
        </div>

        {menuLoading ? (
          <div style={{ display: 'grid', gap: 12 }}>
            {[1, 2, 3].map((n) => (
              <div key={n} className="skeleton" style={{ height: 96 }} />
            ))}
          </div>
        ) : (
          <div style={{ display: 'grid', gap: 12 }}>
            {menuDishes.map((d) => {
              const inCartQty = getCartQty(d.id);
              return (
                <div
                  key={d.id}
                  className="card"
                  style={{
                    opacity: d.available ? 1 : 0.6,
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 12,
                  }}
                >
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <DietBadge
                        veg={d.veg}
                        containsEgg={d.contains_egg}
                        jainFriendly={d.jain_friendly}
                      />
                      <SpiceBadge spice={d.spice_level} />
                      {d.allergens.map((a) => (
                        <span key={a} className="chip chip-warning">
                          Contains {a.replace('_', ' ')}
                        </span>
                      ))}
                    </div>
                    <div style={{ fontWeight: 600 }}>{d.name}</div>
                    <div className="text-small tabular-nums" style={{ color: 'var(--color-text-muted)' }}>
                      ₹{d.price_inr} • ~{d.eta_minutes} min
                    </div>
                  </div>

                  <div>
                    {!d.available ? (
                      <span className="chip">Unavailable</span>
                    ) : inCartQty > 0 ? (
                      <span className="chip chip-success tabular-nums">In cart ({inCartQty})</span>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={() => void onAddToCart(d.id, 1)}
                      >
                        Add
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  return (
    <div style={{ flex: 1, overflowY: 'auto', padding: 16 }}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void loadRestaurants();
        }}
        style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 16 }}
      >
        <div style={{ flex: '1 1 220px', position: 'relative' }}>
          <label htmlFor="browse-search" className="sr-only" style={{ position: 'absolute', left: -9999 }}>
            Search restaurants or dishes
          </label>
          <input
            id="browse-search"
            type="text"
            className="input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search dish or restaurant..."
          />
        </div>
        <select
          aria-label="Filter by cuisine"
          className="input"
          style={{ width: 'auto', minWidth: 150 }}
          value={cuisine}
          onChange={(e) => setCuisine(e.target.value)}
        >
          <option value="">All cuisines</option>
          <option value="North Indian">North Indian</option>
          <option value="South Indian">South Indian</option>
          <option value="Biryani">Biryani</option>
          <option value="Chinese">Chinese</option>
          <option value="Italian">Italian</option>
          <option value="Jain">Jain</option>
          <option value="Street Food">Street Food</option>
          <option value="Healthy">Healthy</option>
          <option value="Desserts">Desserts</option>
          <option value="Thai">Thai</option>
        </select>
        <input
          type="number"
          aria-label="Max price in rupees"
          className="input tabular-nums"
          style={{ width: 120 }}
          value={maxPrice}
          onChange={(e) => setMaxPrice(e.target.value)}
          placeholder="Max ₹"
        />
        <label className="btn btn-secondary" style={{ cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={vegOnly}
            onChange={(e) => setVegOnly(e.target.checked)}
          />
          Veg only
        </label>
        <button type="submit" className="btn btn-primary">
          <Search size={16} /> Search
        </button>
      </form>

      {loading ? (
        <div style={{ display: 'grid', gap: 12 }}>
          {[1, 2, 3, 4].map((n) => (
            <div key={n} className="skeleton" style={{ height: 112 }} />
          ))}
        </div>
      ) : restaurants.length === 0 ? (
        <div className="card" style={{ textAlign: 'center', color: 'var(--color-text-muted)' }}>
          No matching safe restaurants found with these filters.
        </div>
      ) : (
        <div style={{ display: 'grid', gap: 12 }}>
          {restaurants.map((r) => (
            <div
              key={r.id}
              className="card"
              style={{ opacity: r.is_open ? 1 : 0.65 }}
            >
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'flex-start',
                  gap: 12,
                  flexWrap: 'wrap',
                }}
              >
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <h3 className="text-heading">{r.name}</h3>
                    {!r.is_open && <span className="chip chip-danger">Closed ({r.opens_at}–{r.closes_at})</span>}
                  </div>
                  <div className="text-small" style={{ color: 'var(--color-text-muted)', marginTop: 2 }}>
                    {r.area} • {r.cuisines.join(', ')}
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span className="chip tabular-nums">
                    <Star size={12} /> {r.rating.toFixed(1)}
                  </span>
                  <span className="chip tabular-nums">
                    <Clock size={12} /> {r.eta_minutes} min
                  </span>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={!r.is_open}
                    onClick={() => void openMenu(r)}
                  >
                    {r.is_open ? 'View menu' : 'Closed'}
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
