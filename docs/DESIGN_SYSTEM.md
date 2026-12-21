# Twiggy Genie: Design System

## 1. Principles

1. **Safety is visible.** Diet, allergens, total and ETA are always easy to see.
2. **Show the work.** Tool calls appear as short, readable steps.
3. **Nothing happens silently.** Every order has a preview and a clear confirm.
4. **Mobile first.**

## 2. Color tokens

```css
:root {
  --color-bg: #FAFAF9;
  --color-surface: #FFFFFF;
  --color-border: #E7E5E4;
  --color-text: #1C1917;
  --color-text-muted: #57534E;
  --color-primary: #C2410C;
  --color-primary-hover: #9A3412;
  --color-on-primary: #FFFFFF;
  --color-success: #15803D;
  --color-warning: #92400E;
  --color-warning-bg: #FEF3C7;
  --color-danger: #B91C1C;
  --color-danger-bg: #FEE2E2;
  --color-veg: #15803D;
  --color-nonveg: #B91C1C;
  --color-egg: #A16207;
}
[data-theme="dark"] {
  --color-bg: #1C1917;
  --color-surface: #292524;
  --color-border: #44403C;
  --color-text: #FAFAF9;
  --color-text-muted: #D6D3D1;
  --color-primary: #FB923C;
  --color-primary-hover: #FDBA74;
  --color-on-primary: #1C1917;
  --color-success: #4ADE80;
  --color-warning: #FCD34D;
  --color-warning-bg: #451A03;
  --color-danger: #FCA5A5;
  --color-danger-bg: #450A0A;
  --color-veg: #4ADE80;
  --color-nonveg: #FCA5A5;
  --color-egg: #FACC15;
}
```

Check contrast for text (4.5:1) after any change.

## 3. Typography

Font: `Inter, system-ui, sans-serif`. Use tabular numbers for prices.

| Token | Size / line | Weight | Use |
|---|---|---|---|
| `title` | 24 / 32 | 700 | Page title |
| `heading` | 18 / 26 | 600 | Card title |
| `body` | 16 / 24 | 400 | Chat, content |
| `small` | 14 / 20 | 400 | Meta |
| `caption` | 12 / 16 | 500 | Badges |

## 4. Spacing, shape, motion

- Spacing: 4, 8, 12, 16, 24, 32, 48 px
- Radius: 8 px controls, 12 px cards, 999 px chips
- Shadow: `0 1px 3px rgb(0 0 0 / 0.08)`
- Motion: 150 to 200 ms, ease-out; honour `prefers-reduced-motion`
- Breakpoints: 640, 1024 px

## 5. Layout

```
Desktop (≥1024px)                     Mobile
┌──────────────────────┬───────────┐  ┌───────────────┐
│ Header: city, diet   │           │  │ Header        │
├──────────────────────┤ Live cart │  │ Chat          │
│ Chat + tool trace    │  360px    │  │               │
│ Input                │           │  │ Cart bar ▲    │
└──────────────────────┴───────────┘  │ Input         │
                                      └───────────────┘
```

Screens: Sign up, Log in, Profile setup, Chat, Order tracking, Order history.

## 6. Components

| Component | Content | States |
|---|---|---|
| Button | primary, secondary, danger; 44 px high | default, hover, focus, disabled, loading |
| Chat bubble | user right, Genie left | streaming, complete, failed |
| Tool trace row | icon, plain label such as "Searching restaurants"; expandable details | running, success, error |
| Restaurant card | name, rating, ETA, open state | open, closed (disabled) |
| Dish card | diet mark, name, price, spice, allergens | available, in cart, unavailable |
| Cart panel | items, quantity stepper, total, budget meter | empty, filled, over budget |
| Order preview | items, total, ETA, address, expiry countdown, Confirm and Change | ready, expired, confirming |
| High-value warning | amount and second Confirm | shown above ₹2,000 |
| Status stepper | the five order stages | done, current, upcoming, cancelled |
| Toast | short result message | success, error |

## 7. Diet and allergen marks

- Diet uses a shape **and** a text label, never color alone: Veg, Jain, Egg, Non-veg.
- Spice: "Mild", "Medium", "Hot" as text.
- Allergens: chips such as "Contains peanuts".

## 8. Content voice

Short, plain and specific.

| Situation | Copy |
|---|---|
| Preview | "2 × Paneer Tikka, ₹420, about 28 min. Place the order?" |
| Allergen block | "I didn't add this. It contains peanuts, which are on your allergen list." |
| Over budget | "This comes to ₹640, above your ₹500 budget. Change items or set a new budget?" |
| High value | "This order is ₹2,350. Please confirm once more." |
| Closed | "This restaurant is closed now. Want similar open ones?" |
| Error | "I couldn't reach the menu. Try again." |

Dish names and prices in this table are examples only.

## 9. Empty, loading and error states

- Empty chat: three example prompts.
- Empty cart: "Your cart is empty. Ask Genie for something."
- Loading: skeleton cards, not blank screens.
- Errors: say what happened and give one action.

## 10. Accessibility

- Full keyboard use with a visible 2 px focus ring.
- Touch targets at least 44 × 44 px.
- `aria-live="polite"` for new messages and status changes.
- Labels on every input and icon button.
- The expiry countdown is announced only at key moments.
