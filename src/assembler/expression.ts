import { isRegister } from "./instructions.ts";

/** Why an expression has no value, as a code with data (ADR 0005). */
export type ExpressionProblem =
  | { readonly kind: "unknown-label"; readonly label: string }
  | { readonly kind: "size-defined-later"; readonly label: string }
  | { readonly kind: "division-by-zero" };

/** The value of a name, upper-cased, or why the line cannot use it. */
export type Lookup = (name: string) => number | ExpressionProblem;

// One token at a time, from `lastIndex`: a number, a name, `$` or an operator.
// `\$[0-9A-F]?` takes $FF, which FantAMS reads as a number, so that it is
// refused: the tutorial writes #FF.
const TOKEN =
  /\s*(?:(#[0-9A-F]+)|%([01]+)|(\d+)|(\$[0-9A-F]?)|([A-Z_]\w*)|([-+*/()]))/iy;

/** Thrown to leave the descent: the expression has no value. */
class NoValue {
  readonly problem: ExpressionProblem | undefined;
  constructor(problem: ExpressionProblem | undefined) {
    this.problem = problem;
  }
}

/**
 * The value of `text`, an expression of the source (ADR 0007): numbers, names,
 * `$` for `here`, `+ - * /` with their precedence, and brackets. Undefined
 * when `text` is not an expression, for example a register.
 */
export function evaluate(
  text: string,
  lookup: Lookup,
  here: number,
): number | ExpressionProblem | undefined {
  // Most operands are a register: no need to read them as an expression.
  if (isRegister(text.trim().toUpperCase())) return undefined;
  TOKEN.lastIndex = 0;
  let token = next();

  function next() {
    const start = TOKEN.lastIndex;
    const match = TOKEN.exec(text);
    if (match) return match;
    if (text.slice(start).trim() === "") return undefined;
    throw new NoValue(undefined);
  }
  function operator(...symbols: string[]) {
    const symbol = token?.[6];
    if (symbol === undefined || !symbols.includes(symbol)) return undefined;
    token = next();
    return symbol;
  }
  function sum(): number {
    let value = product();
    for (let op = operator("+", "-"); op; op = operator("+", "-"))
      value = op === "+" ? value + product() : value - product();
    return value;
  }
  function product(): number {
    let value = signed();
    for (let op = operator("*", "/"); op; op = operator("*", "/")) {
      const right = signed();
      if (op === "*") value *= right;
      else if (right === 0) throw new NoValue({ kind: "division-by-zero" });
      // FantAMS divides like C: the quotient is truncated towards 0.
      else value = Math.trunc(value / right);
    }
    return value;
  }
  function signed(): number {
    const op = operator("+", "-");
    if (op === undefined) return primary();
    return op === "-" ? -signed() : signed();
  }
  function primary(): number {
    if (operator("(")) {
      const value = sum();
      if (!operator(")")) throw new NoValue(undefined);
      return value;
    }
    const read = token;
    if (read === undefined) throw new NoValue(undefined);
    const [, hex, binary, decimal, dollar, name] = read;
    token = next();
    if (hex !== undefined) return Number.parseInt(hex.slice(1), 16);
    if (binary !== undefined) return Number.parseInt(binary, 2);
    if (decimal !== undefined) return Number(decimal);
    if (dollar === "$") return here;
    if (name === undefined || isRegister(name.toUpperCase()))
      throw new NoValue(undefined);
    const value = lookup(name.toUpperCase());
    if (typeof value === "number") return value;
    throw new NoValue("label" in value ? { ...value, label: name } : value);
  }

  try {
    const value = sum();
    return token === undefined ? value : undefined;
  } catch (stop) {
    if (stop instanceof NoValue) return stop.problem;
    throw stop;
  }
}
