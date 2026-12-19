export function createDevicePairingConfigJson(
  apiBaseUrl: string,
  pairingCode: string,
): string {
  const normalizedUrl = apiBaseUrl.trim().replace(/\/+$/, "");
  let url: URL;
  try {
    url = new URL(normalizedUrl);
  } catch {
    throw new Error("The dashboard API base URL is not valid.");
  }
  if (
    url.protocol !== "https:" ||
    !url.hostname ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error("The device pairing URL must be a public HTTPS base URL.");
  }
  if (pairingCode.length < 16 || pairingCode.length > 128) {
    throw new Error("The pairing code is invalid or expired.");
  }

  return JSON.stringify(
    {
      version: 1,
      apiBaseUrl: normalizedUrl,
      pairingCode,
    },
    null,
    2,
  );
}
