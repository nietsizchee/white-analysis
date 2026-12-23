import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import "./build.mjs";

const { default: worker } = await import("../dist/server/index.js");
const sqlite = new DatabaseSync(":memory:");
for (const file of ["0000_paper.sql", "0001_testnet_auto.sql"]) sqlite.exec(readFileSync("drizzle/" + file, "utf8"));
const DB = {
  prepare(sql) {
    const command = sqlite.prepare(sql);
    return { bind(...args) {
      return {
        first: async () => command.get(...args) ?? null,
        run: async () => ({ meta: command.run(...args) }),
      };
    } };
  },
};
const portIndex = process.argv.indexOf("--port");
const port = portIndex >= 0 ? Number(process.argv[portIndex + 1]) : 4173;
createServer(async (incoming, outgoing) => {
  const origin = "http://" + incoming.headers.host;
  const headers = new Headers();
  for (const [key, value] of Object.entries(incoming.headers)) {
    if (value != null) headers.set(key, Array.isArray(value) ? value.join(", ") : value);
  }
  const method = incoming.method;
  const body = method === "GET" || method === "HEAD" ? {} : { body: incoming, duplex: "half" };
  const response = await worker.fetch(new Request(new URL(incoming.url, origin), { method, headers, ...body }), { DB, PREVIEW: true });
  outgoing.writeHead(response.status, Object.fromEntries(response.headers));
  outgoing.end(Buffer.from(await response.arrayBuffer()));
}).listen(port, "0.0.0.0", () => console.log("White Analysis preview on port " + port));
