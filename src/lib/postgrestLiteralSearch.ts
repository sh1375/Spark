// A user's search text is data, never a PostgREST pattern or expression.
// LIKE treats %, _ and backslash specially. PostgREST also treats * as an
// alias for %, so a literal * requires the separate POSIX regex operator.
export function literalContainsFilter(text: string): [operator: 'ilike' | 'imatch', pattern: string] {
  if (text.includes('*')) {
    return ['imatch', text.replace(/[.*+?^$\{\}()|[\]\\]/g, '\\$&')];
  }
  return ['ilike', '%' + text.replace(/[\\%_]/g, '\\$&') + '%'];
}
