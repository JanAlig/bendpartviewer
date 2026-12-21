// Minimal, dependency-free XML reader.
// Bendpart files are machine-written, well-formed XML, so a small tokenizer
// is enough. It works the same in the app (WebView) and in Node tests.

export interface XmlNode {
  tag: string; // local name, namespace prefix removed
  attrs: Record<string, string>; // attribute local names, prefix removed
  children: XmlNode[];
  parent: XmlNode | null;
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

function decodeEntities(value: string): string {
  if (value.indexOf("&") < 0) return value;
  return value.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (match, body: string) => {
    if (body[0] === "#") {
      const code = body[1] === "x" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    return ENTITIES[body] ?? match;
  });
}

function localName(name: string): string {
  const idx = name.indexOf(":");
  return idx >= 0 ? name.slice(idx + 1) : name;
}

const ATTR_RE = /([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g;

export function parseXml(text: string): XmlNode {
  const root: XmlNode = { tag: "#document", attrs: {}, children: [], parent: null };
  let current = root;
  let pos = 0;
  const len = text.length;

  while (pos < len) {
    const lt = text.indexOf("<", pos);
    if (lt < 0) break;
    const next = text[lt + 1];

    if (next === "?") {
      const end = text.indexOf("?>", lt);
      pos = end < 0 ? len : end + 2;
      continue;
    }
    if (next === "!") {
      if (text.startsWith("<!--", lt)) {
        const end = text.indexOf("-->", lt);
        pos = end < 0 ? len : end + 3;
      } else if (text.startsWith("<![CDATA[", lt)) {
        const end = text.indexOf("]]>", lt);
        pos = end < 0 ? len : end + 3;
      } else {
        const end = text.indexOf(">", lt);
        pos = end < 0 ? len : end + 1;
      }
      continue;
    }

    // Find the end of the tag, respecting quoted attribute values.
    let i = lt + 1;
    let quote = "";
    while (i < len) {
      const ch = text[i];
      if (quote) {
        if (ch === quote) quote = "";
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === ">") {
        break;
      }
      i++;
    }
    const raw = text.slice(lt + 1, i);
    pos = i + 1;

    if (raw[0] === "/") {
      if (current.parent) current = current.parent;
      continue;
    }

    const selfClosing = raw.endsWith("/");
    const body = selfClosing ? raw.slice(0, -1) : raw;
    const nameMatch = /^[^\s/>]+/.exec(body);
    if (!nameMatch) continue;

    const node: XmlNode = {
      tag: localName(nameMatch[0]),
      attrs: {},
      children: [],
      parent: current,
    };
    const attrText = body.slice(nameMatch[0].length);
    ATTR_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = ATTR_RE.exec(attrText))) {
      const key = m[1];
      if (key.startsWith("xmlns")) continue;
      node.attrs[localName(key)] = decodeEntities(m[3] ?? m[4] ?? "");
    }
    current.children.push(node);
    if (!selfClosing) current = node;
  }

  return root;
}

export function child(node: XmlNode | null | undefined, tag: string): XmlNode | null {
  if (!node) return null;
  for (const c of node.children) if (c.tag === tag) return c;
  return null;
}

export function children(node: XmlNode | null | undefined, tag: string): XmlNode[] {
  if (!node) return [];
  return node.children.filter((c) => c.tag === tag);
}

/** Depth-first search for the first descendant with the given tag. */
export function find(node: XmlNode | null | undefined, tag: string): XmlNode | null {
  if (!node) return null;
  const stack = [...node.children].reverse();
  while (stack.length) {
    const n = stack.pop()!;
    if (n.tag === tag) return n;
    for (let i = n.children.length - 1; i >= 0; i--) stack.push(n.children[i]);
  }
  return null;
}

export function* walk(node: XmlNode): Generator<XmlNode> {
  const stack = [node];
  while (stack.length) {
    const n = stack.pop()!;
    yield n;
    for (let i = n.children.length - 1; i >= 0; i--) stack.push(n.children[i]);
  }
}
