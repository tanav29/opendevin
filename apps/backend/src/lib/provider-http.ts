import { lookup } from "node:dns";
import { isIP } from "node:net";
import ipaddr from "ipaddr.js";
import { Agent } from "undici";
import { symmetricDecrypt, symmetricEncrypt } from "better-auth/crypto";
import { env } from "../config.ts";
import { HttpError } from "./lib.ts";

export const providerRequestTimeout = 8_000;

export function sealCredential(data: string) {
  return symmetricEncrypt({ key: env.BETTER_AUTH_SECRET, data });
}

export function openCredential(data: string) {
  return symmetricDecrypt({ key: env.BETTER_AUTH_SECRET, data });
}

const reservedV6 = ["2001::/23", "2001:db8::/32", "3fff::/20"].map((cidr) =>
  ipaddr.IPv6.parseCIDR(cidr),
);
const publicV6 = ipaddr.IPv6.parse("2000::");

function isPublicAddress(address: string): boolean {
  const ip = ipaddr.process(address);
  if (ip.range() !== "unicast") return false;
  return (
    !(ip instanceof ipaddr.IPv6) ||
    (ip.match(publicV6, 3) && reservedV6.every(([network, bits]) => !ip.match(network, bits)))
  );
}

export function compatibleBaseUrl(value: string) {
  const url = URL.parse(value);
  const host = url?.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "") ?? "";
  if (
    url?.protocol !== "https:" ||
    !host ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (isIP(host)
      ? !isPublicAddress(host)
      : !host.includes(".") || /\.(?:localhost|local|internal)$/.test(host))
  ) {
    throw new HttpError(
      400,
      "Enter a public HTTPS API base URL without credentials or query parameters.",
    );
  }
  return url.href.replace(/\/+$/, "");
}

// Validate the DNS answers used by the socket, including subsequent connections.
const publicDispatcher = new Agent({
  connect: {
    lookup(hostname, options, callback) {
      lookup(hostname, { ...options, all: true }, (error, addresses) => {
        if (
          error ||
          !addresses.length ||
          addresses.some(({ address }) => !isPublicAddress(address))
        ) {
          const refused = error ?? new Error("Provider hostname must resolve to public addresses.");
          callback(refused, "", 0);
        } else if (options.all) {
          callback(null, addresses);
        } else {
          const [{ address, family }] = addresses;
          callback(null, address, family);
        }
      });
    },
    timeout: providerRequestTimeout,
  },
  headersTimeout: 30_000,
});

export const fetchCompatibleProvider: typeof fetch = (input, init) => {
  const url = input instanceof Request ? input.url : input.toString();
  compatibleBaseUrl(url);
  const options = { ...init, dispatcher: publicDispatcher, redirect: "error" as const };
  return fetch(input, options);
};
