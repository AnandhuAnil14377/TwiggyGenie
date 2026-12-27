import { useEffect, useState } from 'react';
import {
  ChevronUp,
  LogOut,
  MapPin,
  MessageSquare,
  Moon,
  Package,
  ShieldAlert,
  Store,
  Sun,
  User,
  Utensils,
  X,
} from 'lucide-react';
import { api, ApiClientError } from './api';
import { AuthScreen } from './components/AuthScreen';
import { BrowseView } from './components/BrowseView';
import { CartPanel } from './components/CartPanel';
import { ChatView } from './components/ChatView';
import { OrdersView } from './components/OrdersView';
import { ProfileView } from './components/ProfileView';
import type {
  CartResponse,
  CartView,
  ChatMessageItem,
  GroupInfo,
  OrderDetail,
  OrderPreview,
  ToolTraceItem,
  UserProfile,
} from './types';

type Tab = 'chat' | 'browse' | 'orders' | 'profile';

export function App() {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [authChecking, setAuthChecking] = useState(true);
  const [mcpToken, setMcpToken] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('chat');
  const [theme, setTheme] = useState<'light' | 'dark'>('light');

  const [cart, setCart] = useState<CartView | null>(null);
  const [group, setGroup] = useState<GroupInfo | null>(null);
  const [latestPreview, setPreview] = useState<OrderPreview | null>(null);
  const [orders, setOrders] = useState<OrderDetail[]>([]);
  const [trackedOrderId, setTrackedOrderId] = useState<string | null>(null);
  const [ordersLoading, setOrdersLoading] = useState(false);

  const [messages, setMessages] = useState<ChatMessageItem[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [cartBusy, setCartBusy] = useState(false);
  const [mobileCartOpen, setMobileCartOpen] = useState(false);
  const [toast, setToast] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  const showToast = (kind: 'success' | 'error', text: string) => {
    setToast({ kind, text });
    setTimeout(() => setToast(null), 4000);
  };

  const applyCart = (res: CartResponse) => {
    setCart(res.cart);
    setGroup(res.group);
  };

  // Live status of the newest active order, shown in both the chat and the Orders tab
  const activeOrderId = orders.find((o) => o.status !== 'DELIVERED' && o.status !== 'CANCELLED')?.order_id;
  useEffect(() => {
    if (!activeOrderId) return;
    setTrackedOrderId(activeOrderId);
    const es = new EventSource(`/api/orders/${encodeURIComponent(activeOrderId)}/events`, { withCredentials: true });
    es.onmessage = (ev) => handleOrderUpdated(JSON.parse(ev.data) as OrderDetail);
    return () => es.close();
  }, [activeOrderId]);

  // Hide a preview once the cart has moved on, whoever changed it.
  const preview =
    latestPreview && (latestPreview.cart_version ?? Infinity) >= (cart?.version ?? 0) ? latestPreview : null;

  // While the cart is shared, pick up what friends add.
  useEffect(() => {
    if (!group) return;
    const timer = setInterval(() => {
      void api
        .getCart()
        .then(applyCart)
        .catch(() => {}); // the next tick tries again
    }, 5000);
    return () => clearInterval(timer);
  }, [group?.code]);

  const handleCancelPreview = () => {
    setPreview(null);
    // Without this, a later "yes" in the chat could still confirm it.
    void api.cancelPreview().catch(() => showToast('error', 'Could not cancel the preview.'));
  };

  const handleShareCart = async () => {
    try {
      const { code } = await api.shareCart();
      applyCart(await api.getCart());
      await navigator.clipboard
        .writeText(`${window.location.origin}/?group=${code}`)
        .then(() => showToast('success', 'Group link copied. Send it to your friends.'))
        .catch(() => showToast('success', 'Group link is ready in your cart.'));
    } catch (err) {
      showToast('error', err instanceof ApiClientError ? err.message : 'Could not share the cart.');
    }
  };

  const loadWorkspaceData = async () => {
    try {
      const [cartRes, ordersRes, chatRes] = await Promise.all([
        api.getCart(),
        api.listOrders(),
        api.getChatHistory(),
      ]);
      applyCart(cartRes);
      setOrders(ordersRes.orders);
      setMessages(
        chatRes.messages.map((m) => ({
          id: m.id,
          role: m.role,
          content: m.content,
          toolCalls: (m.toolCalls ?? []).map((tc) => ({
            id: tc.id,
            name: tc.name,
            label: tc.label,
            input: tc.input,
            output: tc.output,
            status: tc.ok ? 'success' : 'error',
            error: tc.error,
          })),
          status: 'complete',
        }))
      );
    } catch {
      // ignore partial load errors
    }
  };

  useEffect(() => {
    api
      .getProfile()
      .then(async (res) => {
        setUser(res.user);
        await loadWorkspaceData();
      })
      .catch(() => {
        setUser(null);
      })
      .finally(() => {
        setAuthChecking(false);
      });
  }, []);

  const handleAuthenticated = async (authedUser: UserProfile, token: string) => {
    setUser(authedUser);
    setMcpToken(token);
    await loadWorkspaceData();
  };

  const handleLogout = async () => {
    await api.logout();
    setUser(null);
    setMcpToken(null);
    setCart(null);
    setGroup(null);
    setPreview(null);
    setMessages([]);
    setOrders([]);
    setTrackedOrderId(null);
  };

  const handleUpdateQty = async (dishId: string, qty: number, replaceCart = false) => {
    setCartBusy(true);
    try {
      const res = await api.updateCartItem(dishId, Math.max(0, qty), replaceCart);
      applyCart(res);
      setPreview(null);
    } catch (err) {
      if (err instanceof ApiClientError && err.code === 'DIFFERENT_RESTAURANT') {
        const ok = window.confirm(
          'Your cart has items from another restaurant. Replace your cart with this dish?'
        );
        if (ok) {
          await handleUpdateQty(dishId, qty, true);
        }
      } else {
        showToast('error', err instanceof ApiClientError ? err.message : 'Could not update cart.');
      }
    } finally {
      setCartBusy(false);
    }
  };

  const handleClearCart = async () => {
    setCartBusy(true);
    try {
      const res = await api.clearCart();
      applyCart(res);
      setPreview(null);
    } finally {
      setCartBusy(false);
    }
  };

  const handlePreviewOrder = async () => {
    setCartBusy(true);
    try {
      const res = await api.previewOrder();
      setPreview(res.preview);
    } catch (err) {
      showToast('error', err instanceof ApiClientError ? err.message : 'Preview failed.');
    } finally {
      setCartBusy(false);
    }
  };

  const handleConfirmOrder = async (confirmationId: string) => {
    setCartBusy(true);
    try {
      const res = await api.confirmOrder(confirmationId);
      if (res.second_confirmation) {
        setPreview({ ...res.second_confirmation, requires_second_confirmation: true });
        showToast('error', 'Order is above ₹2,000. Please confirm once more.');
        return;
      }
      if (res.order) {
        setPreview(null);
        setMobileCartOpen(false);
        const [cartRes, ordersRes] = await Promise.all([api.getCart(), api.listOrders()]);
        applyCart(cartRes);
        setOrders(ordersRes.orders);
        // In the chat, the live order card is already in view.
        if (tab !== 'chat') setTab('orders');
        showToast('success', `Order placed! Estimated delivery in ~${res.order.eta_minutes} min.`);
      }
    } catch (err) {
      showToast('error', err instanceof ApiClientError ? err.message : 'Could not place order.');
    } finally {
      setCartBusy(false);
    }
  };

  const handleSendMessage = async (text: string) => {
    const userMsgId = `u_${Date.now()}`;
    const assistantMsgId = `a_${Date.now()}`;
    setMessages((prev) => [
      ...prev,
      { id: userMsgId, role: 'user', content: text, status: 'complete' },
      { id: assistantMsgId, role: 'assistant', content: '', toolCalls: [], status: 'streaming' },
    ]);
    setStreaming(true);
    setPreview(null); // the server drops it too, unless this message is the yes

    try {
      await api.streamChat(text, (ev) => {
        if (ev.type === 'tool_start') {
          const item: ToolTraceItem = {
            id: String(ev.id),
            name: String(ev.name),
            label: String(ev.label),
            input: ev.input,
            status: 'running',
          };
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantMsgId ? { ...m, toolCalls: [...(m.toolCalls ?? []), item] } : m
            )
          );
        } else if (ev.type === 'tool_result') {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantMsgId
                ? {
                    ...m,
                    toolCalls: (m.toolCalls ?? []).map((tc) =>
                      tc.id === ev.id
                        ? {
                            ...tc,
                            status: ev.ok ? 'success' : 'error',
                            output: ev.output,
                            error: ev.error ? String(ev.error) : undefined,
                          }
                        : tc
                    ),
                  }
                : m
            )
          );
          // Refresh cart whenever a cart or order tool runs
          if (ev.name === 'add_to_cart' || ev.name === 'place_order' || ev.name === 'view_cart') {
            void api.getCart().then((r) => applyCart(r));
          }
        } else if (ev.type === 'preview') {
          setPreview(ev.preview as OrderPreview);
        } else if (ev.type === 'order') {
          setPreview(null);
          void Promise.all([api.getCart(), api.listOrders()]).then(([c, o]) => {
            applyCart(c);
            setOrders(o.orders);
          });
          showToast('success', 'Order placed via Genie!');
        } else if (ev.type === 'delta') {
          const delta = String(ev.text ?? '');
          setMessages((prev) =>
            prev.map((m) => (m.id === assistantMsgId ? { ...m, content: m.content + delta } : m))
          );
        } else if (ev.type === 'done') {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantMsgId
                ? { ...m, content: String(ev.message ?? m.content), status: 'complete' }
                : m
            )
          );
        } else if (ev.type === 'error') {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantMsgId
                ? { ...m, content: String(ev.message ?? 'Genie encountered an error.'), status: 'failed' }
                : m
            )
          );
        }
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Network error.';
      setMessages((prev) =>
        prev.map((m) => (m.id === assistantMsgId ? { ...m, content: msg, status: 'failed' } : m))
      );
    } finally {
      setStreaming(false);
    }
  };

  const handleResetChat = async () => {
    await api.clearChat();
    setMessages([]);
    setPreview(null);
  };

  const handleOrderUpdated = (updated: OrderDetail) => {
    setOrders((prev) => prev.map((o) => (o.order_id === updated.order_id ? updated : o)));
  };

  if (authChecking) {
    return (
      <div style={{ padding: 24, maxWidth: 600, margin: '60px auto', display: 'grid', gap: 16 }}>
        <div className="skeleton" style={{ height: 48 }} />
        <div className="skeleton" style={{ height: 240 }} />
      </div>
    );
  }

  if (!user) {
    return <AuthScreen onAuthenticated={handleAuthenticated} />;
  }

  const cartItemCount = cart?.items.reduce((acc, i) => acc + i.quantity, 0) ?? 0;

  return (
    <div className="app-shell">
      <header className="app-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, fontSize: 18 }}>
            <Utensils size={20} style={{ color: 'var(--color-primary)' }} />
            <span>Twiggy Genie</span>
          </div>

          <span className="chip" title={user.address}>
            <MapPin size={12} /> {user.city}
          </span>
          <span className="chip chip-success" style={{ textTransform: 'capitalize' }}>
            {user.diet}
          </span>
          {user.allergens.length > 0 && (
            <span className="chip chip-danger">
              <ShieldAlert size={12} /> No {user.allergens.join(', ')}
            </span>
          )}
          <span className="chip tabular-nums">Budget ₹{user.defaultBudgetInr}</span>
        </div>

        <nav aria-label="Primary navigation" style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <button
            type="button"
            className={`btn ${tab === 'chat' ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => setTab('chat')}
          >
            <MessageSquare size={16} /> Genie
          </button>
          <button
            type="button"
            className={`btn ${tab === 'browse' ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => setTab('browse')}
          >
            <Store size={16} /> Browse
          </button>
          <button
            type="button"
            className={`btn ${tab === 'orders' ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => {
              setTab('orders');
              setOrdersLoading(true);
              void api
                .listOrders()
                .then((r) => setOrders(r.orders))
                .finally(() => setOrdersLoading(false));
            }}
          >
            <Package size={16} /> Orders ({orders.length})
          </button>
          <button
            type="button"
            className={`btn ${tab === 'profile' ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => setTab('profile')}
          >
            <User size={16} /> Profile
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-icon"
            onClick={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
            aria-label={`Switch to ${theme === 'light' ? 'dark' : 'light'} theme`}
          >
            {theme === 'light' ? <Moon size={16} /> : <Sun size={16} />}
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-icon"
            onClick={handleLogout}
            aria-label="Log out"
          >
            <LogOut size={16} />
          </button>
        </nav>
      </header>

      <div className="app-main-grid">
        <main className="workspace-pane">
          {tab === 'chat' && (
            <ChatView
              messages={messages}
              streaming={streaming}
              preview={preview}
              liveOrder={orders.find((o) => o.order_id === trackedOrderId) ?? null}
              onSendMessage={handleSendMessage}
              onResetChat={handleResetChat}
              onConfirmOrder={handleConfirmOrder}
              onCancelPreview={handleCancelPreview}
            />
          )}
          {tab === 'browse' && (
            <BrowseView
              cart={cart}
              onAddToCart={(id, q) => handleUpdateQty(id, q)}
              onError={(m) => showToast('error', m)}
            />
          )}
          {tab === 'orders' && (
            <OrdersView
              orders={orders}
              loading={ordersLoading}
              onRefresh={() => void api.listOrders().then((r) => setOrders(r.orders))}
              onOrderUpdated={handleOrderUpdated}
              onError={(m) => showToast('error', m)}
              onSuccess={(m) => showToast('success', m)}
            />
          )}
          {tab === 'profile' && (
            <ProfileView
              user={user}
              mcpToken={mcpToken}
              onUserUpdated={(u) => {
                setUser(u);
                void api.getCart().then((r) => applyCart(r));
              }}
              onTokenMinted={setMcpToken}
              onSuccess={(m) => showToast('success', m)}
              onError={(m) => showToast('error', m)}
            />
          )}
        </main>

        {/* Desktop 360px Live Cart Sidebar */}
        <aside className="cart-sidebar" aria-label="Live cart and order preview">
          <CartPanel
            cart={cart}
            preview={preview}
            group={group}
            busy={cartBusy}
            onUpdateQty={(id, q) => void handleUpdateQty(id, q)}
            onClearCart={() => void handleClearCart()}
            onShareCart={() => void handleShareCart()}
            onPreviewOrder={() => void handlePreviewOrder()}
            onConfirmOrder={(id) => void handleConfirmOrder(id)}
            onCancelPreview={handleCancelPreview}
          />
        </aside>
      </div>

      {/* Mobile Cart Bar */}
      <div className="mobile-cart-drawer-bar">
        <div className="text-small tabular-nums" style={{ fontWeight: 600 }}>
          {cartItemCount > 0 ? `${cartItemCount} item(s) • ₹${cart?.total_inr ?? 0}` : 'Cart empty'}
        </div>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => setMobileCartOpen(true)}
        >
          <ChevronUp size={16} /> View Cart
        </button>
      </div>

      {mobileCartOpen && (
        <div className="mobile-cart-sheet" role="dialog" aria-modal="true" aria-label="Cart">
          <div className="mobile-cart-sheet-inner">
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 8 }}>
              <button
                type="button"
                className="btn btn-secondary btn-icon"
                onClick={() => setMobileCartOpen(false)}
                aria-label="Close cart"
              >
                <X size={18} />
              </button>
            </div>
            <CartPanel
              cart={cart}
              preview={preview}
              group={group}
              busy={cartBusy}
              onUpdateQty={(id, q) => void handleUpdateQty(id, q)}
              onClearCart={() => void handleClearCart()}
              onShareCart={() => void handleShareCart()}
              onPreviewOrder={() => void handlePreviewOrder()}
              onConfirmOrder={(id) => void handleConfirmOrder(id)}
              onCancelPreview={handleCancelPreview}
            />
          </div>
        </div>
      )}

      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="toast"
          style={{
            backgroundColor: toast.kind === 'error' ? 'var(--color-danger-bg)' : 'var(--color-success-bg)',
            color: toast.kind === 'error' ? 'var(--color-danger)' : 'var(--color-success)',
            border: '1px solid currentColor',
          }}
        >
          {toast.text}
        </div>
      )}
    </div>
  );
}
export default App;
