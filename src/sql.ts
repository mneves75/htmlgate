export type Arg = string | number | null;

/** A piece of a statement, with the values it binds. */
export class Sql {
  constructor(readonly text: string, readonly args: readonly Arg[] = []) {}
}

/** A statement from pieces. A value is always bound; only another piece goes into the text. */
export function sql(parts: TemplateStringsArray, ...values: (Arg | Sql)[]): Sql {
  const args: Arg[] = [];
  let text = parts[0]!;
  for (const [i, value] of values.entries()) {
    if (value instanceof Sql) args.push(...value.args);
    else args.push(value);
    text += (value instanceof Sql ? value.text : "?") + parts[i + 1]!;
  }
  return new Sql(text, args);
}

/** Text of the program's own: a column, an order, a number an index was built with. Never a value from outside. */
export const raw = (text: string) => new Sql(text);

export const join = (pieces: Sql[], between: string) => new Sql(pieces.map((p) => p.text).join(between), pieces.flatMap((p) => p.args));

/** All of the conditions given. */
export function every(...conditions: (Sql | false)[]): Sql {
  const given = conditions.filter((c) => c !== false);
  return given.length ? join(given, " AND ") : raw("1");
}

/** `column = value` for each value given. */
export const assign = (columns: Record<string, Arg | undefined>) =>
  Object.entries(columns).flatMap(([column, value]) => (value === undefined ? [] : [sql`${raw(column)} = ${value}`]));
