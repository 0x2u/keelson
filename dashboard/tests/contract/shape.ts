import path from "node:path";
import ts from "typescript";

// The shapes of contract/types.ts, as a checker of JSON values: the types are generated from the agent's Go structs and are
// what the dashboard and the MCP server are written against, so a value that does not fit one (a field missing, one that
// the type does not know, a null where a list is, a string outside a literal union) means the agent and its types drifted.

const CONTRACT = path.resolve(import.meta.dirname, "../../../contract");

export interface Shapes {
  /** The problems of value against the response type of an endpoint ("GET /v2/info"); none when it fits. */
  check(endpoint: string, value: unknown): string[];
}

export function loadShapes(): Shapes {
  const entry = path.join(CONTRACT, "endpoints.ts");
  const program = ts.createProgram([entry], {
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    types: [],
  });
  const diagnostics = ts.getPreEmitDiagnostics(program).filter((d) => d.file && d.file.fileName.startsWith(CONTRACT));
  if (diagnostics.length > 0) {
    throw new Error(diagnostics.map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n")).join("\n"));
  }
  const checker = program.getTypeChecker();
  const file = program.getSourceFile(entry)!;
  const table = file.statements.find((s): s is ts.InterfaceDeclaration => ts.isInterfaceDeclaration(s) && s.name.text === "EndpointTypes");
  if (!table) throw new Error("contract/endpoints.ts has no EndpointTypes");
  const tableType = checker.getTypeAtLocation(table);

  const propertyType = (type: ts.Type, name: string, at: ts.Node): ts.Type => {
    const symbol = type.getProperty(name);
    if (!symbol) throw new Error(`no ${name} in ${checker.typeToString(type)}`);
    return checker.getTypeOfSymbolAtLocation(symbol, at);
  };

  const responseOf = (endpoint: string): ts.Type => {
    const entry = tableType.getProperty(endpoint);
    if (!entry) throw new Error(`${endpoint} is not an endpoint of contract/endpoints.ts`);
    return propertyType(checker.getTypeOfSymbolAtLocation(entry, table), "response", table);
  };

  const describe = (value: unknown): string => (value === null ? "null" : Array.isArray(value) ? "an array" : typeof value);

  // fits appends to problems what is wrong with value at where, as the type says.
  const fits = (value: unknown, type: ts.Type, where: string, problems: string[]): void => {
    const f = type.flags;
    if (f & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return;
    if (type.isUnion()) {
      // An optional field has undefined in its type: its absence is checked by the caller, the rest is what it can hold.
      const members = type.types.filter((m) => !(m.flags & ts.TypeFlags.Undefined));
      if (members.length > 0 && members.every((m) => m.flags & ts.TypeFlags.BooleanLiteral)) {
        if (typeof value !== "boolean") problems.push(`${where}: ${describe(value)}, want a boolean`);
        return;
      }
      let best: string[] | undefined;
      for (const member of members) {
        const own: string[] = [];
        fits(value, member, where, own);
        if (own.length === 0) return;
        if (!best || own.length < best.length) best = own;
      }
      const literals = members.filter((m) => m.isLiteral());
      if (literals.length === members.filter((m) => !(m.flags & ts.TypeFlags.Null)).length && literals.length > 0) {
        problems.push(`${where}: ${JSON.stringify(value)} is none of ${literals.map((m) => JSON.stringify((m as ts.LiteralType).value)).join(", ")}`);
      } else {
        problems.push(...(best ?? [`${where}: nothing fits`]));
      }
      return;
    }
    if (f & ts.TypeFlags.Null) {
      if (value !== null) problems.push(`${where}: ${describe(value)}, want null`);
      return;
    }
    if (f & ts.TypeFlags.StringLiteral || f & ts.TypeFlags.NumberLiteral) {
      if (value !== (type as ts.LiteralType).value) problems.push(`${where}: ${JSON.stringify(value)}, want ${JSON.stringify((type as ts.LiteralType).value)}`);
      return;
    }
    if (f & ts.TypeFlags.BooleanLiteral) {
      if (typeof value !== "boolean") problems.push(`${where}: ${describe(value)}, want a boolean`);
      return;
    }
    if (f & ts.TypeFlags.String) {
      if (typeof value !== "string") problems.push(`${where}: ${describe(value)}, want a string`);
      return;
    }
    if (f & ts.TypeFlags.Number) {
      if (typeof value !== "number") problems.push(`${where}: ${describe(value)}, want a number`);
      return;
    }
    if (f & ts.TypeFlags.Boolean) {
      if (typeof value !== "boolean") problems.push(`${where}: ${describe(value)}, want a boolean`);
      return;
    }
    if (checker.isArrayType(type)) {
      if (!Array.isArray(value)) {
        problems.push(`${where}: ${describe(value)}, want a list (never null: an empty list is [])`);
        return;
      }
      const [element] = checker.getTypeArguments(type as ts.TypeReference);
      value.forEach((v, i) => fits(v, element, `${where}[${i}]`, problems));
      return;
    }
    if (f & ts.TypeFlags.Object || type.isIntersection()) {
      if (value === null || typeof value !== "object" || Array.isArray(value)) {
        problems.push(`${where}: ${describe(value)}, want an object (${checker.typeToString(type)})`);
        return;
      }
      const record = value as Record<string, unknown>;
      const properties = checker.getPropertiesOfType(type);
      const index = checker.getIndexInfoOfType(type, ts.IndexKind.String);
      const known = new Set<string>();
      for (const property of properties) {
        known.add(property.name);
        const optional = (property.flags & ts.SymbolFlags.Optional) !== 0;
        const at = `${where}.${property.name}`;
        if (!(property.name in record) || record[property.name] === undefined) {
          if (!optional) problems.push(`${at}: missing`);
          continue;
        }
        fits(record[property.name], checker.getTypeOfSymbolAtLocation(property, table), at, problems);
      }
      for (const key of Object.keys(record)) {
        if (known.has(key)) continue;
        if (index) fits(record[key], index.type, `${where}.${key}`, problems);
        else problems.push(`${where}.${key}: the type ${checker.typeToString(type)} has no such field`);
      }
      return;
    }
    problems.push(`${where}: the checker does not know the type ${checker.typeToString(type)}`);
  };

  return {
    check(endpoint, value) {
      const problems: string[] = [];
      fits(value, responseOf(endpoint), "$", problems);
      return problems;
    },
  };
}
