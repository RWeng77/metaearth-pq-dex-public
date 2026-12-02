// MEC and DEMO both have 8 decimals. Amounts travel as integer strings of the smallest unit.
export const DECIMALS = 8;

/** "150000000" -> "1.5" */
export function formatUnits(value: string | bigint): string {
  const digits = BigInt(value).toString().padStart(DECIMALS + 1, '0');
  const whole = digits.slice(0, -DECIMALS);
  const fraction = digits.slice(-DECIMALS).replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : whole;
}

/** "1.5" -> 150000000n. Throws on anything that is not a plain non-negative decimal. */
export function parseUnits(text: string): bigint {
  const trimmed = text.trim();
  if (!/^\d+(\.\d+)?$/.test(trimmed)) throw new Error('請輸入數字，例如 0.5');
  const [whole, fraction = ''] = trimmed.split('.');
  if (fraction.length > DECIMALS) throw new Error(`最多 ${DECIMALS} 位小數`);
  return BigInt(whole) * 10n ** BigInt(DECIMALS) + BigInt(fraction.padEnd(DECIMALS, '0'));
}

/** For headline figures: at most `places` decimals, cut (never rounded up). "0.98715803" -> "0.9871" */
export function formatShort(value: string | bigint, places = 4): string {
  const [whole, fraction = ''] = formatUnits(value).split('.');
  const cut = fraction.slice(0, places).replace(/0+$/, '');
  return cut ? `${whole}.${cut}` : whole;
}
