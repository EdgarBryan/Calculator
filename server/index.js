import "dotenv/config";
import express from "express";
import fetch from "node-fetch";
import cors from "cors";
import { priceOrder, PricingError } from "./src/pricing.js";
import { createCalculatorVariant } from "./src/variants.js";
import { ShopifyError } from "./src/shopify.js";
import { rateLimit } from "./src/rate-limit.js";
import { startDailySweep } from "./src/sweep.js";

const app = express();

// Render puts a proxy in front of us; trust it so req.ip is the real client.
app.set("trust proxy", 1);

// Browsers may call us only from these sites. Requests with no Origin header (curl, server
// to server, the health check) are not browser requests and are not affected by CORS.
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || "")
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);
app.use(
  cors({
    origin(origin, callback) {
      callback(null, !origin || ALLOWED_ORIGINS.includes(origin));
    },
  })
);
app.use(express.json({ limit: "20kb" }));

// 🔑 Shopify credentials
const SHOP = process.env.SHOPIFY_SHOP; // shop domain
const ACCESS_TOKEN = process.env.LEGACY_ADMIN_TOKEN; // Admin API token

// Health check
app.get("/", (req, res) => res.send("Server is alive"));

// POST endpoint to create a single variant for multiple sizes
app.post("/create-variant", async (req, res) => {
  let { product_id, option_name, price, weight } = req.body;

  if (!product_id || !option_name || !price || !weight) {
    return res.status(400).json({
      error: "product_id, option_name, price, and weight are required",
    });
  }

  try {
    // 1️⃣ Create a unique variant option name
    const uniqueOptionName = `${option_name}-${Date.now()}`;

    // 2️⃣ Create variant
    const response = await fetch(
      `https://${SHOP}/admin/api/2025-01/products/${product_id}/variants.json`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Shopify-Access-Token": ACCESS_TOKEN,
        },
        body: JSON.stringify({
          variant: {
            option1: uniqueOptionName,
            price: String(price),
            sku: `SKU-${Date.now()}`,
            inventory_management: "shopify",
            weight: weight || 0, // total weight of all sizes in grams
            weight_unit: "g",
          },
        }),
      }
    );

    const data = await response.json();
    if (!response.ok) {
      return res.status(response.status).json({ error: data });
    }

    const variant = data.variant;

    // 3️⃣ Get store location_id (needed for inventory)
    const locationRes = await fetch(
      `https://${SHOP}/admin/api/2025-01/locations.json`,
      {
        headers: {
          "X-Shopify-Access-Token": ACCESS_TOKEN,
        },
      }
    );

    const locationData = await locationRes.json();
    const locationId = locationData.locations[0].id; // pick first location

    // 4️⃣ Set inventory to 10 (or you can customize)
    const stockRes = await fetch(
      `https://${SHOP}/admin/api/2025-01/inventory_levels/set.json`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Shopify-Access-Token": ACCESS_TOKEN,
        },
        body: JSON.stringify({
          location_id: locationId,
          inventory_item_id: variant.inventory_item_id,
          available: 10,
        }),
      }
    );

    const stockData = await stockRes.json();
    if (!stockRes.ok) {
      return res.status(stockRes.status).json({ error: stockData });
    }

    // ✅ Return variant + stock confirmation
    res.status(201).json({ variant, stock: stockData });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message || String(err) });
  }
});

// New contract: the browser sends order details only, never a price. The server prices the
// order itself (pricing.js) and creates one variant at that price (variants.js).
// Body: { location: "ship" | "la", sizes: [{ w, h, depth, fabric, surface, addon, qty }] }
// Each request creates a real variant, so cap how fast one client can make them.
const createLimiter = rateLimit({ max: 10, windowMs: 60_000 });

app.post("/v2/create-variant", createLimiter, async (req, res) => {
  // DECISION PENDING (Edgar): where base_price lives. For now it comes from the environment.
  const basePrice = Number(process.env.BASE_PRICE);
  if (!Number.isFinite(basePrice) || basePrice <= 0) {
    console.error("BASE_PRICE is missing or invalid");
    return res.status(500).json({ error: "Server is not configured. Please try again later." });
  }

  try {
    // Any price, weight or product_id in the body is ignored on purpose.
    const priced = priceOrder(
      { location: req.body?.location, fulfillment: req.body?.fulfillment, sizes: req.body?.sizes },
      basePrice
    );

    const variantGid = await createCalculatorVariant({
      total: priced.total,
      weightGrams: priced.weightGrams,
    });

    res.status(201).json({
      // The cart needs the numeric id, not the GraphQL gid.
      variant_id: variantGid.split("/").pop(),
      total: priced.totalDisplay,
      shipping: priced.shipping,
      delivery: priced.delivery,
      sizes: priced.sizes,
      properties_text: priced.propertiesText,
    });
  } catch (err) {
    if (err instanceof PricingError) {
      return res.status(400).json({ error: err.message, code: err.code, field: err.field });
    }
    console.error(err);
    if (err instanceof ShopifyError) {
      return res.status(502).json({ error: "Could not create your order. Please try again." });
    }
    res.status(500).json({ error: "Something went wrong. Please try again." });
  }
});

// Malformed or oversized JSON bodies: answer with JSON instead of Express's HTML error page.
app.use((err, req, res, next) => {
  if (err.type === "entity.too.large") {
    return res.status(413).json({ error: "Request is too large." });
  }
  if (err.type === "entity.parse.failed") {
    return res.status(400).json({ error: "Request body is not valid JSON." });
  }
  next(err);
});

// Start server
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`✅ Server running on port ${PORT}`));

// Daily cleanup of old calculator variants. Off unless SWEEP_ENABLED=true, and a dry run
// (report only) unless SWEEP_DRY_RUN=false. See src/sweep.js.
if (process.env.SWEEP_ENABLED === "true") startDailySweep();
