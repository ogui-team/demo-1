# Commerce ledger

The server opens `commerce/commerce.sqlite` under `GAME_DATA_DIR` when it starts.
The store is additive: character, quest, and inventory persistence remain in their
existing JSON stores. SQLite uses WAL, foreign keys, and an append-only financial
ledger; payment events and cosmetic entitlements are committed transactionally.

## Server API

- `GET /api/commerce/shop` returns the UTC-day rotation and only lists providers
  that are configured for that product.
- `POST /api/commerce/checkout` accepts `{ "productId": "...", "provider":
  "stripe" | "paypal" }` from a signed-in, non-guest account. The server chooses
  the amount and provider product identifiers; caller-supplied prices and return
  URLs are not accepted.
- `POST /api/commerce/checkout/paypal/capture` accepts the PayPal order `token`
  after buyer approval. It fetches the order from PayPal, checks its account
  owner, and captures it server-side. The completed entitlement is also
  idempotently reconciled with the provider webhook.
- `GET /api/commerce/entitlements` returns the signed-in account's owned
  cosmetic product ids and currently equipped product id.
- `PUT /api/commerce/equipped` accepts `{ "productId": "..." }` to equip an
  owned cosmetic or `{ "productId": null }` to unequip. Ownership and catalog
  membership are checked by the server.
- `GET /api/commerce/entitlements/:productId` reports the signed-in account's
  server-owned entitlement.
- Stripe and PayPal webhooks are mounted at
  `/api/commerce/webhooks/stripe` and `/api/commerce/webhooks/paypal`. Stripe
  validates the raw-body HMAC and timestamp. PayPal validates each event with
  PayPal's verification API. Invalid signatures never reach the ledger.

Products are configured with `COMMERCE_PRODUCTS_JSON`, for example:

```json
[
  {
    "id": "cape_blue",
    "kind": "cosmetic",
    "name": "Blue cape",
    "description": "A cosmetic cape",
    "currency": "EUR",
    "amountMinor": 499,
    "stripePriceId": "price_configured_in_stripe"
  }
]
```

`amountMinor` is the currency's minor unit (for example 499 EUR cents). The
Stripe price is fetched and checked for active one-time mode, amount, and
currency before creating checkout. The same server amount is used to create
PayPal orders. PayPal order ids are persisted with their owner, product, and
price before the approval URL is returned; captures and webhooks must match
that registration. Set
`COMMERCE_RETURN_URL` to the fixed HTTPS game origin (HTTP is accepted only for
localhost), never from a request parameter. Provider secrets are read only
from environment variables:

- Stripe: `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`
- PayPal: `PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET`, `PAYPAL_WEBHOOK_ID`,
  and `PAYPAL_ENVIRONMENT=sandbox|live` (defaults to sandbox)
- Rotation: optional `COMMERCE_ROTATION_SIZE` (defaults to 3)

With products or provider credentials absent, shop purchases are unavailable;
there is no client-side or development-success fallback. Register Stripe
`checkout.session.completed`, `checkout.session.async_payment_succeeded`,
`charge.refunded`, and `charge.dispute.created` events. Register PayPal
`PAYMENT.CAPTURE.COMPLETED`, `PAYMENT.CAPTURE.REFUNDED`, and
`PAYMENT.CAPTURE.REVERSED`.

The main menu opens the cosmetic shop. It reads the daily catalog and account
entitlements, sends checkout and equip requests to the server, and refreshes
ownership after a provider return. The equipped product id is loaded before
multiplayer join. The server independently checks ownership when a player joins
or changes appearance, so an unowned cosmetic is removed before it is
replicated. The client renders the equipped product as a color-coded cape on
local and remote avatars; this is a shared placeholder presentation for the
current cosmetic catalog, not product-specific art.

The database is closed during the server's `SIGTERM` shutdown path. Its directory
is covered by the existing `GAME_DATA_DIR` deployment write path and must be
included in backups.
