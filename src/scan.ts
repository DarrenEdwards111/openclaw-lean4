export type HoleKind = "sorry" | "admit";

export type ProofHole = {
  kind: HoleKind;
  line: number;
  column: number;
};

export type DeclarationKind = "theorem" | "lemma" | "boundary";

export type LeanDeclaration = {
  kind: DeclarationKind;
  name: string;
  qualifiedName: string;
  line: number;
  column: number;
  endLine: number;
};

const MODIFIERS = new Set([
  "private",
  "protected",
  "scoped",
  "noncomputable",
  "unsafe",
  "partial",
]);

const BOUNDARY = new Set([
  "def",
  "abbrev",
  "instance",
  "inductive",
  "structure",
  "class",
  "axiom",
  "opaque",
]);

type Token = {
  text: string;
  line: number;
  column: number;
  quoted: boolean;
};

function isIdentStart(char: string): boolean {
  return /[\p{L}_]/u.test(char);
}

function isIdentPart(char: string): boolean {
  return /[\p{L}\p{N}_']/u.test(char);
}

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  let line = 1;
  let column = 1;

  const advance = (count = 1): void => {
    for (let step = 0; step < count; step += 1) {
      const char = source[index];
      index += 1;
      if (char === "\n") {
        line += 1;
        column = 1;
      } else if (char === "\r") {
        if (source[index] === "\n") {
          index += 1;
        }
        line += 1;
        column = 1;
      } else {
        column += char?.length ?? 1;
      }
    }
  };

  while (index < source.length) {
    const char = source[index] ?? "";
    const next = source[index + 1] ?? "";

    if (char === "-" && next === "-") {
      while (index < source.length && source[index] !== "\n") {
        advance();
      }
      continue;
    }
    if (char === "/" && next === "-") {
      const startLine = line;
      let depth = 1;
      advance(2);
      while (index < source.length && depth > 0) {
        if (source[index] === "/" && source[index + 1] === "-") {
          depth += 1;
          advance(2);
          continue;
        }
        if (source[index] === "-" && source[index + 1] === "/") {
          depth -= 1;
          advance(2);
          continue;
        }
        advance();
      }
      if (depth > 0) {
        tokens.push({ text: "/*unclosed", line: startLine, column: 1, quoted: false });
      }
      continue;
    }
    if (char === '"') {
      advance();
      while (index < source.length) {
        if (source[index] === "\\") {
          advance(2);
          continue;
        }
        if (source[index] === '"') {
          advance();
          break;
        }
        advance();
      }
      continue;
    }
    if (char === "«") {
      const startLine = line;
      const startColumn = column;
      advance();
      let text = "";
      while (index < source.length && source[index] !== "»" && source[index] !== "\n") {
        text += source[index];
        advance();
      }
      if (source[index] === "»") {
        advance();
        tokens.push({ text, line: startLine, column: startColumn, quoted: true });
      }
      continue;
    }
    if (isIdentStart(char)) {
      const startLine = line;
      const startColumn = column;
      let text = char;
      advance();
      while (index < source.length) {
        const current = source[index] ?? "";
        // A dot continues a dotted name (`Foo.bar`) only when an identifier follows it.
        const continuesName = current === "." && isIdentStart(source[index + 1] ?? "");
        if (!isIdentPart(current) && !continuesName) {
          break;
        }
        text += current;
        advance();
      }
      tokens.push({ text, line: startLine, column: startColumn, quoted: false });
      continue;
    }
    if (char === "@" && next === "[") {
      advance(2);
      let depth = 1;
      while (index < source.length && depth > 0) {
        if (source[index] === "[") {
          depth += 1;
        } else if (source[index] === "]") {
          depth -= 1;
        }
        advance();
      }
      continue;
    }
    advance();
  }
  return tokens;
}

function qualify(stack: string[], name: string): string {
  return [...stack, name].join(".");
}

export function scanLeanSource(source: string): {
  holes: ProofHole[];
  declarations: LeanDeclaration[];
} {
  const tokens = tokenize(source);
  const holes: ProofHole[] = [];
  const declarations: LeanDeclaration[] = [];
  const namespaces: string[] = [];
  const frames: Array<{ kind: "namespace" | "section"; name: string | null }> = [];

  const popFrame = (name?: string): void => {
    if (!name) {
      const frame = frames.pop();
      if (frame?.kind === "namespace") {
        namespaces.pop();
      }
      return;
    }
    for (let index = frames.length - 1; index >= 0; index -= 1) {
      const frame = frames[index];
      if (frame?.name === name) {
        const removed = frames.splice(index);
        for (const item of removed) {
          if (item.kind === "namespace") {
            namespaces.pop();
          }
        }
        return;
      }
    }
  };

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!token || token.text === "/*unclosed") {
      continue;
    }
    const next = tokens[index + 1];

    if (token.text === "namespace" && next && !next.quoted) {
      namespaces.push(next.text);
      frames.push({ kind: "namespace", name: next.text });
      index += 1;
      continue;
    }
    if (token.text === "section") {
      frames.push({ kind: "section", name: next && !next.quoted ? next.text : null });
      if (next && !next.quoted && next.text !== "theorem" && next.text !== "lemma") {
        index += 1;
      }
      continue;
    }
    if (token.text === "end") {
      if (next && !next.quoted && !MODIFIERS.has(next.text) && next.text !== "theorem" && next.text !== "lemma") {
        popFrame(next.text);
        index += 1;
      } else {
        popFrame();
      }
      continue;
    }
    if (MODIFIERS.has(token.text)) {
      continue;
    }
    if (token.text === "theorem" || token.text === "lemma" || BOUNDARY.has(token.text)) {
      const nameToken = next;
      const name = nameToken ? (nameToken.quoted ? `«${nameToken.text}»` : nameToken.text) : "";
      declarations.push({
        kind: token.text === "theorem" || token.text === "lemma" ? token.text : "boundary",
        name,
        qualifiedName: name ? qualify(namespaces, name) : "",
        line: token.line,
        column: token.column,
        endLine: Number.POSITIVE_INFINITY,
      });
      if (nameToken) {
        index += 1;
      }
      continue;
    }
    if (!token.quoted && (token.text === "sorry" || token.text === "admit")) {
      holes.push({ kind: token.text, line: token.line, column: token.column });
    }
  }

  for (let index = 0; index < declarations.length; index += 1) {
    const declaration = declarations[index];
    const following = declarations[index + 1];
    if (declaration && following) {
      declaration.endLine = following.line;
    }
  }
  return { holes, declarations };
}

export function holesInSpan(
  holes: readonly ProofHole[],
  startLine: number,
  endLine: number,
): ProofHole[] {
  return holes.filter((hole) => hole.line >= startLine && hole.line < endLine);
}
