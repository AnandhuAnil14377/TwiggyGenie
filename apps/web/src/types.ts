export type DietType = 'veg' | 'jain' | 'eggetarian' | 'nonveg';
export type OrderStatus =
  | 'PLACED'
  | 'ACCEPTED'
  | 'PREPARING'
  | 'OUT_FOR_DELIVERY'
  | 'DELIVERED'
  | 'CANCELLED';

export interface UserProfile {
  id: string;
  email: string;
  name: string;
  diet: DietType;
  allergens: string[];
  defaultBudgetInr: number;
  defaultBudgetPaise: number;
  city: string;
  address: string;
  lat: number;
  lng: number;
}

export interface Dish {
  id: string;
  restaurant_id: string;
  name: string;
  price_inr: number;
  price_paise: number;
  veg: boolean;
  contains_egg: boolean;
  jain_friendly: boolean;
  spice_level: number; // 0 (none) to 5 (hottest)
  allergens: string[];
  prep_minutes: number;
  eta_minutes: number;
  available: boolean;
}

export interface Restaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  rating: number;
  is_open: boolean;
  open_hours: string;
  travel_minutes: number;
  eta_minutes: number;
  matching_dishes: Dish[];
}

export interface CartItem {
  dish_id: string;
  name: string;
  quantity: number;
  unit_price_inr: number;
  line_total_inr: number;
  veg: boolean;
  contains_egg: boolean;
  jain_friendly: boolean;
  spice_level: number; // 0 (none) to 5 (hottest)
  allergens: string[];
  prep_minutes: number;
}

export interface CartView {
  cart_id: string | null;
  version: number;
  restaurant: {
    id: string;
    name: string;
    city: string;
    is_open: boolean;
  } | null;
  items: CartItem[];
  subtotal_inr: number;
  delivery_fee_inr: number;
  total_inr: number;
  budget_inr: number;
  eta_minutes: number | null;
  warnings: string[];
}

/** Set while the cart is shared; `added_by` maps a dish id to the friends who added it. */
export interface GroupInfo {
  code: string;
  added_by: Record<string, string>;
}

export interface CartResponse {
  cart: CartView;
  group: GroupInfo | null;
}

export interface GroupOrder {
  host_name: string;
  restaurant: { name: string; cuisine: string; is_open: boolean };
  items: Array<{ dish_id: string; name: string; quantity: number; line_total_inr: number; added_by: string | null }>;
  total_inr: number;
  menu: Array<
    Pick<Dish, 'id' | 'name' | 'price_inr' | 'veg' | 'contains_egg' | 'jain_friendly' | 'spice_level' | 'allergens'>
  >;
}

export interface OrderPreview {
  /** Missing on the second confirmation above ₹2,000. */
  cart_version?: number;
  confirmation_id: string;
  stage: number;
  restaurant: { id: string; name: string };
  items: Array<{
    dish_id: string;
    name: string;
    quantity: number;
    unit_price_inr: number;
    line_total_inr: number;
  }>;
  total_inr: number;
  max_total_inr: number;
  eta_minutes: number;
  address: string;
  expires_at: string;
  requires_second_confirmation: boolean;
  code?: string;
  message?: string;
}

export interface OrderDetail {
  order_id: string;
  restaurant_id: string;
  restaurant_name: string;
  status: OrderStatus;
  total_inr: number;
  eta_minutes: number;
  remaining_minutes: number;
  progress_percent: number;
  placed_at: string;
  cancelled_at: string | null;
  history: Array<{ status: OrderStatus; at: string; reached: boolean }>;
  items: Array<{ dish_id: string; name: string; quantity: number; unit_price_inr: number }>;
}

export interface ToolTraceItem {
  id: string;
  name: string;
  label: string;
  input: unknown;
  output?: unknown;
  status: 'running' | 'success' | 'error';
  error?: string;
}

export interface ChatMessageItem {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  toolCalls?: ToolTraceItem[];
  status?: 'streaming' | 'complete' | 'failed';
}
