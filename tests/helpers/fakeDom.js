export function createFakeElement(tagName = "div", options = {}) {
  const attributes = new Map();
  const listeners = new Map();
  const element = {
    tagName: String(tagName).toUpperCase(),
    id: options.id || "",
    className: options.className || "",
    type: options.type || "",
    value: options.value ?? "",
    checked: Boolean(options.checked),
    disabled: Boolean(options.disabled),
    readOnly: Boolean(options.readOnly),
    hidden: Boolean(options.hidden),
    isContentEditable: Boolean(options.isContentEditable),
    isConnected: options.isConnected !== false,
    innerText: options.innerText,
    textContent: options.textContent ?? "",
    children: [],
    parentNode: null,
    dispatchedEvents: [],
    _rect: options.rect || { width: 120, height: 40 },
    _style: options.style || {},
    _closestHidden: Boolean(options.closestHidden),
    _focused: false,
    _selected: false,

    setAttribute(name, value) {
      attributes.set(String(name), String(value));
    },
    getAttribute(name) {
      return attributes.has(String(name)) ? attributes.get(String(name)) : null;
    },
    hasAttribute(name) {
      return attributes.has(String(name));
    },
    removeAttribute(name) {
      attributes.delete(String(name));
    },
    addEventListener(type, handler) {
      if (!listeners.has(type)) {
        listeners.set(type, []);
      }
      listeners.get(type).push(handler);
    },
    getListeners(type) {
      return listeners.get(type) || [];
    },
    focus() {
      this._focused = true;
    },
    select() {
      this._selected = true;
    },
    getBoundingClientRect() {
      return this._rect;
    },
    closest() {
      return this._closestHidden ? { tagName: "DIV" } : null;
    },
    dispatchEvent(event) {
      this.dispatchedEvents.push(event);
      return true;
    },
    appendChild(child) {
      this.children.push(child);
      if (child && typeof child === "object") {
        child.parentNode = this;
      }
      return child;
    },
    append(...nodes) {
      for (const node of nodes) {
        this.appendChild(node);
      }
    },
    removeChild(child) {
      const index = this.children.indexOf(child);
      if (index >= 0) {
        this.children.splice(index, 1);
      }
      if (child) {
        child.parentNode = null;
      }
      return child;
    },
    replaceChildren(...nodes) {
      for (const child of this.children) {
        child.parentNode = null;
      }
      this.children = [...nodes];
      for (const child of nodes) {
        if (child && typeof child === "object") {
          child.parentNode = this;
        }
      }
      if (
        nodes.every(
          (node) => node && typeof node === "object" && node.nodeType === 3
        )
      ) {
        this.textContent = nodes.map((node) => node.textContent).join("");
      }
    },
    remove() {
      if (this.parentNode && typeof this.parentNode.removeChild === "function") {
        this.parentNode.removeChild(this);
      }
    }
  };
  if (options.attributes) {
    for (const [name, value] of Object.entries(options.attributes)) {
      element.setAttribute(name, value);
    }
  }
  return element;
}

export function createFakeDocument({
  ids = [],
  tagName = "div",
  elements = {}
} = {}) {
  const byId = new Map();
  const selectorMap = new Map();
  const created = [];

  const doc = {
    body: createFakeElement("body"),
    activeElement: null,
    execCommandResult: true,
    execCommandCalls: [],
    createElement(tag) {
      const element = createFakeElement(tag);
      created.push(element);
      return element;
    },
    createTextNode(text) {
      return { nodeType: 3, textContent: String(text) };
    },
    createRange() {
      const range = {
        node: null,
        selectNodeContents(node) {
          this.node = node;
        }
      };
      this._range = range;
      return range;
    },
    getElementById(id) {
      return byId.get(id) || null;
    },
    querySelectorAll(selector) {
      return selectorMap.get(selector) || [];
    },
    registerSelector(selector, nodes) {
      selectorMap.set(selector, nodes);
    },
    execCommand(command, ui, value) {
      this.execCommandCalls.push({ command, ui, value });
      if (command === "copy") {
        return this.execCommandResult;
      }
      if (command === "insertText") {
        const selection = this._selection;
        const editor = this._range ? this._range.node : null;
        if (this.execCommandResult && editor) {
          editor.textContent = String(value);
          return true;
        }
        return false;
      }
      return false;
    },
    getSelection() {
      return this._selection || null;
    },
    removeChild(child) {
      const index = doc.body.children.indexOf(child);
      if (index >= 0) {
        doc.body.children.splice(index, 1);
      }
    }
  };

  for (const id of ids) {
    if (elements[id]) {
      byId.set(id, elements[id]);
    } else {
      const element = createFakeElement(tagName, { id });
      element.id = id;
      byId.set(id, element);
    }
  }

  return {
    document: doc,
    byId,
    created,
    setSelection(selection) {
      doc._selection = selection;
    },
    setRange(range) {
      doc._range = range;
    }
  };
}

export async function triggerEvent(element, type, extra = {}) {
  const event = {
    type,
    target: element,
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    ...extra
  };
  for (const handler of element.getListeners(type)) {
    await handler(event);
  }
  return event;
}
