import { describe, expect, it } from "vitest";
import * as domain from "../../plugin-sdk/domain.js";
import * as application from "../../plugin-sdk/application.js";
import * as cli from "../../plugin-sdk/cli.js";
import * as http from "../../plugin-sdk/http.js";
import { PLUGIN_SDK_GLOBAL, PLUGIN_SDK_OBJECT, publishPluginSdk } from "./sdk-object.js";

describe("the plugin SDK object", () => {
  it("holds every runtime export of the four runtime entries", () => {
    const entries = { domain, application, cli, http };
    expect(Object.keys(PLUGIN_SDK_OBJECT).sort()).toEqual(Object.keys(entries).sort());
    for (const [name, module] of Object.entries(entries)) {
      const object = PLUGIN_SDK_OBJECT[name as keyof typeof PLUGIN_SDK_OBJECT] as Record<
        string,
        unknown
      >;
      expect(Object.keys(object).sort()).toEqual(Object.keys(module).sort());
      for (const key of Object.keys(module)) {
        expect(object[key]).toBe((module as Record<string, unknown>)[key]);
      }
    }
  });

  it("is published once, under its global symbol, and cannot be replaced", () => {
    publishPluginSdk();
    publishPluginSdk();
    const holder = globalThis as Record<symbol, unknown>;
    expect(holder[PLUGIN_SDK_GLOBAL]).toBe(PLUGIN_SDK_OBJECT);
    expect(() => {
      holder[PLUGIN_SDK_GLOBAL] = {};
    }).toThrow();
    expect(Object.isFrozen(PLUGIN_SDK_OBJECT.domain)).toBe(true);
  });
});
