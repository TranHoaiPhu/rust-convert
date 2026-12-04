/**
 * Lightweight, zero-dependency multi-language lexer utilities.
 * Replaces comments (and optionally string literal bodies) with spaces while preserving line numbers.
 */

const HASH_COMMENT_LANGS = new Set(["python", "ruby", "powershell"]);
const C_STYLE_LANGS = new Set(["rust", "typescript", "go", "java", "kotlin", "c", "csharp", "php", "swift"]);

function replaceWithSpacesPreservingNewlines(text) {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    out += text[i] === "\n" ? "\n" : " ";
  }
  return out;
}

/**
 * Strip comments (and optionally string literal interiors) while preserving exact line offsets.
 * When `stripStrings` is true, string delimiters remain (`""` or `''`) with spaces inside so
 * string-formatting operators like `"" % x` stay distinguishable from numeric modulo.
 */
export function stripCodeNoise(code, langId, options = {}) {
  const { stripStrings = true, stripRegexes = stripStrings } = options;
  const isHash = HASH_COMMENT_LANGS.has(langId);
  const isCStyle = C_STYLE_LANGS.has(langId) || !isHash;
  const isPython = langId === "python";
  const isRust = langId === "rust";
  const isPowerShell = langId === "powershell";
  const isPhp = langId === "php";

  let out = "";
  let i = 0;
  const n = code.length;

  while (i < n) {
    const ch = code[i];
    const next = i + 1 < n ? code[i + 1] : "";

    // PowerShell block comment <# ... #>
    if (isPowerShell && ch === "<" && next === "#") {
      const end = code.indexOf("#>", i + 2);
      const stop = end === -1 ? n : end + 2;
      out += replaceWithSpacesPreservingNewlines(code.slice(i, stop));
      i = stop;
      continue;
    }

    // Hash line comment (# ...) for Python, Ruby, PowerShell, PHP
    if ((isHash || isPhp) && ch === "#") {
      const end = code.indexOf("\n", i);
      const stop = end === -1 ? n : end;
      out += " ".repeat(stop - i);
      i = stop;
      continue;
    }

    // C-style line comment (// ...)
    if (isCStyle && ch === "/" && next === "/") {
      const end = code.indexOf("\n", i);
      const stop = end === -1 ? n : end;
      out += " ".repeat(stop - i);
      i = stop;
      continue;
    }

    // C-style block comment (/* ... */), with nested support for Rust
    if (isCStyle && ch === "/" && next === "*") {
      let depth = 1;
      let j = i + 2;
      while (j < n && depth > 0) {
        if (isRust && code[j] === "/" && code[j + 1] === "*") {
          depth += 1;
          j += 2;
        } else if (code[j] === "*" && code[j + 1] === "/") {
          depth -= 1;
          j += 2;
        } else {
          j += 1;
        }
      }
      out += replaceWithSpacesPreservingNewlines(code.slice(i, j));
      i = j;
      continue;
    }

    // Python triple-quoted strings (including docstrings)
    if (isPython && (ch === '"' || ch === "'") && code[i + 1] === ch && code[i + 2] === ch) {
      const delim = ch + ch + ch;
      let j = i + 3;
      while (j < n) {
        if (code[j] === "\\" && j + 1 < n) {
          j += 2;
          continue;
        }
        if (code.startsWith(delim, j)) {
          j += 3;
          break;
        }
        j += 1;
      }
      if (stripStrings) {
        out += `${ch}${ch}${replaceWithSpacesPreservingNewlines(code.slice(i + 2, j))}`;
      } else {
        out += code.slice(i, j);
      }
      i = j;
      continue;
    }

    // Rust raw strings r#"..."# or r"..."
    if (isRust && ch === "r" && (next === '"' || next === "#")) {
      const prev = i > 0 ? code[i - 1] : "";
      if (!/[A-Za-z0-9_]/.test(prev)) {
        let hashes = 0;
        let k = i + 1;
        while (k < n && code[k] === "#") {
          hashes += 1;
          k += 1;
        }
        if (k < n && code[k] === '"') {
          const closer = '"' + "#".repeat(hashes);
          const end = code.indexOf(closer, k + 1);
          const stop = end === -1 ? n : end + closer.length;
          if (stripStrings) {
            out += `""${replaceWithSpacesPreservingNewlines(code.slice(i + 2, stop))}`;
          } else {
            out += code.slice(i, stop);
          }
          i = stop;
          continue;
        }
      }
    }

    // Rust char literal vs lifetime ('a vs 'x' or '\n')
    if (isRust && ch === "'") {
      if (next === "\\" && i + 2 < n) {
        const end = code.indexOf("'", i + 3);
        if (end !== -1 && end - i <= 10) {
          out += stripStrings ? "''" + " ".repeat(end - i - 1) : code.slice(i, end + 1);
          i = end + 1;
          continue;
        }
      } else if (i + 2 < n && code[i + 2] === "'" && next !== "\n") {
        out += stripStrings ? "'' " : code.slice(i, i + 3);
        i += 3;
        continue;
      }
      // Otherwise it's a Rust lifetime ('a, 'static, '_) — keep literal quote.
      out += ch;
      i += 1;
      continue;
    }

    // JS/TS regex literals (/pattern/flags) when stripping literals so regex syntax is not misread as operators.
    if (langId === "typescript" && stripRegexes && ch === "/" && next !== "/" && next !== "*") {
      let prevIdx = i - 1;
      while (prevIdx >= 0 && /\s/.test(code[prevIdx])) {
        prevIdx -= 1;
      }
      const prevCh = prevIdx >= 0 ? code[prevIdx] : "";
      const prevWord = prevIdx >= 0 ? /[A-Za-z0-9_$]+$/.exec(code.slice(Math.max(0, prevIdx - 12), prevIdx + 1))?.[0] : "";
      const canStartRegex =
        prevIdx < 0 ||
        "=(,:[!&|?;{+-*~%^<>".includes(prevCh) ||
        ["return", "case", "throw", "in", "of", "typeof", "yield"].includes(prevWord || "");
      if (canStartRegex) {
        let j = i + 1;
        let inClass = false;
        let closed = false;
        while (j < n && code[j] !== "\n") {
          if (code[j] === "\\" && j + 1 < n) {
            j += 2;
            continue;
          }
          if (code[j] === "[") {
            inClass = true;
          } else if (code[j] === "]") {
            inClass = false;
          } else if (code[j] === "/" && !inClass) {
            j += 1;
            while (j < n && /[a-z]/i.test(code[j])) {
              j += 1;
            }
            closed = true;
            break;
          }
          j += 1;
        }
        if (closed) {
          out += `/${" ".repeat(Math.max(0, j - i - 2))}/`;
          i = j;
          continue;
        }
      }
    }

    // Single, double, or backtick quoted strings
    if (ch === '"' || ch === "'" || (langId === "typescript" && ch === "`") || (langId === "go" && ch === "`")) {
      const quote = ch;
      const isBacktick = quote === "`";
      let j = i + 1;
      while (j < n) {
        if (!isBacktick && code[j] === "\\" && j + 1 < n) {
          j += 2;
          continue;
        }
        if (!isBacktick && code[j] === "\n") {
          // Unterminated single-line string; recover at newline.
          break;
        }
        if (code[j] === quote) {
          j += 1;
          break;
        }
        j += 1;
      }
      if (stripStrings) {
        const slice = code.slice(i, j);
        out += `${quote}${quote}${replaceWithSpacesPreservingNewlines(slice.slice(2))}`;
      } else {
        out += code.slice(i, j);
      }
      i = j;
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

/**
 * Extract balanced argument string starting right at an opening '(' index.
 * Returns { args, endIndex } or null if unbalanced.
 */
export function extractBalancedParens(code, openParenIndex) {
  if (code[openParenIndex] !== "(") {
    return null;
  }
  let depth = 0;
  let quote = null;
  for (let i = openParenIndex; i < code.length; i += 1) {
    const ch = code[i];
    if (quote) {
      if (ch === "\\" && quote !== "`") {
        i += 1;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "(") {
      depth += 1;
    } else if (ch === ")") {
      depth -= 1;
      if (depth === 0) {
        return {
          args: code.slice(openParenIndex + 1, i),
          endIndex: i,
        };
      }
    }
  }
  return null;
}

/**
 * Split top-level comma-separated arguments inside a call expression.
 */
export function splitTopLevelArgs(argString) {
  const parts = [];
  let start = 0;
  let paren = 0;
  let bracket = 0;
  let brace = 0;
  let quote = null;

  for (let i = 0; i < argString.length; i += 1) {
    const ch = argString[i];
    if (quote) {
      if (ch === "\\" && quote !== "`") {
        i += 1;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
    } else if (ch === "(") {
      paren += 1;
    } else if (ch === ")") {
      paren = Math.max(0, paren - 1);
    } else if (ch === "[") {
      bracket += 1;
    } else if (ch === "]") {
      bracket = Math.max(0, bracket - 1);
    } else if (ch === "{") {
      brace += 1;
    } else if (ch === "}") {
      brace = Math.max(0, brace - 1);
    } else if (ch === "," && paren === 0 && bracket === 0 && brace === 0) {
      parts.push(argString.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = argString.slice(start).trim();
  if (tail.length > 0) {
    parts.push(tail);
  }
  return parts;
}
