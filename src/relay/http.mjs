import http from "node:http";
import https from "node:https";
import { pipeline } from "node:stream/promises";

export function exchange(url, options, input) {
  const transport = url.protocol === "https:" ? https : http;
  return new Promise((resolve, reject) => {
    const req = transport.request(url, options, resolve);
    req.on("error", reject);
    if (input) {
      req.flushHeaders();
      pipeline(input, req).catch(reject);
    } else {
      req.end();
    }
  });
}
