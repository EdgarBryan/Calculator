// Credential check. Run: node src/check-token.js
//
// 1. Asks Shopify for a token (proves client id/secret, install and org match).
// 2. Makes one read-only request with it (proves the token works).
// Prints results only. Never prints the token or the secret.

import "dotenv/config";
import { getTokenInfo, adminGraphql, ShopifyError } from "./shopify.js";

const PRODUCT_ID = process.env.CALCULATOR_PRODUCT_ID;

try {
  const info = await getTokenInfo();
  console.log(`token request:   OK (expires in ${info.expiresInSeconds}s)`);
  console.log(`scopes granted:  ${info.scope}`);

  const data = await adminGraphql(`{ shop { name myshopifyDomain } }`);
  console.log(`test query:      OK, shop = ${data.shop.myshopifyDomain} ("${data.shop.name}")`);

  if (PRODUCT_ID) {
    const p = await adminGraphql(
      `query($id: ID!) { product(id: $id) { title status options { name values } variantsCount { count } } }`,
      { id: `gid://shopify/Product/${PRODUCT_ID}` }
    );
    if (!p.product) {
      console.log(`product ${PRODUCT_ID}: NOT FOUND on this store (check CALCULATOR_PRODUCT_ID)`);
      process.exitCode = 1;
    } else {
      const { title, status, options, variantsCount } = p.product;
      console.log(`product:         "${title}", ${status}, ${variantsCount.count} variant(s)`);
      for (const o of options) console.log(`  option "${o.name}": ${o.values.join(", ")}`);
    }
  }
} catch (err) {
  if (err instanceof ShopifyError) {
    console.error(`FAILED [${err.code}]: ${err.message}`);
  } else {
    console.error(`FAILED: ${err.message}`);
  }
  process.exitCode = 1;
}
