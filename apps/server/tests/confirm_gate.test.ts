import { describe, expect, it } from 'vitest';
import { isAffirmativeConfirmation } from '../src/agent/chat.js';
import { seedDatabase } from '../src/db/seed.js';
import { createEvalUserAndToken } from '../src/services/auth.js';
import { addToCart } from '../src/services/cart.js';
import {
  approveConfirmationHuman,
  isConfirmationHumanApproved,
  placeOrder,
  previewOrder,
} from '../src/services/order.js';
import { searchRestaurants } from '../src/services/search.js';

describe('Genie Agent Confirm Gate Tests', () => {
  it('recognizes affirmative confirmations and rejects ambiguous/modifying messages', () => {
    expect(isAffirmativeConfirmation('yes')).toBe(true);
    expect(isAffirmativeConfirmation('Yes, place the order.')).toBe(true);
    expect(isAffirmativeConfirmation('confirm')).toBe(true);
    expect(isAffirmativeConfirmation('Haan kar do')).toBe(true);

    expect(isAffirmativeConfirmation('yes but change it to 2')).toBe(false);
    expect(isAffirmativeConfirmation('yes add gulab jamun too')).toBe(false);
    expect(isAffirmativeConfirmation('no cancel')).toBe(false);
    expect(isAffirmativeConfirmation('swap the paneer for something less spicy')).toBe(false);
  });

  it('blocks placeOrder with requireHumanApproval until human approval is recorded', async () => {
    await seedDatabase();
    const { user } = await createEvalUserAndToken({
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
      budget: 800,
    });

    const found = await searchRestaurants(user.id, { veg_only: true });
    const openRest = found.restaurants.find((r) => r.is_open)!;
    const dish = openRest.matching_dishes[0]!;

    await addToCart(user.id, { dish_id: dish.id, quantity: 1 });
    const preview = await previewOrder(user.id);

    expect(await isConfirmationHumanApproved(user.id, preview.confirmation_id)).toBe(false);

    // Without human approval, agent-gated placeOrder must fail
    await expect(
      placeOrder(user.id, { confirmation_id: preview.confirmation_id, requireHumanApproval: true })
    ).rejects.toMatchObject({ code: 'CONFIRMATION_INVALID' });

    // Record human approval (UI Confirm button or "yes")
    await approveConfirmationHuman(user.id, preview.confirmation_id);
    expect(await isConfirmationHumanApproved(user.id, preview.confirmation_id)).toBe(true);

    const placed = await placeOrder(user.id, {
      confirmation_id: preview.confirmation_id,
      requireHumanApproval: true,
    });
    expect(placed.kind).toBe('placed');
  });
});
