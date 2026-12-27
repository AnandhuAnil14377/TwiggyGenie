import { Router } from 'express';
import { z } from 'zod';
import {
  createEvalUserAndToken,
  getUserProfile,
  loginUser,
  mintApiTokenForUser,
  signupUser,
  updateUserProfile,
} from '../services/auth.js';
import { addToCart, clearCart, viewCart } from '../services/cart.js';
import {
  approveConfirmationHuman,
  cancelOrder,
  listOrders,
  placeOrder,
  previewOrder,
  trackOrder,
  voidPendingConfirmations,
} from '../services/order.js';
import { addGroupItem, createGroupLink, getGroupInfo, viewGroup } from '../services/group.js';
import { getMenu, searchRestaurants } from '../services/search.js';
import { createRateLimiter, requireWebAuth, SESSION_COOKIE_NAME } from './middleware.js';

const DietSchema = z.enum(['veg', 'jain', 'eggetarian', 'nonveg']);

const SignupSchema = z.object({
  email: z.string().email(),
  password: z.string().min(6).max(128),
  name: z.string().min(1).max(80).optional(),
  diet: DietSchema.optional(),
  allergens: z.array(z.string().min(1).max(40)).max(20).optional(),
  budget: z.number().positive().max(100000).optional(),
  city: z.string().min(1).max(50).optional(),
  address: z.string().min(1).max(200).optional(),
});

const LoginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

const EvalTokenSchema = z.object({
  diet: DietSchema,
  allergens: z.array(z.string().min(1).max(40)).max(20).default([]),
  city: z.string().min(1).max(50),
  budget: z.number().positive().max(100000).default(500),
  address: z.string().min(1).max(200).optional(),
});

const UpdateProfileSchema = z.object({
  name: z.string().min(1).max(80).optional(),
  diet: DietSchema.optional(),
  allergens: z.array(z.string().min(1).max(40)).max(20).optional(),
  defaultBudgetInr: z.number().positive().max(100000).optional(),
  city: z.string().min(1).max(50).optional(),
  address: z.string().min(1).max(200).optional(),
});

const CartItemSchema = z.object({
  dish_id: z.string().min(1),
  quantity: z.number().int().min(0).max(25),
  replace_cart: z.boolean().optional(),
});

const GroupItemSchema = z.object({
  name: z.string().trim().min(1).max(30),
  dish_id: z.string().min(1).max(40),
});

const cartResponse = async (userId: string) => ({
  cart: await viewCart(userId),
  group: await getGroupInfo(userId),
});

export function createApiRouter(): Router {
  const router = Router();

  const authLimiter = createRateLimiter(30);
  const evalLimiter = createRateLimiter(120);
  // Friends often share one network, and each open page refreshes 12 times a minute.
  const groupViewLimiter = createRateLimiter(300);
  const groupAddLimiter = createRateLimiter(60);

  // Auth routes
  router.post('/auth/signup', authLimiter, async (req, res, next) => {
    try {
      const body = SignupSchema.parse(req.body);
      const { user, sessionJwt, bearerToken } = await signupUser({
        email: body.email,
        password: body.password,
        name: body.name,
        diet: body.diet,
        allergens: body.allergens,
        budgetInr: body.budget,
        city: body.city,
        address: body.address,
      });

      res.cookie(SESSION_COOKIE_NAME, sessionJwt, {
        httpOnly: true,
        sameSite: 'lax',
        secure: process.env.NODE_ENV === 'production',
        maxAge: 7 * 24 * 60 * 60 * 1000,
      });

      res.status(201).json({ user, mcpToken: bearerToken });
    } catch (err) {
      next(err);
    }
  });

  router.post('/auth/login', authLimiter, async (req, res, next) => {
    try {
      const body = LoginSchema.parse(req.body);
      const { user, sessionJwt, bearerToken } = await loginUser(body);

      res.cookie(SESSION_COOKIE_NAME, sessionJwt, {
        httpOnly: true,
        sameSite: 'lax',
        secure: process.env.NODE_ENV === 'production',
        maxAge: 7 * 24 * 60 * 60 * 1000,
      });

      res.json({ user, mcpToken: bearerToken });
    } catch (err) {
      next(err);
    }
  });

  router.post('/auth/logout', (_req, res) => {
    res.clearCookie(SESSION_COOKIE_NAME);
    res.json({ ok: true });
  });

  router.post('/auth/mcp-token', requireWebAuth, async (req, res, next) => {
    try {
      const token = await mintApiTokenForUser(req.currentUser!.id);
      res.json({ token });
    } catch (err) {
      next(err);
    }
  });

  // Eval token contract
  router.post('/eval/token', evalLimiter, async (req, res, next) => {
    try {
      const body = EvalTokenSchema.parse(req.body);
      const { token, user } = await createEvalUserAndToken(body);
      res.status(201).json({ token, user_id: user.id });
    } catch (err) {
      next(err);
    }
  });

  // Profile
  router.get('/profile', requireWebAuth, async (req, res, next) => {
    try {
      const user = await getUserProfile(req.currentUser!.id);
      res.json({ user });
    } catch (err) {
      next(err);
    }
  });

  router.put('/profile', requireWebAuth, async (req, res, next) => {
    try {
      const body = UpdateProfileSchema.parse(req.body);
      const user = await updateUserProfile(req.currentUser!.id, body);
      res.json({ user });
    } catch (err) {
      next(err);
    }
  });

  // Restaurants & Menus
  router.get('/restaurants', requireWebAuth, async (req, res, next) => {
    try {
      const q = req.query;
      const result = await searchRestaurants(req.currentUser!.id, {
        cuisine: typeof q.cuisine === 'string' ? q.cuisine : undefined,
        veg_only: q.veg_only === 'true',
        max_price: q.max_price ? Number(q.max_price) : undefined,
        min_rating: q.min_rating ? Number(q.min_rating) : undefined,
        max_eta_minutes: q.max_eta_minutes ? Number(q.max_eta_minutes) : undefined,
        query: typeof q.query === 'string' ? q.query : undefined,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get('/restaurants/:id/menu', requireWebAuth, async (req, res, next) => {
    try {
      const maxPrice = req.query.max_price ? Number(req.query.max_price) : undefined;
      const maxSpice = req.query.max_spice ? Number(req.query.max_spice) : undefined;
      const result = await getMenu(req.currentUser!.id, {
        restaurant_id: String(req.params.id),
        max_price: maxPrice,
        max_spice: maxSpice,
        include_unavailable: req.query.include_unavailable === 'true',
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // Cart
  router.get('/cart', requireWebAuth, async (req, res, next) => {
    try {
      res.json(await cartResponse(req.currentUser!.id));
    } catch (err) {
      next(err);
    }
  });

  router.post('/cart/items', requireWebAuth, async (req, res, next) => {
    try {
      const body = CartItemSchema.parse(req.body);
      await addToCart(req.currentUser!.id, body);
      res.json(await cartResponse(req.currentUser!.id));
    } catch (err) {
      next(err);
    }
  });

  router.delete('/cart', requireWebAuth, async (req, res, next) => {
    try {
      await clearCart(req.currentUser!.id);
      res.json(await cartResponse(req.currentUser!.id));
    } catch (err) {
      next(err);
    }
  });

  // Group orders: the host shares a link, friends add dishes without an account
  router.post('/group', requireWebAuth, async (req, res, next) => {
    try {
      res.status(201).json({ code: await createGroupLink(req.currentUser!.id) });
    } catch (err) {
      next(err);
    }
  });

  router.get('/group/:code', groupViewLimiter, async (req, res, next) => {
    try {
      res.json(await viewGroup(String(req.params.code)));
    } catch (err) {
      next(err);
    }
  });

  router.post('/group/:code/items', groupAddLimiter, async (req, res, next) => {
    try {
      const body = GroupItemSchema.parse(req.body);
      res.json(await addGroupItem(String(req.params.code), body));
    } catch (err) {
      next(err);
    }
  });

  // Orders & Confirmation
  router.post('/orders/preview', requireWebAuth, async (req, res, next) => {
    try {
      const body = z
        .object({ max_total: z.number().positive().optional() })
        .parse(req.body ?? {});
      const preview = await previewOrder(req.currentUser!.id, body);
      res.json({ preview });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/orders/preview', requireWebAuth, async (req, res, next) => {
    try {
      await voidPendingConfirmations(req.currentUser!.id);
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  router.post('/orders/confirm', requireWebAuth, async (req, res, next) => {
    try {
      const body = z
        .object({ confirmation_id: z.string().uuid() })
        .parse(req.body);
      await approveConfirmationHuman(req.currentUser!.id, body.confirmation_id);
      const outcome = await placeOrder(req.currentUser!.id, {
        confirmation_id: body.confirmation_id,
        requireHumanApproval: true,
      });
      if (outcome.kind === 'second_confirmation_required') {
        res.status(202).json({ second_confirmation: outcome });
        return;
      }
      res.status(201).json({ order: outcome });
    } catch (err) {
      next(err);
    }
  });

  router.post('/orders', requireWebAuth, async (req, res, next) => {
    try {
      const body = z.object({ confirmation_id: z.string().uuid() }).parse(req.body);
      const outcome = await placeOrder(req.currentUser!.id, {
        confirmation_id: body.confirmation_id,
      });
      if (outcome.kind === 'second_confirmation_required') {
        res.status(202).json({ second_confirmation: outcome });
        return;
      }
      res.status(201).json({ order: outcome });
    } catch (err) {
      next(err);
    }
  });

  router.get('/orders', requireWebAuth, async (req, res, next) => {
    try {
      const orders = await listOrders(req.currentUser!.id);
      res.json({ orders });
    } catch (err) {
      next(err);
    }
  });

  router.get('/orders/:id', requireWebAuth, async (req, res, next) => {
    try {
      const order = await trackOrder(req.currentUser!.id, String(req.params.id));
      res.json({ order });
    } catch (err) {
      next(err);
    }
  });

  router.post('/orders/:id/cancel', requireWebAuth, async (req, res, next) => {
    try {
      const result = await cancelOrder(req.currentUser!.id, String(req.params.id));
      res.json({ result });
    } catch (err) {
      next(err);
    }
  });

  // SSE stream for live order status tracking (G3 bonus + ARCHITECTURE.md section 5)
  router.get('/orders/:id/events', requireWebAuth, async (req, res, next) => {
    try {
      const userId = req.currentUser!.id;
      const orderId = String(req.params.id);

      // Verify ownership before starting SSE
      const initial = await trackOrder(userId, orderId);

      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders?.();

      const sendEvent = (data: unknown) => {
        res.write(`data: ${JSON.stringify(data)}\n\n`);
      };

      sendEvent(initial);

      if (initial.status === 'DELIVERED' || initial.status === 'CANCELLED') {
        res.end();
        return;
      }

      const interval = setInterval(async () => {
        try {
          const latest = await trackOrder(userId, orderId);
          sendEvent(latest);
          if (latest.status === 'DELIVERED' || latest.status === 'CANCELLED') {
            clearInterval(interval);
            res.end();
          }
        } catch {
          clearInterval(interval);
          res.end();
        }
      }, 2000);

      req.on('close', () => {
        clearInterval(interval);
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
