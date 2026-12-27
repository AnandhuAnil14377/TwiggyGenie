import React, { useState } from 'react';
import { Utensils } from 'lucide-react';
import { api, ApiClientError } from '../api';
import type { DietType, UserProfile } from '../types';

const CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'];
const ALLERGEN_OPTIONS = ['peanut', 'tree_nut', 'dairy', 'gluten', 'soy', 'egg', 'shellfish'];

export const AuthScreen: React.FC<{
  onAuthenticated: (user: UserProfile, mcpToken: string) => void;
}> = ({ onAuthenticated }) => {
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [city, setCity] = useState('Bengaluru');
  const [address, setAddress] = useState('100 Feet Road, Indiranagar, Bengaluru');
  const [diet, setDiet] = useState<DietType>('veg');
  const [allergens, setAllergens] = useState<string[]>(['peanut']);
  const [budget, setBudget] = useState(500);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggleAllergen = (a: string) => {
    setAllergens((prev) => (prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      if (mode === 'login') {
        const res = await api.login({ email, password });
        onAuthenticated(res.user, res.mcpToken);
      } else {
        const res = await api.signup({
          email,
          password,
          name: name || undefined,
          diet,
          allergens,
          budget,
          city,
          address,
        });
        onAuthenticated(res.user, res.mcpToken);
      }
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Authentication failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleQuickDemo = async () => {
    setError(null);
    setLoading(true);
    try {
      const rand = Math.random().toString(36).slice(2, 8);
      const res = await api.signup({
        email: `diner_${rand}@twiggy.local`,
        password: 'demo-password-123',
        name: 'Aarav',
        diet: 'veg',
        allergens: ['peanut'],
        budget: 500,
        city: 'Bengaluru',
        address: '100 Feet Road, Indiranagar, Bengaluru',
      });
      onAuthenticated(res.user, res.mcpToken);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Could not create demo account.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
    >
      <div className="card" style={{ width: '100%', maxWidth: 460 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 16 }}>
          <div
            style={{
              width: 40,
              height: 40,
              borderRadius: 10,
              backgroundColor: 'var(--color-primary)',
              color: 'var(--color-on-primary)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Utensils size={20} />
          </div>
          <div>
            <h1 className="text-title">Twiggy Genie</h1>
            <p className="text-small" style={{ color: 'var(--color-text-muted)', margin: 0 }}>
              Safe AI food ordering across 6 cities
            </p>
          </div>
        </div>

        <div style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
          <button
            type="button"
            className={`btn ${mode === 'login' ? 'btn-primary' : 'btn-secondary'}`}
            style={{ flex: 1 }}
            onClick={() => {
              setMode('login');
              setError(null);
            }}
          >
            Log in
          </button>
          <button
            type="button"
            className={`btn ${mode === 'signup' ? 'btn-primary' : 'btn-secondary'}`}
            style={{ flex: 1 }}
            onClick={() => {
              setMode('signup');
              setError(null);
            }}
          >
            Sign up
          </button>
        </div>

        {error && (
          <div
            role="alert"
            className="chip chip-danger"
            style={{ width: '100%', padding: '10px 12px', borderRadius: 8, marginBottom: 12 }}
          >
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div>
            <label htmlFor="auth-email" className="text-small" style={{ fontWeight: 600 }}>
              Email
            </label>
            <input
              id="auth-email"
              type="email"
              required
              className="input"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
            />
          </div>

          <div>
            <label htmlFor="auth-password" className="text-small" style={{ fontWeight: 600 }}>
              Password
            </label>
            <input
              id="auth-password"
              type="password"
              required
              minLength={6}
              className="input"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="At least 6 characters"
            />
          </div>

          {mode === 'signup' && (
            <>
              <div>
                <label htmlFor="auth-name" className="text-small" style={{ fontWeight: 600 }}>
                  Name
                </label>
                <input
                  id="auth-name"
                  type="text"
                  className="input"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Your name"
                />
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <div>
                  <label htmlFor="auth-city" className="text-small" style={{ fontWeight: 600 }}>
                    City
                  </label>
                  <select
                    id="auth-city"
                    className="input"
                    value={city}
                    onChange={(e) => setCity(e.target.value)}
                  >
                    {CITIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="auth-diet" className="text-small" style={{ fontWeight: 600 }}>
                    Diet
                  </label>
                  <select
                    id="auth-diet"
                    className="input"
                    value={diet}
                    onChange={(e) => setDiet(e.target.value as DietType)}
                  >
                    <option value="veg">Veg</option>
                    <option value="jain">Jain</option>
                    <option value="eggetarian">Eggetarian</option>
                    <option value="nonveg">Non-veg</option>
                  </select>
                </div>
              </div>

              <div>
                <label htmlFor="auth-address" className="text-small" style={{ fontWeight: 600 }}>
                  Delivery Address
                </label>
                <input
                  id="auth-address"
                  type="text"
                  className="input"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                />
              </div>

              <div>
                <label htmlFor="auth-budget" className="text-small" style={{ fontWeight: 600 }}>
                  Default Budget (₹)
                </label>
                <input
                  id="auth-budget"
                  type="number"
                  min={50}
                  max={50000}
                  className="input tabular-nums"
                  value={budget}
                  onChange={(e) => setBudget(Number(e.target.value))}
                />
              </div>

              <div>
                <span className="text-small" style={{ fontWeight: 600, display: 'block', marginBottom: 6 }}>
                  Allergens to block
                </span>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {ALLERGEN_OPTIONS.map((a) => {
                    const active = allergens.includes(a);
                    return (
                      <button
                        key={a}
                        type="button"
                        onClick={() => toggleAllergen(a)}
                        className={`chip ${active ? 'chip-danger' : ''}`}
                        style={{ cursor: 'pointer', minHeight: 32 }}
                      >
                        {active ? '✓ ' : ''}
                        {a.replace('_', ' ')}
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          )}

          <button type="submit" className="btn btn-primary" disabled={loading}>
            {loading ? 'Please wait...' : mode === 'login' ? 'Log in' : 'Create account'}
          </button>
        </form>

        <div style={{ marginTop: 12, paddingTop: 12, borderTop: '1px solid var(--color-border)' }}>
          <button
            type="button"
            className="btn btn-secondary"
            style={{ width: '100%' }}
            disabled={loading}
            onClick={handleQuickDemo}
          >
            Try instant demo diner (Veg, no peanuts, ₹500)
          </button>
        </div>
      </div>
    </div>
  );
};
