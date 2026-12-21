import React, { useState } from 'react';
import { Copy, Key, Save } from 'lucide-react';
import { api, ApiClientError } from '../api';
import type { DietType, UserProfile } from '../types';

const CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'];
const ALLERGEN_OPTIONS = ['peanuts', 'dairy', 'gluten', 'tree_nuts', 'soy', 'shellfish', 'sesame'];

export const ProfileView: React.FC<{
  user: UserProfile;
  mcpToken: string | null;
  onUserUpdated: (user: UserProfile) => void;
  onTokenMinted: (token: string) => void;
  onSuccess: (msg: string) => void;
  onError: (msg: string) => void;
}> = ({ user, mcpToken, onUserUpdated, onTokenMinted, onSuccess, onError }) => {
  const [name, setName] = useState(user.name);
  const [city, setCity] = useState(user.city);
  const [address, setAddress] = useState(user.address);
  const [diet, setDiet] = useState<DietType>(user.diet);
  const [allergens, setAllergens] = useState<string[]>(user.allergens);
  const [budget, setBudget] = useState(user.defaultBudgetInr);
  const [saving, setSaving] = useState(false);

  const toggleAllergen = (a: string) => {
    setAllergens((prev) => (prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]));
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await api.updateProfile({
        name,
        city,
        address,
        diet,
        allergens,
        defaultBudgetInr: budget,
      });
      onUserUpdated(res.user);
      onSuccess('Profile updated. Safety filters updated immediately.');
    } catch (err) {
      onError(err instanceof ApiClientError ? err.message : 'Failed to update profile.');
    } finally {
      setSaving(false);
    }
  };

  const handleMintToken = async () => {
    try {
      const res = await api.mintMcpToken();
      onTokenMinted(res.token);
      onSuccess('New MCP Bearer token created.');
    } catch {
      onError('Could not mint MCP token.');
    }
  };

  const copyToken = async () => {
    if (!mcpToken) return;
    await navigator.clipboard.writeText(mcpToken);
    onSuccess('MCP Bearer token copied to clipboard.');
  };

  return (
    <div style={{ flex: 1, overflowY: 'auto', padding: 16 }}>
      <div style={{ maxWidth: 620, display: 'flex', flexDirection: 'column', gap: 16 }}>
        <h2 className="text-title">Profile & Safety Preferences</h2>

        <form className="card" onSubmit={handleSave} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div>
            <label htmlFor="prof-name" className="text-small" style={{ fontWeight: 600 }}>
              Name
            </label>
            <input
              id="prof-name"
              className="input"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <div>
              <label htmlFor="prof-city" className="text-small" style={{ fontWeight: 600 }}>
                City
              </label>
              <select
                id="prof-city"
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
              <label htmlFor="prof-diet" className="text-small" style={{ fontWeight: 600 }}>
                Diet
              </label>
              <select
                id="prof-diet"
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
            <label htmlFor="prof-address" className="text-small" style={{ fontWeight: 600 }}>
              Delivery Address
            </label>
            <input
              id="prof-address"
              className="input"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
            />
          </div>

          <div>
            <label htmlFor="prof-budget" className="text-small" style={{ fontWeight: 600 }}>
              Default Budget (₹)
            </label>
            <input
              id="prof-budget"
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
              Blocked Allergens
            </span>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {ALLERGEN_OPTIONS.map((a) => {
                const active = allergens.includes(a);
                return (
                  <button
                    key={a}
                    type="button"
                    onClick={() => toggleAllergen(a)}
                    className={`chip ${active ? 'chip-danger' : ''}`}
                    style={{ cursor: 'pointer', minHeight: 36 }}
                  >
                    {active ? `✓ ${a.replace('_', ' ')}` : a.replace('_', ' ')}
                  </button>
                );
              })}
            </div>
          </div>

          <button type="submit" className="btn btn-primary" disabled={saving}>
            <Save size={16} /> {saving ? 'Saving...' : 'Save Profile'}
          </button>
        </form>

        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <h3 className="text-heading" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Key size={18} /> External MCP Client Access
          </h3>
          <p className="text-small" style={{ color: 'var(--color-text-muted)', margin: 0 }}>
            Connect Claude Desktop, Cursor, or MCP Inspector to <code>{window.location.origin}/mcp</code> using your personal Bearer token:
          </p>
          {mcpToken ? (
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                type="text"
                readOnly
                aria-label="MCP Bearer token"
                className="input"
                value={mcpToken}
              />
              <button type="button" className="btn btn-secondary" onClick={copyToken}>
                <Copy size={16} /> Copy
              </button>
            </div>
          ) : (
            <button type="button" className="btn btn-secondary" onClick={handleMintToken}>
              Generate MCP Bearer Token
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
