import { connectDB } from "@/lib/db";
import { Cart } from "@/models/cart.model";
import { Product } from "@/models/product.model";
import { Category } from "@/models/category.model";
import {
  SILVER_BUTTON_PRICE,
  isSilverButtonProduct,
  normalizeSilverButtons,
  silverButtonLabel,
} from "@/lib/silver-button";
import { computeTotals, type CartTotals } from "@/lib/pricing";

export interface ResolvedCartItem {
  productId: string;
  variantId?: string;
  title: string;
  slug: string;
  image: string;
  options?: Record<string, string>;
  silverButtons: number; // extra buttons per shirt, already included in unitPrice
  unitPrice: number; // paise
  quantity: number;
  lineTotal: number;
  stock: number;
  flag?: "OUT_OF_STOCK" | "QTY_REDUCED" | "PRICE_CHANGED" | "REMOVED";
}

/**
 * A cart line is one product + variant + extra-button count: the same shirt with a
 * different number of silver buttons is priced differently, so it gets its own line.
 */
function isSameLine(
  item: { productId: unknown; variantId?: unknown; silverButtons?: number },
  productId: string,
  variantId: string | undefined,
  silverButtons: number,
) {
  return (
    String(item.productId) === productId &&
    (variantId ? String(item.variantId) === variantId : !item.variantId) &&
    (item.silverButtons || 0) === silverButtons
  );
}

/** Units of this product + variant held by other lines, which share the same stock. */
function quantityInOtherLines(
  items: { productId: unknown; variantId?: unknown; quantity: number }[],
  skipIdx: number,
  productId: string,
  variantId: string | undefined,
) {
  return items.reduce(
    (sum, item, i) =>
      i !== skipIdx &&
      String(item.productId) === productId &&
      (variantId ? String(item.variantId) === variantId : !item.variantId)
        ? sum + item.quantity
        : sum,
    0,
  );
}

async function allowsSilverButtons(product: { categoryId?: unknown; tags?: string[] }) {
  const category = await Category.findById(product.categoryId).select("slug").lean();
  return isSilverButtonProduct(category?.slug, product.tags);
}

export interface ResolvedCart {
  id: string;
  items: ResolvedCartItem[];
  totals: CartTotals;
  valid: boolean; // false if any item has a flag
}

/**
 * Get or create a cart, then resolve all items against live product data.
 */
export async function getCart(cartId?: string, customerId?: string): Promise<ResolvedCart> {
  await connectDB();

  const cart = customerId
    ? await Cart.findOne({ customerId })
    : cartId
      ? await Cart.findOne({ cartId })
      : null;

  if (!cart) {
    return {
      id: "",
      items: [],
      totals: { subtotal: 0, discountTotal: 0, shippingTotal: 0, taxTotal: 0, grandTotal: 0 },
      valid: true,
    };
  }

  // Resolve each line against current product data
  const resolvedItems: ResolvedCartItem[] = [];
  const productIds = cart.items.map((i) => i.productId);
  const products = await Product.find({ _id: { $in: productIds } }).lean();
  const productMap = new Map(products.map((p) => [String(p._id), p]));
  const categories = await Category.find({ _id: { $in: products.map((p) => p.categoryId) } })
    .select("slug")
    .lean();
  const categorySlugs = new Map(categories.map((c) => [String(c._id), c.slug]));
  // Stock already claimed by earlier lines of the same product + variant.
  const claimedStock = new Map<string, number>();

  for (const item of cart.items) {
    const product = productMap.get(String(item.productId));

    if (!product || product.status !== "active") {
      resolvedItems.push({
        productId: String(item.productId),
        variantId: item.variantId ? String(item.variantId) : undefined,
        title: "Product unavailable",
        slug: "",
        image: "",
        silverButtons: item.silverButtons || 0,
        unitPrice: 0,
        quantity: item.quantity,
        lineTotal: 0,
        stock: 0,
        flag: "REMOVED",
      });
      continue;
    }

    let unitPrice = product.basePrice;
    let stock = product.stock;
    let options: Record<string, string> | undefined;

    if (product.hasVariants && item.variantId) {
      const variant = product.variants.find((v) => String(v._id) === String(item.variantId));
      if (variant) {
        unitPrice = product.basePrice + variant.priceDelta;
        stock = variant.stock;
        options = variant.options as Record<string, string>;
      } else {
        stock = 0;
      }
    }

    // The add-on price is recomputed here from the stored count, never sent by the client.
    const silverButtons = isSilverButtonProduct(
      categorySlugs.get(String(product.categoryId)),
      product.tags,
    )
      ? normalizeSilverButtons(item.silverButtons)
      : 0;
    if (silverButtons > 0) {
      unitPrice += silverButtons * SILVER_BUTTON_PRICE;
      options = { ...options, addOn: silverButtonLabel(silverButtons) };
    }

    const stockKey = `${item.productId}:${item.variantId || ""}`;
    const claimed = claimedStock.get(stockKey) ?? 0;
    stock = Math.max(stock - claimed, 0);

    let flag: ResolvedCartItem["flag"];
    let qty = item.quantity;

    if (stock <= 0) {
      flag = "OUT_OF_STOCK";
      qty = 0;
    } else if (item.quantity > stock) {
      flag = "QTY_REDUCED";
      qty = stock;
    }

    claimedStock.set(stockKey, claimed + qty);

    resolvedItems.push({
      productId: String(item.productId),
      variantId: item.variantId ? String(item.variantId) : undefined,
      silverButtons: item.silverButtons || 0,
      title: product.title,
      slug: product.slug,
      image: product.images[0]?.url || "",
      options,
      unitPrice,
      quantity: qty,
      lineTotal: unitPrice * qty,
      stock,
      flag,
    });
  }

  // Compute totals
  const totals = computeTotals(resolvedItems);
  const valid = !resolvedItems.some((i) => i.flag);

  return {
    id: String(cart._id),
    items: resolvedItems,
    totals,
    valid,
  };
}

/**
 * Add a product to the cart. Validates stock before adding.
 */
export async function addToCart(
  cartId: string,
  productId: string,
  quantity: number,
  variantId?: string,
  silverButtons = 0,
): Promise<{ success: boolean; error?: string }> {
  await connectDB();

  // Validate product and stock
  const product = await Product.findOne({ _id: productId, status: "active" }).lean();
  if (!product) return { success: false, error: "Product not found" };

  let availableStock: number;
  if (product.hasVariants && variantId) {
    const variant = product.variants.find((v) => String(v._id) === variantId);
    if (!variant) return { success: false, error: "Variant not found" };
    availableStock = variant.stock;
  } else {
    availableStock = product.stock;
  }

  if (availableStock <= 0) return { success: false, error: "Out of stock" };

  const buttons = normalizeSilverButtons(silverButtons);
  if (buttons > 0 && !(await allowsSilverButtons(product))) {
    return { success: false, error: "Silver buttons are not available for this product" };
  }

  // Find or create cart
  let cart = await Cart.findOne({ cartId });
  if (!cart) {
    cart = await Cart.create({ cartId, items: [] });
  }

  // Check if item already in cart
  const existingIdx = cart.items.findIndex((i) => isSameLine(i, productId, variantId, buttons));
  availableStock -= quantityInOtherLines(cart.items, existingIdx, productId, variantId);
  if (availableStock <= 0) return { success: false, error: "No more stock available" };

  if (existingIdx >= 0) {
    const newQty = cart.items[existingIdx]!.quantity + quantity;
    const clampedQty = Math.min(newQty, availableStock);
    cart.items[existingIdx]!.quantity = clampedQty;
  } else {
    const clampedQty = Math.min(quantity, availableStock);
    cart.items.push({
      productId: product._id,
      variantId: variantId ? (variantId as unknown as typeof product._id) : undefined,
      quantity: clampedQty,
      silverButtons: buttons,
      addedAt: new Date(),
    });
  }

  await cart.save();
  return { success: true };
}

/**
 * Update quantity of a cart item. quantity=0 removes it.
 */
export async function updateCartItem(
  cartId: string,
  productId: string,
  quantity: number,
  variantId?: string,
  silverButtons = 0,
): Promise<{ success: boolean }> {
  await connectDB();

  const cart = await Cart.findOne({ cartId });
  if (!cart) return { success: false };

  const idx = cart.items.findIndex((i) => isSameLine(i, productId, variantId, silverButtons));

  if (idx < 0) return { success: false };

  if (quantity <= 0) {
    cart.items.splice(idx, 1);
  } else {
    // Clamp to available stock
    const product = await Product.findById(productId).lean();
    let stock = product?.stock || 0;
    if (product?.hasVariants && variantId) {
      const variant = product.variants.find((v) => String(v._id) === variantId);
      stock = variant?.stock || 0;
    }
    stock -= quantityInOtherLines(cart.items, idx, productId, variantId);
    cart.items[idx]!.quantity = Math.max(Math.min(quantity, stock), 1);
  }

  await cart.save();
  return { success: true };
}

/**
 * Remove an item from the cart.
 */
export async function removeCartItem(
  cartId: string,
  productId: string,
  variantId?: string,
  silverButtons = 0,
): Promise<{ success: boolean }> {
  return updateCartItem(cartId, productId, 0, variantId, silverButtons);
}

/**
 * Clear all items from the cart.
 */
export async function clearCart(cartId: string): Promise<{ success: boolean }> {
  await connectDB();
  await Cart.updateOne({ cartId }, { $set: { items: [] } });
  return { success: true };
}

/**
 * Get cart item count (for navbar badge).
 */
export async function getCartItemCount(cartId?: string, customerId?: string): Promise<number> {
  await connectDB();
  const cart = customerId
    ? await Cart.findOne({ customerId }).lean()
    : cartId
      ? await Cart.findOne({ cartId }).lean()
      : null;

  if (!cart) return 0;
  return cart.items.reduce((sum, item) => sum + item.quantity, 0);
}
