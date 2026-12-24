import ticker from "../dist/index.ts";

if (process.argv[3] === "no-uid") delete process.getuid;
const handlers = new Map();
let symbols = [];
let now = 1_800_000_000_000;
let poll;
let sequence = 0;
const requests = new Map();
const schedule = globalThis.setTimeout;
globalThis.setTimeout = (callback, delay, ...args) => {
  const timer = schedule(callback, delay, ...args);
  if (delay === 30_000) {
    poll = () => {
      clearTimeout(timer);
      callback();
    };
  }
  return timer;
};
Date.now = () => now;

globalThis.fetch = (input, init) =>
  new Promise((resolve, reject) => {
    const symbol = decodeURIComponent(new URL(input).pathname.split("/").at(-1));
    const id = ++sequence;
    const abort = () => {
      requests.delete(id);
      reject(init.signal.reason);
    };
    init.signal.addEventListener("abort", abort, { once: true });
    requests.set(id, (price) => {
      init.signal.removeEventListener("abort", abort);
      requests.delete(id);
      const meta = { symbol, regularMarketPrice: price, previousClose: 100, currency: "USD" };
      resolve(Response.json({ chart: { result: [{ meta }] } }));
    });
    process.send({ request: symbol, id });
  });

const theme = { fg: (_, text) => text, bold: (text) => text };
const ctx = {
  hasUI: true,
  mode: process.argv[2],
  sessionManager: {},
  ui: {
    notify() {},
    setWidget(_, content) {
      const lines = typeof content === "function" ? content(undefined, theme).render(200) : content;
      if (lines && !/updating/i.test(lines[0])) process.send({ widget: lines.join("\n") });
    },
  },
};
ticker(
  {
    on: (name, handler) => handlers.set(name, handler),
    registerCommand() {},
  },
  {
    loadSettings: async () => ({ settings: { symbols, widgetEnabled: true } }),
  },
);

process.on("message", async (message) => {
  if (message.start) {
    symbols = message.start;
    await handlers.get("session_start")({}, ctx);
  } else if (message.id) {
    requests.get(message.id)?.(message.price);
  } else if (message.advance) {
    now += message.advance;
    process.send({ advanced: message.advance });
  } else if (message.poll) {
    poll();
  } else {
    if (message.shutdown) await handlers.get("session_shutdown")({}, ctx);
    process.disconnect();
  }
});
process.send({ ready: true });
