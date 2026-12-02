#!/usr/bin/env node
/**
 * Builds the static documentation site from the Markdown sources in docs/ and
 * spec/. The renderer intentionally has no dependencies: it supports the
 * Markdown subset used by the Ixion documentation (headings, paragraphs, lists,
 * tables, fenced code, links and inline formatting).
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO = "https://github.com/ixionlang/ixion";

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const exists = (rel) => fs.existsSync(path.join(ROOT, rel));
const write = (rel, contents) => {
  const target = path.join(ROOT, rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, contents);
};

/* -------------------------------------------------------------------------- */
/* Text helpers                                                               */
/* -------------------------------------------------------------------------- */

const escapeHtml = (value) =>
  String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

const plainText = (value) =>
  value
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/<[^>]+>/g, "")
    .trim();

const slugify = (value) =>
  plainText(value)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, "")
    .replace(/\s+/g, "-");

const createSlugger = () => {
  const seen = new Map();
  return (value) => {
    const base = slugify(value) || "section";
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return count === 0 ? base : `${base}-${count}`;
  };
};

const relFrom = (fromRel, toRel) => {
  const fromDir = path.posix.dirname(fromRel);
  const rel = path.posix.relative(fromDir, toRel);
  return rel || path.posix.basename(toRel);
};

/* -------------------------------------------------------------------------- */
/* Syntax highlighting                                                        */
/* -------------------------------------------------------------------------- */

const token = (className, value) =>
  `<span class="tok-${className}">${escapeHtml(value)}</span>`;

const highlightWith = (source, regex, classify) => {
  let output = "";
  let last = 0;
  let match;

  regex.lastIndex = 0;
  while ((match = regex.exec(source)) !== null) {
    output += escapeHtml(source.slice(last, match.index));
    const className = classify(match);
    output += className ? token(className, match[0]) : escapeHtml(match[0]);
    last = regex.lastIndex;
  }
  output += escapeHtml(source.slice(last));
  return output;
};

const IXION_RE =
  /(\/\*[\s\S]*?\*\/|\/\/[^\n]*)|("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')|\b(case|def|else|enum|false|for|if|lambda|let|mut|never|new|pub|return|struct|true|type|use|while|with)\b|\b(any|bool|char|double|float|int|string|unit|void)\b|\b(std|strings|http|http_server|async|json)\b|\b([A-Z][A-Za-z0-9_]*)\b|\b(\d+(?:\.\d+)?[fFdD]?)\b|\b([a-z_][A-Za-z0-9_]*)(?=\s*\()/g;

const highlightIxion = (source) =>
  highlightWith(source, IXION_RE, (match) => {
    if (match[1]) return "com";
    if (match[2]) return "str";
    if (match[3]) return "kw";
    if (match[4]) return "type";
    if (match[5]) return "ns";
    if (match[6]) return "type";
    if (match[7]) return "num";
    if (match[8]) return "fn";
    return null;
  });

const SHELL_RE =
  /(#[^\n]*)|("(?:[^"\\\n]|\\.)*"|'[^'\n]*')|\b(export|cd|java|javac|chmod|git|make|node|python3|gradlew|runIxion)\b|(\.\/[\w./-]+|\bgradlew(?:\.bat)?\b)|(?<![\w/.-])(--?[A-Za-z][\w-]*)|\b([A-Z][A-Z0-9_]*)\b/g;

const highlightShell = (source) =>
  highlightWith(source, SHELL_RE, (match) => {
    if (match[1]) return "com";
    if (match[2]) return "str";
    if (match[3]) return "kw";
    if (match[4]) return "fn";
    if (match[5]) return "flag";
    if (match[6]) return "type";
    return null;
  });

const EBNF_RE =
  /(;)|("(?:[^"\\]|\\.)*")|^([a-z_][a-z0-9_]*)(?=\s*=)|\b([A-Z][A-Z0-9_]*)\b|([{}[\]()])/gm;

const highlightEbnf = (source) =>
  highlightWith(source, EBNF_RE, (match) => {
    if (match[1]) return "op";
    if (match[2]) return "str";
    if (match[3]) return "kw";
    if (match[4]) return "type";
    if (match[5]) return "op";
    return null;
  });

const highlight = (source, language) => {
  switch (language) {
    case "ixion":
      return highlightIxion(source);
    case "sh":
    case "bash":
    case "shell":
    case "powershell":
      return highlightShell(source);
    case "ebnf":
      return highlightEbnf(source);
    default:
      return escapeHtml(source);
  }
};

/* -------------------------------------------------------------------------- */
/* Markdown parser                                                            */
/* -------------------------------------------------------------------------- */

const matchListItem = (line) => {
  const match = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
  if (!match) return null;
  return {
    indent: match[1].length,
    marker: match[2],
    ordered: /\d/.test(match[2]),
    text: match[3],
  };
};

const splitTableRow = (line) => {
  let source = line.trim();
  if (source.startsWith("|")) source = source.slice(1);
  if (source.endsWith("|")) source = source.slice(0, -1);

  const cells = [];
  let current = "";
  let inCode = false;

  for (const char of source) {
    if (char === "`") inCode = !inCode;
    if (char === "|" && !inCode) {
      cells.push(current.trim());
      current = "";
    } else {
      current += char;
    }
  }
  cells.push(current.trim());
  return cells;
};

const isBlockStart = (line) =>
  /^```/.test(line) ||
  /^#{1,6}\s+/.test(line) ||
  /^(---+|\*\*\*+|___+)\s*$/.test(line) ||
  line.trimStart().startsWith("|") ||
  line.trimStart().startsWith(">") ||
  line.trimStart().startsWith("<!--") ||
  matchListItem(line) !== null;

const parseTable = (lines, start) => {
  const header = splitTableRow(lines[start]);
  const separator = splitTableRow(lines[start + 1] ?? "");
  if (!separator.length || !separator.every((cell) => /^:?-{3,}:?$/.test(cell))) {
    return null;
  }

  const align = separator.map((cell) => {
    if (cell.startsWith(":") && cell.endsWith(":")) return "center";
    if (cell.endsWith(":")) return "right";
    return "left";
  });

  const rows = [];
  let index = start + 2;
  while (index < lines.length && lines[index].trimStart().startsWith("|")) {
    const cells = splitTableRow(lines[index]);
    rows.push(
      Array.from({ length: header.length }, (_, column) => cells[column] ?? ""),
    );
    index += 1;
  }

  return {
    block: { type: "table", header, align, rows },
    next: index,
  };
};

const parseList = (lines, start) => {
  const first = matchListItem(lines[start]);
  if (!first) return null;

  const items = [];
  let current = null;
  let index = start;

  while (index < lines.length) {
    const line = lines[index];
    const item = matchListItem(line);

    if (item && item.indent === first.indent) {
      if (item.ordered !== first.ordered) break;
      current = { text: item.text };
      items.push(current);
      index += 1;
      continue;
    }

    if (!line.trim()) {
      let lookahead = index + 1;
      while (lookahead < lines.length && !lines[lookahead].trim()) lookahead += 1;
      if (lookahead >= lines.length) break;

      const nextItem = matchListItem(lines[lookahead]);
      if (
        nextItem &&
        nextItem.indent === first.indent &&
        nextItem.ordered === first.ordered
      ) {
        index = lookahead;
        continue;
      }

      const nextIndent = lines[lookahead].match(/^\s*/)[0].length;
      if (nextIndent > first.indent) {
        if (current) current.text += " ";
        index += 1;
        continue;
      }
      break;
    }

    const indent = line.match(/^\s*/)[0].length;
    if (indent > first.indent && current) {
      current.text += ` ${line.trim()}`;
      index += 1;
      continue;
    }

    break;
  }

  return {
    block: { type: "list", ordered: first.ordered, items: items.map((item) => item.text) },
    next: index,
  };
};

const codeLabel = (language, output, lang) => {
  if (output) return lang === "en" ? "Output" : "Вывод";
  switch (language) {
    case "ixion":
      return "Ixion";
    case "sh":
    case "bash":
    case "shell":
      return "Shell";
    case "powershell":
      return "PowerShell";
    case "ebnf":
      return "EBNF";
    case "text":
      return lang === "en" ? "Text" : "Текст";
    default:
      return language ? language.toUpperCase() : lang === "en" ? "Code" : "Код";
  }
};

const parseMarkdown = (source, context) => {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks = [];
  const headings = [];
  const slug = createSlugger();
  let title = null;
  let index = 0;
  let skippingContents = false;

  const pushHeading = (level, rawText) => {
    const text = rawText.trim();
    if (level === 1 && title === null) {
      title = plainText(text);
      return;
    }

    if (level === 2 && /^(Содержание|Contents)$/i.test(plainText(text))) {
      skippingContents = true;
      return;
    }

    const heading = { type: "heading", level, text, id: slug(text) };
    blocks.push(heading);
    headings.push(heading);
  };

  while (index < lines.length) {
    const line = lines[index];

    if (skippingContents) {
      if (/^#{1,2}\s+/.test(line)) {
        skippingContents = false;
      } else {
        index += 1;
        continue;
      }
    }

    if (!line.trim()) {
      index += 1;
      continue;
    }

    const trimmed = line.trim();

    if (trimmed.startsWith("<!--")) {
      while (index < lines.length && !lines[index].includes("-->")) index += 1;
      index += 1;
      continue;
    }

    const fence = line.match(/^```(.*)$/);
    if (fence) {
      const language = fence[1].trim().toLowerCase();
      index += 1;
      const codeLines = [];
      while (index < lines.length && !/^```/.test(lines[index])) {
        codeLines.push(lines[index]);
        index += 1;
      }
      if (index < lines.length) index += 1;

      const previous = blocks.at(-1);
      const output =
        language === "text" &&
        previous?.type === "paragraph" &&
        /(Вывод|Output):\s*$/i.test(previous.text);

      blocks.push({
        type: "code",
        language,
        code: codeLines.join("\n"),
        output,
        label: codeLabel(language, output, context.lang),
      });
      continue;
    }

    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      pushHeading(heading[1].length, heading[2]);
      index += 1;
      continue;
    }

    if (/^(---+|\*\*\*+|___+)\s*$/.test(line)) {
      blocks.push({ type: "hr" });
      index += 1;
      continue;
    }

    if (line.trimStart().startsWith("|")) {
      const table = parseTable(lines, index);
      if (table) {
        blocks.push(table.block);
        index = table.next;
        continue;
      }
    }

    const list = parseList(lines, index);
    if (list) {
      blocks.push(list.block);
      index = list.next;
      continue;
    }

    if (line.trimStart().startsWith(">")) {
      const quoteLines = [];
      while (index < lines.length && lines[index].trimStart().startsWith(">")) {
        quoteLines.push(lines[index].replace(/^\s*>\s?/, ""));
        index += 1;
      }
      blocks.push({ type: "blockquote", text: quoteLines.join(" ") });
      continue;
    }

    const paragraphLines = [];
    while (
      index < lines.length &&
      lines[index].trim() &&
      (paragraphLines.length === 0 || !isBlockStart(lines[index]))
    ) {
      paragraphLines.push(lines[index].trim());
      index += 1;
    }

    if (!paragraphLines.length) {
      paragraphLines.push(line.trim());
      index += 1;
    }

    const isMetadata = paragraphLines.every((item) => /^\*\*[^*]+:\*\*/.test(item));
    if (!isMetadata) {
      blocks.push({ type: "paragraph", text: paragraphLines.join(" ") });
    }
  }

  let seenSection = false;
  for (const block of blocks) {
    if (block.type === "heading" && block.level <= 2) {
      seenSection = true;
      break;
    }
    if (block.type === "paragraph") {
      block.lead = true;
      break;
    }
  }

  return { title, blocks, headings };
};

/* -------------------------------------------------------------------------- */
/* Inline rendering                                                           */
/* -------------------------------------------------------------------------- */

const rewriteUrl = (url, context) => {
  if (/^(https?:|mailto:|tel:|#)/.test(url)) return { href: url };

  const [pathname, hash] = url.split("#");
  if (!pathname) return { href: url };

  const target = path.posix.normalize(
    path.posix.join(path.posix.dirname(context.sourceRel), pathname),
  );

  if (pathname.endsWith(".md")) {
    if (!exists(target)) {
      return {
        missing: true,
        title:
          context.lang === "en"
            ? "This document is not published yet"
            : "Документ ещё не опубликован",
      };
    }
    const htmlTarget = target.replace(/\.md$/, ".html");
    return {
      href: relFrom(context.outputRel, htmlTarget) + (hash ? `#${hash}` : ""),
    };
  }

  if (pathname.endsWith(".ebnf") && exists(target)) {
    const htmlTarget = target.replace(/\.ebnf$/, ".html");
    return {
      href: relFrom(context.outputRel, htmlTarget) + (hash ? `#${hash}` : ""),
    };
  }

  return { href: url };
};

const renderInline = (value, context) => {
  const codeSpans = [];
  let source = value.replace(/`([^`]+)`/g, (_, code) => {
    const placeholder = `\u0000${codeSpans.length}\u0000`;
    codeSpans.push(`<code>${escapeHtml(code)}</code>`);
    return placeholder;
  });

  source = escapeHtml(source);

  source = source.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, url) => {
    const resolved = rewriteUrl(url, context);
    if (resolved.missing) {
      return `<span class="doc-link-missing" title="${escapeHtml(resolved.title)}">${label}</span>`;
    }
    const external = /^https?:\/\//.test(resolved.href);
    const attributes = external ? ' target="_blank" rel="noopener noreferrer"' : "";
    return `<a href="${escapeHtml(resolved.href)}"${attributes}>${label}</a>`;
  });

  source = source.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  source = source.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>");
  source = source.replace(/~~([^~]+)~~/g, "<del>$1</del>");
  source = source.replace(/\u0000(\d+)\u0000/g, (_, number) => codeSpans[Number(number)]);
  return source;
};

/* -------------------------------------------------------------------------- */
/* Block rendering                                                            */
/* -------------------------------------------------------------------------- */

const renderCode = (block, context) => {
  const language = block.language || "text";
  const className = `code-block${block.output ? " code-block-output" : ""}`;
  return `<div class="${className}" data-lang="${escapeHtml(language)}">
  <div class="code-block-bar">
    <span class="code-lang">${escapeHtml(block.label)}</span>
    <button class="code-copy" type="button" aria-label="${escapeHtml(context.copyLabel)}" data-copied-label="${escapeHtml(context.copiedLabel)}" data-failed-label="${escapeHtml(context.failedLabel)}">${escapeHtml(context.copyLabel)}</button>
  </div>
  <pre tabindex="0"><code class="language-${escapeHtml(language)}">${highlight(block.code, language)}</code></pre>
</div>`;
};

const renderTable = (block, context) => {
  const header = block.header
    .map(
      (cell, column) =>
        `<th class="align-${block.align[column]}">${renderInline(cell, context)}</th>`,
    )
    .join("");
  const body = block.rows
    .map(
      (row) =>
        `<tr>${row
          .map(
            (cell, column) =>
              `<td class="align-${block.align[column]}">${renderInline(cell, context)}</td>`,
          )
          .join("")}</tr>`,
    )
    .join("");

  return `<div class="table-wrap"><table><thead><tr>${header}</tr></thead><tbody>${body}</tbody></table></div>`;
};

// Keep public fragment URLs for sections and productions that moved.
const previousAnchors = new Map([
  ["привязки-let-и-let-mut", "имена-const-и-var"],
  ["переприсваивание-неизменяемой-привязки", "нельзя-присвоить-const"],
  ["203-контракты-операций", "204-контракты-операций"],
  ["prod-module_binding_decl", "prod-const_decl"],
  ["prod-binding_decl", "prod-var_decl"],
]);

const renderPreviousAnchor = (id) => {
  const previous = previousAnchors.get(id);
  return previous ? `<span id="${previous}"></span>` : "";
};

const renderBlock = (block, context) => {
  switch (block.type) {
    case "heading": {
      const tag = `h${block.level}`;
      return `<${tag} id="${block.id}">${renderPreviousAnchor(block.id)}${renderInline(block.text, context)}<a class="heading-anchor" href="#${block.id}" aria-label="${escapeHtml(context.anchorLabel)}">#</a></${tag}>`;
    }
    case "paragraph":
      return `<p${block.lead ? ' class="doc-lead"' : ""}>${renderInline(block.text, context)}</p>`;
    case "code":
      return renderCode(block, context);
    case "table":
      return renderTable(block, context);
    case "list": {
      const tag = block.ordered ? "ol" : "ul";
      return `<${tag}>${block.items
        .map((item) => `<li>${renderInline(item, context)}</li>`)
        .join("")}</${tag}>`;
    }
    case "blockquote":
      return `<blockquote><p>${renderInline(block.text, context)}</p></blockquote>`;
    case "hr":
      return "<hr>";
    default:
      return "";
  }
};

/* -------------------------------------------------------------------------- */
/* Page chrome                                                                */
/* -------------------------------------------------------------------------- */

const UI = {
  ru: {
    skip: "К содержимому",
    menu: "Содержание",
    closeMenu: "Закрыть меню",
    navLabel: "Основная навигация",
    darkTheme: "Тёмная тема",
    home: "Главная",
    guide: "Руководство",
    spec: "Спецификация",
    grammar: "Грамматика",
    docs: "Документация",
    github: "GitHub ↗",
    search: "Найти раздел…",
    searchLabel: "Поиск по разделам",
    noResults: "Разделы не найдены",
    toc: "Содержание документа",
    copy: "Копировать",
    copied: "Скопировано",
    failed: "Не удалось",
    anchor: "Ссылка на раздел",
    next: "Дальше",
    backToTop: "Наверх ↑",
    source: "Исходный документ",
  },
  en: {
    skip: "Skip to content",
    menu: "Contents",
    closeMenu: "Close menu",
    navLabel: "Main navigation",
    darkTheme: "Dark theme",
    home: "Home",
    guide: "Guide (RU)",
    spec: "Specification",
    grammar: "Grammar",
    docs: "Documentation",
    github: "GitHub ↗",
    search: "Find a section…",
    searchLabel: "Search sections",
    noResults: "No sections found",
    toc: "Document contents",
    copy: "Copy",
    copied: "Copied",
    failed: "Copy failed",
    anchor: "Link to section",
    next: "Next",
    backToTop: "Back to top ↑",
    source: "Source document",
  },
};

const versionedAsset = (file) => {
  const hash = createHash("sha256").update(read(file)).digest("hex").slice(0, 12);
  return `${file}?v=${hash}`;
};

const sharedStyles = versionedAsset("style.css");
const docsStyles = versionedAsset("assets/docs.css");
const docsScript = versionedAsset("assets/docs.js");

const headerNav = (lang, active, prefix, hasSidebar) => {
  const ui = UI[lang];
  const docsHref = `${prefix}docs/index.html`;
  const specHref =
    lang === "en"
      ? `${prefix}spec/specification.en.html`
      : `${prefix}spec/specification.ru.html`;
  const activeClass = (key) =>
    active === key ? ' class="active" aria-current="page"' : "";
  const menuToggle = hasSidebar
    ? `
      <button class="docs-menu-toggle" type="button" aria-controls="docs-sidebar" aria-expanded="false">
        <span aria-hidden="true">☰</span> ${ui.menu}
      </button>`
    : "";

  return `<div class="docs-header-bar">
  <header class="site-header docs-header wrap">
    <a class="brand" href="${prefix}index.html" aria-label="Ixion — ${ui.home}">
      <img src="${prefix}assets/ixion-logo.png" alt="ixion" width="126" height="42" />
    </a>
    <nav class="docs-nav" aria-label="${ui.navLabel}">
      <a href="${docsHref}"${activeClass("docs")}>${ui.docs}</a>
      <a href="${specHref}"${activeClass("spec")}>${ui.spec}</a>
      <a href="${REPO}" target="_blank" rel="noopener noreferrer">${ui.github}</a>
    </nav>
    <div class="docs-header-controls">${menuToggle}
      <button class="theme-switch" type="button" role="switch" aria-label="${ui.darkTheme}" aria-checked="false" hidden></button>
    </div>
  </header>
</div>`;
};

const pageShell = ({
  lang,
  title,
  description,
  prefix,
  active,
  body,
  bodyClass = "docs-page",
  hasSidebar = true,
}) => `<!doctype html>
<html lang="${lang}">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="theme-color" content="#f8f7f4" />
    <meta name="description" content="${escapeHtml(description)}" />
    <meta property="og:title" content="${escapeHtml(title)}" />
    <meta property="og:description" content="${escapeHtml(description)}" />
    <meta property="og:type" content="article" />
    <title>${escapeHtml(title)} — Ixion</title>
    <link rel="icon" type="image/png" href="${prefix}assets/ixion-planet.png" />
    <script src="${prefix}assets/theme.js"></script>
    <link rel="stylesheet" href="${prefix}${sharedStyles}" />
    <link rel="stylesheet" href="${prefix}${docsStyles}" />
  </head>
  <body class="${bodyClass}">
    <a class="skip-link" href="#main">${UI[lang].skip}</a>
    ${headerNav(lang, active, prefix, hasSidebar)}
    ${body}
    <script src="${prefix}${docsScript}" defer></script>
  </body>
</html>
`;

const renderSidebarToc = (headings, context) => {
  const groups = [];
  for (const heading of headings) {
    if (heading.level === 2) {
      groups.push({ heading, children: [] });
    } else if (heading.level === 3) {
      if (!groups.length) groups.push({ heading: null, children: [] });
      groups.at(-1).children.push(heading);
    }
  }

  return groups
    .map(({ heading, children }) => {
      const main = heading
        ? `<a class="toc-link toc-level-2" href="#${heading.id}">${renderInline(heading.text, context)}</a>`
        : "";
      const sub = children.length
        ? `<div class="toc-sub">${children
            .map(
              (child) =>
                `<a class="toc-link toc-level-3" href="#${child.id}">${renderInline(child.text, context)}</a>`,
            )
            .join("")}</div>`
        : "";
      return `<div class="toc-section">${main}${sub}</div>`;
    })
    .join("");
};

const validateAnchors = (html, label) => {
  const ids = new Set(
    [...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]),
  );
  const missing = [
    ...new Set(
      [...html.matchAll(/href="#([^"]+)"/g)]
        .map((match) => match[1])
        .filter((id) => !ids.has(id)),
    ),
  ];
  if (missing.length) {
    console.warn(`[docs] ${label}: missing anchors: ${missing.join(", ")}`);
  }
};

/* -------------------------------------------------------------------------- */
/* Document configurations                                                    */
/* -------------------------------------------------------------------------- */

const documents = [
  {
    source: "docs/ru.md",
    output: "docs/ru.html",
    lang: "ru",
    title: "Руководство для начинающих",
    description:
      "Руководство по языку программирования Ixion для начинающих: синтаксис, типы, списки, структуры, enum, сопоставление с образцом и модули.",
    next: {
      href: "../spec/specification.ru.html",
      title: "Спецификация языка",
    },
  },
  {
    source: "spec/specification.ru.md",
    output: "spec/specification.ru.html",
    lang: "ru",
    active: "spec",
    title: "Спецификация языка Ixion",
    translation: { href: "specification.en.html", lang: "en", label: "English" },
    description:
      "Спецификация языка Ixion Core 1.0: область определения, система типов, вычисление, операторы, шаблоны и полная синтаксическая грамматика.",
    next: {
      href: "../docs/ru.html",
      title: "Руководство для начинающих",
    },
  },
  {
    source: "spec/specification.en.md",
    output: "spec/specification.en.html",
    lang: "en",
    active: "spec",
    title: "Ixion Language Specification",
    translation: { href: "specification.ru.html", lang: "ru", label: "Русский" },
    description:
      "The Ixion Core 1.0 language specification: scope, type system, evaluation, operators, patterns and the complete syntactic grammar.",
    next: {
      href: "../docs/ru.html",
      title: "Beginner's guide",
    },
  },
];

/* -------------------------------------------------------------------------- */
/* Document builder                                                           */
/* -------------------------------------------------------------------------- */

const buildDocument = (config) => {
  const ui = UI[config.lang];
  const context = {
    lang: config.lang,
    sourceRel: config.source,
    outputRel: config.output,
    copyLabel: ui.copy,
    copiedLabel: ui.copied,
    failedLabel: ui.failed,
    anchorLabel: ui.anchor,
  };

  const parsed = parseMarkdown(read(config.source), context);
  const title = parsed.title || config.title;
  const sectionCount = parsed.headings.filter((heading) => heading.level === 2).length;

  const article = parsed.blocks.map((block) => renderBlock(block, context)).join("\n");
  const sidebarToc = renderSidebarToc(parsed.headings, context);
  const translation = config.translation;
  const body = `<div class="docs-layout">
  <button class="docs-overlay" type="button" aria-label="${ui.closeMenu}" tabindex="-1"></button>
  <aside class="docs-sidebar" id="docs-sidebar">
    <button class="docs-menu-close" type="button" aria-label="${ui.closeMenu}"><span aria-hidden="true">×</span></button>
    <label class="docs-search">
      <span class="visually-hidden">${ui.searchLabel}</span>
      <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.5"></circle><path d="m10.5 10.5 3 3"></path></svg>
      <input type="search" placeholder="${ui.search}" aria-label="${ui.searchLabel}" autocomplete="off" />
    </label>
    <nav class="docs-toc" aria-label="${ui.toc}">
      ${sidebarToc}
      <p class="toc-empty">${ui.noResults}</p>
    </nav>
  </aside>
  <main class="docs-main" id="main">
    <div class="doc-hero">
      <h1>${escapeHtml(title)}</h1>${translation ? `
      <a class="doc-translation" href="${translation.href}" lang="${translation.lang}" hreflang="${translation.lang}">${translation.label}</a>` : ""}
    </div>
    <article class="doc-content">
      ${article}
    </article>
    <nav class="doc-next" aria-label="${ui.next}">
      <a class="next-title" href="${config.next.href}">${config.next.title}</a>
      <a class="doc-top-link" href="#main">${ui.backToTop}</a>
    </nav>
  </main>
</div>`;

  const html = pageShell({
    lang: config.lang,
    title: config.title,
    description: config.description,
    prefix: "../",
    active: config.active,
    body,
  });

  validateAnchors(html, config.output);
  write(config.output, html);
  console.log(`[docs] ${config.output} (${sectionCount} sections)`);
};

/* -------------------------------------------------------------------------- */
/* Grammar page                                                               */
/* -------------------------------------------------------------------------- */

const buildGrammar = () => {
  const lang = "ru";
  const ui = UI[lang];
  const source = read("spec/grammar.ebnf");
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const productions = [];

  for (const line of lines) {
    const start = line.match(/^([a-z_][a-z0-9_]*)\s*=/);
    if (start) {
      productions.push({ name: start[1], lines: [line] });
    } else if (productions.length) {
      productions.at(-1).lines.push(line);
    }
  }

  const context = {
    lang,
    sourceRel: "spec/grammar.ebnf",
    outputRel: "spec/grammar.html",
    copyLabel: ui.copy,
    copiedLabel: ui.copied,
    failedLabel: ui.failed,
    anchorLabel: ui.anchor,
  };

  const sidebarToc = productions
    .map(
      (production) =>
        `<div class="toc-section"><a class="toc-link toc-level-2" href="#prod-${production.name}">${production.name}</a></div>`,
    )
    .join("");

  const article = `<p class="doc-lead">Полная синтаксическая грамматика Ixion в нотации EBNF. Правила сгруппированы по объявлениям и выражениям; каждое правило можно открыть по прямой ссылке.</p>
<p>Машиночитаемая копия: <a href="grammar.ebnf">grammar.ebnf</a>.</p>
<div class="grammar-list">
${productions
  .map(
    (production) => `<section class="grammar-item" id="prod-${production.name}">
  <h2>${renderPreviousAnchor(`prod-${production.name}`)}${production.name}<a class="heading-anchor" href="#prod-${production.name}" aria-label="${ui.anchor}">#</a></h2>
  <pre class="grammar-code" tabindex="0"><code class="language-ebnf">${highlight(production.lines.join("\n").replace(/\s+$/, ""), "ebnf")}</code></pre>
</section>`,
  )
  .join("\n")}
</div>`;

  const body = `<div class="docs-layout">
  <button class="docs-overlay" type="button" aria-label="${ui.closeMenu}" tabindex="-1"></button>
  <aside class="docs-sidebar" id="docs-sidebar">
    <button class="docs-menu-close" type="button" aria-label="${ui.closeMenu}"><span aria-hidden="true">×</span></button>
    <label class="docs-search">
      <span class="visually-hidden">${ui.searchLabel}</span>
      <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.5"></circle><path d="m10.5 10.5 3 3"></path></svg>
      <input type="search" placeholder="${ui.search}" aria-label="${ui.searchLabel}" autocomplete="off" />
    </label>
    <nav class="docs-toc" aria-label="${ui.toc}">
      ${sidebarToc}
      <p class="toc-empty">${ui.noResults}</p>
    </nav>
    <div class="sidebar-footer">
      <a href="../spec/specification.ru.html">Спецификация языка ↗</a>
    </div>
  </aside>
  <main class="docs-main" id="main">
    <div class="doc-hero">
      <h1>Грамматика Ixion</h1>
    </div>
    <article class="doc-content grammar-content">
      ${article}
    </article>
    <nav class="doc-next" aria-label="${ui.next}">
      <a href="../spec/specification.ru.html">

        <span class="next-title">Спецификация языка</span>

      </a>
      <a class="doc-top-link" href="#main">${ui.backToTop}</a>
    </nav>
  </main>
</div>`;

  const html = pageShell({
    lang,
    title: "Грамматика Ixion",
    description:
      "Полная синтаксическая грамматика языка Ixion в нотации EBNF.",
    prefix: "../",
    body,
    bodyClass: "docs-page grammar-page",
  });

  validateAnchors(html, "spec/grammar.html");
  write("spec/grammar.html", html);
  console.log(`[docs] spec/grammar.html (${productions.length} productions)`);
};

/* -------------------------------------------------------------------------- */
/* Documentation hub                                                          */
/* -------------------------------------------------------------------------- */

const buildHub = () => {
  const body = `<main class="hub-main" id="main">
  <h1>Документация Ixion</h1>
  <ul class="hub-links">
    <li><a href="ru.html">Руководство для начинающих</a><p>Первая программа, типы, сопоставление с образцом и стандартная библиотека.</p></li>
    <li><a href="../spec/specification.ru.html">Спецификация языка</a><p>Правила синтаксиса, типизации и вычисления.</p></li>
    <li><a href="../spec/grammar.html">Грамматика</a><p>Синтаксис языка в нотации EBNF.</p></li>
  </ul>
</main>`;

  const html = pageShell({
    lang: "ru",
    title: "Документация Ixion",
    description:
      "Документация языка программирования Ixion: руководство для начинающих, спецификация Core 1.0 и грамматика в EBNF.",
    prefix: "../",
    active: "docs",
    body,
    bodyClass: "docs-page docs-hub-page",
    hasSidebar: false,
  });

  validateAnchors(html, "docs/index.html");
  write("docs/index.html", html);
  console.log("[docs] docs/index.html");
};

/* -------------------------------------------------------------------------- */
/* Main                                                                       */
/* -------------------------------------------------------------------------- */

documents.forEach(buildDocument);
buildGrammar();
buildHub();

console.log("[docs] done");
