/** Pure: "1,250.50" or "1250" dollars to whole cents, or null when it isn't a price. */
export const dollarsToCents = (value: string): number | null => {
  const cleaned = value.replace(/[\s,$]/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) {
    return null;
  }
  const cents = Math.round(Number.parseFloat(cleaned) * 100);
  return Number.isSafeInteger(cents) ? cents : null;
};
