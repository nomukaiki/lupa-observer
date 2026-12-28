// Turns what is on the page into what it should now show by changing only what
// differs. Whatever a person has focused, selected, opened or scrolled stays,
// because the elements stay.
//
// An element can carry two properties: `key` names it among its siblings, so that
// it is followed when the order changes, and `morph(next)` takes the update over.

export function morph(old, next) {
  if (old.nodeType === Node.TEXT_NODE) {
    if (old.data !== next.data) old.data = next.data;
    return;
  }
  if (old.morph) return old.morph(next);
  attributes(old, next);
  handlers(old, next);
  morphChildren(old, [...next.childNodes]);
}

export function morphChildren(parent, children) {
  const keyed = new Map([...parent.childNodes].filter((n) => n.key !== undefined).map((n) => [n.key, n]));
  let at = parent.firstChild;
  for (const next of children) {
    const old = next.key === undefined ? at : keyed.get(next.key);
    if (old && alike(old, next)) {
      if (old === at) at = at.nextSibling;
      else parent.insertBefore(old, at);
      morph(old, next);
    } else if (next.key === undefined && at) {
      const after = at.nextSibling;
      at.replaceWith(next);
      at = after;
    } else {
      parent.insertBefore(next, at);
    }
  }
  while (at) {
    const after = at.nextSibling;
    at.remove();
    at = after;
  }
}

const alike = (a, b) => a.nodeName === b.nodeName && a.key === b.key && Boolean(a.morph) === Boolean(b.morph);

function attributes(old, next) {
  // Whether <details> is open is up to the person.
  const theirs = (name) => name === "style" || (name === "open" && old.nodeName === "DETAILS");
  for (const { name } of [...old.attributes]) {
    if (theirs(name) || next.hasAttribute(name)) continue;
    old.removeAttribute(name);
    if (name === "selected") old.selected = false;
  }
  for (const { name, value } of next.attributes) {
    if (theirs(name) || old.getAttribute(name) === value) continue;
    old.setAttribute(name, value);
    if (name === "selected") old.selected = true;
  }
  // The page's security policy refuses style attributes, but not this.
  if (old.style.cssText !== next.style.cssText) old.style.cssText = next.style.cssText;
}

/** The new handlers know the new data. */
function handlers(old, next) {
  for (const name of old.handlers ?? []) old[name] = null;
  for (const name of next.handlers ?? []) old[name] = next[name];
  old.handlers = next.handlers;
}
