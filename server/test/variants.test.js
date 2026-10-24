import { test } from "node:test";
import assert from "node:assert/strict";
import { adminGraphql } from "../src/shopify.js";
import { createCalculatorVariant, deleteCalculatorVariant } from "../src/variants.js";

const PRODUCT = `gid://shopify/Product/${process.env.CALCULATOR_PRODUCT_ID}`;

async function readVariants() {
    const data = await adminGraphql(
        `query($id: ID!) { product(id: $id) { variants(first: 50) { nodes {
            id title price inventoryItem { tracked measurement { weight { value unit } } }
        } } } }`,
        { id: PRODUCT }
    );
    return data.product.variants.nodes;
}

// Tests variants.js against the real staging dev store: a variant is created with the
// exact price, weight and untracked inventory we pass in, the Default variant cannot be
// deleted, and deleting the test variant leaves the product as it was.
//
// Setup: the staging check refuses to run on any other store (this makes real writes);
// `before` snapshots the variants so the end state can be compared; the known values
// (123.45, 1000) give the assertions an exact answer; `finally` deletes the test variant
// even if a check fails, so reruns start clean.
test("create then delete a variant on the staging store", async () => {
    assert.match(process.env.SHOPIFY_SHOP, /^litemetal-staging/, "refusing to run off staging");

    const before = await readVariants();
    let id;
    try {
        id = await createCalculatorVariant({ total: 123.45, weightGrams: 1000 });

        const v = (await readVariants()).find((x) => x.id === id);
        assert.ok(v.title.startsWith("CustomOption-"));
        assert.equal(v.price, "123.45");
        assert.equal(v.inventoryItem.tracked, false);
        assert.equal(v.inventoryItem.measurement.weight.value, 1000);
        assert.equal(v.inventoryItem.measurement.weight.unit, "GRAMS");

        const base = before.find((x) => !x.title.startsWith("CustomOption-"));
        await assert.rejects(() => deleteCalculatorVariant(base.id), /non-calculator/);
    } finally {
        if (id) await deleteCalculatorVariant(id);
    }

    const after = await readVariants();
    assert.equal(after.length, before.length);
    assert.ok(after.some((x) => x.title === "Default Title"));
});