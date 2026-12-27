import type { CartResponse, Dish, GroupOrder, OrderDetail, OrderPreview, Restaurant, UserProfile } from './types';

export class ApiClientError extends Error {
  public readonly code: string;
  public readonly status: number;

  constructor(code: string, message: string, status: number) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const errObj = data?.error ?? {};
    throw new ApiClientError(
      errObj.code ?? 'HTTP_ERROR',
      errObj.message ?? `Request failed (${res.status})`,
      res.status
    );
  }
  return data as T;
}

export const api = {
  signup(body: {
    email: string;
    password: string;
    name?: string;
    diet?: string;
    allergens?: string[];
    budget?: number;
    city?: string;
    address?: string;
  }) {
    return requestJson<{ user: UserProfile; mcpToken: string }>('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  login(body: { email: string; password: string }) {
    return requestJson<{ user: UserProfile; mcpToken: string }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  logout() {
    return requestJson<{ ok: boolean }>('/api/auth/logout', { method: 'POST' });
  },

  mintMcpToken() {
    return requestJson<{ token: string }>('/api/auth/mcp-token', { method: 'POST' });
  },

  getProfile() {
    return requestJson<{ user: UserProfile }>('/api/profile');
  },

  updateProfile(patch: Partial<{
    name: string;
    diet: string;
    allergens: string[];
    defaultBudgetInr: number;
    city: string;
    address: string;
  }>) {
    return requestJson<{ user: UserProfile }>('/api/profile', {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
  },

  searchRestaurants(params: {
    cuisine?: string;
    veg_only?: boolean;
    max_price?: number;
    min_rating?: number;
    max_eta_minutes?: number;
    query?: string;
  }) {
    const sp = new URLSearchParams();
    if (params.cuisine) sp.set('cuisine', params.cuisine);
    if (params.veg_only) sp.set('veg_only', 'true');
    if (params.max_price) sp.set('max_price', String(params.max_price));
    if (params.min_rating) sp.set('min_rating', String(params.min_rating));
    if (params.max_eta_minutes) sp.set('max_eta_minutes', String(params.max_eta_minutes));
    if (params.query) sp.set('query', params.query);
    return requestJson<{ restaurants: Restaurant[]; city: string }>(
      `/api/restaurants?${sp.toString()}`
    );
  },

  getMenu(restaurantId: string) {
    return requestJson<{
      restaurant: Restaurant;
      dishes: Dish[];
      excluded_count: number;
    }>(`/api/restaurants/${encodeURIComponent(restaurantId)}/menu?include_unavailable=true`);
  },

  getCart() {
    return requestJson<CartResponse>('/api/cart');
  },

  updateCartItem(dish_id: string, quantity: number, replace_cart = false) {
    return requestJson<CartResponse>('/api/cart/items', {
      method: 'POST',
      body: JSON.stringify({ dish_id, quantity, replace_cart }),
    });
  },

  clearCart() {
    return requestJson<CartResponse>('/api/cart', { method: 'DELETE' });
  },

  shareCart() {
    return requestJson<{ code: string }>('/api/group', { method: 'POST' });
  },

  getGroupOrder(code: string) {
    return requestJson<GroupOrder>(`/api/group/${encodeURIComponent(code)}`);
  },

  addGroupItem(code: string, name: string, dish_id: string) {
    return requestJson<GroupOrder>(`/api/group/${encodeURIComponent(code)}/items`, {
      method: 'POST',
      body: JSON.stringify({ name, dish_id }),
    });
  },

  previewOrder(max_total?: number) {
    return requestJson<{ preview: OrderPreview }>('/api/orders/preview', {
      method: 'POST',
      body: JSON.stringify(max_total ? { max_total } : {}),
    });
  },

  cancelPreview() {
    return requestJson<{ ok: boolean }>('/api/orders/preview', { method: 'DELETE' });
  },

  confirmOrder(confirmation_id: string) {
    return requestJson<{
      order?: { order_id: string; status: string; total_inr: number; eta_minutes: number };
      second_confirmation?: OrderPreview;
    }>('/api/orders/confirm', {
      method: 'POST',
      body: JSON.stringify({ confirmation_id }),
    });
  },

  listOrders() {
    return requestJson<{ orders: OrderDetail[] }>('/api/orders');
  },

  trackOrder(orderId: string) {
    return requestJson<{ order: OrderDetail }>(`/api/orders/${encodeURIComponent(orderId)}`);
  },

  cancelOrder(orderId: string) {
    return requestJson<{ result: { order_id: string; status: string } }>(
      `/api/orders/${encodeURIComponent(orderId)}/cancel`,
      { method: 'POST' }
    );
  },

  getChatHistory() {
    return requestJson<{
      messages: Array<{
        id: string;
        role: 'user' | 'assistant';
        content: string;
        toolCalls?: Array<{
          id: string;
          name: string;
          label: string;
          input: unknown;
          output?: unknown;
          ok: boolean;
          error?: string;
        }>;
      }>;
    }>('/api/chat');
  },

  clearChat() {
    return requestJson<{ ok: boolean }>('/api/chat', { method: 'DELETE' });
  },

  async streamChat(
    message: string,
    onEvent: (event: Record<string, unknown>) => void
  ): Promise<void> {
    const res = await fetch('/api/chat', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message }),
    });
    if (!res.ok || !res.body) {
      throw new ApiClientError('CHAT_ERROR', 'Could not reach Genie chat.', res.status);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parts = buffer.split('\n\n');
      buffer = parts.pop() ?? '';
      for (const part of parts) {
        const line = part.trim();
        if (!line.startsWith('data: ')) continue;
        try {
          const parsed = JSON.parse(line.slice(6));
          onEvent(parsed);
        } catch {
          // ignore malformed SSE frame
        }
      }
    }
  },
};
