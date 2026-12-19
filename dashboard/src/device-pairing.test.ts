import { describe, expect, it } from "vitest";
import { createDevicePairingConfigJson } from "./device-pairing";

describe("createDevicePairingConfigJson", () => {
  it("creates the pasteable mobile config from the HTTPS API URL and code", () => {
    const config = createDevicePairingConfigJson(
      " https://api.example.test/ ",
      "pairing-code-with-at-least-16-chars",
    );

    expect(JSON.parse(config)).toEqual({
      version: 1,
      apiBaseUrl: "https://api.example.test",
      pairingCode: "pairing-code-with-at-least-16-chars",
    });
  });

  it("rejects insecure URLs and invalid pairing codes", () => {
    expect(() =>
      createDevicePairingConfigJson(
        "http://api.example.test",
        "pairing-code-with-at-least-16-chars",
      ),
    ).toThrow(/HTTPS/);
    expect(() =>
      createDevicePairingConfigJson("https://api.example.test", "short"),
    ).toThrow(/invalid or expired/);
  });
});
