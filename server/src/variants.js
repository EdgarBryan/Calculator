import { adminGraphql, assertNoUserErrors, ShopifyError } from "./shopify.js";

export function productGid() {
    const id = process.env.CALCULATOR_PRODUCT_ID;
    if (!id) throw new ShopifyError("CONFIG", "Missing env var: CALCULATOR_PRODUCT_ID");
    return `gid://shopify/Product/${id}`;
}

let cachedOptionName = null;

async function getOptionName() {
    if (cachedOptionName) return cachedOptionName;

    const data = await adminGraphql(
        `query($id: ID!) { product(id: $id) { options { name } } }`,
        { id: productGid() }
    );

    cachedOptionName = data.product.options[0].name;
    return cachedOptionName;
}

export async function createCalculatorVariant({ total, weightGrams }) {
    const optionName = await getOptionName();

    const data = await adminGraphql(
        `mutation($pid: ID!, $variants: [ProductVariantsBulkInput!]!) {
            productVariantsBulkCreate(
                productId: $pid,
                variants: $variants,
                strategy: PRESERVE_STANDALONE_VARIANT
            ) {
                productVariants { id }
                userErrors { field message }
            }
        }`,
        {
            pid: productGid(),
            variants: [{
                optionValues: [{ optionName, name: `CustomOption-${Date.now()}-${Math.floor(Math.random() * 1000)}` }],
                price: total.toFixed(2),
                inventoryItem: {
                    tracked: false,
                    measurement: { weight: { value: weightGrams, unit: "GRAMS" } },
                },
            }],
        }
    );

    const result = data.productVariantsBulkCreate;
    assertNoUserErrors(result.userErrors, "Create variant");
    return result.productVariants[0].id;
}

export async function deleteCalculatorVariant(variantId) {
    const check = await adminGraphql(
        `query($id: ID!) { productVariant(id: $id) { title product { id } } }`,
        { id: variantId }
    );
    const variant = check.productVariant;
    if (!variant) return;
    if (variant.product.id !== productGid()) {
        throw new ShopifyError("GUARD", "Variant is not on the calculator product");
    }
    if (!variant.title.startsWith("CustomOption-")) {
        throw new ShopifyError("GUARD", "Refusing to delete a non-calculator variant");
    }

    const data = await adminGraphql(
        `mutation($pid: ID!, $ids: [ID!]!) {
            productVariantsBulkDelete(productId: $pid, variantsIds: $ids) {
                userErrors { field message }
            }
        }`,
        { pid: productGid(), ids: [variantId] }
    );
    assertNoUserErrors(data.productVariantsBulkDelete.userErrors, "Delete variant");
}