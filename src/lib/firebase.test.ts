import { webcrypto } from "node:crypto";
import { getDownloadURL } from "firebase/storage";
import { loadFileList, loadImage } from "./firebase";

jest.mock("firebase/app", () => ({
  getApps: () => [{}],
}));

jest.mock("firebase/storage", () => ({
  getStorage: () => ({}),
  ref: (_storage: object, name: string) => name,
  getDownloadURL: jest.fn(),
}));

jest.mock("./decrypted-image", () => ({
  DecryptedImage: class {
    constructor(
      public readonly name: string,
      public readonly decryptedData: ArrayBuffer,
    ) {}
  },
}));

const album = "test-album";
const url = "https://storage.invalid/test-object";
const fetchObject = jest.fn();
const fetchDescriptor = Object.getOwnPropertyDescriptor(globalThis, "fetch");
const windowDescriptor = Object.getOwnPropertyDescriptor(globalThis, "window");
let key: CryptoKey;

beforeAll(async () => {
  Object.defineProperty(globalThis, "fetch", { configurable: true, value: fetchObject });
  Object.defineProperty(globalThis, "window", { configurable: true, value: { crypto: webcrypto } });
  key = await webcrypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
});

afterAll(() => {
  if (fetchDescriptor) {
    Object.defineProperty(globalThis, "fetch", fetchDescriptor);
  } else {
    Reflect.deleteProperty(globalThis, "fetch");
  }
  if (windowDescriptor) {
    Object.defineProperty(globalThis, "window", windowDescriptor);
  } else {
    Reflect.deleteProperty(globalThis, "window");
  }
});

beforeEach(() => {
  jest.mocked(getDownloadURL).mockReset().mockResolvedValue(url);
  fetchObject.mockReset();
});

async function encryptedResponse(plain: Uint8Array, status = 200) {
  const iv = webcrypto.getRandomValues(new Uint8Array(12));
  const encrypted = await webcrypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    plain,
  );
  const stored = new Uint8Array(iv.byteLength + encrypted.byteLength);
  stored.set(iv);
  stored.set(new Uint8Array(encrypted), iv.byteLength);
  return { ok: status === 200, status, arrayBuffer: async () => stored.buffer };
}

describe("loadFileList", () => {
  it("opens a new album with an empty file list", async () => {
    jest.mocked(getDownloadURL).mockRejectedValueOnce({ code: "storage/object-not-found" });

    await expect(loadFileList(album, key)).resolves.toEqual([]);
    expect(fetchObject).not.toHaveBeenCalled();
  });

  it("reports a failed read of a stored list", async () => {
    const validList = Buffer.from(JSON.stringify(["old.jpg"]), "utf16le");
    fetchObject.mockResolvedValueOnce(await encryptedResponse(validList, 503));

    await expect(loadFileList(album, key)).rejects.toThrow();
  });

  it("reports an error when the stored list has an invalid shape", async () => {
    const invalidList = Buffer.from(JSON.stringify({ name: "old.jpg" }), "utf16le");
    fetchObject.mockResolvedValueOnce(await encryptedResponse(invalidList));

    await expect(loadFileList(album, key)).rejects.toThrow();
  });

  it("reports storage errors other than a missing list", async () => {
    const denied = Object.assign(new Error("Storage denied"), { code: "storage/unauthorized" });
    jest.mocked(getDownloadURL).mockRejectedValueOnce(denied);

    await expect(loadFileList(album, key)).rejects.toBe(denied);
  });

  it("keeps the saved names in their original order", async () => {
    const names = ["写真.jpg", "3.png", "2.jpg"];
    fetchObject.mockResolvedValueOnce(await encryptedResponse(Buffer.from(JSON.stringify(names), "utf16le")));

    await expect(loadFileList(album, key)).resolves.toEqual(names);
  });
});

describe("loadImage", () => {
  it("returns the original image bytes when the album is reopened", async () => {
    const original = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13);
    fetchObject.mockResolvedValueOnce(await encryptedResponse(original));

    const image = await loadImage(album, "photo.png", key);

    expect(new Uint8Array(image.decryptedData)).toEqual(original);
  });
});
