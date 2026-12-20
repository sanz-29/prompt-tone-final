function clone(value) {
  return value === undefined ? undefined : structuredClone(value);
}

export function createStorageArea({
  initial = {},
  supportsAccessLevel = true,
  accessLevelError = null
} = {}) {
  const data = new Map(
    Object.entries(initial).map(([key, value]) => [key, clone(value)])
  );
  const calls = {
    get: [],
    set: [],
    remove: [],
    clear: [],
    setAccessLevel: []
  };

  const area = {
    async get(key) {
      calls.get.push(clone(key));
      if (key === undefined || key === null) {
        return Object.fromEntries(
          Array.from(data.entries(), ([k, v]) => [k, clone(v)])
        );
      }
      if (typeof key === "string") {
        return data.has(key) ? { [key]: clone(data.get(key)) } : {};
      }
      if (Array.isArray(key)) {
        const result = {};
        for (const item of key) {
          if (data.has(item)) {
            result[item] = clone(data.get(item));
          }
        }
        return result;
      }
      if (typeof key === "object") {
        const result = {};
        for (const [k, defaultValue] of Object.entries(key)) {
          result[k] = data.has(k) ? clone(data.get(k)) : clone(defaultValue);
        }
        return result;
      }
      return {};
    },

    async set(items) {
      calls.set.push(clone(items));
      for (const [key, value] of Object.entries(items)) {
        data.set(key, clone(value));
      }
    },

    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      calls.remove.push(clone(list));
      for (const key of list) {
        data.delete(key);
      }
    },

    async clear() {
      calls.clear.push(true);
      data.clear();
    }
  };

  if (supportsAccessLevel) {
    area.setAccessLevel = async (options) => {
      calls.setAccessLevel.push(clone(options));
      if (accessLevelError) {
        throw accessLevelError;
      }
    };
  }

  return {
    area,
    calls,
    data,
    dump() {
      return Object.fromEntries(
        Array.from(data.entries(), ([key, value]) => [key, clone(value)])
      );
    }
  };
}

export function createPermissionsApi(initialGranted = []) {
  const granted = new Set(initialGranted);
  const calls = {
    contains: [],
    request: []
  };

  const api = {
    async contains(details) {
      calls.contains.push(clone(details));
      const origins = details?.origins ?? [];
      return origins.length > 0 && origins.every((origin) => granted.has(origin));
    },

    async request(details) {
      calls.request.push(clone(details));
      const origins = details?.origins ?? [];
      for (const origin of origins) {
        granted.add(origin);
      }
      return origins.length > 0;
    }
  };

  return {
    api,
    calls,
    granted,
    grant(origin) {
      granted.add(origin);
    },
    revoke(origin) {
      granted.delete(origin);
    }
  };
}

export function createRuntime(runtimeId = "prompttone-test") {
  const baseUrl = `moz-extension://${runtimeId}/`;
  const listeners = [];

  return {
    runtime: {
      id: runtimeId,
      getURL(path = "") {
        return `${baseUrl}${String(path).replace(/^\/+/, "")}`;
      },
      onMessage: {
        addListener(listener) {
          listeners.push(listener);
        }
      }
    },
    listeners,
    baseUrl
  };
}

export function createBrowserApi({
  runtimeId = "prompttone-test",
  grantedOrigins = [],
  sessionInitial = {},
  localInitial = {},
  sessionSupportsAccessLevel = true,
  sessionAccessLevelError = null
} = {}) {
  const session = createStorageArea({
    initial: sessionInitial,
    supportsAccessLevel: sessionSupportsAccessLevel,
    accessLevelError: sessionAccessLevelError
  });
  const local = createStorageArea({ initial: localInitial });
  const sync = createStorageArea();
  const permissions = createPermissionsApi(grantedOrigins);
  const runtime = createRuntime(runtimeId);

  return {
    browser: {
      runtime: runtime.runtime,
      storage: {
        session: session.area,
        local: local.area,
        sync: sync.area
      },
      permissions: permissions.api
    },
    session,
    local,
    sync,
    permissions,
    runtime,
    runtimeId,
    baseUrl: runtime.baseUrl
  };
}

export function createTrustedSender(
  runtimeId = "prompttone-test",
  path = "popup/popup.html"
) {
  const baseUrl = `moz-extension://${runtimeId}/`;
  return {
    id: runtimeId,
    url: `${baseUrl}${path}`,
    origin: `moz-extension://${runtimeId}`,
    frameId: 0
  };
}

export function createContentScriptSender(
  runtimeId = "prompttone-test",
  tabId = 42
) {
  return {
    id: runtimeId,
    url: "https://chatgpt.com/",
    tab: {
      id: tabId,
      url: "https://chatgpt.com/"
    },
    frameId: 0
  };
}

/**
 * Injected fetch stub. Provider tests never perform live network requests.
 */
export function createFetchStub(handler) {
  const calls = [];

  async function fetchImpl(url, init) {
    calls.push({ url, init });
    return handler({ url, init, index: calls.length - 1 });
  }

  return { fetchImpl, calls };
}

export function createJsonResponse({
  status = 200,
  body = {},
  headers = {},
  redirected = false,
  type = "basic",
  contentLength
} = {}) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  const bytes = new TextEncoder().encode(text);
  const responseHeaders = { ...headers };
  if (contentLength !== undefined) {
    responseHeaders["content-length"] = String(contentLength);
  }

  return {
    status,
    headers: responseHeaders,
    redirected,
    type,
    async arrayBuffer() {
      return bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength
      );
    },
    async text() {
      return text;
    }
  };
}

export function createStreamResponse({
  status = 200,
  chunks = [],
  headers = {},
  redirected = false,
  type = "basic"
} = {}) {
  const encoded = chunks.map((chunk) => new TextEncoder().encode(chunk));
  const state = {
    cancelled: false,
    reads: 0
  };

  const response = {
    status,
    headers,
    redirected,
    type,
    body: {
      getReader() {
        let index = 0;
        return {
          async read() {
            state.reads += 1;
            if (index >= encoded.length) {
              return { done: true, value: undefined };
            }
            const value = encoded[index];
            index += 1;
            return { done: false, value };
          },
          async cancel() {
            state.cancelled = true;
          }
        };
      }
    }
  };

  return { response, state };
}
