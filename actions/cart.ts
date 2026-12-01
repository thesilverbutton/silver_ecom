"use server";

import { cookies } from "next/headers";
import { randomUUID } from "crypto";
import { revalidatePath } from "next/cache";
import {
  getCart as getCartService,
  addToCart as addToCartService,
  updateCartItem as updateCartItemService,
  removeCartItem as removeCartItemService,
  clearCart as clearCartService,
  getCartItemCount,
} from "@/services/cart.service";

const CART_COOKIE = "tsb_cart_id";
const CART_COOKIE_MAX_AGE = 30 * 24 * 60 * 60; // 30 days

/**
 * Get or create a guest cartId from cookies.
 */
async function getOrCreateCartId(): Promise<string> {
  const cookieStore = await cookies();
  let cartId = cookieStore.get(CART_COOKIE)?.value;

  if (!cartId) {
    cartId = randomUUID();
    cookieStore.set(CART_COOKIE, cartId, {
      httpOnly: true,
      sameSite: "lax",
      maxAge: CART_COOKIE_MAX_AGE,
      path: "/",
    });
  }

  return cartId;
}

export async function getCart() {
  // Read-only: this is called while rendering the cart page, where Next.js forbids
  // setting cookies. A visitor with no cart cookie simply has an empty cart; the
  // cookie is created by the mutating actions below (which run as server actions).
  const cookieStore = await cookies();
  const cartId = cookieStore.get(CART_COOKIE)?.value;
  return getCartService(cartId);
}

export async function addToCart(
  productId: string,
  quantity: number,
  variantId?: string,
  silverButtons?: number,
) {
  const cartId = await getOrCreateCartId();
  // Server actions are publicly callable, so don't trust the quantity.
  const safeQuantity = Math.max(Math.floor(Number(quantity)) || 1, 1);
  const result = await addToCartService(cartId, productId, safeQuantity, variantId, silverButtons);
  revalidatePath("/", "layout");
  return result;
}

export async function updateCartItem(
  productId: string,
  quantity: number,
  variantId?: string,
  silverButtons?: number,
) {
  const cartId = await getOrCreateCartId();
  const result = await updateCartItemService(cartId, productId, quantity, variantId, silverButtons);
  revalidatePath("/", "layout");
  return result;
}

export async function removeCartItem(productId: string, variantId?: string, silverButtons?: number) {
  const cartId = await getOrCreateCartId();
  const result = await removeCartItemService(cartId, productId, variantId, silverButtons);
  revalidatePath("/", "layout");
  return result;
}

export async function clearCart() {
  const cartId = await getOrCreateCartId();
  const result = await clearCartService(cartId);
  revalidatePath("/", "layout");
  return result;
}

export async function getCartCount() {
  const cookieStore = await cookies();
  const cartId = cookieStore.get(CART_COOKIE)?.value;
  if (!cartId) return 0;
  return getCartItemCount(cartId);
}

export async function isProductInCart(productId: string): Promise<boolean> {
  const cookieStore = await cookies();
  const cartId = cookieStore.get(CART_COOKIE)?.value;
  if (!cartId) return false;
  try {
    const cart = await getCartService(cartId);
    return cart.items.some((item) => item.productId === productId);
  } catch {
    return false;
  }
}
