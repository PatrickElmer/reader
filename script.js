"use strict";

const $ = selector => document.querySelector(selector);
const root = document.documentElement;
const article = $("article");
const sidebar = $("aside");
const nav = $("nav");
const form = $("form");
const layout = getComputedStyle(root);
const mainLayout = getComputedStyle($("main"));
const notice = $("#notice");
const contentsButton = $("#contents");
const lastBookKey = "reader.lastBook:" + location.pathname;
const preferencesKey = "reader.preferences";
let bookKey, position, headings, chapters, saveTimer, noticeTimer;

function notify(message) {
  clearTimeout(noticeTimer);
  notice.textContent = message;
  notice.hidden = false;
  noticeTimer = setTimeout(() => notice.hidden = true, 4500);
}

function load(key) {
  try { return JSON.parse(localStorage.getItem(key)); }
  catch { return null; }
}

let warned = false;
function store(key, value, errorMessage) {
  try { localStorage.setItem(key, JSON.stringify(value)); }
  catch {
    if (errorMessage) return notify(errorMessage);
    if (!warned) notify("Browser storage unavailable. Preferences and progress won’t be saved.");
    warned = true;
  }
}

// Leave markers as text until a matching closing marker is found.
function inline(block, text) {
  const stack = [];
  let start = 0;
  for (const match of text.matchAll(/\\([*_\\])|\*{1,3}|_{1,3}/g)) {
    const [marker, escaped] = match;
    block.append(text.slice(start, match.index));
    start = match.index + marker.length;
    const before = text[match.index - 1] || " ";
    const after = text[start] || " ";
    if (escaped || (marker[0] === "_" && /\w/.test(before) && /\w/.test(after))) {
      block.append(escaped || marker);
      continue;
    }
    let rest = marker;
    while (/\S/.test(before) && stack.length && rest.startsWith(stack.at(-1).data)) {
      const opener = stack.pop();
      const length = opener.length;
      const span = document.createElement(length === 2 ? "strong" : "em");
      while (opener.nextSibling) span.append(opener.nextSibling);
      opener.replaceWith(span);
      rest = rest.slice(length);
    }
    for (const part of rest.match(/.{1,2}/g) || []) {
      const node = document.createTextNode(part);
      block.append(node);
      if (/\S/.test(after)) stack.push(node);
    }
  }
  block.append(text.slice(start));
}

function renderMarkdown(source) {
  article.replaceChildren();
  const lines = source.split(/\r\n?|\n/).map(line => line.trim());
  const heading = /^(#{1,3})\s+(.+)$/;

  for (let i = 0; i < lines.length; i++) {
    if (!lines[i]) continue;
    const match = heading.exec(lines[i]);
    const block = document.createElement(match ? "h" + match[1].length : "p");
    if (match) {
      inline(block, match[2].replace(/\s+#+$/, ""));
    } else {
      const start = i;
      while (lines[i + 1] && !heading.test(lines[i + 1])) i++;
      inline(block, lines.slice(start, i + 1).join(" "));
    }
    article.append(block);
  }
}

const formatCount = count => "[" + count.toLocaleString() + "]";

function countWords() {
  const counts = new Map();
  let total = 0, chapter;
  for (const block of article.querySelectorAll("h2, p")) {
    if (block.matches("h2")) {
      chapter = block;
      counts.set(chapter, 0);
      continue;
    }
    const words = block.textContent.match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}'’-]*/gu)?.length ?? 0;
    total += words;
    if (chapter) counts.set(chapter, counts.get(chapter) + words);
  }
  return { total, counts };
}

function buildContents(counts) {
  headings = article.querySelectorAll("h2, h3");
  chapters = article.querySelectorAll("h2");
  nav.textContent = headings.length ? "" : "No chapters or sections.";
  for (const heading of headings) {
    const button = document.createElement("button");
    button.textContent = heading.textContent;
    if (counts.has(heading)) button.append(" " + formatCount(counts.get(heading)));
    else button.className = "section";
    button.onclick = () => jump(heading);
    nav.append(button);
  }
  sidebar.scrollTop = 0;
}

function fingerprint(source) {
  let hash = 2166136261;
  for (let i = 0; i < source.length; i++) hash = Math.imul(hash ^ source.charCodeAt(i), 16777619);
  return "reader.book." + source.length + "." + (hash >>> 0);
}

$("#forget").onclick = () => {
  form.hidePopover();
  try {
    localStorage.removeItem(lastBookKey);
    location.reload();
  } catch { notify("Couldn’t remove the saved copy from browser storage."); }
};

$("#choose").onclick = $("#title").onclick = () => $("#file").click();
$("#file").onchange = async event => {
  const [file] = event.target.files;
  event.target.value = "";
  if (!file) return;
  if (!/\.md$/i.test(file.name)) return notify("Choose a Markdown file ending in .md.");
  let source;
  try { source = await file.text(); }
  catch { return notify("Couldn’t read this file. Please choose it again."); }
  if (!source.trim()) return notify("This file is empty.");
  const book = { name: file.name, source };
  showBook(book);
  store(lastBookKey, book, "Couldn’t save this book. Any previously saved book will reopen on reload.");
};

function showBook({ name, source }) {
  save();
  bookKey = fingerprint(source);
  renderMarkdown(source);
  const { total, counts } = countWords();
  buildContents(counts);
  $("#total").textContent = formatCount(total);
  const title = $("article h1")?.textContent || name.slice(0, -3);
  $("#title span").textContent = title;
  contentsButton.disabled = false;
  document.title = title + " · Reader";
  document.body.classList.add("reading");
  notice.hidden = true;
  position = load(bookKey);
  contents(false);
  article.focus({ preventScroll: true });
}

function contents(show) {
  sidebar.hidden = !show;
  contentsButton.setAttribute("aria-expanded", show);
  (show ? $("#close") : contentsButton).focus({ preventScroll: true });
  restore();
}

contentsButton.onclick = () => contents(sidebar.hidden);
$("#close").onclick = () => contents(false);
function closeOverlay() {
  if (!sidebar.hidden && mainLayout.marginLeft === "0px") contents(false);
}
article.onclick = closeOverlay;

function jump(block) {
  closeOverlay();
  block.scrollIntoView();
  article.focus({ preventScroll: true });
}

// Allow one pixel for rounding when the browser scrolls to a heading.
const readingLine = () => parseFloat(layout.scrollPaddingTop) + 1;
const scrollRange = () => Math.max(0, root.scrollHeight - root.clientHeight);

// Binary search keeps scrolling fast even for long books.
function current(blocks, line = readingLine()) {
  let lo = 0, hi = blocks.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (blocks[mid].getBoundingClientRect().top <= line) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

function track() {
  if (!bookKey) return;
  const range = scrollRange();
  const progress = range ? Math.min(1, Math.max(0, scrollY / range)) : 1;
  const line = readingLine();
  const index = Math.max(0, current(article.children, line));
  const rect = article.children[index].getBoundingClientRect();
  position = { index, offset: (line - rect.top) / rect.height, progress: range ? progress : 0 };
  $("progress").value = progress;
  $("#percent").textContent = Math.round(progress * 100) + "%";
  const active = nav.children[current(headings, line)];
  if (!active?.hasAttribute("aria-current")) {
    $("nav [aria-current]")?.removeAttribute("aria-current");
    active?.setAttribute("aria-current", "location");
  }
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 250);
}

function save() {
  clearTimeout(saveTimer);
  if (position) store(bookKey, position);
}

function restore() {
  if (!bookKey) return;
  const { progress = 0, index, offset } = position || {};
  let y = progress * scrollRange();
  const block = article.children[index];
  if (block && progress > 0 && progress < 1 && Number.isFinite(offset)) {
    const rect = block.getBoundingClientRect();
    y = scrollY + rect.top + rect.height * offset - readingLine();
  }
  window.scrollTo(0, y);
  track();
}

history.scrollRestoration = "manual";
window.onscroll = track;
window.onresize = restore;
window.onpagehide = save;
document.onvisibilitychange = () => { if (document.hidden) save(); };

const saved = load(preferencesKey);
for (const control of form.querySelectorAll("[name]")) {
  if (saved?.[control.name]) control.value = saved[control.name];
  if (control.selectedIndex === -1) control.selectedIndex = 0;
}

function applyPreferences(persist = false) {
  const values = Object.fromEntries(new FormData(form));
  root.dataset.theme = values.theme;
  root.dataset.font = values.font;
  for (const input of form.querySelectorAll("input")) {
    const value = input.value + (input.dataset.unit || "");
    root.style.setProperty("--" + input.name, value);
    input.previousElementSibling.textContent = value;
  }
  if (persist) store(preferencesKey, values);
  restore();
}

applyPreferences();
form.oninput = () => applyPreferences(true);
form.onreset = () => requestAnimationFrame(form.oninput);

const lastBook = load(lastBookKey);
if (typeof lastBook?.source === "string" && lastBook.source.trim() && typeof lastBook.name === "string") showBook(lastBook);

$("#fullscreen").hidden = !document.fullscreenEnabled;
$("#fullscreen").onclick = async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await root.requestFullscreen();
  } catch { notify("Fullscreen is unavailable in this browser."); }
};

document.onkeydown = event => {
  if (event.ctrlKey || event.metaKey || event.altKey || form.matches(":popover-open")) return;
  const key = event.key.toLowerCase();
  if (key === "f" && document.fullscreenEnabled) $("#fullscreen").click();
  if (!bookKey) return;
  if (key === "t") contentsButton.click();
  if (key === "escape" && !sidebar.hidden) contents(false);
  if (key === "arrowleft" || key === "arrowright") {
    event.preventDefault();
    const target = chapters[current(chapters) + (key === "arrowright" ? 1 : -1)];
    if (target) jump(target);
    else if (key === "arrowleft") window.scrollTo(0, 0);
  }
};
