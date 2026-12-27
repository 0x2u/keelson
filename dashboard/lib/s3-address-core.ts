// The fields of an S3 connection, read from the one address a provider shows for a bucket. Pure.

export interface S3Address {
  /** scheme://host[:port], what the agent wants: the bucket goes in the path of its requests. */
  endpoint: string;
  /** Known for the usual providers only. */
  region?: string;
  bucket?: string;
  prefix?: string;
}

interface Provider {
  /** Its groups: the bucket in front of the host when there is one, then the region when the host names it. */
  host: RegExp;
  /** The region when the host does not name it. */
  region?: string;
}

const PROVIDERS: readonly Provider[] = [
  { host: /^(?:(.+)\.)?[0-9a-f]{32}(?:\.(?:eu|fedramp))?\.r2\.cloudflarestorage\.com$/, region: "auto" },
  { host: /^(?:(.+)\.)?s3[.-]([a-z0-9-]+)\.amazonaws\.com(?:\.cn)?$/ },
  { host: /^(?:(.+)\.)?s3\.amazonaws\.com$/, region: "us-east-1" },
  { host: /^(?:(.+)\.)?s3\.([a-z0-9-]+)\.(?:backblazeb2\.com|scw\.cloud|wasabisys\.com|io\.cloud\.ovh\.(?:net|us))$/ },
  { host: /^(?:(.+)\.)?([a-z0-9]+)\.your-objectstorage\.com$/ },
];

/** What a store that has no regions, such as MinIO, expects in a signature. */
const ANY_REGION = "us-east-1";

/** Reads an address, with or without its scheme and its bucket; undefined when it is not one. */
export function parseS3Address(address: string): S3Address | undefined {
  const given = address.trim();
  const text = /^[a-z][a-z0-9+.-]*:\/\//i.test(given) ? given : `https://${given}`;
  if (given === "" || !URL.canParse(text)) return undefined;
  const url = new URL(text);
  if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
  const path = url.pathname.split("/").filter(Boolean).map(decoded);
  for (const { host, region } of PROVIDERS) {
    const m = host.exec(url.hostname);
    if (!m) continue;
    const [bucket, ...prefix] = m[1] ? [m[1], ...path] : path;
    const bare = m[1] ? url.host.slice(m[1].length + 1) : url.host;
    return { endpoint: `${url.protocol}//${bare}`, region: region ?? m[2], ...rest(bucket, prefix) };
  }
  const [bucket, ...prefix] = path;
  return { endpoint: url.origin, ...rest(bucket, prefix) };
}

const rest = (bucket: string | undefined, prefix: readonly string[]) => ({ ...(bucket ? { bucket } : {}), ...(prefix.length > 0 ? { prefix: prefix.join("/") } : {}) });

function decoded(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/**
 * The form's values with what its address says in the fields it belongs to. An address that names a bucket is the last word on
 * it; the region is only filled in when it is empty, unless `pasted` says the address just replaced another one.
 */
export function withS3Address(values: Readonly<Record<string, string>>, pasted = false): Record<string, string> {
  const found = parseS3Address(values.endpoint ?? "");
  if (!found) return { ...values };
  const { region, ...said } = found;
  const keep = pasted ? "" : (values.region ?? "").trim();
  return { ...values, ...said, region: keep || region || (values.region ?? "").trim() || ANY_REGION };
}
