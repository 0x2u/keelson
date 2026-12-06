import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { GeneratedHost } from "@/components/new-project/GeneratedHost";

const h = createElement as unknown as (type: unknown, props: object | null, ...children: unknown[]) => ReactElement;
const render = (publicUrl: string | null, value = "") => renderToStaticMarkup(h(GeneratedHost, { publicUrl, project: "shop", service: "web", value, onUse: () => {} }));

describe("the generated address offered next to a domain field", () => {
  it("offers the service's name under the machine's generated address", () => {
    const html = render("https://203-0-113-5.sslip.io");
    expect(html).toContain("Use web-shop.203-0-113-5.sslip.io");
    expect(html).toContain("no DNS to set up");
  });
  it("offers nothing on another address, on a plain one, or once it is the value", () => {
    expect(render("https://keelson.example.com")).toBe("");
    expect(render(null)).toBe("");
    expect(render("https://203-0-113-5.sslip.io", "Web-Shop.203-0-113-5.sslip.io")).toBe("");
  });
});
