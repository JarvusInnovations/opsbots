/**
 * The Bash guard's matcher (specs/skills/opsbot-core.md, Worktrees, The guard): does a shell
 * command run `git worktree add`? It reads the command the way a shell would, closely enough
 * to see the program each simple command runs, and no closer. Whatever it cannot read it lets
 * through: a false negative costs a stray worktree that `worktrees` lists; a false positive
 * stops legitimate work.
 */

/** Words of each simple command, after quote removal, comments and here-document bodies dropped.
 * `$(…)` and backquoted text inside double quotes are returned as commands of their own. */
export function simpleCommands(src: string): string[][] {
  const commands: string[][] = [];
  const extra: string[] = [];
  let words: string[] = [];
  let word = "";
  let inWord = false;
  const endWord = () => {
    if (inWord) words.push(word);
    word = "";
    inWord = false;
  };
  const endCommand = () => {
    endWord();
    if (words.length) commands.push(words);
    words = [];
  };
  const text = dropHeredocBodies(src);
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === "\\") {
      if (text[i + 1] === "\n") {
        i++;
        continue;
      }
      if (i + 1 < text.length) {
        word += text[++i];
        inWord = true;
      }
      continue;
    }
    if (c === "'") {
      const end = text.indexOf("'", i + 1);
      if (end < 0) return commands; // unbalanced: unreadable, so nothing more is judged
      word += text.slice(i + 1, end);
      inWord = true;
      i = end;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      for (; j < text.length && text[j] !== '"'; j++) {
        const d = text[j]!;
        if (d === "\\" && j + 1 < text.length) {
          word += text[++j];
          continue;
        }
        if (d === "$" && text[j + 1] === "(") {
          const close = matchingParen(text, j + 1);
          if (close < 0) return commands;
          extra.push(text.slice(j + 2, close));
          word += text.slice(j, close + 1);
          j = close;
          continue;
        }
        if (d === "`") {
          const close = text.indexOf("`", j + 1);
          if (close < 0) return commands;
          extra.push(text.slice(j + 1, close));
          word += text.slice(j, close + 1);
          j = close;
          continue;
        }
        word += d;
      }
      if (j >= text.length) return commands;
      inWord = true;
      i = j;
      continue;
    }
    if (c === "#" && !inWord) {
      const nl = text.indexOf("\n", i);
      i = nl < 0 ? text.length : nl - 1;
      continue;
    }
    if (c === " " || c === "\t") {
      endWord();
      continue;
    }
    if (c === "\n" || c === ";" || c === "&" || c === "|" || c === "(" || c === ")" || c === "`") {
      endCommand();
      continue;
    }
    if (c === "$" && text[i + 1] === "(") {
      // `x=$(git …)`: the word so far is its own command (an assignment); the substitution is next
      endCommand();
      i++;
      continue;
    }
    word += c;
    inWord = true;
  }
  endCommand();
  for (const e of extra) commands.push(...simpleCommands(e));
  return commands;
}

function matchingParen(s: string, open: number): number {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    if (s[i] === "(") depth++;
    else if (s[i] === ")" && --depth === 0) return i;
  }
  return -1;
}

/** Lines after a `<<WORD` (or `<<-WORD`, quoted or not) up to the line that is WORD are data. */
export function dropHeredocBodies(src: string): string {
  const lines = src.split("\n");
  const out: string[] = [];
  const pending: Array<{ word: string; strip: boolean }> = [];
  for (const line of lines) {
    if (pending.length) {
      const h = pending[0]!;
      if ((h.strip ? line.replace(/^\t+/, "") : line) === h.word) pending.shift();
      continue;
    }
    out.push(line);
    for (const m of line.matchAll(/<<(-?)\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\2/g)) {
      if (line.slice(0, m.index).match(/<<<\s*$/)) continue;
      pending.push({ word: m[3]!, strip: m[1] === "-" });
    }
  }
  return out.join("\n");
}

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const RESERVED = new Set(["{", "}", "!", "if", "then", "else", "elif", "do", "while", "until", "time"]);
const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh"]);
/** git's global options that take the next word as their value (when not given with `=`). */
const GIT_ARG_OPTIONS = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--super-prefix", "--config-env", "--list-cmds"]);

const base = (w: string) => w.slice(w.lastIndexOf("/") + 1);

/** Drop what runs another program unchanged: assignments, reserved words and the wrappers
 * `env`, `command`, `exec`, `nohup`, `time`, `nice`, `sudo`, `timeout`. */
function unwrap(words: string[]): string[] {
  let w = words.slice();
  for (let guard = 0; guard < 10 && w.length; guard++) {
    while (w.length && (ASSIGNMENT.test(w[0]!) || RESERVED.has(w[0]!))) w.shift();
    const p = w.length ? base(w[0]!) : "";
    if (p === "env") {
      w.shift();
      while (w.length && (w[0]!.startsWith("-") || ASSIGNMENT.test(w[0]!))) {
        const o = w.shift()!;
        if (o === "-u" || o === "-C" || o === "--unset" || o === "--chdir") w.shift();
      }
    } else if (p === "command" || p === "exec" || p === "nohup" || p === "builtin") {
      w.shift();
      while (w.length && w[0]!.startsWith("-")) {
        const o = w.shift()!;
        if (p === "exec" && o === "-a") w.shift();
      }
    } else if (p === "nice") {
      w.shift();
      while (w.length && w[0]!.startsWith("-")) {
        const o = w.shift()!;
        if (o === "-n") w.shift();
      }
    } else if (p === "sudo") {
      w.shift();
      while (w.length && w[0]!.startsWith("-")) {
        const o = w.shift()!;
        if (/^-[ugCDhprtUT]$/.test(o)) w.shift();
        if (o === "--") break;
      }
    } else if (p === "timeout") {
      w.shift();
      while (w.length && w[0]!.startsWith("-")) {
        const o = w.shift()!;
        if (o === "-s" || o === "-k") w.shift();
      }
      w.shift(); // the duration
    } else {
      return w;
    }
  }
  return w;
}

function isWorktreeAdd(words: string[]): boolean {
  if (!words.length || base(words[0]!) !== "git") return false;
  let i = 1;
  while (i < words.length && words[i]!.startsWith("-")) {
    const o = words[i]!;
    i += GIT_ARG_OPTIONS.has(o) ? 2 : 1;
  }
  if (words[i] !== "worktree") return false;
  i++;
  while (i < words.length && words[i]!.startsWith("-")) i++;
  return words[i] === "add";
}

/** True when the command, as a shell would run it, runs `git worktree add`. */
export function runsWorktreeAdd(command: string, depth = 0): boolean {
  if (depth > 3) return false;
  for (const raw of simpleCommands(command)) {
    const words = unwrap(raw);
    if (!words.length) continue;
    if (isWorktreeAdd(words)) return true;
    const p = base(words[0]!);
    if (SHELLS.has(p)) {
      const c = words.findIndex((x, k) => k > 0 && /^-[a-z]*c[a-z]*$/.test(x));
      if (c > 0 && words[c + 1] !== undefined && runsWorktreeAdd(words[c + 1]!, depth + 1)) return true;
    } else if (p === "eval" && runsWorktreeAdd(words.slice(1).join(" "), depth + 1)) {
      return true;
    }
  }
  return false;
}
