/** Creates a new obj from provided obj which does not contain provided keys
 * @param obj
 * @param omitKeys - keys to omit
 * @returns
 */
export function utilObjectOmit<T extends object, Keys extends keyof T>(
  obj: T,
  omitKeys: Keys[],
): Omit<T, Keys> {
  const result: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (omitKeys.includes(k as Keys)) continue;
    result[k] = v;  // keep
  }
  return result as Omit<T, Keys>;
}


/**
 * Makes a deep copy of plain data: what JSON can hold (objects, arrays, text, numbers, booleans,
 * `null`), and `undefined`. For those it gives what `structuredClone` gives, several times sooner:
 * that matters for the 43,000 presets that are made as Rapid starts.
 * Anything else inside it (a Date, a Map, an object of a class) is copied by `structuredClone`.
 * Data that refers to itself isn't for this.
 * @param value - The data to copy
 * @returns A copy that shares nothing with it
 */
export function utilObjectClone<T>(value: T): T {
  if (value === null || typeof value !== 'object') {
    return (typeof value === 'function' || typeof value === 'symbol') ? structuredClone(value) : value;   // (it throws, as before)
  }

  if (Array.isArray(value)) {
    const copy = new Array(value.length);
    for (let i = 0; i < value.length; i++) {
      copy[i] = utilObjectClone(value[i]);
    }
    return copy as T;
  }

  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return structuredClone(value);

  const copy: Record<string, unknown> = {};
  for (const key in value) {
    if (Object.hasOwn(value, key)) {
      copy[key] = utilObjectClone((value as Record<string, unknown>)[key]);
    }
  }
  return copy as T;
}
