import { LEAN_NAME } from "./config.js";

export type AxiomReport = {
  name: string;
  found: boolean;
  axioms: string[];
  nonstandardAxioms: string[];
  standard: boolean;
};

const DEPENDS = /'([^']+)'\s+depends on axioms:\s*\[([^\]]*)\]/g;
const NONE = /'([^']+)'\s+does not depend on any axioms/g;
const UNKNOWN = /unknown (?:identifier|constant|declaration)\s+'([^']+)'/gi;

function splitAxioms(body: string): string[] {
  return body
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

export function parseAxiomOutput(text: string): Map<string, { found: boolean; axioms: string[] }> {
  const reports = new Map<string, { found: boolean; axioms: string[] }>();
  for (const match of text.matchAll(NONE)) {
    const name = match[1];
    if (name) {
      reports.set(name, { found: true, axioms: [] });
    }
  }
  for (const match of text.matchAll(DEPENDS)) {
    const name = match[1];
    if (name) {
      reports.set(name, { found: true, axioms: splitAxioms(match[2] ?? "") });
    }
  }
  for (const match of text.matchAll(UNKNOWN)) {
    const name = match[1];
    if (name && !reports.has(name)) {
      reports.set(name, { found: false, axioms: [] });
    }
  }
  return reports;
}

export function assertLeanNames(names: readonly string[]): string[] {
  const accepted: string[] = [];
  for (const name of names) {
    if (!LEAN_NAME.test(name)) {
      throw new Error(`Not a Lean name: ${name}`);
    }
    accepted.push(name);
  }
  return accepted;
}

export function axiomQueries(names: readonly string[]): string {
  const safe = assertLeanNames(names);
  return safe.map((name) => `#print axioms ${name}`).join("\n");
}

export function judgeTheorem(
  name: string,
  parsed: { found: boolean; axioms: string[] } | undefined,
  standard: ReadonlySet<string>,
): AxiomReport {
  const axioms = parsed?.axioms ?? [];
  const nonstandardAxioms = axioms.filter((axiom) => !standard.has(axiom));
  const found = parsed?.found === true;
  return {
    name,
    found,
    axioms,
    nonstandardAxioms,
    standard: found && nonstandardAxioms.length === 0,
  };
}
