type Doc = Record<string, unknown>;

const comparable = (value: unknown) =>
  value instanceof Date ? value.getTime() : value;

/**
 * Evaluates the subset of MongoDB filters used by the lock services, so test
 * fakes enforce the production filter instead of re-implementing its intent.
 * Unsupported operators throw rather than silently matching.
 */
export const matchesFilter = (doc: Doc, filter: Doc): boolean =>
  Object.entries(filter).every(([key, expected]) => {
    if (key === "$or") {
      return (expected as Doc[]).some((branch) => matchesFilter(doc, branch));
    }
    if (key.startsWith("$")) throw new Error(`Unsupported operator: ${key}`);

    const actual = doc[key];
    if (expected === null) return actual === null || actual === undefined;
    if (typeof expected !== "object" || expected instanceof Date) {
      return comparable(actual) === comparable(expected);
    }

    return Object.entries(expected).every(([operator, operand]) => {
      if (operator === "$exists") return (key in doc) === operand;
      if (operator !== "$lte" && operator !== "$gt") {
        throw new Error(`Unsupported operator: ${operator}`);
      }
      // MongoDB range operators never match null or missing dates.
      if (!(actual instanceof Date) || !(operand instanceof Date)) return false;
      return operator === "$lte" ? actual <= operand : actual > operand;
    });
  });
