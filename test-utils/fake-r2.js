/** A fake R2 bucket for tests: put, get, delete and list over a Map, with custom metadata. */
export function fakeR2() {
  const objects = new Map();
  return {
    objects,
    async put(key, body, { customMetadata = {}, httpMetadata = {} } = {}) {
      const bytes = body instanceof Uint8Array ? body.slice() : new TextEncoder().encode(String(body));
      objects.set(key, { bytes, customMetadata, httpMetadata });
      return { key, size: bytes.byteLength };
    },
    async get(key) {
      const o = objects.get(key);
      return o ? { key, size: o.bytes.byteLength, customMetadata: o.customMetadata, arrayBuffer: async () => o.bytes.slice().buffer, text: async () => new TextDecoder().decode(o.bytes) } : null;
    },
    async delete(key) { objects.delete(key); }
  };
}
