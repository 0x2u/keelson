import { describe, expect, it } from "vitest";
import { submission } from "@/lib/connection-form-core";
import { parseS3Address, withS3Address } from "@/lib/s3-address-core";
import { typeNamed } from "./connection-types";

const account = "0123456789abcdef0123456789abcdef";

describe("the address of a bucket", () => {
  it.each([
    [`https://${account}.r2.cloudflarestorage.com/keelson-backups`, { endpoint: `https://${account}.r2.cloudflarestorage.com`, region: "auto", bucket: "keelson-backups" }],
    [`https://${account}.eu.r2.cloudflarestorage.com`, { endpoint: `https://${account}.eu.r2.cloudflarestorage.com`, region: "auto" }],
    ["https://my.bucket.s3.eu-west-3.amazonaws.com/", { endpoint: "https://s3.eu-west-3.amazonaws.com", region: "eu-west-3", bucket: "my.bucket" }],
    ["s3.eu-west-3.amazonaws.com/shop/nightly/db", { endpoint: "https://s3.eu-west-3.amazonaws.com", region: "eu-west-3", bucket: "shop", prefix: "nightly/db" }],
    ["https://shop.s3.amazonaws.com", { endpoint: "https://s3.amazonaws.com", region: "us-east-1", bucket: "shop" }],
    ["s3.us-west-004.backblazeb2.com", { endpoint: "https://s3.us-west-004.backblazeb2.com", region: "us-west-004" }],
    ["https://shop.s3.fr-par.scw.cloud", { endpoint: "https://s3.fr-par.scw.cloud", region: "fr-par", bucket: "shop" }],
    ["https://fsn1.your-objectstorage.com/shop", { endpoint: "https://fsn1.your-objectstorage.com", region: "fsn1", bucket: "shop" }],
    ["http://127.0.0.1:9000/shop", { endpoint: "http://127.0.0.1:9000", bucket: "shop" }],
    ["https://minio.example.com", { endpoint: "https://minio.example.com" }],
  ])("%s", (address, expected) => {
    expect(parseS3Address(address)).toEqual(expected);
  });

  it.each(["", "  ", "not an address", "ftp://example.com/x", "s3://shop"])("is not read from %j", (address) => {
    expect(parseS3Address(address)).toBeUndefined();
  });
});

describe("the form of a bucket", () => {
  it("keeps the region that was typed, unless another address is pasted over", () => {
    const values = { endpoint: "https://s3.fr-par.scw.cloud", region: "custom", bucket: "shop" };
    expect(withS3Address(values)).toEqual(values);
    expect(withS3Address(values, true)).toEqual({ ...values, region: "fr-par" });
    const own = { endpoint: "https://minio.example.com", region: "garage", bucket: "shop" };
    expect(withS3Address(own, true)).toEqual(own);
  });

  it("is sent complete from an address and two keys", () => {
    const values = { endpoint: `https://${account}.r2.cloudflarestorage.com/shop`, access_key_id: "AK", secret_access_key: "SK" };
    expect(submission(typeNamed("s3"), { name: "backups", values, rows: [] }, "create")).toEqual({
      ok: true,
      fields: { endpoint: `https://${account}.r2.cloudflarestorage.com`, region: "auto", bucket: "shop", access_key_id: "AK" },
      secrets: { secret_access_key: "SK" },
    });
  });

  it("leaves a connection to AWS without an address as it is", () => {
    const values = { region: "eu-west-3", bucket: "shop", access_key_id: "AK" };
    expect(submission(typeNamed("s3"), { name: "backups", values, rows: [] }, "edit")).toEqual({ ok: true, fields: values, secrets: {} });
  });
});
