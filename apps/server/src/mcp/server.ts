import {
  createMcpHandler,
  McpServer,
  OAuthError,
  OAuthErrorCode,
  type AuthInfo,
  type OAuthTokenVerifier,
} from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { originValidation, requireBearerAuth } from '@modelcontextprotocol/express';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod/v4';
import { config } from '../config.js';
import { verifyBearerToken } from '../services/auth.js';
import { addToCart, viewCart } from '../services/cart.js';
import { TwiggyError } from '../services/errors.js';
import { cancelOrder, placeOrder, previewOrder, trackOrder } from '../services/order.js';
import { getMenu, searchRestaurants } from '../services/search.js';

function toolError(err: unknown) {
  if (err instanceof TwiggyError) {
    const payload = {
      error: {
        code: err.code,
        message: err.message,
        ...(err.details ?? {}),
      },
    };
    return {
      isError: true as const,
      content: [{ type: 'text' as const, text: JSON.stringify(payload) }],
    };
  }
  const message = err instanceof Error ? err.message : 'Unexpected tool error';
  return {
    isError: true as const,
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify({ error: { code: 'INTERNAL_ERROR', message } }),
      },
    ],
  };
}

function toolSuccess<T extends Record<string, unknown>>(data: T) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(data) }],
    structuredContent: data,
  };
}

const DishSchema = z.object({
  id: z.string(),
  restaurant_id: z.string(),
  name: z.string(),
  price_inr: z.number(),
  price_paise: z.number(),
  veg: z.boolean(),
  contains_egg: z.boolean(),
  jain_friendly: z.boolean(),
  spice_level: z.number().describe('0 (none) to 5 (hottest)'),
  allergens: z.array(z.string()),
  prep_minutes: z.number(),
  eta_minutes: z.number(),
  available: z.boolean(),
});

const CartItemOutputSchema = z.object({
  dish_id: z.string(),
  name: z.string(),
  quantity: z.number(),
  unit_price_inr: z.number(),
  unit_price_paise: z.number(),
  line_total_inr: z.number(),
  line_total_paise: z.number(),
  veg: z.boolean(),
  contains_egg: z.boolean(),
  jain_friendly: z.boolean(),
  spice_level: z.number().describe('0 (none) to 5 (hottest)'),
  allergens: z.array(z.string()),
  prep_minutes: z.number(),
});

const CartOutputSchema = z.object({
  cart_id: z.string().nullable(),
  version: z.number(),
  restaurant: z
    .object({
      id: z.string(),
      name: z.string(),
      city: z.string(),
      is_open: z.boolean(),
    })
    .nullable(),
  items: z.array(CartItemOutputSchema),
  subtotal_inr: z.number(),
  subtotal_paise: z.number(),
  delivery_fee_inr: z.number(),
  delivery_fee_paise: z.number(),
  total_inr: z.number(),
  total_paise: z.number(),
  budget_inr: z.number(),
  budget_paise: z.number(),
  eta_minutes: z.number().nullable(),
  warnings: z.array(z.string()),
});

export function createTwiggyMcpServer(userId: string): McpServer {
  const server = new McpServer({
    name: 'twiggy-genie-mcp',
    version: '1.0.0',
  });

  // 1. search_restaurants
  server.registerTool(
    'search_restaurants',
    {
      title: 'Search Restaurants',
      description:
        "Search open and closed restaurants and safe dishes in the user's city. Matching dishes that conflict with the user's allergens or diet are left out and counted in excluded_count. Prices are in INR.",
      inputSchema: z.object({
        cuisine: z.string().optional().describe('Optional cuisine filter, one of: Biryani, Chinese, Desserts, Healthy, North Indian, Seafood, South Indian, Street Food'),
        veg_only: z.boolean().optional().describe('Set true to restrict to pure vegetarian dishes'),
        max_price: z.number().positive().optional().describe('Maximum dish price in INR (e.g. 300 for ₹300)'),
        min_rating: z.number().min(1).max(5).optional().describe('Minimum restaurant rating (1.0 to 5.0)'),
        max_eta_minutes: z.number().positive().optional().describe('Maximum delivery ETA in minutes'),
        query: z.string().optional().describe('Dish, restaurant or spice level (mild, medium, spicy). Every word must match; separate alternatives with commas, e.g. "veg biryani, pulao"'),
      }),
      outputSchema: z.object({
        city: z.string(),
        excluded_count: z.number(),
        restaurants: z.array(
          z.object({
            id: z.string(),
            name: z.string(),
            city: z.string(),
            cuisine: z.string(),
            rating: z.number(),
            is_open: z.boolean(),
            open_hours: z.string(),
            travel_minutes: z.number(),
            eta_minutes: z.number(),
            matching_dishes: z.array(DishSchema),
          })
        ),
      }),
    },
    async (args) => {
      try {
        const res = await searchRestaurants(userId, args);
        return toolSuccess(res);
      } catch (err) {
        return toolError(err);
      }
    }
  );

  // 2. get_menu
  server.registerTool(
    'get_menu',
    {
      title: 'Get Restaurant Menu',
      description:
        'Fetch safe menu dishes for a restaurant. Dishes matching user allergens or violating diet are excluded.',
      inputSchema: z.object({
        restaurant_id: z.string().min(1).describe('Restaurant ID, e.g. R001'),
        max_price: z.number().positive().optional().describe('Maximum dish price in INR'),
        max_spice: z.number().min(0).max(5).optional().describe('Maximum spice level, 0 (none) to 5 (hottest)'),
      }),
      outputSchema: z.object({
        restaurant: z.object({
          id: z.string(),
          name: z.string(),
          city: z.string(),
          cuisine: z.string(),
          rating: z.number(),
          is_open: z.boolean(),
          open_hours: z.string(),
          travel_minutes: z.number(),
        }),
        dishes: z.array(DishSchema),
        excluded_count: z.number(),
      }),
    },
    async (args) => {
      try {
        const res = await getMenu(userId, args);
        return toolSuccess(res);
      } catch (err) {
        return toolError(err);
      }
    }
  );

  // 3. add_to_cart
  server.registerTool(
    'add_to_cart',
    {
      title: 'Add or Update Cart Item',
      description:
        'Add a dish or set its quantity in the cart (quantity 0 removes it). Enforces allergen, diet, open-restaurant, and single-restaurant rules.',
      inputSchema: z.object({
        dish_id: z.string().min(1).describe('Dish ID, e.g. D0001'),
        quantity: z.number().int().min(0).max(25).default(1).describe('Final quantity in the cart, not the amount to add (0 removes the dish)'),
        replace_cart: z
          .boolean()
          .optional()
          .describe('Deletes the current cart first. Pass true only after the user agreed to lose those items; asking for a dish from another restaurant is not agreement'),
      }),
      outputSchema: CartOutputSchema,
    },
    async (args) => {
      try {
        const cart = await addToCart(userId, args);
        return toolSuccess(cart as unknown as Record<string, unknown>);
      } catch (err) {
        return toolError(err);
      }
    }
  );

  // 4. view_cart
  server.registerTool(
    'view_cart',
    {
      title: 'View Cart',
      description: 'View the current items, total in INR, ETA, and any guardrail warnings in the cart.',
      inputSchema: z.object({}),
      outputSchema: CartOutputSchema,
    },
    async () => {
      try {
        const cart = await viewCart(userId);
        return toolSuccess(cart as unknown as Record<string, unknown>);
      } catch (err) {
        return toolError(err);
      }
    }
  );

  // 5. preview_order
  server.registerTool(
    'preview_order',
    {
      title: 'Preview Order',
      description:
        'Validate cart against allergens, diet, opening hours, and budget, and generate a short-lived confirmation_id.',
      inputSchema: z.object({
        max_total: z
          .number()
          .positive()
          .optional()
          .describe('Optional budget override in INR for this order (e.g. 600 for ₹600)'),
      }),
      outputSchema: z.object({
        cart_version: z.number(),
        confirmation_id: z.string(),
        stage: z.number(),
        restaurant: z.object({ id: z.string(), name: z.string() }),
        items: z.array(
          z.object({
            dish_id: z.string(),
            name: z.string(),
            quantity: z.number(),
            unit_price_inr: z.number(),
            line_total_inr: z.number(),
          })
        ),
        total_inr: z.number(),
        total_paise: z.number(),
        max_total_inr: z.number(),
        eta_minutes: z.number(),
        address: z.string(),
        expires_at: z.string(),
        requires_second_confirmation: z.boolean(),
      }),
    },
    async (args) => {
      try {
        const preview = await previewOrder(userId, args);
        return toolSuccess(preview as unknown as Record<string, unknown>);
      } catch (err) {
        return toolError(err);
      }
    }
  );

  // 6. place_order
  server.registerTool(
    'place_order',
    {
      title: 'Place Order',
      description:
        'Place the order using a valid confirmation_id from preview_order. Totals strictly above ₹2,000 require a second confirmation call with the returned stage-2 confirmation_id.',
      inputSchema: z.object({
        confirmation_id: z.string().uuid().describe('Confirmation ID returned by preview_order (or stage 2)'),
      }),
      outputSchema: z.object({
        kind: z.enum(['placed', 'second_confirmation_required']),
        code: z.string().optional(),
        order_id: z.string().optional(),
        status: z.string().optional(),
        confirmation_id: z.string().optional(),
        stage: z.number().optional(),
        total_inr: z.number(),
        total_paise: z.number().optional(),
        eta_minutes: z.number().optional(),
        restaurant_name: z.string().optional(),
        expires_at: z.string().optional(),
        message: z.string().optional(),
        items: z
          .array(
            z.object({
              dish_id: z.string(),
              name: z.string(),
              quantity: z.number(),
              unit_price_inr: z.number(),
            })
          )
          .optional(),
      }),
    },
    async (args) => {
      try {
        const outcome = await placeOrder(userId, { confirmation_id: args.confirmation_id });
        if (outcome.kind === 'second_confirmation_required') {
          return toolSuccess({
            kind: 'second_confirmation_required',
            code: 'SECOND_CONFIRMATION_REQUIRED',
            confirmation_id: outcome.confirmation_id,
            stage: outcome.stage,
            total_inr: outcome.total_inr,
            expires_at: outcome.expires_at,
            message: outcome.message,
          });
        }
        return toolSuccess(outcome as unknown as Record<string, unknown>);
      } catch (err) {
        return toolError(err);
      }
    }
  );

  // 7. track_order
  server.registerTool(
    'track_order',
    {
      title: 'Track Order',
      description: 'Check live order status, stage history, and remaining ETA in minutes.',
      inputSchema: z.object({
        order_id: z.string().uuid().describe('Order ID returned by place_order'),
      }),
      outputSchema: z.object({
        order_id: z.string(),
        restaurant_id: z.string(),
        restaurant_name: z.string(),
        status: z.string(),
        total_inr: z.number(),
        total_paise: z.number(),
        eta_minutes: z.number(),
        remaining_minutes: z.number(),
        progress_percent: z.number(),
        placed_at: z.string(),
        cancelled_at: z.string().nullable(),
        history: z.array(
          z.object({
            status: z.string(),
            at: z.string(),
            reached: z.boolean(),
          })
        ),
        items: z.array(
          z.object({
            dish_id: z.string(),
            name: z.string(),
            quantity: z.number(),
            unit_price_inr: z.number(),
          })
        ),
      }),
    },
    async (args) => {
      try {
        const detail = await trackOrder(userId, args.order_id);
        return toolSuccess(detail as unknown as Record<string, unknown>);
      } catch (err) {
        return toolError(err);
      }
    }
  );

  // 8. cancel_order
  server.registerTool(
    'cancel_order',
    {
      title: 'Cancel Order',
      description: 'Cancel an order if it is still in PLACED or ACCEPTED status.',
      inputSchema: z.object({
        order_id: z.string().uuid().describe('Order ID to cancel'),
      }),
      outputSchema: z.object({
        order_id: z.string(),
        status: z.string(),
      }),
    },
    async (args) => {
      try {
        const res = await cancelOrder(userId, args.order_id);
        return toolSuccess(res as unknown as Record<string, unknown>);
      } catch (err) {
        return toolError(err);
      }
    }
  );

  return server;
}

const tokenVerifier: OAuthTokenVerifier = {
  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const verified = await verifyBearerToken(token);
    if (!verified) {
      throw new OAuthError(OAuthErrorCode.InvalidToken, 'Invalid or expired bearer token');
    }
    return {
      token: verified.rawToken,
      clientId: verified.user.id,
      scopes: ['mcp:tools'],
      expiresAt: Math.floor(verified.expiresAt.getTime() / 1000),
      extra: { userId: verified.user.id },
    };
  },
};

export function createMcpRouter(): Router {
  const router = Router();

  const mcpHandler = createMcpHandler(
    (ctx) => {
      const userId =
        (ctx.authInfo?.extra?.userId as string | undefined) ?? ctx.authInfo?.clientId;
      if (!userId) {
        throw new TwiggyError('UNAUTHORIZED', 'Missing authenticated user context.', 401);
      }
      return createTwiggyMcpServer(userId);
    },
    {
      legacy: 'stateless',
      onerror: (err) => {
        console.error('[MCP] Handler error:', err);
      },
    }
  );

  const nodeHandler = toNodeHandler(mcpHandler, {
    onerror: (err) => {
      console.error('[MCP] Node adapter error:', err);
    },
  });

  // Origin header validation (allows requests with no Origin header, plus localhost/127.0.0.1/configured origin)
  const allowedOriginHostnames = ['localhost', '127.0.0.1', '[::1]'];
  try {
    const webHost = new URL(config.WEB_ORIGIN).hostname;
    if (webHost && !allowedOriginHostnames.includes(webHost)) {
      allowedOriginHostnames.push(webHost);
    }
  } catch {
    // ignore malformed WEB_ORIGIN
  }

  router.use(originValidation(allowedOriginHostnames));
  router.use(requireBearerAuth({ verifier: tokenVerifier }));

  router.all('/', async (req: Request, res: Response) => {
    await nodeHandler(req, res, req.body);
  });

  return router;
}
