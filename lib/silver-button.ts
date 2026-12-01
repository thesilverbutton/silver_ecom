/**
 * Extra sterling silver buttons, sold as an add-on to silver button shirts.
 * Shared by the product page (display) and the cart service (authoritative pricing).
 * No server-only imports, so it is safe to use in client components.
 */

export const SILVER_BUTTON_PRICE = 150000; // ₹1,500 per button, in paise
export const MAX_SILVER_BUTTONS = 12; // per shirt

/** Silver button shirts are identified by their category, with the tag as a fallback. */
export function isSilverButtonProduct(categorySlug?: string | null, tags?: string[] | null) {
  return Boolean(categorySlug?.endsWith("silver-button-shirts")) || (tags ?? []).includes("silver-button");
}

/** Coerce untrusted input to a whole number between 0 and MAX_SILVER_BUTTONS. */
export function normalizeSilverButtons(value: unknown): number {
  const count = Math.floor(Number(value));
  if (!Number.isFinite(count) || count <= 0) return 0;
  return Math.min(count, MAX_SILVER_BUTTONS);
}

export function silverButtonLabel(count: number) {
  return `${count} extra silver button${count === 1 ? "" : "s"}`;
}

/** Item title with the add-on appended, for places that only show a title. */
export function titleWithSilverButtons(title: string, count?: number) {
  return count ? `${title} (+ ${silverButtonLabel(count)})` : title;
}
